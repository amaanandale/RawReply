import {
  META_API_VERSION,
  META_GRAPH_BASE_URL,
  META_OAUTH_TOKEN_URL,
  META_DEFAULT_APP_ID,
  META_DEFAULT_APP_SECRET,
  WEBHOOK_SUBSCRIBED_FIELDS,
  INSTAGRAM_GRAPH_BASE_URL,
  INSTAGRAM_OAUTH_TOKEN_URL,
} from "./constants.js";

export const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80002]);
const META_FETCH_TIMEOUT_MS = 4500;
export const META_DM_MAX_UTF8_BYTES = 980;

/**
 * Truncates outbound DM text strictly within `maxBytes` UTF-8 bytes (default 980, safely under Meta's 1,000-byte limit)
 * without splitting multi-byte emoji surrogate pairs or non-Latin characters.
 */
export function truncateToUtf8Bytes(text, maxBytes = META_DM_MAX_UTF8_BYTES) {
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (Buffer.byteLength(trimmed, "utf8") <= maxBytes) {
    return trimmed;
  }

  const ellipsis = "...";
  const ellipsisBytes = Buffer.byteLength(ellipsis, "utf8");
  const budget = maxBytes > ellipsisBytes + 16 ? maxBytes - ellipsisBytes : maxBytes;
  const codePoints = Array.from(trimmed);

  let low = 0;
  let high = codePoints.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const slice = codePoints.slice(0, mid).join("");
    if (Buffer.byteLength(slice, "utf8") <= budget) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  const prefix = codePoints.slice(0, low).join("").trimEnd();
  if (!prefix) {
    let minCount = Math.max(1, low);
    while (minCount > 1 && Buffer.byteLength(codePoints.slice(0, minCount).join(""), "utf8") > maxBytes) {
      minCount--;
    }
    return codePoints.slice(0, minCount).join("");
  }
  const candidate = maxBytes > ellipsisBytes + 16 ? `${prefix}${ellipsis}` : prefix;
  return Buffer.byteLength(candidate, "utf8") <= maxBytes ? candidate : prefix;
}

/**
 * Strips deprecated Messenger message tags (such as HUMAN_AGENT) from outbound Instagram /messages payloads
 * so Meta Graph API never rejects follow-up DMs with Code 100.
 */
export function stripDeprecatedMessageTags(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const { tag: _ignoredTag, messaging_type: _ignoredMessagingType, ...clean } = payload;
  return clean;
}

/**
 * Maps Meta Graph API error codes into structured metadata and remediation hints.
 */
export function normalizeMetaError(code, subcode = null, message = "", status = 500) {
  const numCode = Number(code);
  const strCode = code !== undefined && code !== null ? String(code) : "";
  const lowerMsg = String(message || "").toLowerCase();

  if (numCode === 190 || strCode === "190" || lowerMsg.includes("cannot parse access token")) {
    return {
      normalizedCode: "190",
      category: "token_expired",
      title: "Token Expired or Invalid",
      remediationHint:
        "Reconnect this account in Dashboard → Accounts to refresh its Meta/Instagram OAuth token.",
      isTokenExpired: true,
      isPermissionError: false,
      isRateLimit: false,
      isWindowClosed: false,
      isTransient: false,
    };
  }

  if (numCode === 10 || lowerMsg.includes("messaging window") || Number(subcode) === 2534027) {
    const isWindow =
      Number(subcode) === 2534027 ||
      lowerMsg.includes("messaging window") ||
      lowerMsg.includes("24-hour") ||
      lowerMsg.includes("7 days");
    return {
      normalizedCode: "10",
      category: isWindow ? "messaging_window" : "missing_permission",
      title: isWindow ? "Messaging Window Closed" : "Missing Comment / Messaging Permission",
      remediationHint: isWindow
        ? "Meta allows comment Private Replies within 7 days of comment creation (and follow-ups within 24h)."
        : "Reconnect Instagram with instagram_business_manage_comments permission, or ensure your Facebook user has the MODERATE task on the linked Facebook Page.",
      isTokenExpired: false,
      isPermissionError: !isWindow,
      isRateLimit: false,
      isWindowClosed: isWindow,
      isTransient: false,
    };
  }

  if (numCode === 100 && lowerMsg.includes("invalid for a private reply")) {
    return {
      normalizedCode: "100",
      category: "private_reply_ineligible",
      title: "Private Reply Ineligible",
      remediationHint:
        "Meta only allows Private DMs on eligible top-level comments when the user allows message requests (nested comment replies, duplicate private replies, or restricted accounts are blocked).",
      isTokenExpired: false,
      isPermissionError: false,
      isRateLimit: false,
      isWindowClosed: false,
      isTransient: false,
    };
  }

  if (numCode === 200 || Number(subcode) === 33 || lowerMsg.includes("allow access to messages")) {
    const isCommentPerm =
      Number(subcode) === 33 ||
      lowerMsg.includes("comment") ||
      lowerMsg.includes("moderate") ||
      lowerMsg.includes("replies") ||
      numCode === 100;
    return {
      normalizedCode: strCode || "200",
      category: isCommentPerm ? "comment_permission" : "missing_permission",
      title: Number(subcode) === 33 ? "Unsupported Comment / Permission" : "Missing Permission",
      remediationHint: isCommentPerm
        ? "Reconnect Instagram with instagram_business_manage_comments permission, or ensure your Facebook user has the MODERATE task on the linked Facebook Page."
        : 'Enable "Allow access to messages" in Instagram Settings → Messages, and reconnect with instagram_business_manage_comments if replying to comments.',
      isTokenExpired: false,
      isPermissionError: true,
      isRateLimit: false,
      isWindowClosed: false,
      isTransient: false,
    };
  }

  if (META_RATE_LIMIT_CODES.has(numCode)) {
    return {
      normalizedCode: strCode,
      category: "rate_limit",
      title: "Meta Rate Limit Reached",
      remediationHint:
        "Account hit Meta's hourly API ceiling; event is automatically queued for exponential-backoff delivery.",
      isTokenExpired: false,
      isPermissionError: false,
      isRateLimit: true,
      isWindowClosed: false,
      isTransient: true,
    };
  }

  if (numCode === 1772111) {
    return {
      normalizedCode: "1772111",
      category: "comment_restricted",
      title: "Private Reply Restricted",
      remediationHint:
        "Meta rejected Private Reply for this comment (user privacy settings, duplicate reply, or deleted comment).",
      isTokenExpired: false,
      isPermissionError: false,
      isRateLimit: false,
      isWindowClosed: false,
      isTransient: false,
    };
  }

  if (strCode === "UPSTREAM_TIMEOUT" || status === 504) {
    return {
      normalizedCode: "UPSTREAM_TIMEOUT",
      category: "timeout",
      title: "Meta API Timeout",
      remediationHint: "Upstream Meta Graph API request timed out after 4.5s; queued for safe retry.",
      isTokenExpired: false,
      isPermissionError: false,
      isRateLimit: false,
      isWindowClosed: false,
      isTransient: true,
    };
  }

  return {
    normalizedCode: strCode || "META_API_ERROR",
    category: "graph_error",
    title: "Meta Graph API Error",
    remediationHint: message || "Meta Graph API returned an unexpected error.",
    isTokenExpired: false,
    isPermissionError: false,
    isRateLimit: false,
    isWindowClosed: false,
    isTransient: Number(status) >= 500,
  };
}

