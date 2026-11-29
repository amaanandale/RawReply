import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getEncryptionKey } from "../crypto/encryption.js";
import {
  META_OAUTH_DIALOG_URL,
  META_DEFAULT_APP_ID,
  META_DEFAULT_CONFIG_ID,
  REQUIRED_META_SCOPES,
  FACEBOOK_PAGE_SCOPES,
  getMetaRedirectUri,
  getFacebookRedirectUri,
  INSTAGRAM_OAUTH_DIALOG_URL,
  getInstagramRedirectUri,
} from "./constants.js";

const DATA_DIR = process.env.VERCEL
  ? path.join("/tmp", "data")
  : path.join(process.cwd(), "data");
const OAUTH_STATE_FILE = path.join(DATA_DIR, "oauth_states.json");

export const STATE_COOKIE_NAME = "rawreply_meta_oauth_state";
export const DEFAULT_OAUTH_TTL_MS = 10 * 60 * 1000; // 10 minutes

// In-memory cache for fast lookup
const stateCache = new Map();

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadPersistedStates() {
  try {
    ensureDataDir();
    if (fs.existsSync(OAUTH_STATE_FILE)) {
      const raw = fs.readFileSync(OAUTH_STATE_FILE, "utf8");
      const data = JSON.parse(raw);
      const now = Date.now();
      for (const [k, v] of Object.entries(data)) {
        if (v && v.expiresAt > now) {
          stateCache.set(k, v);
        }
      }
    }
  } catch (err) {
    // Non-blocking fallback to in-memory store
  }
}

// Initial load
loadPersistedStates();

function persistStates() {
  try {
    ensureDataDir();
    const now = Date.now();
    const serialized = {};
    for (const [k, v] of stateCache.entries()) {
      if (v.expiresAt > now) {
        serialized[k] = v;
      }
    }
    fs.writeFileSync(OAUTH_STATE_FILE, JSON.stringify(serialized, null, 2), "utf8");
  } catch {
    // Non-blocking in serverless/read-only environments
  }
}

/**
 * Server-side storage for active OAuth states.
 * Enforces single-use invalidation, TTL cleanup, and tamper protection.
 */
export const oauthStateStore = {
  save(record) {
    stateCache.set(record.state, record);
    persistStates();
  },
  get(state) {
    if (!state) return null;
    let record = stateCache.get(state);
    if (!record) {
      loadPersistedStates();
      record = stateCache.get(state);
    }
    return record || null;
  },
  markUsed(state) {
    const record = this.get(state);
    if (record) {
      record.used = true;
      record.usedAt = Date.now();
      stateCache.set(state, record);
      persistStates();
    }
  },
  delete(state) {
    stateCache.delete(state);
    persistStates();
  },
  clear() {
    stateCache.clear();
    try {
      if (fs.existsSync(OAUTH_STATE_FILE)) {
        fs.unlinkSync(OAUTH_STATE_FILE);
      }
    } catch {
      // ignore
    }
  },
};

/**
 * Generates a cryptographically secure random state and associated signed HTTP-only cookie.
 * - Encodes organizationId, userId, platform, returnTo, and popup in a signed state token.
 * - Registered in server-side state registry with 10-minute TTL.
 * - Signed with HMAC-SHA256 so cross-site cookie drops never cause 401 errors.
 */
export function generateSecureOAuthState({
  organizationId,
  userId,
  ttlMs = DEFAULT_OAUTH_TTL_MS,
  redirectUri,
  platform = "instagram",
  returnTo = "/dashboard",
  popup = false,
}) {
  if (!organizationId) {
    throw new Error("organizationId is required to generate OAuth state");
  }

  const now = Date.now();
  const expiresAt = now + ttlMs;

  const payloadObj = {
    organizationId,
    userId: userId || null,
    platform,
    returnTo: returnTo || "/dashboard",
    popup: Boolean(popup),
    iat: now,
    exp: expiresAt,
    nonce: crypto.randomBytes(16).toString("hex"),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getEncryptionKey())
    .update(payloadB64)
    .digest("hex");
  const signedStateToken = `${payloadB64}.${sig}`;

  // Record in server-side storage for single-use replay prevention
  const stateRecord = {
    state: signedStateToken,
    organizationId,
    userId: userId || null,
    platform,
    returnTo: returnTo || "/dashboard",
    popup: Boolean(popup),
    createdAt: now,
    expiresAt,
    used: false,
  };
  oauthStateStore.save(stateRecord);

  const isSecure =
    process.env.NODE_ENV === "production" ||
    (redirectUri && redirectUri.startsWith("https://"));

  return {
    state: signedStateToken,
    platform,
    cookieName: STATE_COOKIE_NAME,
    cookieValue: signedStateToken,
    cookieOptions: {
      httpOnly: true,
      secure: Boolean(isSecure),
      sameSite: "lax",
      path: "/",
      maxAge: Math.floor(ttlMs / 1000), // 600 seconds
    },
    expiresAt,
  };
}

