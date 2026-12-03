import { neon } from "@neondatabase/serverless";
import { db } from "../db/client.js";
import { accountStore } from "../storage/account-store.js";
import { leadStore } from "../storage/lead-store.js";
import { decryptToken } from "../crypto/encryption.js";
import { validateAndNormalizePhone } from "../validations/phone.js";
import { logSystemError, ERROR_CATEGORIES, ERROR_SEVERITIES } from "../monitoring/error-logger.js";
import {
  getCachedWebhookContext,
  setCachedWebhookContext,
  isHotDedupSeen,
  markHotDedup,
  checkAndMarkHotDedup,
  isAccountBurstThrottled,
  recordAccountPrivateReply,
  setPendingSafeInboxFollowup,
  getPendingSafeInboxFollowup,
  clearPendingSafeInboxFollowup,
} from "./runtime-cache.js";
import {
  replyToInstagramComment,
  sendInstagramPrivateReply,
  sendInstagramDirectMessage,
  replyToFacebookComment,
  sendFacebookPrivateReply,
  sendFacebookDirectMessage,
  sanitizeAndValidateAccessToken,
  isMetaRateLimitError,
  truncateToUtf8Bytes,
} from "./client.js";

let cachedNeonSql = null;
function getNeonSql() {
  if (!cachedNeonSql && process.env.DATABASE_URL) {
    cachedNeonSql = neon(process.env.DATABASE_URL);
  }
  return cachedNeonSql;
}

const URL_DETECTION_REGEX = /(https?:\/\/[^\s]+|www\.[^\s]+)/i;
const AFFIRMATIVE_REPLY_REGEX = /^(yes|yeah|yep|yup|send|link|details|info|send it|please|ok|sure)[\s!?.🙏👇✨📩]*$/i;

const ANTI_SPAM_OPENERS = [
  {
    quickReply: "Hey {name}! 👋 Tap below and I'll send the link right over:",
    textFallback: "Hey {name}! 👋 Reply 'YES' and I'll send the link right over!",
  },
  {
    quickReply: "Hi {name}! 😊 Appreciate your comment — tap the button below to get the link!",
    textFallback: "Hi {name}! 😊 Appreciate your comment — reply 'YES' and I'll send the link!",
  },
  {
    quickReply: "Hey there {name}! 🙌 Got the details ready for you — just tap below:",
    textFallback: "Hey there {name}! 🙌 Got the details ready — reply 'YES' to receive the link!",
  },
  {
    quickReply: "Hi {name}! ✨ Thanks for reaching out — tap below and I'll drop the link here:",
    textFallback: "Hi {name}! ✨ Thanks for reaching out — reply 'YES' and I'll drop the link!",
  },
];

export function containsExternalUrl(text) {
  if (!text || typeof text !== "string") return false;
  return URL_DETECTION_REGEX.test(text);
}

export function extractFirstUrl(text) {
  if (!text || typeof text !== "string") return null;
  const match = text.match(URL_DETECTION_REGEX);
  if (!match) return null;
  const raw = match[0].replace(/[),.!?]+$/, "");
  return raw.startsWith("http://") || raw.startsWith("https://") ? raw : `https://${raw}`;
}

export function buildAntiSpamOpener({ automationId, displayName, username = null }) {
  const idx = Math.floor(Math.random() * ANTI_SPAM_OPENERS.length);
  const pair = ANTI_SPAM_OPENERS[idx];
  return {
    message: personalizeMessageTemplate(pair.quickReply, displayName, username),
    fallbackTextMessage: personalizeMessageTemplate(pair.textFallback, displayName, username),
    quickReplies: [
      {
        content_type: "text",
        title: "Send details 👇",
        payload: `RAWREPLY_SEND_LINK:${automationId}`,
      },
    ],
  };
}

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
 * Replaces `{name}` / `{{name}}` and `{username}` / `{{username}}` placeholders.
 */
export function personalizeMessageTemplate(template, displayName = "there", username = null) {
  if (!template || typeof template !== "string") return template;
  const cleanHandle = username ? `@${String(username).replace(/^@/, "")}` : displayName;
  return template
    .replace(/\{\{\s*name\s*\}\}|\{\s*name\s*\}/gi, displayName)
    .replace(/\{\{\s*username\s*\}\}|\{\s*username\s*\}/gi, cleanHandle);
}

const PUBLIC_REPLY_GREETINGS = ["Hello", "Hi", "Hey", "Hi there"];
const PUBLIC_REPLY_PREFIXES = ["", "Hey! ", "Hi — ", "Thanks! "];

/**
 * Rotates subtle natural greeting variations on public replies to avoid Meta repeat-comment spam blocks.
 */
export function rotatePublicReplyVariation(personalizedText) {
  if (!personalizedText || typeof personalizedText !== "string") return personalizedText;
  const trimmed = personalizedText.trim();
  if (/^(hello|hi|hey)\b/i.test(trimmed)) {
    const word = PUBLIC_REPLY_GREETINGS[Math.floor(Math.random() * PUBLIC_REPLY_GREETINGS.length)];
    return trimmed.replace(/^(hello|hi|hey)\b/i, word);
  }
  const prefix = PUBLIC_REPLY_PREFIXES[Math.floor(Math.random() * PUBLIC_REPLY_PREFIXES.length)];
  return `${prefix}${trimmed}`;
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

  const isFbAccount = account.platform === "facebook" || account.platform === "facebook_page";
  if (isFbAccount) {
    if (!pageToken) {
      console.warn(
        `[AutomationRunner] Missing encrypted_page_token for Facebook Page @${account.username || account.id}; falling back to stored token.`
      );
    }
    return sanitizeAndValidateAccessToken(
      pageToken || accessToken || "",
      `facebook_page:@${account.username || account.id}`
    );
  }

  return sanitizeAndValidateAccessToken(
    pageToken || accessToken || "",
    `account:@${account.username || account.id}`
  );
}

