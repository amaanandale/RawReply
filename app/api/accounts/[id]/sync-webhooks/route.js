import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { accountStore } from "@/lib/storage/account-store";
import { db } from "@/lib/db/client";
import {
  subscribeInstagramAccountToWebhooks,
  subscribePageToWebhooks,
  sanitizeAndValidateAccessToken,
} from "@/lib/meta/client";
import { logSystemError, ERROR_CATEGORIES, ERROR_SEVERITIES } from "@/lib/monitoring/error-logger";

/**
 * POST /api/accounts/[id]/sync-webhooks
 * Re-subscribes a connected Instagram Professional account or Facebook Page to Meta webhooks.
 * Uses the account's own decrypted access token.
 */
export async function POST(req, context) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const organizationId = session.organizationId;
  if (!organizationId) {
    return NextResponse.json({ error: "Missing organization context" }, { status: 400 });
  }

  // Next.js 15+ App Router params may be a promise
  const params = await context.params;
  const accountId = params?.id;

  if (!accountId) {
    return NextResponse.json({ error: "Account ID is required" }, { status: 400 });
  }

  try {
    const account = await accountStore.getAccount(organizationId, accountId);
    if (!account) {
      return NextResponse.json(
        { error: "Account not found or does not belong to this organization." },
        { status: 404 }
      );
    }

    const tokens = await accountStore.getDecryptedTokens(organizationId, account.id);
    if (!tokens || (!tokens.pageToken && !tokens.accessToken)) {
      return NextResponse.json(
        { error: "No active access tokens available. Please reconnect this account." },
        { status: 400 }
      );
    }

    const isFb = account.platform === "facebook" || account.platform === "facebook_page";
    const displayName = isFb
      ? account.pageName || account.name || account.username
      : `@${account.username}`;

    if (isFb) {
      // Facebook Page subscription
      const pageId = account.pageId || account.facebookPageId || account.id;
      const pageToken = sanitizeAndValidateAccessToken(
        tokens.pageToken || tokens.accessToken,
        `syncWebhooks:${displayName}`
      );
      await subscribePageToWebhooks({
        pageId,
        pageAccessToken: pageToken,
      });
    } else {
      // Instagram Professional account subscription
      const igBusinessId = account.instagramBusinessId || account.id;
      const effectiveToken = sanitizeAndValidateAccessToken(
        tokens.pageToken || tokens.accessToken,
        `syncWebhooks:${displayName}`
      );

      await subscribeInstagramAccountToWebhooks({
        instagramBusinessId: igBusinessId,
        accessToken: effectiveToken,
      });

      // If connected via a distinct Facebook Page, also verify page webhooks
      if (account.pageId && account.pageId !== igBusinessId && tokens.pageToken && !effectiveToken.startsWith("IG")) {
        try {
          await subscribePageToWebhooks({
            pageId: account.pageId,
            pageAccessToken: tokens.pageToken,
          });
        } catch (pageSubErr) {
          console.warn("[SyncWebhooks] Page webhook subscription note:", pageSubErr.message);
        }
      }
    }

    // Update webhook subscription status in database
    await db.updateInstagramAccountWebhook(account.id, {
      status: "subscribed",
      error: null,
    });

    return NextResponse.json({
      success: true,
      message: `Webhooks successfully synced for ${displayName}.`,
      account: {
        id: account.id,
        username: account.username,
        platform: account.platform,
        webhookStatus: "subscribed",
      },
    });
  } catch (err) {
    console.error("[SyncWebhooks] Error syncing webhooks:", err.message);

    await db.updateInstagramAccountWebhook(accountId, {
      status: "error",
      error: err.message,
    }).catch(() => {});

    await logSystemError({
      category: ERROR_CATEGORIES.INSTAGRAM_WEBHOOK,
      severity: ERROR_SEVERITIES.ERROR,
      organizationId,
      endpoint: `/api/accounts/${accountId}/sync-webhooks`,
      error: err,
      safeMessage: `Failed to subscribe account to webhooks: ${err.message}`,
    });

    return NextResponse.json(
      { error: `Meta API Webhook Subscription Failed: ${err.message}` },
      { status: 400 }
    );
  }
}
