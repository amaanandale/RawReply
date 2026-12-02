/**
 * Module-level 0ms runtime cache & rapid deduplication store for Meta webhook execution.
 * - Caches { account, effectiveToken, automations } for 5 minutes to avoid DB round-trips.
 * - Invalidated immediately whenever automations or connected social accounts are modified.
 */

const HOT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEDUP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const HOURLY_WINDOW_MS = 60 * 60 * 1000; // 60 minutes
const SAFE_INBOX_FOLLOWUP_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const HOURLY_PRIVATE_REPLY_BURST_THRESHOLD = 700;

const runtimeAccountCache = new Map();
const recentWebhookDedup = new Map();
const hourlyAccountReplyTimestamps = new Map();
const pendingSafeInboxFollowups = new Map();

/**
 * Generates a normalized cache key scoped by Meta ID and platform group.
 */
export function buildRuntimeCacheKey(accountId, platform = "instagram") {
  const isFb = platform === "facebook" || platform === "facebook_page";
  return `${String(accountId)}:${isFb ? "facebook" : "instagram"}`;
}

/**
 * Reads cached { account, effectiveToken, automations } if within 5-minute TTL.
 */
export function getCachedWebhookContext(accountId, platform = "instagram") {
  if (!accountId) return null;
  const key = buildRuntimeCacheKey(accountId, platform);
  const entry = runtimeAccountCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > HOT_CACHE_TTL_MS) {
    runtimeAccountCache.delete(key);
    return null;
  }
  return entry;
}

/**
 * Stores resolved { account, effectiveToken, automations } across all matching ID aliases for 0ms hits.
 */
export function setCachedWebhookContext(lookupAccountId, platform = "instagram", payload) {
  if (!payload || !payload.account) return;
  const record = {
    cachedAt: Date.now(),
    account: payload.account,
    effectiveToken: payload.effectiveToken || null,
    automations: payload.automations || [],
  };

  const aliases = new Set([
    lookupAccountId,
    payload.account.id,
    payload.account.instagramBusinessId,
    payload.account.instagramUserId,
    payload.account.pageId,
    payload.account.facebookPageId,
  ]);

  for (const alias of aliases) {
    if (!alias) continue;
    runtimeAccountCache.set(buildRuntimeCacheKey(alias, platform), record);
  }
}

/**
 * Invalidates cached webhook contexts for an organization or account on dashboard edits.
 */
export function invalidateAutomationCache(organizationId = null, accountId = null) {
  if (!organizationId && !accountId) {
    runtimeAccountCache.clear();
    return;
  }
  for (const [key, entry] of runtimeAccountCache.entries()) {
    const acc = entry?.account;
    if (!acc) {
      runtimeAccountCache.delete(key);
      continue;
    }
    const orgMatch = organizationId && acc.organizationId === organizationId;
    const accMatch =
      accountId &&
      (String(acc.id) === String(accountId) ||
        String(acc.instagramBusinessId) === String(accountId) ||
        String(acc.pageId) === String(accountId) ||
        String(acc.facebookPageId) === String(accountId));
    if (orgMatch || accMatch) {
      runtimeAccountCache.delete(key);
    }
  }
}

/**
 * Fast 0ms in-memory deduplication read check (does NOT mark the key as processed).
 */
export function isHotDedupSeen(dedupKey) {
  if (!dedupKey) return false;
  const now = Date.now();
  const prev = recentWebhookDedup.get(dedupKey);
  if (prev && now - prev < DEDUP_TTL_MS) {
    return true;
  }
  return false;
}

/**
 * Marks a webhook/execution dedupKey as processed AFTER Meta API dispatch runs.
 */
export function markHotDedup(dedupKey) {
  if (!dedupKey) return;
  const now = Date.now();
  recentWebhookDedup.set(dedupKey, now);

  if (recentWebhookDedup.size > 2000) {
    for (const [k, ts] of recentWebhookDedup.entries()) {
      if (now - ts >= DEDUP_TTL_MS) {
        recentWebhookDedup.delete(k);
      }
    }
  }
}

/**
 * Check-and-mark deduplication helper for idempotent follow-ups.
 */
export function checkAndMarkHotDedup(dedupKey) {
  if (isHotDedupSeen(dedupKey)) {
    return true;
  }
  markHotDedup(dedupKey);
  return false;
}

/**
 * Rolling 60-minute per-account private-reply tracker for viral burst protection.
 */
function pruneAndGetHourlyBucket(accountId, now = Date.now()) {
  const key = String(accountId || "");
  if (!key) return [];
  const list = hourlyAccountReplyTimestamps.get(key) || [];
  const cutoff = now - HOURLY_WINDOW_MS;
  const pruned = list.filter((ts) => ts >= cutoff);
  if (pruned.length !== list.length) {
    hourlyAccountReplyTimestamps.set(key, pruned);
  }
  return pruned;
}

export function getAccountHourlyReplyCount(accountId) {
  return pruneAndGetHourlyBucket(accountId).length;
}

export function recordAccountPrivateReply(accountId) {
  const key = String(accountId || "");
  if (!key) return 0;
  const now = Date.now();
  const pruned = pruneAndGetHourlyBucket(key, now);
  pruned.push(now);
  hourlyAccountReplyTimestamps.set(key, pruned);
  return pruned.length;
}

export function isAccountBurstThrottled(accountId, threshold = HOURLY_PRIVATE_REPLY_BURST_THRESHOLD) {
  if (!accountId) return false;
  return getAccountHourlyReplyCount(accountId) >= threshold;
}

/**
 * Tracks recent Safe Inbox opener recipients (24h window) so affirmative text replies ("yes", "send", "link")
 * seamlessly deliver the queued DM + URL even without a quick_reply payload.
 */
export function setPendingSafeInboxFollowup(accountId, userId, context) {
  if (!accountId || !userId || !context?.automationId) return;
  const key = `${String(accountId)}:${String(userId)}`;
  pendingSafeInboxFollowups.set(key, {
    ...context,
    createdAt: Date.now(),
  });
}

export function getPendingSafeInboxFollowup(accountId, userId) {
  if (!accountId || !userId) return null;
  const key = `${String(accountId)}:${String(userId)}`;
  const entry = pendingSafeInboxFollowups.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > SAFE_INBOX_FOLLOWUP_TTL_MS) {
    pendingSafeInboxFollowups.delete(key);
    return null;
  }
  return entry;
}

export function clearPendingSafeInboxFollowup(accountId, userId) {
  if (!accountId || !userId) return;
  pendingSafeInboxFollowups.delete(`${String(accountId)}:${String(userId)}`);
}