/**
 * Constructs the Instagram Unified Login authorization URL (https://www.facebook.com/dialog/oauth).
 * Configures the dialog for Meta's Instagram API with Unified Login onboarding:
 * - client_id: process.env.META_APP_ID (1531237922145783)
 * - config_id: process.env.META_CONFIG_ID || '3069610816721440'
 * - redirect_uri: process.env.META_REDIRECT_URI || 'https://rawreply.vercel.app/api/auth/meta/callback'
 * - response_type: 'code'
 * - override_default_response_type: 'true'
 * - display: 'popup'
 * - prompt: 'login' (REQUIRED so Meta displays "Log in with Instagram" instead of auto-continuing Facebook)
 * - state: signed state token with { organizationId, userId, platform: 'instagram' }
 * - Do NOT include scope or INSTAGRAM_APP_ID here.
 */
export function buildInstagramUnifiedLoginUrl({
  state,
  req,
  clientId,
  configId,
  redirectUri,
}) {
  if (!state) {
    throw new Error("state is required to construct Instagram Unified Login URL");
  }

  const resolvedClientId =
    clientId || process.env.META_APP_ID || META_DEFAULT_APP_ID;
  const resolvedConfigId =
    configId !== undefined && configId !== "" && configId !== "none"
      ? configId
      : (process.env.META_CONFIG_ID || "3069610816721440");
  const resolvedRedirectUri =
    redirectUri || getMetaRedirectUri(req) || "https://rawreply.vercel.app/api/auth/meta/callback";

  const params = new URLSearchParams({
    client_id: String(resolvedClientId).trim(),
    config_id: String(resolvedConfigId).trim(),
    redirect_uri: resolvedRedirectUri,
    response_type: "code",
    override_default_response_type: "true",
    display: "popup",
    prompt: "login",
    state,
  });

  return `${META_OAUTH_DIALOG_URL}?${params.toString()}`;
}

/**
 * Constructs the Facebook Page Login authorization URL (https://www.facebook.com/dialog/oauth).
 * - Base URL: https://www.facebook.com/dialog/oauth
 * - If process.env.META_FB_PAGE_CONFIG_ID is set, pass config_id and override_default_response_type: 'true' (no scope).
 *   Otherwise pass scope: 'public_profile,pages_show_list,pages_read_engagement,pages_manage_engagement,pages_messaging'.
 * - Pass client_id, redirect_uri, response_type: 'code', display: 'popup', and signed state with platform: 'facebook_page'.
 */
export function buildFacebookLoginUrl({
  state,
  req,
  clientId,
  redirectUri,
}) {
  if (!state) {
    throw new Error("state is required to construct Facebook Login URL");
  }

  const resolvedClientId =
    clientId || process.env.META_APP_ID || META_DEFAULT_APP_ID;
  const resolvedRedirectUri =
    redirectUri || getFacebookRedirectUri(req) || "https://rawreply.vercel.app/api/auth/facebook/callback";

  const params = new URLSearchParams({
    client_id: String(resolvedClientId).trim(),
    redirect_uri: resolvedRedirectUri,
    response_type: "code",
    display: "popup",
    state,
  });

  const fbConfigId = process.env.META_FB_PAGE_CONFIG_ID;
  if (fbConfigId && fbConfigId !== "none" && fbConfigId.trim() !== "") {
    params.set("config_id", fbConfigId.trim());
    params.set("override_default_response_type", "true");
  } else {
    params.set(
      "scope",
      "public_profile,pages_show_list,pages_read_engagement,pages_manage_engagement,pages_messaging"
    );
  }

  return `${META_OAUTH_DIALOG_URL}?${params.toString()}`;
}