/**
 * Resolves { account, effectiveToken, automations } using a 0ms in-memory Map cache (5m TTL)
 * backed by a single Neon HTTP JOIN query for zero connection-pool cold-start latency.
 */
async function resolveWebhookRuntimeContext(
  accountId,
  platform = "instagram",
  { forceRefresh = false } = {}
) {
  if (!accountId) return { account: null, effectiveToken: null, automations: [], cacheHit: false };

  if (!forceRefresh) {
    const cached = getCachedWebhookContext(accountId, platform);
    if (cached) {
      return {
        account: cached.account,
        effectiveToken: cached.effectiveToken,
        automations: cached.automations || [],
        tokenValidationError: null,
        cacheHit: true,
      };
    }
  }

  let account = null;
  let automations = null;
  const sql = getNeonSql();
  const preferFb = platform === "facebook" || platform === "facebook_page";
  const accountIdStr = String(accountId);

  if (sql) {
    try {
      const rows = await sql`
        WITH matched_acc AS (
          SELECT *
          FROM instagram_accounts
          WHERE status = 'connected'
            AND (
              id = ${accountIdStr}
              OR instagram_business_id = ${accountIdStr}
              OR instagram_user_id = ${accountIdStr}
              OR page_id = ${accountIdStr}
              OR facebook_page_id = ${accountIdStr}
            )
          ORDER BY
            CASE
              WHEN ${preferFb}::boolean AND platform IN ('facebook', 'facebook_page') THEN 0
              WHEN NOT ${preferFb}::boolean AND platform = 'instagram' THEN 0
              ELSE 1
            END,
            connected_at DESC
          LIMIT 1
        )
        SELECT
          acc.id AS acc_id,
          acc.organization_id AS acc_organization_id,
          acc.instagram_business_id AS acc_instagram_business_id,
          acc.instagram_user_id AS acc_instagram_user_id,
          acc.instagram_business_account_id AS acc_instagram_business_account_id,
          acc.facebook_page_id AS acc_facebook_page_id,
          acc.username AS acc_username,
          acc.name AS acc_name,
          acc.profile_picture_url AS acc_profile_picture_url,
          acc.account_type AS acc_account_type,
          acc.page_id AS acc_page_id,
          acc.page_name AS acc_page_name,
          acc.encrypted_access_token AS acc_encrypted_access_token,
          acc.encrypted_page_token AS acc_encrypted_page_token,
          acc.status AS acc_status,
          acc.platform AS acc_platform,
          acc.login_provider AS acc_login_provider,
          auto.id AS auto_id,
          auto.organization_id AS auto_organization_id,
          auto.instagram_account_id AS auto_instagram_account_id,
          auto.account_id AS auto_account_id,
          auto.platform AS auto_platform,
          auto.name AS auto_name,
          auto.trigger_type AS auto_trigger_type,
          auto.post_id AS auto_post_id,
          auto.post_caption AS auto_post_caption,
          auto.post_thumbnail_url AS auto_post_thumbnail_url,
          auto.post_permalink AS auto_post_permalink,
          auto.trigger_keyword AS auto_trigger_keyword,
          auto.trigger_keywords AS auto_trigger_keywords,
          auto.keyword_match_type AS auto_keyword_match_type,
          auto.public_reply_enabled AS auto_public_reply_enabled,
          auto.public_reply_text AS auto_public_reply_text,
          auto.dm_enabled AS auto_dm_enabled,
          auto.dm_message_text AS auto_dm_message_text,
          auto.anti_spam_protection AS auto_anti_spam_protection,
          auto.safe_inbox_mode AS auto_safe_inbox_mode,
          auto.status AS auto_status
        FROM matched_acc acc
        LEFT JOIN automations auto
          ON auto.organization_id = acc.organization_id
          AND auto.status = 'active'
      `;

      if (rows && rows.length > 0) {
        const first = rows[0];
        account = {
          id: first.acc_id,
          organizationId: first.acc_organization_id,
          instagramBusinessId: first.acc_instagram_business_id,
          instagramUserId: first.acc_instagram_user_id || null,
          instagramBusinessAccountId: first.acc_instagram_business_account_id || null,
          facebookPageId: first.acc_facebook_page_id || null,
          username: first.acc_username,
          name: first.acc_name,
          profilePictureUrl: first.acc_profile_picture_url,
          accountType: first.acc_account_type,
          pageId: first.acc_page_id,
          pageName: first.acc_page_name,
          encryptedAccessToken: first.acc_encrypted_access_token,
          encryptedPageToken: first.acc_encrypted_page_token,
          status: first.acc_status,
          platform: first.acc_platform || "instagram",
          loginProvider:
            first.acc_login_provider ||
            (first.acc_platform === "facebook" || first.acc_platform === "facebook_page"
              ? "facebook"
              : "instagram"),
        };

        automations = rows
          .filter((r) => Boolean(r.auto_id))
          .map((r) => ({
            id: r.auto_id,
            organization_id: r.auto_organization_id,
            instagram_account_id: r.auto_instagram_account_id,
            account_id: r.auto_account_id,
            platform: r.auto_platform,
            name: r.auto_name,
            trigger_type: r.auto_trigger_type,
            post_id: r.auto_post_id,
            post_caption: r.auto_post_caption,
            post_thumbnail_url: r.auto_post_thumbnail_url,
            post_permalink: r.auto_post_permalink,
            trigger_keyword: r.auto_trigger_keyword,
            trigger_keywords: r.auto_trigger_keywords,
            keyword_match_type: r.auto_keyword_match_type,
            public_reply_enabled: r.auto_public_reply_enabled,
            public_reply_text: r.auto_public_reply_text,
            dm_enabled: r.auto_dm_enabled,
            dm_message_text: r.auto_dm_message_text,
            anti_spam_protection: r.auto_anti_spam_protection,
            safe_inbox_mode: r.auto_safe_inbox_mode,
            status: r.auto_status,
          }));
      }
    } catch (neonErr) {
      console.warn("[AutomationRunner] Neon HTTP JOIN lookup note:", neonErr.message);
    }
  }

  // Fallback path (local file store or if HTTP JOIN failed)
  if (!account) {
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
          (String(a.id) === accountIdStr ||
            String(a.instagramBusinessId) === accountIdStr ||
            String(a.instagramUserId) === accountIdStr ||
            String(a.instagramBusinessAccountId) === accountIdStr ||
            String(a.pageId) === accountIdStr ||
            String(a.facebookPageId) === accountIdStr ||
            (preferFb && String(a.facebookPageId || a.pageId) === accountIdStr))
      );
    }

    if (account?.organizationId) {
      automations = await db.listAutomations(account.organizationId);
    }
  }

  if (!account || !account.organizationId) {
    return { account: null, effectiveToken: null, automations: [], cacheHit: false };
  }

  let effectiveToken = "";
  let tokenValidationError = null;
  try {
    effectiveToken = await resolveDecryptedEffectiveToken(account, account.organizationId);
  } catch (err) {
    tokenValidationError = err.message;
    console.error("[AutomationRunner] Failed to decrypt/validate tokens for account:", err.message);
  }

  const activeAutomations = (automations || []).filter((a) => a.status === "active");

  if (!tokenValidationError && effectiveToken) {
    setCachedWebhookContext(accountIdStr, platform, {
      account,
      effectiveToken,
      automations: activeAutomations,
    });
  }

  return {
    account,
    effectiveToken,
    automations: activeAutomations,
    tokenValidationError,
    cacheHit: false,
  };
}