export function isMetaRateLimitError(err) {
  if (!err) return false;
  if (err.isRateLimit || err.isTransient) return true;
  const numCode = Number(err.code);
  return META_RATE_LIMIT_CODES.has(numCode) || Number(err.status) >= 500;
}

/**
 * Standardized Meta Graph API error wrapper with normalized remediation hints.
 */
export class MetaGraphError extends Error {
  constructor(message, status, code, subcode, type) {
    super(message);
    this.name = "MetaGraphError";
    this.status = status;
    this.code = code;
    this.subcode = subcode;
    this.type = type;

    const normalized = normalizeMetaError(code, subcode, message, status);
    this.normalizedCode = normalized.normalizedCode;
    this.category = normalized.category;
    this.title = normalized.title;
    this.remediationHint = normalized.remediationHint;
    this.isTokenExpired = normalized.isTokenExpired;
    this.isPermissionError = normalized.isPermissionError;
    this.isRateLimit = normalized.isRateLimit;
    this.isWindowClosed = normalized.isWindowClosed;
    this.isTransient = normalized.isTransient;
  }
}

const ENCRYPTED_HEX_PAYLOAD_REGEX = /^[0-9a-fA-F]{16,}:[0-9a-fA-F]{16,}:[0-9a-fA-F]+$/;

/**
 * Validates and trims a raw Meta/Instagram access token before sending to Graph API.
 * Rejects empty values, AES-256-GCM encrypted hex strings (`iv:tag:cipher`), or JSON payloads.
 */
export function sanitizeAndValidateAccessToken(accessToken, contextLabel = "Meta Graph API") {
  if (typeof accessToken !== "string") {
    throw new Error(
      `[TokenGuard] Invalid ${contextLabel} access token: expected string, received ${accessToken === null ? "null" : typeof accessToken}.`
    );
  }
  const trimmed = accessToken.trim();
  if (!trimmed) {
    throw new Error(`[TokenGuard] Empty ${contextLabel} access token after trimming.`);
  }
  if (
    ENCRYPTED_HEX_PAYLOAD_REGEX.test(trimmed) ||
    (trimmed.includes(":") && trimmed.split(":").length === 3 && /^[0-9a-fA-F:]+$/.test(trimmed))
  ) {
    throw new Error(
      `[TokenGuard] Refusing to send encrypted token payload to ${contextLabel}; decryptToken() must be called first.`
    );
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    throw new Error(
      `[TokenGuard] Invalid ${contextLabel} access token: token appears to be serialized JSON rather than a raw token string.`
    );
  }
  return trimmed;
}

/**
 * Routes Meta Graph API requests based on access token prefix:
 * - Tokens starting with "IG" (e.g. IGAA, IGQ) -> https://graph.instagram.com/v21.0
 * - Tokens starting with "EAA" (Facebook / System User) -> https://graph.facebook.com/v21.0
 */
export function resolveGraphBaseUrl(accessToken) {
  if (typeof accessToken === "string") {
    const trimmed = accessToken.trim();
    if (trimmed.startsWith("IG")) {
      return INSTAGRAM_GRAPH_BASE_URL;
    }
    if (trimmed.startsWith("EAA")) {
      return META_GRAPH_BASE_URL;
    }
  }
  return META_GRAPH_BASE_URL;
}

function extractTokenFromEndpointOrBody(endpoint, options) {
  if (options?.accessToken !== undefined) {
    return { token: options.accessToken, source: "option" };
  }
  if (typeof endpoint === "string" && endpoint.includes("access_token=")) {
    const queryPart = endpoint.split("?")[1] || "";
    const val = new URLSearchParams(queryPart).get("access_token");
    if (val !== null) return { token: val, source: "query" };
  }
  if (typeof options?.body === "string" && options.body.includes("access_token=")) {
    const contentType = options.headers?.["Content-Type"] || options.headers?.["content-type"] || "";
    if (!contentType.includes("application/json")) {
      const val = new URLSearchParams(options.body).get("access_token");
      if (val !== null) return { token: val, source: "body" };
    }
  }
  return { token: null, source: null };
}

/**
 * Safely parses Meta Graph API responses without throwing SyntaxError on HTML 502/504 bodies.
 */
async function parseMetaResponseSafely(res) {
  if (typeof res?.text === "function") {
    const rawText = await res.text().catch(() => "");
    if (!rawText) return { data: {}, nonJson: false, rawPreview: "" };
    try {
      const parsed = JSON.parse(rawText);
      return { data: parsed && typeof parsed === "object" ? parsed : {}, nonJson: false, rawPreview: "" };
    } catch {
      return {
        data: {},
        nonJson: true,
        rawPreview: rawText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160),
      };
    }
  }
  if (typeof res?.json === "function") {
    try {
      const parsed = await res.json();
      if (parsed && typeof parsed === "object") {
        return { data: parsed, nonJson: false, rawPreview: "" };
      }
      return { data: {}, nonJson: true, rawPreview: "Non-JSON response body" };
    } catch {
      return { data: {}, nonJson: true, rawPreview: "Non-JSON response body" };
    }
  }
  return { data: {}, nonJson: false, rawPreview: "" };
}

/**
 * Prefix-aware Graph API fetch helper.
 * Automatically routes IGAA/IGQ tokens to graph.instagram.com and EAA tokens to graph.facebook.com,
 * and enforces token decryption/validation before making network requests.
 */
