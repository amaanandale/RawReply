import { db } from "../db/client.js";
import { accountStore } from "../storage/account-store.js";
import { leadStore } from "../storage/lead-store.js";
import { decryptToken } from "../crypto/encryption.js";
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
 * Normalizes a Meta webhook timestamp (ISO string, Unix seconds, or Unix ms) into epoch milliseconds.
 */
export function parseMetaTimestampMs(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const str = String(value).trim();
  if (!str) return null;
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    if (!Number.isFinite(num)) return null;
    return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Resolves a friendly greeting name from a webhook commenter payload:
 * - First name from display name (`value.from.name`) if present
 * - Otherwise `@username` from `value.from.username`
 * - Fallback to `"there"`
 */
export function resolveCommenterDisplayName({ commenterName, commenterUsername }) {
  const rawName = typeof commenterName === "string" ? commenterName.trim() : "";
  const rawUser = typeof commenterUsername === "string" ? commenterUsername.trim().replace(/^@/, "") : "";

  if (
    rawName &&
    rawName.toLowerCase() !== "user" &&
    rawName.toLowerCase().replace(/^@/, "") !== rawUser.toLowerCase()
  ) {
    const firstName = rawName.split(/\s+/)[0];
    if (firstName) return firstName;
  }

  if (rawUser && rawUser.toLowerCase() !== "user") {
    return `@${rawUser}`;
  }

  return "there";
}

/**
 * Replaces `{name}` / `{{name}}` placeholders with the resolved commenter display name.
 */
export function personalizeMessageTemplate(template, displayName = "there") {
  if (!template || typeof template !== "string") return template;
  return template.replace(/\{\{\s*name\s*\}\}|\{\s*name\s*\}/gi, displayName);
}

/**
 * Decrypts and validates tokens directly from an already-fetched account row in memory
 * to avoid duplicate database round-trips.
 */
async function resolveDecryptedEffectiveToken(account, organizationId) {
  const rawEncPage = account.encryptedPageToken ?? account.encrypted_page_token ?? null;
  const rawEncAccess = account.encryptedAccessToken ?? account.encrypted_access_token ?? null;

  let pageToken = null;
  let accessToken = null;

  if (rawEncPage || rawEncAccess) {
    if (rawEncPage) {
      pageToken = sanitizeAndValidateAccessToken(
        decryptToken(rawEncPage),
        `account:${account.id}:pageToken`
      );
    }
    if (rawEncAccess) {
      accessToken = sanitizeAndValidateAccessToken(
        decryptToken(rawEncAccess),
        `account:${account.id}:accessToken`
      );
    }
  } else {
    const tokens = await accountStore.getDecryptedTokens(organizationId, account.id);
    pageToken = tokens?.pageToken || null;
    accessToken = tokens?.accessToken || null;
  }

  return sanitizeAndValidateAccessToken(
    pageToken || accessToken || "",
    `account:@${account.username || account.id}`
  );
}

/**
 * Processes an incoming Instagram or Facebook comment webhook event:
 * 1. Finds target account with a single targeted lookup (reusing encrypted tokens in memory).
 * 2. Matches active automations for the post/media and platform.
 * 3. Enforces strict idempotency (same comment never triggers same automation twice).
 * 4. Personalizes `{name}` placeholders and executes Public Reply & Private DM concurrently.
 * 5. Records step-by-step latency telemetry and captures qualified leads.
 */
export async function processIncomingComment({
  commentId,
  postId,
  text,
  commenterId,
  commenterName = null,
  commenterUsername,
  commentCreatedAt = null,
  webhookReceivedAt = null,
  accountId,
  platform,
}) {
  if (!commentId) return { processed: 0, reason: "missing_comment_id" };

  const processingStart = Date.now();
  const arrivalMs = webhookReceivedAt || processingStart;
  const commentCreatedMs = parseMetaTimestampMs(commentCreatedAt);
  const metaDeliveryLagMs =
    commentCreatedMs !== null && arrivalMs >= commentCreatedMs && arrivalMs - commentCreatedMs < 7 * 24 * 60 * 60 * 1000
      ? arrivalMs - commentCreatedMs
      : null;

  const dbLookupStart = Date.now();

  // 1. Targeted account lookup (returns encrypted tokens on the row so no duplicate DB lookup is needed)
  let account = null;
  try {
    account = await db.findAccountByAnyId(accountId, platform);
  } catch (lookupErr) {
    console.warn("[AutomationRunner] Direct DB account lookup note:", lookupErr.message);
  }

  if (!account) {
    const allAccounts = await accountStore.listAllAccounts();
    account = allAccounts.find(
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
  }

  if (!account || !account.organizationId) {
    const dbLookupMs = Date.now() - dbLookupStart;
    console.warn(`[AutomationRunner] Account not found or inactive for incoming webhook ID: ${accountId}`);
    await db.recordAutomationLog?.({
      organizationId: "default_org",
      platform: platform || "instagram",
      triggerType: "comment",
      status: "failed",
      stepFailed: "webhook_lookup",
      errorCode: "ACCOUNT_NOT_FOUND",
      errorMessage: `Target account not found or inactive for Meta webhook ID: ${accountId}`,
      durationMs: Date.now() - processingStart,
      details: {
        commentId,
        postId,
        commenterId,
        commenterUsername,
        accountId,
        timing: {
          meta_delivery_lag_ms: metaDeliveryLagMs,
          db_lookup_ms: dbLookupMs,
          public_reply_ms: null,
          private_dm_ms: null,
          total_processing_ms: Date.now() - processingStart,
        },
      },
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

  if (isSelfComment) {
    await db.recordComment?.({
      organizationId,
      instagramAccountId: account.id,
      mediaId: postId,
      commentId,
      fromId: commenterId,
      fromUsername: commenterUsername,
      text,
      triggerStatus: "self_comment_ignored",
    }).catch(() => {});
    return { processed: 0, reason: "self_comment_ignored" };
  }

  // 2. Fetch active automations for organization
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
    }).catch(() => {});
    return { processed: 0, reason: "no_matching_automations" };
  }

  // Decrypt & validate account token once in memory
  let cachedEffectiveToken = "";
  let tokenValidationError = null;
  try {
    cachedEffectiveToken = await resolveDecryptedEffectiveToken(account, organizationId);
  } catch (err) {
    tokenValidationError = err.message;
    console.error("[AutomationRunner] Failed to decrypt/validate tokens for account:", err.message);
  }

  const displayName = resolveCommenterDisplayName({ commenterName, commenterUsername });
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

    const dbLookupMs = Date.now() - dbLookupStart;

    if (tokenValidationError || !cachedEffectiveToken) {
      const tokenErrMsg =
        tokenValidationError || "Missing or invalid Meta access tokens. Please reconnect account.";
      const totalProcessingMs = Date.now() - processingStart;

      await Promise.allSettled([
        db.recordComment?.({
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
        }),
        db.recordAutomationExecution({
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
          durationMs: totalProcessingMs,
        }),
        db.recordAutomationLog?.({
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
          durationMs: totalProcessingMs,
          details: {
            commentId,
            postId,
            commenterUsername,
            timing: {
              meta_delivery_lag_ms: metaDeliveryLagMs,
              db_lookup_ms: dbLookupMs,
              public_reply_ms: null,
              private_dm_ms: null,
              total_processing_ms: totalProcessingMs,
            },
          },
        }),
      ]);
      continue;
    }

    const isFacebookEvent = effectivePlatform === "facebook" || effectivePlatform === "facebook_page";
    const targetDmRecipient = account.instagramBusinessId || account.pageId || account.id;
    const personalizedPublicReply = auto.public_reply_enabled && auto.public_reply_text
      ? personalizeMessageTemplate(auto.public_reply_text, displayName)
      : null;
    const rawDmTemplate = auto.dm_message_text || auto.dm_text;
    const personalizedDmText = auto.dm_enabled && rawDmTemplate
      ? personalizeMessageTemplate(rawDmTemplate, displayName)
      : null;

    let publicReplyStatus = "skipped";
    let publicReplyId = null;
    let publicReplyMs = null;
    let pubErrorCode = null;
    let pubErrorObj = null;

    let dmStatus = "skipped";
    let dmId = null;
    let privateDmMs = null;
    let dmErrorCode = null;
    let dmErrorObj = null;

    // 3. Execute Public Reply & Private DM concurrently via Promise.allSettled
    const runPublicReply = async () => {
      if (!personalizedPublicReply) return;
      const stepStart = Date.now();
      try {
        const replyRes = isFacebookEvent
          ? await replyToFacebookComment({
              commentId,
              message: personalizedPublicReply,
              pageAccessToken: cachedEffectiveToken,
            })
          : await replyToInstagramComment({
              commentId,
              message: personalizedPublicReply,
              accessToken: cachedEffectiveToken,
            });
        publicReplyStatus = "sent";
        publicReplyId = replyRes.id || null;
      } catch (pubErr) {
        publicReplyStatus = "failed";
        pubErrorCode = pubErr.code || pubErr.error_code || "COMMENT_REPLY_FAILED";
        pubErrorObj = pubErr;
        console.error(`[AutomationRunner] [${effectivePlatform}] Public reply error:`, pubErr.message);
      } finally {
        publicReplyMs = Date.now() - stepStart;
      }
    };

    const runPrivateDm = async () => {
      if (!personalizedDmText) return;
      const stepStart = Date.now();
      try {
        const dmRes = isFacebookEvent
          ? await sendFacebookPrivateReply({
              commentId,
              message: personalizedDmText,
              pageAccessToken: cachedEffectiveToken,
              pageId: account.pageId || account.facebookPageId || account.id,
            })
          : await sendInstagramPrivateReply({
              commentId,
              message: personalizedDmText,
              accessToken: cachedEffectiveToken,
              pageId: account.pageId,
              instagramAccountId: account.instagramBusinessId || account.id,
            });
        dmStatus = "sent";
        dmId = dmRes.messageId || null;
      } catch (dmErr) {
        dmStatus = "failed";
        dmErrorCode = dmErr.code || dmErr.error_code || "PRIVATE_DM_FAILED";
        dmErrorObj = dmErr;
        console.error(`[AutomationRunner] [${effectivePlatform}] Private DM error:`, dmErr.message);
      } finally {
        privateDmMs = Date.now() - stepStart;
      }
    };

    await Promise.allSettled([runPublicReply(), runPrivateDm()]);

    const totalProcessingMs = Date.now() - processingStart;
    const timing = {
      meta_delivery_lag_ms: metaDeliveryLagMs,
      db_lookup_ms: dbLookupMs,
      public_reply_ms: publicReplyMs,
      private_dm_ms: privateDmMs,
      total_processing_ms: totalProcessingMs,
    };

    let executionError = null;
    if (pubErrorObj) {
      executionError = `Public reply failed: ${pubErrorObj.message}`;
    }
    if (dmErrorObj) {
      const dmMsg = `Private DM failed: ${dmErrorObj.message}`;
      executionError = executionError ? `${executionError} | ${dmMsg}` : dmMsg;
    }

    // 4. Record Execution Record (Idempotent Guard) & Durable Automation Log with Timing Telemetry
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

    const persistenceTasks = [
      db.recordComment?.({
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
      }),
      db.recordAutomationExecution({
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
        durationMs: totalProcessingMs,
      }),
      db.recordAutomationLog?.({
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
        durationMs: totalProcessingMs,
        details: {
          commentId,
          postId,
          commenterUsername,
          commenterDisplayName: displayName,
          matchedKeyword: keywordEvaluation.matchedKeyword,
          publicReplyStatus,
          dmStatus,
          pubErrorCode,
          dmErrorCode,
          timing,
        },
      }),
      db.incrementAutomationExecution(auto.id),
    ];

    if (pubErrorObj) {
      persistenceTasks.push(
        logSystemError({
          category: ERROR_CATEGORIES.COMMENT_PROCESSING,
          severity: ERROR_SEVERITIES.ERROR,
          organizationId,
          endpoint: `/${commentId}/replies`,
          error: pubErrorObj,
          safeMessage: `[${effectivePlatform}] Comment public reply failed: ${pubErrorObj.message}`,
        })
      );
    }

    if (dmErrorObj) {
      persistenceTasks.push(
        logSystemError({
          category: ERROR_CATEGORIES.COMMENT_PROCESSING,
          severity: ERROR_SEVERITIES.ERROR,
          organizationId,
          endpoint: `/${targetDmRecipient}/messages`,
          error: dmErrorObj,
          safeMessage: `[${effectivePlatform}] Comment private DM failed: ${dmErrorObj.message}`,
        })
      );
    }

    const candidatePhone = extractPhoneNumberFromText(text);
    if (candidatePhone) {
      const validation = validateAndNormalizePhone(candidatePhone);
      if (validation.isValid) {
        persistenceTasks.push(
          leadStore.createOrUpdateLead({
            organizationId,
            platform: effectivePlatform,
            accountId: account.id,
            instagramAccountId: account.id,
            instagramUsername: commenterUsername || commenterId,
            name: commenterName || commenterUsername || (isFacebookEvent ? "Facebook Commenter" : "Instagram Commenter"),
            phoneNumber: validation.normalized,
            sourceAutomationId: auto.id,
            sourceAutomationName: auto.name,
            sourcePostId: postId,
            sourcePostCaption: auto.post_caption,
          })
        );
      }
    }

    await Promise.allSettled(persistenceTasks);
    executedCount++;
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
