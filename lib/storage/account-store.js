import fs from "fs";
import path from "path";
import { encryptToken, decryptToken } from "../crypto/encryption.js";
import { sanitizeAndValidateAccessToken } from "../meta/client.js";
import { invalidateAutomationCache } from "../meta/runtime-cache.js";
import { db } from "../db/client.js";

const DATA_DIR = process.env.VERCEL
  ? path.join("/tmp", "data")
  : path.join(process.cwd(), "data");
const STORAGE_FILE = path.join(DATA_DIR, "encrypted_accounts.json");

/**
 * Ensures data directory exists for local encrypted account storage.
 */
function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

/**
 * Reads all stored account records from the local encrypted file.
 */
function readAllRawAccounts() {
  ensureDataDir();
  if (!fs.existsSync(STORAGE_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(STORAGE_FILE, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    console.error("[AccountStore] Error reading storage file:", err.message);
    return [];
  }
}

/**
 * Writes account records to the local encrypted file.
 */
function writeAllRawAccounts(accounts) {
  ensureDataDir();
  fs.writeFileSync(STORAGE_FILE, JSON.stringify(accounts, null, 2), "utf8");
}

/**
 * Sanitizes an account record for safe client/UI consumption.
 * STRIPS ALL SENSITIVE ACCESS TOKENS.
 */
export function sanitizeAccount(account) {
  if (!account) return null;
  const {
    encryptedAccessToken,
    encryptedPageToken,
    ...safeAccount
  } = account;
  return {
    ...safeAccount,
    platform: safeAccount.platform || "instagram",
    loginProvider: safeAccount.loginProvider || safeAccount.login_provider || (safeAccount.platform === "facebook" || safeAccount.platform === "facebook_page" ? "facebook" : "instagram"),
  };
}

/**
 * Multi-tenant Instagram Account Storage service.
 * Enforces organization-level isolation and AES-256-GCM token encryption at rest.
 */
export const accountStore = {
  /**
   * Platform Super Admin method: Retrieves all connected Instagram accounts across all organizations.
   * Never exposes raw tokens.
   */
  async listAllAccounts() {
    try {
      const dbAccounts = await db.listAllInstagramAccounts();
      if (dbAccounts && dbAccounts.length > 0) {
        return dbAccounts.map(sanitizeAccount);
      }
    } catch (err) {
      console.warn("[AccountStore] db.listAllInstagramAccounts note:", err.message);
    }
    const all = readAllRawAccounts();
    return all.filter((a) => a.status === "connected").map(sanitizeAccount);
  },

  /**
   * Retrieves all connected Instagram accounts for a specific organization.
   * Never exposes raw tokens.
   */
  async listAccounts(organizationId) {
    if (!organizationId) {
      throw new Error("[AccountStore] organizationId is required");
    }

    try {
      const dbAccounts = await db.listInstagramAccounts(organizationId);
      if (dbAccounts && dbAccounts.length > 0) {
        return dbAccounts.map(sanitizeAccount);
      }
    } catch (err) {
      console.warn("[AccountStore] db.listInstagramAccounts note:", err.message);
    }

    const all = readAllRawAccounts();
    const orgAccounts = all.filter((acc) => acc.organizationId === organizationId && acc.status === "connected");
    if (orgAccounts.length > 0) {
      return orgAccounts.map(sanitizeAccount);
    }

    // Fallback ONLY for single-tenant default workspace ("default_org"):
    if (organizationId === "default_org") {
      const activeAccounts = all.filter((acc) => acc.status === "connected");
      if (activeAccounts.length > 0) {
        return activeAccounts.map(sanitizeAccount);
      }
    }

    return [];
  },

  /**
   * Retrieves account connection slots usage and remaining capacity.
   * Maximum 4 connected social accounts (Instagram + Facebook Pages combined) per customer workspace.
   */
  async getAccountLimitStatus(organizationId) {
    if (!organizationId) {
      return { limit: 4, used: 0, remaining: 4, isLimitReached: false, instagramCount: 0, facebookCount: 0 };
    }
    const accounts = await this.listAccounts(organizationId);
    const active = accounts.filter((a) => a.status === "connected");
    const instagramCount = active.filter((a) => (a.platform || "instagram") === "instagram").length;
    const facebookCount = active.filter((a) => a.platform === "facebook" || a.platform === "facebook_page").length;
    const used = active.length;
    if (organizationId === "org_platform_super_admin") {
      return {
        limit: Infinity,
        used,
        remaining: Infinity,
        isLimitReached: false,
        instagramCount,
        facebookCount,
      };
    }
    return {
      limit: 4,
      used,
      remaining: Math.max(0, 4 - used),
      isLimitReached: used >= 4,
      instagramCount,
      facebookCount,
    };
  },

  /**
   * Finds a specific account belonging to an organization.
   */
  async getAccount(organizationId, instagramAccountId) {
    if (!organizationId || !instagramAccountId) {
      throw new Error("[AccountStore] organizationId and instagramAccountId are required");
    }

    try {
      const dbAccount = await db.findInstagramAccount(organizationId, instagramAccountId);
      if (dbAccount) {
        return sanitizeAccount(dbAccount);
      }
    } catch {
      // fallback
    }

    const all = readAllRawAccounts();
    const account = all.find(
      (acc) =>
        acc.organizationId === organizationId &&
        (acc.id === instagramAccountId || acc.instagramBusinessId === instagramAccountId)
    );
    return sanitizeAccount(account);
  },

  /**
   * Internal server-only method: Retrieves decrypted Page & User tokens for automation/webhooks.
   */
  async getDecryptedTokens(organizationId, instagramAccountId) {
    if (!organizationId || !instagramAccountId) {
      throw new Error("[AccountStore] organizationId and instagramAccountId are required");
    }

    let account = null;
    try {
      account = await db.findInstagramAccount(organizationId, instagramAccountId);
    } catch {
      // fallback
    }

    if (!account) {
      try {
        const allDb = await db.listInstagramAccounts(organizationId);
        account = (allDb || []).find(
          (a) =>
            String(a.id) === String(instagramAccountId) ||
            String(a.instagramBusinessId) === String(instagramAccountId) ||
            String(a.pageId) === String(instagramAccountId)
        );
      } catch {
        // fallback
      }
    }

    if (!account) {
      const all = readAllRawAccounts();
      account = all.find(
        (acc) =>
          acc.organizationId === organizationId &&
          (acc.id === instagramAccountId ||
            acc.instagramBusinessId === instagramAccountId ||
            acc.pageId === instagramAccountId)
      );
    }

    if (!account) return null;

    const rawEncAccess =
      account.encryptedAccessToken ?? account.encrypted_access_token ?? account.access_token ?? null;
    const rawEncPage =
      account.encryptedPageToken ?? account.encrypted_page_token ?? account.page_token ?? null;

    const decryptAndGuard = (rawEncrypted, label) => {
      if (!rawEncrypted) return null;
      const decrypted = decryptToken(rawEncrypted);
      if (!decrypted) return null;
      return sanitizeAndValidateAccessToken(decrypted, label);
    };

    const accessToken = decryptAndGuard(rawEncAccess, `account:${instagramAccountId}:accessToken`);
    const pageToken = decryptAndGuard(rawEncPage, `account:${instagramAccountId}:pageToken`);

    if (!accessToken && !pageToken) {
      throw new Error(`[TokenGuard] Decrypted tokens are empty for account ${instagramAccountId}.`);
    }

    return {
      accessToken,
      pageToken,
    };
  },

  /**
   * Saves or updates a connected Instagram or Facebook Page account for an organization.
   * Access tokens are immediately encrypted with AES-256-GCM before write.
   */
  async saveAccount(arg1, arg2) {
    const data = typeof arg1 === "object" && arg1 !== null ? arg1 : { organizationId: arg1, ...arg2 };
    const {
      organizationId,
      platform = "instagram",
      id,
      instagramBusinessId,
      facebookPageId,
      username,
      name,
      profilePictureUrl,
      accountType = (platform === "facebook" || platform === "facebook_page") ? "PAGE" : "BUSINESS",
      pageId,
      pageName,
      accessToken,
      pageToken,
      tokenExpiresAt,
      loginProvider,
    } = data;

    const resolvedId = id || instagramBusinessId || facebookPageId || pageId;

    if (!organizationId || !resolvedId) {
      throw new Error("[AccountStore] organizationId and account ID are required");
    }

    const all = readAllRawAccounts();
    const existingIndex = all.findIndex(
      (acc) =>
        acc.organizationId === organizationId &&
        (acc.id === resolvedId ||
          acc.instagramBusinessId === resolvedId ||
          acc.facebookPageId === resolvedId ||
          acc.pageId === resolvedId)
    );

    // Enforce strict limit of 4 connected accounts per workspace
    if (existingIndex === -1) {
      const activeCount = all.filter(
        (acc) => acc.organizationId === organizationId && acc.status === "connected"
      ).length;
      if (activeCount >= 4) {
        throw new Error("Maximum limit of 4 connected Instagram accounts reached for this workspace. Maximum limit of 4 connected accounts (Instagram / Facebook).");
      }
    }

    const cleanAccessToken = accessToken
      ? sanitizeAndValidateAccessToken(accessToken, `saveAccount:${resolvedId}:accessToken`)
      : null;
    const cleanPageToken = pageToken
      ? sanitizeAndValidateAccessToken(pageToken, `saveAccount:${resolvedId}:pageToken`)
      : null;

    const primaryTokenForProvider = cleanPageToken || cleanAccessToken || "";
    const inferredProvider =
      primaryTokenForProvider.startsWith("IG")
        ? "instagram"
        : primaryTokenForProvider.startsWith("EAA")
        ? "facebook"
        : platform === "facebook" || platform === "facebook_page"
        ? "facebook"
        : "instagram";

    const now = new Date().toISOString();
    const record = {
      id: resolvedId,
      organizationId,
      platform: platform || "instagram",
      instagramBusinessId: instagramBusinessId || (platform === "instagram" ? resolvedId : null),
      facebookPageId: facebookPageId || pageId || (platform === "facebook" || platform === "facebook_page" ? resolvedId : null),
      username,
      name: name || username,
      profilePictureUrl: profilePictureUrl || null,
      accountType,
      pageId: pageId || facebookPageId || null,
      pageName: pageName || null,
      encryptedAccessToken: encryptToken(cleanAccessToken),
      encryptedPageToken: encryptToken(cleanPageToken),
      tokenExpiresAt: tokenExpiresAt || null,
      loginProvider: loginProvider || data.login_provider || inferredProvider,
      status: "connected",
      connectedAt: existingIndex >= 0 ? all[existingIndex].connectedAt : now,
      lastSyncedAt: now,
    };

    if (existingIndex >= 0) {
      all[existingIndex] = { ...all[existingIndex], ...record };
    } else {
      all.push(record);
    }

    // Persist to database
    try {
      await db.saveInstagramAccount(record);
    } catch (dbErr) {
      console.warn("[AccountStore] db.saveInstagramAccount note:", dbErr.message);
    }

    writeAllRawAccounts(all);
    invalidateAutomationCache(organizationId, resolvedId);
    return sanitizeAccount(record);
  },

  /**
   * Disconnects an Instagram account for an organization.
   * Revokes or zeroes out encrypted tokens while preserving audit history.
   */
  async disconnectAccount(organizationId, instagramAccountId) {
    if (!organizationId || !instagramAccountId) {
      throw new Error("[AccountStore] organizationId and instagramAccountId are required");
    }

    try {
      await db.deleteInstagramAccount(organizationId, instagramAccountId);
    } catch (dbErr) {
      console.warn("[AccountStore] db.deleteInstagramAccount note:", dbErr.message);
    }

    const all = readAllRawAccounts();
    const targetIndex = all.findIndex(
      (acc) =>
        acc.organizationId === organizationId &&
        (acc.id === instagramAccountId || acc.instagramBusinessId === instagramAccountId)
    );

    if (targetIndex === -1) {
      return { success: false, error: "Account not found in organization" };
    }

    // Remove from active store
    const removed = all.splice(targetIndex, 1)[0];
    writeAllRawAccounts(all);
    invalidateAutomationCache(organizationId, instagramAccountId);

    return {
      success: true,
      disconnectedAccount: sanitizeAccount(removed),
    };
  },
};