export async function metaFetch(endpoint, options = {}) {
  const {
    accessToken: _explicitToken,
    requireAuth = false,
    timeoutMs = META_FETCH_TIMEOUT_MS,
    ...fetchOptions
  } = options;
  const extracted = extractTokenFromEndpointOrBody(endpoint, options);

  let cleanToken = null;
  if (extracted.token !== null && extracted.token !== undefined) {
    cleanToken = sanitizeAndValidateAccessToken(extracted.token, endpoint);
  } else if (requireAuth) {
    throw new Error(`[TokenGuard] Missing access token for Meta Graph API endpoint: ${endpoint}`);
  }

  const baseUrl = cleanToken ? resolveGraphBaseUrl(cleanToken) : META_GRAPH_BASE_URL;

  let url;
  if (endpoint.startsWith("http")) {
    url = endpoint;
    if (cleanToken) {
      if (baseUrl === INSTAGRAM_GRAPH_BASE_URL && url.startsWith(META_GRAPH_BASE_URL)) {
        url = INSTAGRAM_GRAPH_BASE_URL + url.slice(META_GRAPH_BASE_URL.length);
      } else if (baseUrl === META_GRAPH_BASE_URL && url.startsWith(INSTAGRAM_GRAPH_BASE_URL)) {
        url = META_GRAPH_BASE_URL + url.slice(INSTAGRAM_GRAPH_BASE_URL.length);
      }
    }
  } else {
    url = `${baseUrl}/${endpoint.replace(/^\//, "")}`;
  }

  if (cleanToken && extracted.source === "option") {
    const bodyHasToken =
      typeof fetchOptions.body === "string" && fetchOptions.body.includes("access_token=");
    const urlHasToken = url.includes("access_token=");
    if (!bodyHasToken && !urlHasToken) {
      url += `${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(cleanToken)}`;
    }
  }

  let res;
  try {
    res = await fetch(url, {
      keepalive: fetchOptions.keepalive ?? true,
      ...fetchOptions,
      signal: fetchOptions.signal || AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/json",
        ...fetchOptions.headers,
      },
    });
  } catch (networkErr) {
    if (networkErr?.name === "TimeoutError" || networkErr?.name === "AbortError") {
      throw new MetaGraphError(
        `Meta Graph API request timed out after ${META_FETCH_TIMEOUT_MS}ms`,
        504,
        "UPSTREAM_TIMEOUT",
        null,
        "TimeoutError"
      );
    }
    throw networkErr;
  }

  const { data, nonJson, rawPreview } = await parseMetaResponseSafely(res);

  if (!res.ok || data.error || nonJson) {
    const err = data.error || {};
    const fallbackMessage = nonJson
      ? `Meta API returned non-JSON HTTP ${res.status}${rawPreview ? `: ${rawPreview}` : ""}`
      : `Meta API request failed with status ${res.status}`;
    throw new MetaGraphError(
      err.message || fallbackMessage,
      res.status,
      err.code || (nonJson ? `HTTP_${res.status}` : undefined),
      err.error_subcode,
      err.type
    );
  }

  return data;
}

/**
 * Instagram-authenticated Graph API helper.
 * Validates the decrypted token and routes IGAA/IGQ -> graph.instagram.com and EAA -> graph.facebook.com.
 */
export async function instagramFetch(endpoint, options = {}) {
  return metaFetch(endpoint, { ...options, requireAuth: true });
}

/**
 * Helper to execute Meta Graph API fetch requests and normalize error responses.
 */
export async function graphRequest(endpoint, options = {}) {
  return metaFetch(endpoint, options);
}

/**
 * Exchanges direct Instagram OAuth code for short-lived token via api.instagram.com.
 * Endpoint: POST https://api.instagram.com/oauth/access_token
 */
export async function exchangeInstagramDirectCode({ code, redirectUri }) {
  const appId = process.env.INSTAGRAM_APP_ID || process.env.META_APP_ID || META_DEFAULT_APP_ID;
  const appSecret = process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET || META_DEFAULT_APP_SECRET;

  if (!appId || !appSecret) {
    throw new Error("Missing INSTAGRAM_APP_ID or INSTAGRAM_APP_SECRET configuration");
  }

  // Strip trailing #_ if returned by Instagram
  const cleanCode = code ? String(code).replace(/#_.*$/, "").replace(/#_$/, "") : code;

  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code: cleanCode,
  });

  const res = await fetch("https://api.instagram.com/oauth/access_token", {
    method: "POST",
    signal: AbortSignal.timeout(META_FETCH_TIMEOUT_MS),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: params.toString(),
  });

  const { data, nonJson, rawPreview } = await parseMetaResponseSafely(res);
  if (!res.ok || data.error_type || data.error || nonJson) {
    throw new MetaGraphError(
      data.error_message ||
        data.error?.message ||
        (nonJson ? `Instagram OAuth returned non-JSON HTTP ${res.status}: ${rawPreview}` : "Instagram token exchange failed"),
      res.status,
      data.code || data.error?.code,
      data.error_subcode || data.error?.error_subcode,
      data.error_type || data.error?.type
    );
  }

  return data;
}

/**
 * Exchanges a short-lived Instagram token for a 60-day long-lived token.
 * Endpoint: GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token
 */
