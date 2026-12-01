import { db } from "../db/client.js";
import { accountStore } from "../storage/account-store.js";
import { leadStore } from "../storage/lead-store.js";
import { validateAndNormalizePhone } from "../validations/phone.js";
import { logSystemError, ERROR_CATEGORIES, ERROR_SEVERITIES } from "../monitoring/error-logger.js";
import {
  replyToInstagramComment,
  sendInstagramPrivateReply,
  sendInstagramDirectMessage,
  replyToFacebookComment,
  sendFacebookPrivateReply,
  sendFacebookDirectMessage,
  sanitizeAndValidateAccessToken,
} from "./client.js";

/**
 * Evaluates whether a comment satisfies an automation's trigger conditions.
 * Supports:
 * - Any comment (Option A)
 * - Specific keyword (Option B)
 * - Multiple keywords (Option C) with exact or contains matching (case-insensitive)
 */
export function matchCommentKeywords({
  commentText = "",
  triggerType = "comment",
  triggerKeywords = null,
  keywordMatchType = "contains",
}) {
  const normalizedText = String(commentText || "").trim().toLowerCase();

  // If trigger type is 'any' or no keywords are specified, always matches
  if (triggerType === "any" || !triggerKeywords) {
    return { matched: true, matchedKeyword: "ANY_COMMENT" };
  }

  // Parse keywords list (supports string or array)
  const keywordsList = (Array.isArray(triggerKeywords)
    ? triggerKeywords
    : String(triggerKeywords).split(",")
  )
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);

  if (keywordsList.length === 0) {
    return { matched: true, matchedKeyword: "ANY_COMMENT" };
  }

  for (const kw of keywordsList) {
    if (keywordMatchType === "exact") {
      // Exact match: either exact string or isolated word boundary
      const exactRegex = new RegExp(`(^|\\s|[.,!?;])${escapeRegExp(kw)}($|\\s|[.,!?;])`, "i");
      if (exactRegex.test(normalizedText) || normalizedText === kw) {
        return { matched: true, matchedKeyword: kw };
      }
    } else {
      // Default: contains matching
      if (normalizedText.includes(kw)) {
        return { matched: true, matchedKeyword: kw };
      }
    }
  }

  return { matched: false, matchedKeyword: null };
}

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extracts a candidate phone number string from freeform message or comment text.
 */
export function extractPhoneNumberFromText(text) {
  if (!text || typeof text !== "string") return null;

  // Matches international phone patterns: e.g. +1 (555) 123-4567, +91 9876543210, 0044 7911 123456, etc.
  const phoneRegex = /(?:(?:\+|00)\d{1,4}[-.\s]?)?(?:\(?\d{2,5}\)?[-.\s]?)?\d{3,5}[-.\s]?\d{3,5}\b/g;
  const matches = text.match(phoneRegex);

  if (matches && matches.length > 0) {
    for (const match of matches) {
      const cleaned = match.replace(/[^\d+]/g, "");
      if (cleaned.replace(/\D/g, "").length >= 7 && cleaned.replace(/\D/g, "").length <= 15) {
        return match.trim();
      }
    }
  }

  return null;
}

/**
 * Processes an incoming Instagram or Facebook comment webhook event:
 * 1. Finds target account (matching Instagram business ID or Facebook page ID).
 * 2. Matches active automations for the post/media and platform.
 * 3. Enforces strict idempotency (same comment never triggers same automation twice).
 * 4. Executes Public Reply and/or Private DM via platform-specific Meta API.
 * 5. Checks for volunteered phone numbers to capture qualified leads.
 */
