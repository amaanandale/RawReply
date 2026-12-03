import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { accountStore } from "@/lib/storage/account-store";
import { db } from "@/lib/db/client";
import { serverError } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";
import {
  subscribeInstagramAccountToWebhooks,
  subscribePageToWebhooks,
  sanitizeAndValidateAccessToken,
} from "@/lib/meta/client";

export async function POST(req) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const organizationId = session.organizationId;
  if (!organizationId) {
    return NextResponse.json({ error: "Organization context missing" }, { status: 400 });
  }

  let body = {};
  try {
    body = await req.json();
  } catch {
    // optional body
  }

  const accountId = body.accountId;
  try {
    const accounts = await accountStore.listAccounts(organizationId);
    const targetAccount = accountId
      ? accounts.find(
          (a) =>
            String(a.id) === String(accountId) ||
            String(a.instagramBusinessId) === String(accountId) ||
            String(a.pageId) === String(accountId) ||
            String(a.facebookPageId) === String(accountId)
        )
      : accounts[0];

    if (!targetAccount) {
      return NextResponse.json(
        { error: "No connected account found to subscribe." },
        { status: 404 }
      );
    }

    const tokens = await accountStore.getDecryptedTokens(organizationId, targetAccount.id);
    if (!tokens || (!tokens.pageToken && !tokens.accessToken)) {
      return NextResponse.json(
        { error: "No access tokens available. Please reconnect the account." },
        { status: 400 }
      );
    }

    const results = [];
    const isFacebook =
      targetAccount.platform === "facebook" || targetAccount.platform === "facebook_page";

    if (isFacebook) {
      const pageId = targetAccount.pageId || targetAccount.facebookPageId || targetAccount.id;
      const rawPageToken = tokens.pageToken || tokens.accessToken;
      const pageToken = sanitizeAndValidateAccessToken(
        rawPageToken,
        "subscribeWebhooks:facebook"
      );
      if (pageId && pageToken) {
        const pageRes = await subscribePageToWebhooks({
          pageId,
          pageAccessToken: pageToken,
        });
        results.push({ target: "facebook_page", status: pageRes ? "subscribed" : "failed" });
      }
    } else {
      // Instagram Professional account
      const igBusinessId = targetAccount.instagramBusinessId || targetAccount.id;
      const effectiveToken = sanitizeAndValidateAccessToken(
        tokens.accessToken || tokens.pageToken,
        "subscribeWebhooks:instagram"
      );

      if (igBusinessId && effectiveToken) {
        const igRes = await subscribeInstagramAccountToWebhooks({
          instagramBusinessId: igBusinessId,
          accessToken: effectiveToken,
        });
        results.push({ target: "instagram_account", status: igRes ? "subscribed" : "failed" });
      }

      // If attached to a distinct Facebook Page, also subscribe page webhooks
      if (targetAccount.pageId && targetAccount.pageId !== igBusinessId && tokens.pageToken && !effectiveToken.startsWith("IG")) {
        try {
          const pageRes = await subscribePageToWebhooks({
            pageId: targetAccount.pageId,
            pageAccessToken: tokens.pageToken,
          });
          results.push({ target: "attached_facebook_page", status: pageRes ? "subscribed" : "failed" });
        } catch {
          // non-critical
        }
      }
    }

    await db.updateInstagramAccountWebhook(targetAccount.id, {
      status: "subscribed",
      error: null,
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: "Webhook subscriptions verified successfully with Meta Graph API.",
      account: {
        id: targetAccount.id,
        username: targetAccount.username,
        platform: targetAccount.platform,
      },
      results,
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INSTAGRAM_WEBHOOK,
      endpoint: "/api/accounts/subscribe-webhooks",
      organizationId,
      safeMessage: "Failed to verify webhook subscriptions.",
    });
  }
}