export async function exchangeInstagramLongLivedToken({ shortLivedToken }) {
  const appSecret = process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET || META_DEFAULT_APP_SECRET;
  if (!appSecret) {
    throw new Error("Missing INSTAGRAM_APP_SECRET configuration");
  }

  const url = `https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(appSecret)}&access_token=${encodeURIComponent(shortLivedToken)}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(META_FETCH_TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  const { data, nonJson, rawPreview } = await parseMetaResponseSafely(res);

  if (!res.ok || data.error || nonJson) {
    const err = data.error || {};
    throw new MetaGraphError(
      err.message ||
        (nonJson
          ? `Instagram token exchange returned non-JSON HTTP ${res.status}: ${rawPreview}`
          : "Failed to exchange for long-lived Instagram token"),
      res.status,
      err.code,
      err.error_subcode,
      err.type
    );
  }

  return data;
}

/**
 * Fetches basic Instagram profile via graph.instagram.com (routes by token prefix).
 */
export async function fetchInstagramDirectProfile({ accessToken }) {
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "fetchInstagramDirectProfile");
  return instagramFetch(`me?fields=user_id,username,name,profile_picture_url`, {
    accessToken: cleanToken,
  });
}

/**
 * Fetches media from graph.instagram.com (routes by token prefix).
 */
export async function fetchInstagramDirectMedia({ accessToken, limit = 24 }) {
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "fetchInstagramDirectMedia");
  const fields = "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count";
  return instagramFetch(`me/media?fields=${fields}&limit=${limit}`, {
    accessToken: cleanToken,
  });
}

/**
 * Exchanges OAuth authorization code for an Access Token.
 * Per Meta's Unified Login spec, attempts exchange with client_id, client_secret, and code
 * for the Business Integration System User Access Token.
 * If Meta requires redirect_uri, automatically retries with redirect_uri.
 */
export async function exchangeCodeForUserToken({ code, redirectUri }) {
  const appId = process.env.META_APP_ID || META_DEFAULT_APP_ID;
  const appSecret = process.env.META_APP_SECRET || META_DEFAULT_APP_SECRET;

  if (!appId || !appSecret) {
    throw new Error("Missing META_APP_ID or META_APP_SECRET configuration");
  }

  // 1. Try without redirect_uri first (per Meta's Unified Login spec)
  const paramsWithoutRedirect = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    code,
  });

  try {
    const data = await metaFetch(`oauth/access_token?${paramsWithoutRedirect.toString()}`);
    if (data && data.access_token) {
      return data;
    }
  } catch (err) {
    console.warn("[MetaOAuth] Code exchange without redirect_uri note:", err.message);
  }

  // 2. Retry with redirect_uri if required by Meta
  const paramsWithRedirect = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    code,
  });
  if (redirectUri) {
    paramsWithRedirect.set("redirect_uri", redirectUri);
  }

  return metaFetch(`oauth/access_token?${paramsWithRedirect.toString()}`);
}

/**
 * Exchanges a short-lived User Access Token for a 60-day Long-Lived Token.
 * Automatically routes IGAA/IGQ tokens via graph.instagram.com (ig_exchange_token)
 * and EAA tokens via graph.facebook.com (fb_exchange_token).
 */
export async function exchangeForLongLivedToken(shortLivedToken) {
  const cleanToken = sanitizeAndValidateAccessToken(shortLivedToken, "exchangeForLongLivedToken");

  if (cleanToken.startsWith("IG")) {
    return exchangeInstagramLongLivedToken({ shortLivedToken: cleanToken });
  }

  const appId = process.env.META_APP_ID || META_DEFAULT_APP_ID;
  const appSecret = process.env.META_APP_SECRET || META_DEFAULT_APP_SECRET;

  const params = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: cleanToken,
  });

  return metaFetch(`oauth/access_token?${params.toString()}`);
}

/**
 * Refreshes a long-lived Instagram Login token (IG*) before its 60-day expiry.
 * Endpoint: GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token={token}
 */
export async function refreshInstagramLongLivedToken(accessToken) {
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "refreshInstagramLongLivedToken");
  const url = `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(cleanToken)}`;

  const res = await fetch(url, {
    signal: AbortSignal.timeout(META_FETCH_TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  const { data, nonJson, rawPreview } = await parseMetaResponseSafely(res);

  if (!res.ok || data.error || nonJson) {
    const err = data.error || {};
    throw new MetaGraphError(
      err.message ||
        (nonJson
          ? `Instagram token refresh returned non-JSON HTTP ${res.status}: ${rawPreview}`
          : "Failed to refresh long-lived Instagram access token"),
      res.status,
      err.code,
      err.error_subcode,
      err.type
    );
  }

  return data;
}

/**
 * Refreshes either an Instagram (IG*) or Facebook/Meta (EAA*) long-lived access token.
 */
export async function refreshMetaLongLivedToken(accessToken) {
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "refreshMetaLongLivedToken");
  if (cleanToken.startsWith("IG")) {
    return refreshInstagramLongLivedToken(cleanToken);
  }
  return exchangeForLongLivedToken(cleanToken);
}

/**
 * Subscribes an Instagram Business/Creator Account directly to webhooks.
 * Endpoint: POST /{ig-user-id}/subscribed_apps (routed to graph.instagram.com for IG* tokens,
 * or graph.facebook.com for EAA* tokens).
 */
export async function subscribeInstagramAccountToWebhooks({ instagramBusinessId, accessToken }) {
  if (!instagramBusinessId) {
    throw new Error("Missing instagramBusinessId for webhook subscription");
  }
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "subscribeInstagramAccountToWebhooks");
  const isIgToken = cleanToken.startsWith("IG");
  const subscribedFields = ["comments", "messages"].join(",");

  const postSubscription = (targetId, fields) =>
    metaFetch(
      `${targetId}/subscribed_apps?subscribed_fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(cleanToken)}`,
      {
        method: "POST",
        accessToken: cleanToken,
      }
    );

  try {
    return await postSubscription(instagramBusinessId, subscribedFields);
  } catch (err) {
    if (isIgToken && instagramBusinessId !== "me") {
      try {
        return await postSubscription("me", subscribedFields);
      } catch {
        // Fall through to throw primary error
      }
    }
    console.warn(
      `[MetaClient] Subscribing IG account ${instagramBusinessId} to webhooks note: ${err.message}`
    );
    throw err;
  }
}

/**
 * Retrieves all accessible Instagram Business/Creator Accounts for the user,
 * routing IG* tokens directly to graph.instagram.com/v21.0/me and EAA* tokens to graph.facebook.com/v21.0.
 */
export async function fetchAllInstagramAccounts(userAccessToken) {
  const cleanToken = sanitizeAndValidateAccessToken(userAccessToken, "fetchAllInstagramAccounts");

  // Instagram Login tokens (IGAA / IGQ) must query graph.instagram.com directly
  if (cleanToken.startsWith("IG")) {
    const meRes = await instagramFetch(
      `me?fields=user_id,id,username,name,profile_picture_url,followers_count,account_type`,
      { accessToken: cleanToken }
    );
    const igId = String(meRes.user_id || meRes.id || "");
    if (!igId) return [];
    return [
      {
        instagram: {
          id: igId,
          username: meRes.username || `ig_${igId}`,
          name: meRes.name || meRes.username || "Instagram Account",
          profilePictureUrl: meRes.profile_picture_url || null,
          followersCount: meRes.followers_count || 0,
          accountType: meRes.account_type || "BUSINESS",
        },
        pageId: null,
        pageName: null,
        pageToken: cleanToken,
        isUnifiedLogin: true,
        isStandalone: true,
      },
    ];
  }

  const accountsMap = new Map();

  // 1. Primary Discovery: Standalone Instagram Accounts via /me/assigned_instagram_accounts (Meta Unified Login)
  try {
    const assignedRes = await metaFetch(
      `me/assigned_instagram_accounts?fields=id,username,name,profile_picture_url,followers_count`,
      { accessToken: cleanToken }
    );
    const assignedList = assignedRes.data || [];
    for (const item of assignedList) {
      if (!item.id || accountsMap.has(item.id)) continue;
      let accountData = {
        id: item.id,
        username: item.username || `ig_${item.id}`,
        name: item.name || item.username || "Instagram Account",
        profilePictureUrl: item.profile_picture_url || null,
        followersCount: item.followers_count || 0,
        accountType: "BUSINESS",
      };

      if (!accountData.username || !accountData.profilePictureUrl) {
        try {
          const details = await fetchInstagramAccountDetails(item.id, userAccessToken);
          accountData = {
            ...accountData,
            ...details,
            name: details.name || accountData.name,
            username: details.username || accountData.username,
            profilePictureUrl: details.profile_picture_url || accountData.profilePictureUrl,
          };
        } catch {
          // retain base
        }
      }

      accountsMap.set(item.id, {
        instagram: accountData,
        pageId: null,
        pageName: null,
        pageToken: userAccessToken,
        isUnifiedLogin: true,
        isStandalone: true,
      });
    }
  } catch (assignedErr) {
    console.warn(`[MetaClient] /me/assigned_instagram_accounts check note:`, assignedErr.message);
  }

  // 2. Secondary Discovery: Facebook Pages via /me/accounts for linked instagram_business_account
  try {
    const pagesWithIg = await fetchPagesWithInstagramAccounts(userAccessToken);
    for (const p of pagesWithIg) {
      if (!p.instagram?.id || accountsMap.has(p.instagram.id)) continue;
      accountsMap.set(p.instagram.id, {
        instagram: p.instagram,
        pageId: p.pageId,
        pageName: p.pageName,
        pageToken: p.pageToken,
        isUnifiedLogin: false,
        isStandalone: false,
      });
    }
  } catch (pagesErr) {
    console.warn(`[MetaClient] /me/accounts check note:`, pagesErr.message);
  }

  // 3. Fallback Discovery: Check /me/assigned_pages
  try {
    const assignedPagesRes = await graphRequest(
      `me/assigned_pages?fields=id,name,access_token,instagram_business_account{id,username,name,profile_picture_url,followers_count}&access_token=${encodeURIComponent(userAccessToken)}`
    );
    const assignedPages = assignedPagesRes.data || [];
    for (const p of assignedPages) {
      if (!p.instagram_business_account?.id || accountsMap.has(p.instagram_business_account.id)) continue;
      let igData = p.instagram_business_account;
      if (!igData.username) {
        try {
          const details = await fetchInstagramAccountDetails(igData.id, p.access_token || userAccessToken);
          igData = { ...igData, ...details };
        } catch {}
      }
      accountsMap.set(igData.id, {
        instagram: {
          id: igData.id,
          username: igData.username || `ig_${igData.id}`,
          name: igData.name || igData.username || p.name,
          profilePictureUrl: igData.profile_picture_url || null,
          followersCount: igData.followers_count || 0,
          accountType: "BUSINESS",
        },
        pageId: p.id,
        pageName: p.name,
        pageToken: p.access_token,
        isUnifiedLogin: true,
        isStandalone: false,
      });
    }
  } catch (assignedPagesErr) {
    // Non-critical fallback
  }

  // 4. Fallback Discovery: Meta Business Portfolios /me/businesses (owned_instagram_accounts & instagram_accounts)
  try {
    const businessesRes = await graphRequest(
      `me/businesses?fields=id,name,owned_instagram_accounts{id,username,name,profile_picture_url,followers_count},instagram_accounts{id,username,name,profile_picture_url,followers_count}&access_token=${encodeURIComponent(userAccessToken)}`
    );
    const businesses = businessesRes.data || [];
    for (const biz of businesses) {
      const igAccounts = [
        ...(biz.owned_instagram_accounts?.data || []),
        ...(biz.instagram_accounts?.data || []),
      ];
      for (const ig of igAccounts) {
        if (!ig.id || accountsMap.has(ig.id)) continue;

        let igData = {
          id: ig.id,
          username: ig.username || `ig_${ig.id}`,
          name: ig.name || ig.username || biz.name,
          profilePictureUrl: ig.profile_picture_url || null,
          followersCount: ig.followers_count || 0,
          accountType: "BUSINESS",
        };

        if (!igData.username || !igData.profilePictureUrl) {
          try {
            const details = await fetchInstagramAccountDetails(ig.id, userAccessToken);
            igData = { ...igData, ...details };
          } catch {
            // retain base
          }
        }

        accountsMap.set(ig.id, {
          instagram: igData,
          pageId: null,
          pageName: biz.name || null,
          pageToken: userAccessToken,
          isUnifiedLogin: true,
          isStandalone: true,
        });
      }
    }
  } catch (bizErr) {
    // Non-critical, ignore
  }

  return Array.from(accountsMap.values());
}

/**
 * Retrieves Facebook Pages managed by the user that have a linked Instagram Business/Creator Account.
 */
export async function fetchPagesWithInstagramAccounts(userAccessToken) {
  const fields = [
    "id",
    "name",
    "access_token",
    "instagram_business_account{id,username,name,profile_picture_url}",
  ].join(",");

  const res = await graphRequest(`me/accounts?fields=${fields}&access_token=${userAccessToken}`);
  const pages = res.data || [];

  // Filter and normalize pages that have an active instagram_business_account
  const connected = [];
  for (const p of pages) {
    if (!p.instagram_business_account?.id) continue;

    let instagramData = p.instagram_business_account;
    if (!instagramData.username) {
      try {
        const details = await fetchInstagramAccountDetails(instagramData.id, p.access_token || userAccessToken);
        instagramData = { ...instagramData, ...details };
      } catch {
        // Fallback to minimal data if details fetch is restricted
      }
    }

    connected.push({
      pageId: p.id,
      pageName: p.name,
      pageToken: p.access_token,
      instagram: {
        id: instagramData.id,
        username: instagramData.username || `ig_${instagramData.id}`,
        name: instagramData.name || instagramData.username || p.name,
        profilePictureUrl: instagramData.profile_picture_url || null,
        accountType: "BUSINESS",
      },
    });
  }

  return connected;
}

/**
 * Subscribes a Facebook Page's feed and messages webhooks to the RawReply Meta application.
 * Endpoint: POST https://graph.facebook.com/v21.0/{pageId}/subscribed_apps?subscribed_fields=feed,messages
 */
export async function subscribePageToWebhooks({ pageId, pageAccessToken }) {
  if (!pageId || !pageAccessToken) {
    throw new Error("pageId and pageAccessToken are required to subscribe Facebook Page webhooks");
  }
  const cleanPageToken = sanitizeAndValidateAccessToken(
    pageAccessToken,
    "subscribePageToWebhooks"
  );
  const fields = "feed,messages";
  return metaFetch(
    `${META_GRAPH_BASE_URL}/${pageId}/subscribed_apps?subscribed_fields=${encodeURIComponent(fields)}`,
    {
      method: "POST",
      accessToken: cleanPageToken,
    }
  );
}

/**
 * Unsubscribes a Facebook Page from webhook updates.
 */
export async function unsubscribePageFromWebhooks({ pageId, pageAccessToken }) {
  return graphRequest(`${pageId}/subscribed_apps`, {
    method: "DELETE",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      access_token: pageAccessToken,
    }).toString(),
  });
}

/**
 * Fetches updated Instagram account details.
 * Routes IG* tokens to graph.instagram.com/v21.0/me and EAA* tokens to graph.facebook.com/v21.0/{ig-id}.
 */
export async function fetchInstagramAccountDetails(instagramBusinessId, accessToken) {
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "fetchInstagramAccountDetails");
  const isIgToken = cleanToken.startsWith("IG");
  const fields = isIgToken
    ? "id,user_id,username,name,profile_picture_url,followers_count"
    : "id,username,name,profile_picture_url,followers_count";
  const target = isIgToken ? "me" : instagramBusinessId;
  return metaFetch(`${target}?fields=${fields}`, { accessToken: cleanToken });
}

/**
 * Fetches actual Instagram media (Reels, videos, images, carousel posts) from an authorized account.
 * Automatically routes IG* tokens -> graph.instagram.com and EAA* tokens -> graph.facebook.com.
 */
export async function fetchInstagramMedia({ instagramAccountId, accessToken, after = null, limit = 24 }) {
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "fetchInstagramMedia");
  const isIgToken = cleanToken.startsWith("IG");

  if (!instagramAccountId && !isIgToken) {
    throw new Error("instagramAccountId and accessToken are required to fetch media");
  }

  const fields = [
    "id",
    "caption",
    "media_type",
    "media_url",
    "thumbnail_url",
    "permalink",
    "timestamp",
    "like_count",
    "comments_count",
  ].join(",");

  const buildMediaEndpoint = (target) => {
    const query = new URLSearchParams({
      fields,
      limit: String(limit),
    });
    if (after) {
      query.set("after", after);
    }
    return `${target}/media?${query.toString()}`;
  };

  const primaryTarget = instagramAccountId || "me";
  let json;
  try {
    json = await metaFetch(buildMediaEndpoint(primaryTarget), { accessToken: cleanToken });
  } catch (err) {
    if (isIgToken && primaryTarget !== "me") {
      json = await metaFetch(buildMediaEndpoint("me"), { accessToken: cleanToken });
    } else {
      throw err;
    }
  }

  const rawList = json.data || [];
  const media = rawList.map((item) => ({
    id: item.id,
    mediaType: item.media_type || "IMAGE",
    caption: item.caption || "",
    thumbnailUrl: item.thumbnail_url || item.media_url || null,
    mediaUrl: item.media_url || null,
    permalink: item.permalink || `https://www.instagram.com/p/${item.id}`,
    publishedAt: item.timestamp || null,
    likeCount: item.like_count || 0,
    commentsCount: item.comments_count || 0,
  }));

  return {
    data: media,
    paging: json.paging || null,
  };
}