/**
 * Constructs the Instagram Direct Login authorization URL (instagram.com/oauth/authorize).
 * Requests Instagram Business permissions: basic, manage_comments, manage_messages.
 */
export function buildInstagramDirectLoginUrl({
  state,
  req,
  clientId,
  redirectUri,
}) {
  if (!state) {
    throw new Error("state is required to construct Instagram Direct Login URL");
  }

  const resolvedClientId =
    clientId ||
    process.env.INSTAGRAM_APP_ID;

  if (!resolvedClientId) {
    return null;
  }

  const resolvedRedirectUri =
    redirectUri || getInstagramRedirectUri(req);

  const scopes = [
    "instagram_business_basic",
    "instagram_business_manage_comments",
    "instagram_business_manage_messages",
  ].join(",");

  const params = new URLSearchParams({
    client_id: resolvedClientId,
    redirect_uri: resolvedRedirectUri,
    response_type: "code",
    scope: scopes,
    state,
  });

  return `${INSTAGRAM_OAUTH_DIALOG_URL}?${params.toString()}`;
}

/**
 * Constructs the Meta Unified Login authorization URL dynamically using URLSearchParams.
 * Dispatches to buildInstagramUnifiedLoginUrl or buildFacebookLoginUrl based on platform.
 */
export function buildMetaUnifiedLoginUrl({
  state,
  req,
  clientId,
  configId,
  redirectUri,
  platform = "instagram",
}) {
  if (platform === "facebook" || platform === "facebook_page") {
    return buildFacebookLoginUrl({ state, req, clientId, redirectUri });
  }
  return buildInstagramUnifiedLoginUrl({ state, req, clientId, configId, redirectUri });
}

/**
 * Validates and consumes an OAuth state from the callback request.
 * Decodes { organizationId, userId, platform } directly from the verified signed stateParam token
 * so cross-site cookie drops never cause 401 errors.
 */