export async function processIncomingComment({
  commentId,
  postId,
  text,
  commenterId,
  commenterUsername,
  accountId,
  platform,
}) {
  if (!commentId) return { processed: 0, reason: "missing_comment_id" };

  const allAccounts = await accountStore.listAllAccounts();
  let account = allAccounts.find(
    (a) =>
      a.status === "connected" &&
      (String(a.id) === String(accountId) ||
        String(a.instagramBusinessId) === String(accountId) ||
        String(a.instagramUserId) === String(accountId) ||
        String(a.instagramBusinessAccountId) === String(accountId) ||
        String(a.pageId) === String(accountId) ||
        String(a.facebookPageId) === String(accountId) ||
        ((platform === "facebook" || platform === "facebook_page") &&
          String(a.facebookPageId || a.pageId) === String(accountId)))
  );

  if (!account) {
    try {
      account = await db.findAccountByAnyId(accountId);
    } catch (lookupErr) {
      console.warn("[AutomationRunner] Direct DB account lookup note:", lookupErr.message);
    }
  }

  if (!account || !account.organizationId) {
    console.warn(`[AutomationRunner] Account not found or inactive for incoming webhook ID: ${accountId}`);
    await db.recordAutomationLog?.({
      organizationId: "default_org",
      platform: platform || "instagram",
      triggerType: "comment",
      status: "failed",
      stepFailed: "webhook_lookup",
      errorCode: "ACCOUNT_NOT_FOUND",
      errorMessage: `Target account not found or inactive for Meta webhook ID: ${accountId}`,
      details: { commentId, postId, commenterId, commenterUsername, accountId },
    }).catch(() => {});
    return { processed: 0, reason: "account_not_found" };
  }

  const effectivePlatform = platform || account.platform || "instagram";
  const organizationId = account.organizationId;

  // Prevent infinite self-reply loops: ignore comments made by our own connected account
  const isSelfComment =
    (commenterId &&
      (String(commenterId) === String(account.id) ||
        String(commenterId) === String(account.instagramBusinessId) ||
        String(commenterId) === String(account.pageId))) ||
    (commenterUsername &&
      account.username &&
      commenterUsername.toLowerCase().replace(/^@/, "") === account.username.toLowerCase().replace(/^@/, ""));

  // Audit trail: persist comment receipt into comments table
  await db.recordComment?.({
    organizationId,
    instagramAccountId: account.id,
    mediaId: postId,
    commentId,
    fromId: commenterId,
    fromUsername: commenterUsername,
    text,
    triggerStatus: isSelfComment ? "self_comment_ignored" : "received",
  });

  if (isSelfComment) {
    return { processed: 0, reason: "self_comment_ignored" };
  }

  const automations = await db.listAutomations(organizationId);

  // Filter automations active for this account, platform and post
  const eligibleAutomations = automations.filter((auto) => {
    if (auto.status !== "active") return false;

    // Check platform alignment: strictly isolate Instagram vs Facebook Page automations
    if (auto.platform && auto.platform !== "all") {
      const isFbAuto = auto.platform === "facebook" || auto.platform === "facebook_page";
      const isFbEvent = effectivePlatform === "facebook" || effectivePlatform === "facebook_page";
      if (isFbAuto !== isFbEvent) {
        return false;
      }
    }

    // Check account alignment if specified
    if (auto.account_id && String(auto.account_id) !== String(account.id)) {
      return false;
    }
    if (
      auto.instagram_account_id &&
      String(auto.instagram_account_id) !== String(account.id) &&
      String(auto.instagram_account_id) !== String(account.instagramBusinessId)
    ) {
      return false;
    }

    // Check post alignment: matches specific post ID or is configured for any post
    if (auto.post_id && postId) {
      const cleanAutoPostId = String(auto.post_id).replace(/^med_/, "");
      const cleanPostId = String(postId).replace(/^med_/, "");
      const matches =
        cleanAutoPostId === cleanPostId ||
        cleanPostId.endsWith(`_${cleanAutoPostId}`) ||
        cleanAutoPostId.endsWith(`_${cleanPostId}`);
      if (!matches) {
        return false;
      }
    }

    return true;
  });

  if (eligibleAutomations.length === 0) {
    await db.recordComment?.({
      organizationId,
      instagramAccountId: account.id,
      mediaId: postId,
      commentId,
      fromId: commenterId,
      fromUsername: commenterUsername,
      text,
      triggerStatus: "no_matching_automations",
    });
    return { processed: 0, reason: "no_matching_automations" };
  }

  let executedCount = 0;

  for (const auto of eligibleAutomations) {
    // 1. Idempotency Check
    const alreadyExecuted = await db.findAutomationExecution(auto.id, commentId);
    if (alreadyExecuted) {
      continue;
    }

    // 2. Keyword Condition Evaluation
    const keywordEvaluation = matchCommentKeywords({
      commentText: text,
      triggerType: auto.trigger_type,
      triggerKeywords: auto.trigger_keywords || auto.trigger_keyword,
      keywordMatchType: auto.keyword_match_type || "contains",
    });

    if (!keywordEvaluation.matched) {
      continue;
    }

    // Update comment status to triggered
    await db.recordComment?.({
      organizationId,
      instagramAccountId: account.id,
      mediaId: postId,
      commentId,
      fromId: commenterId,
      fromUsername: commenterUsername,
      text,
      matchedKeyword: keywordEvaluation.matchedKeyword,
      automationId: auto.id,
      triggerStatus: "triggered",
    });

    // 3. Decrypt & Validate Access Tokens
    let tokens = null;
    let tokenValidationError = null;
    try {
      tokens = await accountStore.getDecryptedTokens(organizationId, account.id);
    } catch (err) {
      tokenValidationError = err.message;
      console.error("[AutomationRunner] Failed to decrypt tokens for account:", err.message);
    }

    let effectiveToken = "";
    if (!tokenValidationError) {
      const candidateToken = tokens?.pageToken || tokens?.accessToken || "";
      try {
        effectiveToken = sanitizeAndValidateAccessToken(
          candidateToken,
          `account:@${account.username || account.id}`
        );
      } catch (guardErr) {
        tokenValidationError = guardErr.message;
        console.error("[AutomationRunner] Token guard error:", guardErr.message);
      }
    }

    if (tokenValidationError || !effectiveToken) {
      const tokenErrMsg =
        tokenValidationError || "Missing or invalid Meta access tokens. Please reconnect account.";

      await db.recordAutomationExecution({
        automationId: auto.id,
        automationName: auto.name,
        organizationId,
        platform: effectivePlatform,
        accountId: account.id,
        instagramAccountId: account.id,
        accountUsername: account.username,
        triggerType: "comment",
        stepFailed: "token_expired",
        errorCode: "TOKEN_EXPIRED",
        commentId,
        postId,
        commenterId,
        commenterUsername,
        commentText: text,
        matchedKeyword: keywordEvaluation.matchedKeyword,
        status: "failed",
        errorMessage: tokenErrMsg,
      });

      await db.recordAutomationLog?.({
        organizationId,
        automationId: auto.id,
        automationName: auto.name,
        accountId: account.id,
        accountUsername: account.username,
        platform: effectivePlatform,
        triggerType: "comment",
        status: "failed",
        stepFailed: "token_expired",
        errorCode: "TOKEN_EXPIRED",
        errorMessage: tokenErrMsg,
        details: { commentId, postId, commenterUsername },
      }).catch(() => {});
      continue;
    }

    let publicReplyStatus = "skipped";
    let publicReplyId = null;
    let dmStatus = "skipped";
    let dmId = null;
    let executionError = null;
    let pubErrorCode = null;
    let pubErrorMessage = null;
    let dmErrorCode = null;
    let dmErrorMessage = null;

    // 4. Execute Public Comment Reply (if configured and enabled)
    if (auto.public_reply_enabled && auto.public_reply_text) {
      try {
        if (effectivePlatform === "facebook" || effectivePlatform === "facebook_page") {
          const replyRes = await replyToFacebookComment({
            commentId,
            message: auto.public_reply_text,
            pageAccessToken: effectiveToken,
          });
          publicReplyStatus = "sent";
          publicReplyId = replyRes.id || null;
        } else {
          const replyRes = await replyToInstagramComment({
            commentId,
            message: auto.public_reply_text,
            accessToken: effectiveToken,
          });
          publicReplyStatus = "sent";
          publicReplyId = replyRes.id || null;
        }
      } catch (pubErr) {
        publicReplyStatus = "failed";
        pubErrorCode = pubErr.code || pubErr.error_code || "COMMENT_REPLY_FAILED";
        pubErrorMessage = pubErr.message;
        executionError = `Public reply failed: ${pubErr.message}`;
        console.error(`[AutomationRunner] [${effectivePlatform}] Public reply error:`, pubErr.message);

        // Record verbatim Graph API error to system_errors table
        await logSystemError({
          category: ERROR_CATEGORIES.COMMENT_PROCESSING,
          severity: ERROR_SEVERITIES.ERROR,
          organizationId,
          endpoint: `/${commentId}/replies`,
          error: pubErr,
          safeMessage: `[${effectivePlatform}] Comment public reply failed: ${pubErr.message}`,
        });
      }
    }

    // 5. Execute Private DM Reply (if configured and enabled)
    if (auto.dm_enabled && (auto.dm_message_text || auto.dm_text)) {
      const dmText = auto.dm_message_text || auto.dm_text;
      const targetDmRecipient = account.instagramBusinessId || account.pageId || account.id;
      try {
        if (effectivePlatform === "facebook" || effectivePlatform === "facebook_page") {
          const dmRes = await sendFacebookPrivateReply({
            commentId,
            message: dmText,
            pageAccessToken: effectiveToken,
            pageId: account.pageId || account.facebookPageId || account.id,
          });
          dmStatus = "sent";
          dmId = dmRes.messageId || null;
        } else {
          const dmRes = await sendInstagramPrivateReply({
            commentId,
            message: dmText,
            accessToken: effectiveToken,
            pageId: account.pageId,
            instagramAccountId: account.instagramBusinessId || account.id,
          });
          dmStatus = "sent";
          dmId = dmRes.messageId || null;
        }
      } catch (dmErr) {
        dmStatus = "failed";
        dmErrorCode = dmErr.code || dmErr.error_code || "PRIVATE_DM_FAILED";
        dmErrorMessage = dmErr.message;
        const msg = `Private DM failed: ${dmErr.message}`;
        executionError = executionError ? `${executionError} | ${msg}` : msg;
        console.error(`[AutomationRunner] [${effectivePlatform}] Private DM error:`, dmErr.message);

        // Record verbatim Graph API error to system_errors table
        await logSystemError({
          category: ERROR_CATEGORIES.COMMENT_PROCESSING,
          severity: ERROR_SEVERITIES.ERROR,
          organizationId,
          endpoint: `/${targetDmRecipient}/messages`,
          error: dmErr,
          safeMessage: `[${effectivePlatform}] Comment private DM failed: ${dmErr.message}`,
        });
      }
    }

    // 6. Record Execution Record (Idempotent Guard) & Durable Automation Log
    const overallStatus =
      publicReplyStatus === "failed" && dmStatus === "failed"
        ? "failed"
        : publicReplyStatus === "failed" || dmStatus === "failed"
        ? "partial"
        : "success";

    const logStatus =
      overallStatus === "success" ? "success" : overallStatus === "partial" ? "partial_error" : "failed";
    const primaryStepFailed =
      dmStatus === "failed" ? "private_dm" : publicReplyStatus === "failed" ? "comment_reply" : null;
    const primaryErrorCode =
      dmErrorCode || pubErrorCode || (logStatus !== "success" ? "META_API_ERROR" : null);

    await db.recordAutomationExecution({
      automationId: auto.id,
      automationName: auto.name,
      organizationId,
      platform: effectivePlatform,
      accountId: account.id,
      instagramAccountId: account.id,
      accountUsername: account.username,
      triggerType: "comment",
      stepFailed: primaryStepFailed,
      errorCode: primaryErrorCode,
      commentId,
      postId,
      commenterId,
      commenterUsername,
      commentText: text,
      matchedKeyword: keywordEvaluation.matchedKeyword,
      publicReplyStatus,
      publicReplyId,
      dmStatus,
      dmId,
      status: overallStatus,
      errorMessage: executionError,
    });

    await db.recordAutomationLog?.({
      organizationId,
      automationId: auto.id,
      automationName: auto.name,
      accountId: account.id,
      accountUsername: account.username,
      platform: effectivePlatform,
      triggerType: "comment",
      status: logStatus,
      stepFailed: primaryStepFailed,
      errorCode: primaryErrorCode,
      errorMessage: executionError || null,
      details: {
        commentId,
        postId,
        commenterUsername,
        matchedKeyword: keywordEvaluation.matchedKeyword,
        publicReplyStatus,
        dmStatus,
        pubErrorCode,
        dmErrorCode,
      },
    }).catch(() => {});

    // 7. Increment execution counter
    await db.incrementAutomationExecution(auto.id);
    executedCount++;

    // 8. Lead Capture: If commenter provided phone number in the comment itself
    const candidatePhone = extractPhoneNumberFromText(text);
    if (candidatePhone) {
      const validation = validateAndNormalizePhone(candidatePhone);
      if (validation.isValid) {
        try {
          await leadStore.createOrUpdateLead({
            organizationId,
            platform: effectivePlatform,
            accountId: account.id,
            instagramAccountId: account.id,
            instagramUsername: commenterUsername || commenterId,
            name: commenterUsername || (effectivePlatform === "facebook" ? "Facebook Commenter" : "Instagram Commenter"),
            phoneNumber: validation.normalized,
            sourceAutomationId: auto.id,
            sourceAutomationName: auto.name,
            sourcePostId: postId,
            sourcePostCaption: auto.post_caption,
          });
        } catch (leadErr) {
          console.warn("[AutomationRunner] Lead creation note:", leadErr.message);
        }
      }
    }
  }

  return { processed: executedCount };
}