/**
 * Replies publicly to an Instagram comment.
 * Always targets the top-level comment ID (`parentId || commentId`) so Meta does not reject child comments.
 * Routes IG* tokens to graph.instagram.com/v21.0/{id}/replies
 * and EAA* tokens to graph.facebook.com/v21.0/{id}/replies (never falling back to a Page ID).
 */
export async function replyToInstagramComment({
  commentId,
  parentId = null,
  message,
  accessToken,
}) {
  const targetCommentId = parentId || commentId;
  if (!targetCommentId || !message) {
    throw new Error("commentId, message and accessToken are required to reply to comment");
  }
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "replyToInstagramComment");
  const graphBase = cleanToken.startsWith("IG") ? INSTAGRAM_GRAPH_BASE_URL : META_GRAPH_BASE_URL;

  return metaFetch(`${graphBase}/${targetCommentId}/replies`, {
    method: "POST",
    accessToken: cleanToken,
    timeoutMs: 12000,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      message,
      access_token: cleanToken,
    }).toString(),
  });
}

/**
 * Sends a private Instagram DM in response to a user's comment.
 * Routes IG* tokens to graph.instagram.com/v21.0/me/messages
 * and EAA* tokens to graph.facebook.com/v21.0/me/messages.
 */
export async function sendInstagramPrivateReply({
  commentId,
  message,
  fallbackTextMessage = null,
  accessToken,
  pageId,
  instagramAccountId,
  quickReplies = null,
  tag: _deprecatedTag = null,
  messagingType: _deprecatedMessagingType = null,
}) {
  const finalDmText = truncateToUtf8Bytes(message, META_DM_MAX_UTF8_BYTES);
  if (!commentId || !finalDmText) {
    throw new Error("commentId, non-empty message, and accessToken are required for private reply");
  }
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "sendInstagramPrivateReply");
  const isIgToken = cleanToken.startsWith("IG");

  // IG* tokens hit graph.instagram.com/v21.0/me/messages first (with IG account ID backup).
  // EAA* tokens hit graph.facebook.com/v21.0/{instagramAccountId|pageId}/messages first because
  // /me/messages on graph.facebook.com resolves to the user and fails with Code 100 (subcode 33).
  const candidateTargets = isIgToken
    ? ["me", instagramAccountId]
    : [instagramAccountId, pageId, "me"];
  const targets = [];
  for (const candidate of candidateTargets) {
    if (candidate && !targets.includes(String(candidate))) {
      targets.push(String(candidate));
    }
  }

  const hasQuickReplies = Array.isArray(quickReplies) && quickReplies.length > 0;
  const replyMessagePayload = hasQuickReplies
    ? { text: finalDmText, quick_replies: quickReplies }
    : { text: finalDmText };
  const plainFallbackText = truncateToUtf8Bytes(
    (typeof fallbackTextMessage === "string" && fallbackTextMessage.trim()) || finalDmText,
    META_DM_MAX_UTF8_BYTES
  );

  let lastError = null;

  for (const tid of targets) {
    try {
      const data = await metaFetch(`${tid}/messages`, {
        method: "POST",
        accessToken: cleanToken,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          stripDeprecatedMessageTags({
            recipient: {
              comment_id: commentId,
            },
            message: replyMessagePayload,
          })
        ),
      });

      return {
        recipientId: data.recipient_id,
        messageId: data.message_id || data.id,
        usedTextFallback: false,
      };
    } catch (err) {
      const numCode = Number(err?.code);
      const numSubcode = Number(err?.subcode);
      const lowerMsg = String(err?.message || "").toLowerCase();
      const isWrongObjectOrEndpoint =
        numSubcode === 33 ||
        lowerMsg.includes("does not exist") ||
        lowerMsg.includes("unsupported post request");
      const isCommentIneligible =
        (numCode === 100 &&
          !isWrongObjectOrEndpoint &&
          lowerMsg.includes("invalid for a private reply")) ||
        numCode === 1772111;

      const isNonRetryableCommentError =
        isCommentIneligible ||
        err?.isTokenExpired ||
        err?.isWindowClosed ||
        isMetaRateLimitError(err);

      const isClient400 = Number(err?.status) >= 400 && Number(err?.status) < 500;
      if (
        hasQuickReplies &&
        !isWrongObjectOrEndpoint &&
        !err?.isTokenExpired &&
        !err?.isWindowClosed &&
        !isMetaRateLimitError(err) &&
        (isClient400 || !isNonRetryableCommentError)
      ) {
        try {
          const fallbackData = await metaFetch(`${tid}/messages`, {
            method: "POST",
            accessToken: cleanToken,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              stripDeprecatedMessageTags({
                recipient: {
                  comment_id: commentId,
                },
                message: {
                  text: plainFallbackText,
                },
              })
            ),
          });
          return {
            recipientId: fallbackData.recipient_id,
            messageId: fallbackData.message_id || fallbackData.id,
            usedTextFallback: true,
          };
        } catch (fallbackErr) {
          lastError = fallbackErr;
          if (isNonRetryableCommentError) throw fallbackErr;
          continue;
        }
      }
      lastError = err;
      if (isNonRetryableCommentError) {
        throw err;
      }
    }
  }

  throw lastError || new Error("Failed to send private reply on all Meta Graph endpoints");
}