/**
 * Runs deferred persistence tasks via Next.js `after()` if provided,
 * otherwise awaits them directly (e.g. simulator/CLI runs).
 */
async function dispatchPersistenceTasks(tasks, scheduleAfter = null) {
  const validTasks = (tasks || []).filter(Boolean);
  if (validTasks.length === 0) return;

  const runner = async () => {
    try {
      await Promise.allSettled(validTasks);
    } catch (err) {
      console.warn("[AutomationRunner] Post-response persistence warning:", err.message);
    }
  };

  if (typeof scheduleAfter === "function") {
    try {
      scheduleAfter(runner);
      return;
    } catch (schedErr) {
      console.warn("[AutomationRunner] scheduleAfter fallback warning:", schedErr.message);
    }
  }

  await runner();
}

function filterEligibleAutomations(automations = [], { account, effectivePlatform, postId }) {
  const knownAccountIds = new Set(
    [
      account?.id,
      account?.instagramBusinessId,
      account?.pageId,
      account?.facebookPageId,
    ]
      .filter(Boolean)
      .map(String)
  );

  return (automations || []).filter((auto) => {
    if (auto.status !== "active") return false;

    if (auto.platform && auto.platform !== "all") {
      const isFbAuto = auto.platform === "facebook" || auto.platform === "facebook_page";
      const isFbEvent = effectivePlatform === "facebook" || effectivePlatform === "facebook_page";
      if (isFbAuto !== isFbEvent) {
        return false;
      }
    }

    if (auto.account_id && !knownAccountIds.has(String(auto.account_id))) {
      return false;
    }
    if (auto.instagram_account_id && !knownAccountIds.has(String(auto.instagram_account_id))) {
      return false;
    }

    if (auto.post_id && postId) {
      const cleanAutoPostId = String(auto.post_id).trim().replace(/^med_/, "");
      const cleanPostId = String(postId).trim().replace(/^med_/, "");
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
}

/**
 * Processes an incoming Instagram or Facebook comment webhook event:
 * 1. Resolves account + active automations + decrypted token via 5m cache or fresh Neon/fallback DB lookup.
 *    If a cached automation list has 0 matches (e.g. automation created on another serverless instance),
 *    automatically refreshes from the database before skipping.
 * 2. Applies rolling 700/hr per-account bulkhead spillover to `webhook_queue` on viral bursts.
 * 3. Executes `Promise.allSettled([runPrivateDm(), runPublicReply()])` directly inside the request handler.
 * 4. Persists execution traces, comments, and `automation_logs` reliably before returning 200 OK.
 */
export async function processIncomingComment({
  commentId,
  parentId = null,
  adId = null,
  isLiveComment = false,
  postId,
  text,
  commenterId,
  commenterName = null,
  commenterUsername,
  commentCreatedAt = null,
  webhookReceivedAt = null,
  accountId,
  platform,
  scheduleAfter = null,
  bypassBurstQueue = false,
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
  let runtimeCtx = await resolveWebhookRuntimeContext(accountId, platform);
  let dbLookupMs = Date.now() - dbLookupStart;
  let { account, automations, effectiveToken, tokenValidationError, cacheHit } = runtimeCtx;

  const deferredTasks = [];

  if (!account || !account.organizationId) {
    console.warn(`[AutomationRunner] Account not found or inactive for incoming webhook ID: ${accountId}`);
    deferredTasks.push(
      db.recordAutomationLog?.({
        organizationId: "default_org",
        platform: platform || "instagram",
        triggerType: "comment",
        status: "failed",
        stepFailed: "webhook_lookup",
        errorCode: "ACCOUNT_NOT_FOUND",
        errorMessage: `Target account not found or inactive for Meta webhook ID: ${accountId}`,
        durationMs: Date.now() - processingStart,
        dbLookupMs,
        metaDeliveryLagMs,
        totalProcessingMs: Date.now() - processingStart,
        details: {
          commentId,
          postId,
          commenterId,
          commenterUsername,
          accountId,
          timing: {
            meta_delivery_lag_ms: metaDeliveryLagMs,
            db_lookup_ms: dbLookupMs,
            cache_hit: cacheHit,
            public_reply_ms: null,
            private_dm_ms: null,
            total_processing_ms: Date.now() - processingStart,
          },
        },
      })
    );
    await dispatchPersistenceTasks(deferredTasks, scheduleAfter);
    return { processed: 0, reason: "account_not_found" };
  }

  const effectivePlatform = platform || account.platform || "instagram";
  const organizationId = account.organizationId;

  // Prevent infinite self-reply loops
  const isSelfComment =
    (commenterId &&
      (String(commenterId) === String(account.id) ||
        String(commenterId) === String(account.instagramBusinessId) ||
        String(commenterId) === String(account.pageId))) ||
    (commenterUsername &&
      account.username &&
      commenterUsername.toLowerCase().replace(/^@/, "") === account.username.toLowerCase().replace(/^@/, ""));

  if (isSelfComment) {
    const totalMs = Date.now() - processingStart;
    deferredTasks.push(
      db.recordComment?.({
        organizationId,
        instagramAccountId: account.id,
        mediaId: postId,
        commentId,
        fromId: commenterId,
        fromUsername: commenterUsername,
        text,
        triggerStatus: "self_comment_ignored",
      }),
      db.recordAutomationLog?.({
        organizationId,
        accountId: account.id,
        accountUsername: account.username,
        platform: effectivePlatform,
        triggerType: "comment",
        status: "skipped",
        stepFailed: "self_comment",
        errorCode: "SELF_COMMENT_IGNORED",
        errorMessage: "Ignored self-comment made by the connected account",
        durationMs: totalMs,
        metaDeliveryLagMs,
        dbLookupMs,
        totalProcessingMs: totalMs,
        details: {
          commentId,
          postId,
          commenterUsername,
          timing: {
            meta_delivery_lag_ms: metaDeliveryLagMs,
            db_lookup_ms: dbLookupMs,
            cache_hit: cacheHit,
            public_reply_ms: null,
            private_dm_ms: null,
            total_processing_ms: totalMs,
          },
        },
      })
    );
    await dispatchPersistenceTasks(deferredTasks, scheduleAfter);
    return { processed: 0, reason: "self_comment_ignored" };
  }

  // Filter active automations for this account, platform and post
  let eligibleAutomations = filterEligibleAutomations(automations, {
    account,
    effectivePlatform,
    postId,
  });

  // Cross-Lambda Stale Cache Guard: if a cached context found 0 eligible automations
  // (e.g. user just created/edited an automation on another Vercel instance), refresh live DB once.
  if (cacheHit && eligibleAutomations.length === 0) {
    const refreshStart = Date.now();
    runtimeCtx = await resolveWebhookRuntimeContext(accountId, platform, { forceRefresh: true });
    dbLookupMs += Date.now() - refreshStart;
    if (runtimeCtx.account) {
      account = runtimeCtx.account;
      automations = runtimeCtx.automations;
      effectiveToken = runtimeCtx.effectiveToken;
      tokenValidationError = runtimeCtx.tokenValidationError;
      cacheHit = false;
      eligibleAutomations = filterEligibleAutomations(automations, {
        account,
        effectivePlatform,
        postId,
      });
    }
  }

  if (eligibleAutomations.length === 0) {
    const totalMs = Date.now() - processingStart;
    deferredTasks.push(
      db.recordComment?.({
        organizationId,
        instagramAccountId: account.id,
        mediaId: postId,
        commentId,
        fromId: commenterId,
        fromUsername: commenterUsername,
        text,
        triggerStatus: "no_matching_automations",
      }),
      db.recordAutomationLog?.({
        organizationId,
        accountId: account.id,
        accountUsername: account.username,
        platform: effectivePlatform,
        triggerType: "comment",
        status: "skipped",
        stepFailed: "automation_match",
        errorCode: "NO_MATCHING_AUTOMATION",
        errorMessage: `No active automation matched post_id ${postId || "(missing)"} for @${account.username || account.id}`,
        durationMs: totalMs,
        metaDeliveryLagMs,
        dbLookupMs,
        totalProcessingMs: totalMs,
        details: {
          commentId,
          postId,
          commenterUsername,
          availablePostIds: (automations || []).map((a) => a.post_id).filter(Boolean),
          timing: {
            meta_delivery_lag_ms: metaDeliveryLagMs,
            db_lookup_ms: dbLookupMs,
            cache_hit: cacheHit,
            public_reply_ms: null,
            private_dm_ms: null,
            total_processing_ms: totalMs,
          },
        },
      })
    );
    await dispatchPersistenceTasks(deferredTasks, scheduleAfter);
    return { processed: 0, reason: "no_matching_automations" };
  }

  const displayName = resolveCommenterDisplayName({ commenterName, commenterUsername });
  let executedCount = 0;

  if (
    cacheHit &&
    !eligibleAutomations.some((a) =>
      matchCommentKeywords({
        commentText: text,
        triggerType: a.trigger_type,
        triggerKeywords: a.trigger_keywords || a.trigger_keyword,
        keywordMatchType: a.keyword_match_type || "contains",
      }).matched
    )
  ) {
    const refreshStart = Date.now();
    runtimeCtx = await resolveWebhookRuntimeContext(accountId, platform, { forceRefresh: true });
    dbLookupMs += Date.now() - refreshStart;
    if (runtimeCtx.account) {
      account = runtimeCtx.account;
      automations = runtimeCtx.automations;
      effectiveToken = runtimeCtx.effectiveToken;
      tokenValidationError = runtimeCtx.tokenValidationError;
      cacheHit = false;
      eligibleAutomations = filterEligibleAutomations(automations, {
        account,
        effectivePlatform,
        postId,
      });
    }
  }

  for (const auto of eligibleAutomations) {
    // 1. Hot 0ms deduplication read check (never marks before Meta calls actually dispatch)
    const execDedupKey = `exec:${auto.id}:${commentId}`;
    if (isHotDedupSeen(execDedupKey)) {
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

    if (tokenValidationError || !effectiveToken) {
      const tokenErrMsg =
        tokenValidationError || "Missing or invalid Meta access tokens. Please reconnect account.";
      const totalProcessingMs = Date.now() - processingStart;

      deferredTasks.push(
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
              cache_hit: cacheHit,
              public_reply_ms: null,
              private_dm_ms: null,
              total_processing_ms: totalProcessingMs,
            },
          },
        })
      );
      continue;
    }

    const isFacebookEvent = effectivePlatform === "facebook" || effectivePlatform === "facebook_page";
    const targetDmRecipient = isFacebookEvent
      ? account.pageId || account.facebookPageId || account.id
      : account.instagramBusinessId || account.pageId || account.id;
    const personalizedPublicReply =
      auto.public_reply_enabled && auto.public_reply_text
        ? rotatePublicReplyVariation(
            personalizeMessageTemplate(auto.public_reply_text, displayName, commenterUsername)
          )
        : null;
    const rawDmTemplate = auto.dm_message_text || auto.dm_text;
    const personalizedDmRaw =
      auto.dm_enabled && rawDmTemplate
        ? personalizeMessageTemplate(rawDmTemplate, displayName, commenterUsername)
        : null;
    const personalizedDmText =
      typeof personalizedDmRaw === "string" && personalizedDmRaw.trim()
        ? truncateToUtf8Bytes(personalizedDmRaw, 980)
        : null;

    // Viral Burst Bulkhead: if account >= 700 private replies in last 60m, spill immediately to webhook_queue
    // (Never spill live_comments into webhook_queue since Live replies expire when the broadcast ends)
    if (!bypassBurstQueue && !isLiveComment && personalizedDmText && isAccountBurstThrottled(account.id, 700)) {
      const queuePayload = {
        commentId,
        parentId,
        postId,
        text,
        commenterId,
        commenterName,
        commenterUsername,
        commentCreatedAt,
        accountId,
        platform: effectivePlatform,
      };
      deferredTasks.push(
        db.enqueueWebhookQueueItem?.({
          organizationId,
          instagramAccountId: account.id,
          commentId,
          payload: queuePayload,
          commentCreatedAt,
          lastError: "Hourly burst threshold (>=700/hr) reached; spilled cleanly to webhook_queue",
        }),
        db.recordAutomationLog?.({
          organizationId,
          automationId: auto.id,
          automationName: auto.name,
          accountId: account.id,
          accountUsername: account.username,
          platform: effectivePlatform,
          triggerType: "comment",
          status: "queued",
          stepFailed: null,
          errorCode: "BURST_SPILLOVER",
          errorMessage: "Deferred to viral-spike queue (>=700/hr)",
          metaDeliveryLagMs,
          dbLookupMs,
          totalProcessingMs: Date.now() - processingStart,
          details: {
            commentId,
            postId,
            commenterUsername,
            queued: true,
          },
        })
      );
      await dispatchPersistenceTasks(deferredTasks, scheduleAfter);
      return { processed: 0, queued: true, reason: "hourly_burst_threshold" };
    }

    // Force standard plain-text Private Reply payload (`{ recipient: { comment_id }, message: { text } }`)
    // directly for comment DMs so quick_replies/2-step gating never drops initial DM delivery.
    const useAntiSpamOpener = false;

    const dmDispatchPayload = {
      message: personalizedDmText,
      fallbackTextMessage: null,
      quickReplies: null,
    };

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
    let dmRateLimited = false;
    let dmThreadFallbackUsed = false;

    // 3. Execute Private DM immediately on the hot path (~1.5–2.7s),
    //    then defer Public Comment Reply (which can take ~9s on Meta) + DB logging into after().
    const runPublicReply = async () => {
      if (!personalizedPublicReply) return;
      const stepStart = Date.now();
      try {
        const replyRes = isFacebookEvent
          ? await replyToFacebookComment({
              commentId,
              message: personalizedPublicReply,
              pageAccessToken: effectiveToken,
            })
          : await replyToInstagramComment({
              commentId,
              parentId,
              message: personalizedPublicReply,
              accessToken: effectiveToken,
            });
        publicReplyStatus = "sent";
        publicReplyId = replyRes.id || null;
      } catch (pubErr) {
        publicReplyStatus = "failed";
        pubErrorCode = pubErr.normalizedCode || pubErr.code || pubErr.error_code || "COMMENT_REPLY_FAILED";
        pubErrorObj = pubErr;
        console.error(`[AutomationRunner] [${effectivePlatform}] Public reply error:`, pubErr.message);
      } finally {
        publicReplyMs = Date.now() - stepStart;
      }
    };

    const runPrivateDm = async () => {
      if (!dmDispatchPayload.message) return;
      const stepStart = Date.now();
      try {
        const dmRes = isFacebookEvent
          ? await sendFacebookPrivateReply({
              commentId,
              message: dmDispatchPayload.message,
              pageAccessToken: effectiveToken,
              pageId: account.pageId || account.facebookPageId || account.id,
            })
          : await sendInstagramPrivateReply({
              commentId,
              message: dmDispatchPayload.message,
              fallbackTextMessage: dmDispatchPayload.fallbackTextMessage,
              accessToken: effectiveToken,
              pageId: account.pageId,
              instagramAccountId: account.instagramBusinessId || account.id,
              quickReplies: dmDispatchPayload.quickReplies,
            });
        dmStatus = "sent";
        dmId = dmRes.messageId || null;
        recordAccountPrivateReply(account.id);

        if (useAntiSpamOpener) {
          const pendingCtx = {
            automationId: auto.id,
            displayName,
            username: commenterUsername,
          };
          if (commenterId) {
            setPendingSafeInboxFollowup(account.id, commenterId, pendingCtx);
          }
          if (dmRes.recipientId && String(dmRes.recipientId) !== String(commenterId)) {
            setPendingSafeInboxFollowup(account.id, dmRes.recipientId, pendingCtx);
          }
        }
      } catch (dmErr) {
        const isInvalidPrivateReply =
          Number(dmErr?.code) === 100 &&
          String(dmErr?.message || "").toLowerCase().includes("invalid for a private reply");

        // If Meta rejects recipient: { comment_id } (#100 invalid for private reply) and the commenter
        // already has an open 24h DM conversation with this account, fall back to direct thread messaging.
        if (isInvalidPrivateReply && commenterId && !isMetaRateLimitError(dmErr)) {
          try {
            const directRes = isFacebookEvent
              ? await sendFacebookDirectMessage({
                  recipientId: commenterId,
                  message: dmDispatchPayload.message,
                  pageAccessToken: effectiveToken,
                  pageId: account.pageId || account.facebookPageId || account.id,
                  buttonUrl: useAntiSpamOpener ? null : extractFirstUrl(personalizedDmText),
                })
              : await sendInstagramDirectMessage({
                  recipientId: commenterId,
                  message: dmDispatchPayload.message,
                  accessToken: effectiveToken,
                  pageId: account.pageId,
                  instagramAccountId: account.instagramBusinessId || account.id,
                  buttonUrl: useAntiSpamOpener ? null : extractFirstUrl(personalizedDmText),
                });
            dmStatus = "sent";
            dmId = directRes.messageId || null;
            dmThreadFallbackUsed = true;
            recordAccountPrivateReply(account.id);
            if (useAntiSpamOpener) {
              setPendingSafeInboxFollowup(account.id, commenterId, {
                automationId: auto.id,
                displayName,
                username: commenterUsername,
              });
            }
            return;
          } catch {
            // Commenter does not have an active 24h DM thread; preserve original #100 private-reply error.
          }
        }

        dmStatus = "failed";
        dmErrorCode = dmErr.normalizedCode || dmErr.code || dmErr.error_code || "PRIVATE_DM_FAILED";
        dmErrorObj = dmErr;
        if (isInvalidPrivateReply && parentId) {
          dmErrorObj.remediationHint =
            "This comment is a nested reply to another comment (parent_id present). Meta restricts Private DMs to top-level post comments unless an active 24h DM thread already exists.";
        } else if (isLiveComment && (Number(dmErr?.code) === 100 || Number(dmErr?.code) === 1772111)) {
          dmErrorObj.remediationHint =
            "Instagram Live broadcast ended or comment is no longer eligible; Live private replies expire immediately when the stream ends.";
        }
        dmRateLimited = isMetaRateLimitError(dmErr);
        console.error(`[AutomationRunner] [${effectivePlatform}] Private DM error:`, dmErr.message);

        if (!bypassBurstQueue && !isLiveComment && dmRateLimited) {
          deferredTasks.push(
            db.enqueueWebhookQueueItem?.({
              organizationId,
              instagramAccountId: account.id,
              commentId,
            payload: {
              commentId,
              parentId,
              postId,
              text,
              commenterId,
              commenterName,
              commenterUsername,
              commentCreatedAt,
              accountId,
              platform: effectivePlatform,
            },
              commentCreatedAt,
              lastError: dmErr.message,
            })
          );
        }
      } finally {
        privateDmMs = Date.now() - stepStart;
      }
    };

    await Promise.allSettled([runPrivateDm(), runPublicReply()]);
    markHotDedup(`exec:${auto.id}:${commentId}`);

    const totalProcessingMs = Date.now() - processingStart;
    const timing = {
      meta_delivery_lag_ms: metaDeliveryLagMs,
      db_lookup_ms: dbLookupMs,
      cache_hit: cacheHit,
      private_dm_ms: privateDmMs,
      public_reply_ms: publicReplyMs,
      total_processing_ms: totalProcessingMs,
    };

    let executionError = null;
    if (pubErrorObj) {
      const pubMetaDetail = [
        pubErrorObj.status ? `HTTP ${pubErrorObj.status}` : null,
        pubErrorCode ? `code ${pubErrorCode}` : null,
        pubErrorObj.subcode ? `subcode ${pubErrorObj.subcode}` : null,
      ]
        .filter(Boolean)
        .join(", ");
      executionError = `Public reply failed${pubMetaDetail ? ` (${pubMetaDetail})` : ""}: ${pubErrorObj.message}`;
    }
    if (dmErrorObj) {
      const dmMetaDetail = [
        dmErrorObj.status ? `HTTP ${dmErrorObj.status}` : null,
        dmErrorCode ? `code ${dmErrorCode}` : null,
        dmErrorObj.subcode ? `subcode ${dmErrorObj.subcode}` : null,
      ]
        .filter(Boolean)
        .join(", ");
      const dmMsg = `Private DM failed${dmMetaDetail ? ` (${dmMetaDetail})` : ""}: ${dmErrorObj.message}`;
      executionError = executionError ? `${executionError} | ${dmMsg}` : dmMsg;
    }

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

    deferredTasks.push(
      (async () => {
        const alreadyInDb = await db.findAutomationExecution(auto.id, commentId).catch(() => null);
        if (alreadyInDb) return;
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
          durationMs: totalProcessingMs,
        });
      })(),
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
        metaDeliveryLagMs,
        dbLookupMs,
        publicReplyMs,
        privateDmMs,
        totalProcessingMs,
        details: {
          commentId,
          parentId,
          isNestedReply: Boolean(parentId),
          ad_id: adId || null,
          is_live_comment: Boolean(isLiveComment),
          postId,
          commenterUsername,
          commenterDisplayName: displayName,
          matchedKeyword: keywordEvaluation.matchedKeyword,
          publicReplyStatus,
          dmStatus,
          dmThreadFallbackUsed,
          antiSpamOpenerUsed: useAntiSpamOpener,
          pubErrorCode,
          pubErrorHttpStatus: pubErrorObj?.status ?? null,
          pubErrorSubcode: pubErrorObj?.subcode ?? null,
          pubErrorMessage: pubErrorObj?.message ?? null,
          dmErrorCode,
          dmErrorHttpStatus: dmErrorObj?.status ?? null,
          dmErrorSubcode: dmErrorObj?.subcode ?? null,
          dmErrorMessage: dmErrorObj?.message ?? null,
          tokenRouteHost:
            typeof effectiveToken === "string" && effectiveToken.trim().startsWith("IG")
              ? "graph.instagram.com"
              : "graph.facebook.com",
          remediationHint: dmErrorObj?.remediationHint || pubErrorObj?.remediationHint || null,
          timing,
        },
      }),
      db.incrementAutomationExecution(auto.id)
    );

    if (pubErrorObj) {
      deferredTasks.push(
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
      deferredTasks.push(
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
        deferredTasks.push(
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

    executedCount++;
    if (dmRateLimited && bypassBurstQueue) {
      await dispatchPersistenceTasks(deferredTasks, scheduleAfter);
      return {
        processed: executedCount,
        rateLimited: true,
        lastRateLimitError: dmErrorObj?.message || "Meta rate limit reached",
      };
    }
  }

  if (executedCount === 0 && deferredTasks.length === 0) {
    const totalMs = Date.now() - processingStart;
    deferredTasks.push(
      db.recordComment?.({
        organizationId,
        instagramAccountId: account.id,
        mediaId: postId,
        commentId,
        fromId: commenterId,
        fromUsername: commenterUsername,
        text,
        triggerStatus: "keyword_not_matched",
      }),
      db.recordAutomationLog?.({
        organizationId,
        automationId: eligibleAutomations[0]?.id || null,
        automationName: eligibleAutomations[0]?.name || null,
        accountId: account.id,
        accountUsername: account.username,
        platform: effectivePlatform,
        triggerType: "comment",
        status: "skipped",
        stepFailed: "keyword_match",
        errorCode: "KEYWORD_NOT_MATCHED",
        errorMessage: "Comment text did not match trigger keywords (or was already processed)",
        durationMs: totalMs,
        metaDeliveryLagMs,
        dbLookupMs,
        totalProcessingMs: totalMs,
        details: {
          commentId,
          postId,
          commenterUsername,
          timing: {
            meta_delivery_lag_ms: metaDeliveryLagMs,
            db_lookup_ms: dbLookupMs,
            cache_hit: cacheHit,
            public_reply_ms: null,
            private_dm_ms: null,
            total_processing_ms: totalMs,
          },
        },
      })
    );
  }

  await dispatchPersistenceTasks(deferredTasks, scheduleAfter);
  return { processed: executedCount };
}

/**
 * Processes an incoming Direct Message or Postback webhook event (Instagram DM or Facebook Messenger):
 * 1. Handles Safe Inbox follow-ups: Quick Reply / Postback (`RAWREPLY_SEND_LINK:<automationId>`) AND
 *    affirmative text replies ("yes", "send", "link") to deliver the full DM + URL into Primary Inbox.
 * 2. Inspects incoming message text for voluntary phone numbers and captures qualified leads.
 */
export async function processIncomingMessage({
  mid,
  senderId,
  recipientId,
  text,
  quickReply = null,
  postbackPayload = null,
  accountId,
  platform,
  scheduleAfter = null,
}) {
  // Echo-loop guard
  if (senderId && recipientId && String(senderId) === String(recipientId)) {
    return { leadCaptured: false, ignored: "self_echo" };
  }

  const qrPayload = quickReply?.payload || postbackPayload || "";
  const isExplicitSendLink =
    typeof qrPayload === "string" && qrPayload.startsWith("RAWREPLY_SEND_LINK:");
  const trimmedText = typeof text === "string" ? text.trim() : "";
  const isAffirmativeText = Boolean(trimmedText) && AFFIRMATIVE_REPLY_REGEX.test(trimmedText);

  if (!isExplicitSendLink && !trimmedText) {
    return { leadCaptured: false };
  }

  const lookupTarget = accountId || recipientId;
  const runtimeCtx = await resolveWebhookRuntimeContext(lookupTarget, platform);
  const { account, automations, effectiveToken, tokenValidationError } = runtimeCtx;

  if (!account || !account.organizationId) {
    return { leadCaptured: false, reason: "account_not_found" };
  }

  const effectivePlatform = platform || account.platform || "instagram";
  const organizationId = account.organizationId;
  const isFb = effectivePlatform === "facebook" || effectivePlatform === "facebook_page";
  const deferredTasks = [];

  // 1. Resolve Safe Inbox follow-up (Quick Reply tap, Postback, or Affirmative "yes"/"send"/"link" reply)
  if ((isExplicitSendLink || isAffirmativeText) && senderId) {
    const pendingCtx = getPendingSafeInboxFollowup(account.id, senderId);
    let automationId = isExplicitSendLink
      ? qrPayload.slice("RAWREPLY_SEND_LINK:".length).trim()
      : pendingCtx?.automationId || null;

    if (!automationId && isAffirmativeText) {
      automationId = await db
        .findLatestAutomationExecutionForCommenter?.(organizationId, account.id, senderId)
        .catch(() => null);
    }

    if (automationId) {
      const startMs = Date.now();
      const dedupToken = mid || `${senderId}_${automationId}`;

      if (checkAndMarkHotDedup(`qr:${automationId}:${dedupToken}`)) {
        return { quickReplyHandled: false, reason: "duplicate_quick_reply" };
      }

      let auto = (automations || []).find((a) => String(a.id) === String(automationId));
      if (!auto) {
        try {
          auto = await db.findAutomationById(automationId);
        } catch {}
      }

      if (auto && !tokenValidationError && effectiveToken) {
        const rawDmText = auto.dm_message_text || auto.dm_text || "";
        const dmBody = personalizeMessageTemplate(
          rawDmText,
          pendingCtx?.displayName || "there",
          pendingCtx?.username || null
        );
        const buttonUrl = extractFirstUrl(dmBody);

        // Deliver in 2nd step only when Safe Inbox follow-up applies or explicitly clicked
        if (isExplicitSendLink || containsExternalUrl(dmBody) || pendingCtx) {
          let sendStatus = "success";
          let sendErrMsg = null;

          try {
            if (isFb) {
              await sendFacebookDirectMessage({
                recipientId: senderId,
                message: dmBody,
                pageAccessToken: effectiveToken,
                pageId: account.pageId || account.facebookPageId || account.id,
                buttonUrl,
                buttonTitle: "Open Link",
              });
            } else {
              await sendInstagramDirectMessage({
                recipientId: senderId,
                message: dmBody,
                accessToken: effectiveToken,
                pageId: account.pageId,
                instagramAccountId: account.instagramBusinessId || account.id,
                buttonUrl,
                buttonTitle: "Open Link",
              });
            }
            clearPendingSafeInboxFollowup(account.id, senderId);
          } catch (sendErr) {
            sendStatus = "failed";
            sendErrMsg = sendErr.message;
            deferredTasks.push(
              logSystemError({
                category: ERROR_CATEGORIES.COMMENT_PROCESSING,
                severity: ERROR_SEVERITIES.ERROR,
                organizationId,
                endpoint: `/messages/quick-reply`,
                error: sendErr,
                safeMessage: `[${effectivePlatform}] Safe Inbox follow-up DM failed: ${sendErr.message}`,
              })
            );
          }

          const durationMs = Date.now() - startMs;
          deferredTasks.push(
            db.recordAutomationLog?.({
              organizationId,
              automationId: auto.id,
              automationName: auto.name,
              accountId: account.id,
              accountUsername: account.username,
              platform: effectivePlatform,
              triggerType: "dm",
              status: sendStatus,
              stepFailed: sendStatus === "failed" ? "private_dm" : null,
              errorMessage: sendErrMsg,
              durationMs,
              privateDmMs: durationMs,
              totalProcessingMs: durationMs,
              details: {
                mid,
                senderId,
                triggerMode: isExplicitSendLink ? "quick_reply" : "affirmative_text",
                quickReplyPayload: qrPayload || trimmedText,
                buttonUrlSent: Boolean(buttonUrl),
              },
            })
          );

          await dispatchPersistenceTasks(deferredTasks, scheduleAfter);
          return { quickReplyHandled: sendStatus === "success", automationId: auto.id };
        }
      }
    }
  }

  // 2. Phone number lead qualification from incoming DM text
  const candidatePhone = extractPhoneNumberFromText(text);
  if (!candidatePhone) return { leadCaptured: false };

  const validation = validateAndNormalizePhone(candidatePhone);
  if (!validation.isValid) return { leadCaptured: false };

  try {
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

    deferredTasks.push(
      db.recordAutomationLog?.({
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
      })
    );

    await dispatchPersistenceTasks(deferredTasks, scheduleAfter);

    return { leadCaptured: true, leadId: leadRecord.id };
  } catch (err) {
    console.error("[AutomationRunner] Error capturing lead from DM:", err.message);
    return { leadCaptured: false, error: err.message };
  }
}