/**
 * Processes an incoming Direct Message webhook event (Instagram DM or Facebook Messenger):
 * Inspects message text for customer requirement submissions and voluntary phone numbers.
 * When a valid phone number is found, captures a qualified lead into leadStore and captured_leads.
 */
export async function processIncomingMessage({
  mid,
  senderId,
  recipientId,
  text,
  accountId,
  platform,
}) {
  if (!text) return { leadCaptured: false };

  const candidatePhone = extractPhoneNumberFromText(text);
  if (!candidatePhone) return { leadCaptured: false };

  const validation = validateAndNormalizePhone(candidatePhone);
  if (!validation.isValid) return { leadCaptured: false };

  const allAccounts = await accountStore.listAllAccounts();
  let account = allAccounts.find(
    (a) =>
      a.status === "connected" &&
      (String(a.id) === String(accountId) ||
        String(a.instagramBusinessId) === String(accountId) ||
        String(a.instagramUserId) === String(accountId) ||
        String(a.pageId) === String(accountId) ||
        String(a.facebookPageId) === String(accountId) ||
        String(a.id) === String(recipientId) ||
        String(a.instagramBusinessId) === String(recipientId) ||
        ((platform === "facebook" || platform === "facebook_page") &&
          String(a.facebookPageId || a.pageId) === String(accountId || recipientId)))
  );

  if (!account && (accountId || recipientId)) {
    try {
      account = await db.findAccountByAnyId(accountId || recipientId);
    } catch {}
  }

  if (!account || !account.organizationId) {
    return { leadCaptured: false, reason: "account_not_found" };
  }

  const effectivePlatform = platform || account.platform || "instagram";
  const organizationId = account.organizationId;

  try {
    const isFb = effectivePlatform === "facebook" || effectivePlatform === "facebook_page";
    const leadResult = await leadStore.createOrUpdateLead({
      organizationId,
      platform: effectivePlatform,
      accountId: account.id,
      instagramAccountId: account.id,
      instagramUsername: senderId,
      name: `${isFb ? "Facebook" : "Instagram"} User (${senderId.substring(0, 8)})`,
      phoneNumber: validation.normalized,
      conversationId: `conv_${senderId}`,
    });
    const leadRecord = leadResult?.lead || leadResult;

    await db.recordAutomationLog?.({
      organizationId,
      accountId: account.id,
      accountUsername: account.username,
      platform: effectivePlatform,
      triggerType: "dm",
      status: "success",
      errorMessage: null,
      details: {
        mid,
        senderId,
        leadId: leadRecord.id,
        phoneMasked: `${validation.normalized.slice(0, 4)}***${validation.normalized.slice(-2)}`,
      },
    }).catch(() => {});

    console.log(
      JSON.stringify({
        level: "info",
        service: "AutomationRunner",
        action: "lead_captured_from_dm",
        organizationId,
        platform: effectivePlatform,
        leadId: leadRecord.id,
        phoneMasked: `${validation.normalized.slice(0, 4)}***${validation.normalized.slice(-2)}`,
      })
    );

    return { leadCaptured: true, leadId: leadRecord.id };
  } catch (err) {
    console.error("[AutomationRunner] Error capturing lead from DM:", err.message);
    return { leadCaptured: false, error: err.message };
  }
}