/**
 * Sends a direct message to an Instagram user thread.
 * Routes IG* tokens to graph.instagram.com/v21.0/me/messages
 * and EAA* tokens to graph.facebook.com/v21.0/{targetId}/messages.
 */
export async function sendInstagramDirectMessage({
  recipientId,
  message,
  accessToken,
  pageId,
  instagramAccountId,
  buttonUrl = null,
  buttonTitle = "Open Link",
  tag: _deprecatedTag = null,
  messagingType: _deprecatedMessagingType = null,
}) {
  const safeMessage = truncateToUtf8Bytes(message, META_DM_MAX_UTF8_BYTES);
  if (!recipientId || !safeMessage) {
    throw new Error("recipientId, non-empty message, and accessToken are required for direct message");
  }
  const cleanToken = sanitizeAndValidateAccessToken(accessToken, "sendInstagramDirectMessage");
  const targetId = cleanToken.startsWith("IG") ? "me" : (pageId || instagramAccountId || "me");

  if (buttonUrl) {
    try {
      const btnData = await metaFetch(`${targetId}/messages`, {
        method: "POST",
        accessToken: cleanToken,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          stripDeprecatedMessageTags({
            recipient: {
              id: recipientId,
            },
            message: {
              attachment: {
                type: "template",
                payload: {
                  template_type: "button",
                  text: truncateToUtf8Bytes(safeMessage, 640),
                  buttons: [
                    {
                      type: "web_url",
                      url: buttonUrl,
                      title: String(buttonTitle || "Open Link").slice(0, 20),
                    },
                  ],
                },
              },
            },
          })
        ),
      });
      return btnData;
    } catch {
      // Fall back to plain text DM with URL if button template is unsupported
    }
  }

  const rawFallbackText =
    buttonUrl && !safeMessage.includes(buttonUrl)
      ? `${safeMessage}\n\n${buttonUrl}`
      : safeMessage;
  const fallbackText = truncateToUtf8Bytes(rawFallbackText, META_DM_MAX_UTF8_BYTES);

  const data = await metaFetch(`${targetId}/messages`, {
    method: "POST",
    accessToken: cleanToken,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      stripDeprecatedMessageTags({
        recipient: {
          id: recipientId,
        },
        message: {
          text: fallbackText,
        },
      })
    ),
  });

  return {
    recipientId: data.recipient_id,
    messageId: data.message_id,
  };
}

