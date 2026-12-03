import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { PERMISSIONS, hasPermission } from "@/lib/auth/permissions";
import { accountStore } from "@/lib/storage/account-store";
import { unsubscribePageFromWebhooks } from "@/lib/meta/client";
import { serverError } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

async function resolveSessionContext(req) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return {
      authorized: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  if (!session.organizationId) {
    return {
      authorized: false,
      response: NextResponse.json({ error: "No active workspace found." }, { status: 400 }),
    };
  }
  return {
    authorized: true,
    organizationId: session.organizationId,
    role: session.role || "member",
  };
}

/**
 * GET /api/accounts
 * Lists all sanitized Instagram accounts connected to the active organization.
 */
export async function GET(req) {
  const auth = await resolveSessionContext(req);
  if (!auth.authorized) return auth.response;
  const { organizationId } = auth;
  try {
    const accounts = await accountStore.listAccounts(organizationId);
    const limitStatus = await accountStore.getAccountLimitStatus(organizationId);
    return NextResponse.json({
      accounts,
      limit: limitStatus.limit,
      used: limitStatus.used,
      remaining: limitStatus.remaining,
      isLimitReached: limitStatus.isLimitReached,
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/accounts",
      organizationId,
      safeMessage: "Failed to load accounts.",
    });
  }
}

/**
 * POST /api/accounts/disconnect
 * Disconnects an account, unsubscribes webhooks where supported, and deletes credentials.
 */
export async function POST(req) {
  const auth = await resolveSessionContext(req);
  if (!auth.authorized) return auth.response;
  const { organizationId, role } = auth;

  if (!hasPermission(role, PERMISSIONS.DISCONNECT_INSTAGRAM)) {
    return NextResponse.json(
      { error: "You do not have permission to disconnect Instagram accounts." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const instagramAccountId = body.instagramAccountId || body.accountId;

    if (!instagramAccountId) {
      return NextResponse.json(
        { error: "Account ID is required" },
        { status: 400 }
      );
    }

    // Try unsubscribing from webhooks if page token is available
    try {
      const tokens = await accountStore.getDecryptedTokens(
        organizationId,
        instagramAccountId
      );
      const account = await accountStore.getAccount(
        organizationId,
        instagramAccountId
      );
      if (account?.pageId && tokens?.pageToken) {
        await unsubscribePageFromWebhooks({
          pageId: account.pageId,
          pageAccessToken: tokens.pageToken,
        });
      }
    } catch (unsubErr) {
      console.warn(
        "[AccountManagement] Webhook unsubscribe warning on disconnect:",
        unsubErr.message
      );
    }

    const result = await accountStore.disconnectAccount(
      organizationId,
      instagramAccountId
    );

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || "Failed to disconnect account" },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      message: "Instagram account disconnected successfully",
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/accounts",
      organizationId,
      safeMessage: "Failed to disconnect account.",
    });
  }
}