export async function validateAndConsumeOAuthState({
  stateParam,
  cookieValue,
  sessionOrgId,
  sessionUser,
  maxAgeMs = DEFAULT_OAUTH_TTL_MS,
}) {
  // 1. Missing callback parameter
  if (!stateParam) {
    return {
      valid: false,
      error: "Missing state parameter in Meta callback",
      code: "missing_state",
    };
  }

  // 2. Direct cryptographic verification of signed stateParam token
  if (stateParam.includes(".")) {
    const parts = stateParam.split(".");
    if (parts.length === 2) {
      const [payloadB64, sig] = parts;
      try {
        const expectedSig = crypto
          .createHmac("sha256", getEncryptionKey())
          .update(payloadB64)
          .digest("hex");

        const sigBuf = Buffer.from(sig, "hex");
        const expSigBuf = Buffer.from(expectedSig, "hex");

        if (
          sigBuf.length === expSigBuf.length &&
          crypto.timingSafeEqual(sigBuf, expSigBuf)
        ) {
          const raw = Buffer.from(payloadB64, "base64url").toString("utf8");
          const payloadObj = JSON.parse(raw);
          const now = Date.now();

          // Expiry check
          if (now > payloadObj.exp || (now - payloadObj.iat > maxAgeMs)) {
            return {
              valid: false,
              error: "OAuth state has expired (exceeded 10 minutes)",
              code: "expired_state",
            };
          }

          // Single-use replay prevention check
          const serverRecord = oauthStateStore.get(stateParam);
          if (serverRecord && serverRecord.used) {
            return {
              valid: false,
              error: "OAuth state has already been used (replay attack prevented)",
              code: "reused_state",
            };
          }
          oauthStateStore.markUsed(stateParam);

          return {
            valid: true,
            organizationId: payloadObj.organizationId || payloadObj.orgId,
            userId: payloadObj.userId || payloadObj.uId,
            platform: payloadObj.platform || "instagram",
            returnTo: payloadObj.returnTo || "/dashboard/accounts",
            popup: Boolean(payloadObj.popup),
            state: stateParam,
          };
        }
      } catch (err) {
        console.warn("[OAuthState] Error verifying signed stateParam:", err.message);
      }
    }
  }

  // 3. Fallback to server-side registry if cross-origin redirect omitted cookie
  if (!cookieValue) {
    const serverRecord = oauthStateStore.get(stateParam);
    const now = Date.now();
    if (serverRecord && now <= serverRecord.expiresAt && !serverRecord.used) {
      oauthStateStore.markUsed(stateParam);
      return {
        valid: true,
        organizationId: serverRecord.organizationId,
        userId: serverRecord.userId,
        platform: serverRecord.platform || "instagram",
        returnTo: serverRecord.returnTo || "/dashboard/accounts",
        popup: Boolean(serverRecord.popup),
        state: stateParam,
      };
    }
    return {
      valid: false,
      error: "Missing OAuth state cookie",
      code: "missing_state_cookie",
    };
  }

  // 4. Fallback cookie cryptographic signature verification (for legacy tokens)
  let cookieData;
  try {
    const raw = Buffer.from(cookieValue, "base64url").toString("utf8");
    const { payload, sig } = JSON.parse(raw);
    const expectedSig = crypto
      .createHmac("sha256", getEncryptionKey())
      .update(payload)
      .digest("hex");

    const sigBuf = Buffer.from(sig, "hex");
    const expectedSigBuf = Buffer.from(expectedSig, "hex");

    if (
      sigBuf.length !== expectedSigBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedSigBuf)
    ) {
      return {
        valid: false,
        error: "Invalid state signature (tampered cookie)",
        code: "invalid_state_signature",
      };
    }

    cookieData = JSON.parse(payload);
  } catch (err) {
    return {
      valid: false,
      error: `Malformed OAuth state cookie: ${err.message}`,
      code: "malformed_state_cookie",
    };
  }

  // 5. Constant-time comparison between callback state and cookie state
  const paramBuf = Buffer.from(stateParam);
  const cookieBuf = Buffer.from(cookieData.state || "");
  if (
    paramBuf.length !== cookieBuf.length ||
    !crypto.timingSafeEqual(paramBuf, cookieBuf)
  ) {
    return {
      valid: false,
      error: "Mismatched OAuth state parameter",
      code: "mismatched_state",
    };
  }

  // 6. Check cookie expiration (10 minutes)
  const now = Date.now();
  if (now > cookieData.exp || now - cookieData.iat > maxAgeMs) {
    return {
      valid: false,
      error: "OAuth state has expired (exceeded 10 minutes)",
      code: "expired_state",
    };
  }

  // 7. Server-side store verification
  const serverRecord = oauthStateStore.get(stateParam);
  if (!serverRecord) {
    return {
      valid: false,
      error: "OAuth state not found on server or expired",
      code: "state_not_found",
    };
  }

  // 8. Prevent state reuse
  if (serverRecord.used) {
    return {
      valid: false,
      error: "OAuth state has already been used (replay attack prevented)",
      code: "reused_state",
    };
  }

  // 9. Server record expiry check
  if (now > serverRecord.expiresAt) {
    return {
      valid: false,
      error: "OAuth state has expired on server",
      code: "expired_state",
    };
  }

  // 10. Consume the state immediately to prevent reuse
  oauthStateStore.markUsed(stateParam);

  // 11. Organization isolation check
  if (sessionOrgId && sessionOrgId !== cookieData.orgId) {
    return {
      valid: false,
      error: `Organization isolation violation: current session (${sessionOrgId}) does not match authorized target (${cookieData.orgId})`,
      code: "unauthorized_organization",
    };
  }

  // 12. User identity check (if sessionUser provided)
  if (sessionUser && cookieData.uId && sessionUser.id !== cookieData.uId) {
    return {
      valid: false,
      error: `User identity mismatch: session user (${sessionUser.id}) does not match authorization initiator (${cookieData.uId})`,
      code: "unauthorized_user",
    };
  }

  return {
    valid: true,
    organizationId: cookieData.orgId,
    userId: cookieData.uId,
    platform: cookieData.platform || serverRecord?.platform || "instagram",
    returnTo: serverRecord?.returnTo || cookieData.returnTo || "/dashboard",
    popup: Boolean(cookieData.popup || serverRecord?.popup),
    state: stateParam,
  };
}