/**
 * Retrieves all Facebook Pages managed by the authorized user.
 * Meta Endpoint: GET /me/accounts?fields=id,name,access_token,category,tasks,picture{url},fan_count,link
 */
export async function fetchUserFacebookPages(userAccessToken) {
  if (!userAccessToken) {
    throw new Error("userAccessToken is required to fetch Facebook Pages");
  }

  const fields = [
    "id",
    "name",
    "access_token",
    "category",
    "tasks",
    "picture{url}",
    "fan_count",
    "link",
  ].join(",");

  const res = await graphRequest(`me/accounts?fields=${fields}&access_token=${encodeURIComponent(userAccessToken)}`);
  const rawPages = res.data || [];

  return rawPages.map((p) => ({
    pageId: p.id,
    pageName: p.name,
    pageToken: p.access_token,
    category: p.category || "Facebook Page",
    profilePictureUrl: p.picture?.data?.url || null,
    fanCount: p.fan_count || 0,
    link: p.link || `https://www.facebook.com/${p.id}`,
    tasks: p.tasks || [],
  }));
}

/**
 * Fetches real published posts from a Facebook Page.
 * Meta Endpoint: GET /{page-id}/published_posts or /{page-id}/feed
 */
export async function fetchFacebookPagePosts({ pageId, pageAccessToken, after = null, limit = 24 }) {
  if (!pageId || !pageAccessToken) {
    throw new Error("pageId and pageAccessToken are required to fetch Facebook posts");
  }

  const fields = [
    "id",
    "message",
    "story",
    "created_time",
    "permalink_url",
    "full_picture",
    "shares",
  ].join(",");

  let endpoint = `${pageId}/published_posts?fields=${fields}&limit=${limit}&access_token=${encodeURIComponent(pageAccessToken)}`;
  if (after) {
    endpoint += `&after=${encodeURIComponent(after)}`;
  }

  let res;
  try {
    res = await graphRequest(endpoint);
  } catch {
    // Fallback to feed if published_posts is restricted
    endpoint = `${pageId}/feed?fields=${fields}&limit=${limit}&access_token=${encodeURIComponent(pageAccessToken)}`;
    if (after) endpoint += `&after=${encodeURIComponent(after)}`;
    res = await graphRequest(endpoint);
  }

  const rawList = res.data || [];
  const posts = rawList.map((item) => ({
    id: item.id,
    mediaType: "POST",
    caption: item.message || item.story || "Facebook Post",
    thumbnailUrl: item.full_picture || null,
    mediaUrl: item.full_picture || null,
    permalink: item.permalink_url || `https://www.facebook.com/${item.id}`,
    publishedAt: item.created_time || null,
    likeCount: item.shares?.count || 0,
    commentsCount: 0,
  }));

  return {
    data: posts,
    paging: res.paging || null,
  };
}

