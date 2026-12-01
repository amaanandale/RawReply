/**
 * Module-level 0ms runtime cache & rapid deduplication store for Meta webhook execution.
 * - Caches { account, effectiveToken, automations } for 5 minutes to avoid DB round-trips.
 * - Invalidated immediately whenever automations or connected social accounts are modified.
 */

const HOT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEDUP_TTL_MS = 10 * 60 * 1000; // 10 minutes

const runtimeAccountCache = new Map();
const recentWebhookDedup = new Map();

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
 * Fast 0ms in-memory deduplication check for hot serverless instances.
 * Returns true if the dedupKey was already seen within the active window.
 */
export function checkAndMarkHotDedup(dedupKey) {
  if (!dedupKey) return false;
  const now = Date.now();
  const prev = recentWebhookDedup.get(dedupKey);
  if (prev && now - prev < DEDUP_TTL_MS) {
    return true;
  }
  recentWebhookDedup.set(dedupKey, now);

  if (recentWebhookDedup.size > 2000) {
    for (const [k, ts] of recentWebhookDedup.entries()) {
      if (now - ts >= DEDUP_TTL_MS) {
        recentWebhookDedup.delete(k);
      }
    }
  }
  return false;
}