/**
 * Replies publicly to a Facebook Page comment.
 * Meta Endpoint: POST https://graph.facebook.com/v21.0/{comment-id}/comments
 * Payload: { message: "..." } authenticated with Page Access Token.
 */
export async function replyToFacebookComment({ commentId, message, pageAccessToken }) {
  const finalPublicReply = typeof message === "string" ? message.trim() : "";
  if (!commentId || !finalPublicReply || !pageAccessToken) {
    throw new Error("commentId, non-empty message, and pageAccessToken are required to reply to Facebook comment");
  }
  const cleanPageToken = sanitizeAndValidateAccessToken(
    pageAccessToken,
    "replyToFacebookComment"
  );

  return metaFetch(`${META_GRAPH_BASE_URL}/${commentId}/comments`, {
    method: "POST",
    accessToken: cleanPageToken,
    timeoutMs: 12000,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: finalPublicReply,
    }),
  });
}

/**
 * Sends a plain-text private Facebook Messenger reply to a Page comment.
 * Meta Endpoint: POST https://graph.facebook.com/v21.0/{page-id}/messages
 * Payload: { recipient: { comment_id: "..." }, message: { text: "..." } }
 * Always omits Instagram-only quick_replies on Facebook private replies.
 */
export async function sendFacebookPrivateReply({
  commentId,
  message,
  pageAccessToken,
  pageId,
}) {
  const finalDmText = truncateToUtf8Bytes(message, META_DM_MAX_UTF8_BYTES);
  if (!commentId || !finalDmText) {
    throw new Error("commentId, non-empty message, and pageAccessToken are required for Facebook private reply");
  }
  const cleanToken = sanitizeAndValidateAccessToken(pageAccessToken, "sendFacebookPrivateReply");
  const targetId = pageId || "me";

  const data = await metaFetch(`${META_GRAPH_BASE_URL}/${targetId}/messages`, {
    method: "POST",
    accessToken: cleanToken,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      recipient: {
        comment_id: commentId,
      },
      message: {
        text: finalDmText,
      },
    }),
  });

  return {
    recipientId: data.recipient_id,
    messageId: data.message_id,
    usedTextFallback: false,
  };
}

/**
 * Sends a direct Facebook Messenger message to a user.
 * Meta Endpoint: POST /{page-id}/messages with recipient: { id: "..." }
 */
export async function sendFacebookDirectMessage({
  recipientId,
  message,
  pageAccessToken,
  pageId,
  buttonUrl = null,
  buttonTitle = "Open Link",
}) {
  const safeMessage = truncateToUtf8Bytes(message, META_DM_MAX_UTF8_BYTES);
  if (!recipientId || !safeMessage) {
    throw new Error("recipientId, non-empty message, and pageAccessToken are required for Facebook direct message");
  }
  const cleanToken = sanitizeAndValidateAccessToken(pageAccessToken, "sendFacebookDirectMessage");
  const targetId = pageId || "me";

  if (buttonUrl) {
    try {
      const btnData = await metaFetch(`${targetId}/messages`, {
        method: "POST",
        accessToken: cleanToken,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: {
            id: recipientId,
          },
          message: {
            attachment: {
              type: "template",
              payload: {
                template_type: "button",
                text: truncateToUtf8Bytes(safeMessage, 640),
                buttons: [
                  {
                    type: "web_url",
                    url: buttonUrl,
                    title: String(buttonTitle || "Open Link").slice(0, 20),
                  },
                ],
              },
            },
          },
        }),
      });
      return {
        recipientId: btnData.recipient_id,
        messageId: btnData.message_id,
      };
    } catch {
      // Fall back to plain text DM with URL if button template is unsupported
    }
  }

  const rawFallbackText =
    buttonUrl && !safeMessage.includes(buttonUrl)
      ? `${safeMessage}\n\n${buttonUrl}`
      : safeMessage;
  const fallbackText = truncateToUtf8Bytes(rawFallbackText, META_DM_MAX_UTF8_BYTES);

  const data = await metaFetch(`${targetId}/messages`, {
    method: "POST",
    accessToken: cleanToken,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      recipient: {
        id: recipientId,
      },
      message: {
        text: fallbackText,
      },
    }),
  });

  return {
    recipientId: data.recipient_id,
    messageId: data.message_id,
  };
}

