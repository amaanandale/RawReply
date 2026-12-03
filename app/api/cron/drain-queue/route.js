import { NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { processIncomingComment } from "@/lib/meta/automation-runner";
import { isMetaRateLimitError, refreshMetaLongLivedToken } from "@/lib/meta/client";
import { decryptToken, encryptToken } from "@/lib/crypto/encryption";
import { invalidateAutomationCache } from "@/lib/meta/runtime-cache";
import { serverError } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

export const preferredRegion = "cle1";
export const maxDuration = 60;

const QUEUE_MAX_AGE_MS = (6 * 24 + 23) * 60 * 60 * 1000; // 6d 23h (Meta 7-day private reply rule)

/**
 * Verifies CRON_SECRET authorization header for Vercel Cron & scheduled drain calls.
 */
function isAuthorizedCronRequest(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    // Allow internal invocations only when CRON_SECRET is unset in non-production environments
    return process.env.NODE_ENV !== "production";
  }
  const authHeader = req.headers.get("authorization") || "";
  const cronHeader = req.headers.get("x-cron-secret") || "";
  return authHeader === `Bearer ${secret}` || cronHeader === secret;
}

/**
 * Automatically refreshes long-lived Meta/Instagram OAuth tokens within 10 days of expiry
 * (or null expiry older than 45 days) so connected accounts do not silently hit Code 190 on Day 61.
 */
async function refreshExpiringSocialTokens() {
  const summary = { checked: 0, refreshed: 0, failed: 0 };
  const candidates = await db.listAccountsNeedingTokenRefresh({
    withinDays: 10,
    fallbackNullAgeDays: 45,
  });
  summary.checked = candidates.length;

  for (const acc of candidates) {
    try {
      const rawAccess = acc.encryptedAccessToken ? decryptToken(acc.encryptedAccessToken) : null;
      const rawPage = acc.encryptedPageToken ? decryptToken(acc.encryptedPageToken) : null;
      const isFbPage = acc.platform === "facebook" || acc.platform === "facebook_page";

      let newAccessToken = null;
      let newPageToken = null;
      let expiresInSeconds = 60 * 24 * 60 * 60;

      if (rawAccess && (rawAccess.startsWith("IG") || rawAccess.startsWith("EAA"))) {
        const refreshed = await refreshMetaLongLivedToken(rawAccess);
        if (refreshed?.access_token) {
          newAccessToken = refreshed.access_token;
          if (refreshed.expires_in) {
            expiresInSeconds = Number(refreshed.expires_in) || expiresInSeconds;
          }
        }
      }

      if (rawPage) {
        if (rawAccess && rawPage === rawAccess && newAccessToken) {
          newPageToken = newAccessToken;
        } else if (rawPage.startsWith("IG") || (!isFbPage && rawPage.startsWith("EAA"))) {
          const refreshedPage = await refreshMetaLongLivedToken(rawPage);
          if (refreshedPage?.access_token) {
            newPageToken = refreshedPage.access_token;
            if (refreshedPage.expires_in) {
              expiresInSeconds = Number(refreshedPage.expires_in) || expiresInSeconds;
            }
          }
        }
      }

      if (newAccessToken || newPageToken) {
        const tokenExpiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
        await db.updateAccountRefreshedTokens(acc.id, {
          encryptedAccessToken: newAccessToken ? encryptToken(newAccessToken) : null,
          encryptedPageToken: newPageToken ? encryptToken(newPageToken) : null,
          tokenExpiresAt,
        });
        invalidateAutomationCache(acc.organizationId, acc.id);
        summary.refreshed++;
      }
    } catch (refreshErr) {
      summary.failed++;
      console.warn(
        `[CronDrainQueue] Token auto-refresh warning for @${acc.username || acc.id}:`,
        refreshErr.message
      );
    }
  }

  return summary;
}

/**
 * GET /api/cron/drain-queue
 * Fair bulkhead queue worker + 60-day OAuth token auto-refresh:
 * 1. Marks items older than 6 days 23 hours as 'expired' (Meta 7-day private reply rule).
 * 2. Claims up to 11 pending items per instagram_account_id using FOR UPDATE SKIP LOCKED (~660/hr max per account).
 * 3. Processes claimed comment events (aborting any item >= 6d 23h old) and retries transient/rate-limit errors up to 3 attempts.
 * 4. Refreshes long-lived tokens expiring within 10 days (or null with age > 45 days).
 */
export async function GET(req) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    const [expiredCount, tokenRefresh] = await Promise.all([
      db.expireOldWebhookQueueItems(),
      refreshExpiringSocialTokens().catch((err) => {
        console.warn("[CronDrainQueue] Token refresh pass note:", err.message);
        return { checked: 0, refreshed: 0, failed: 1 };
      }),
    ]);

    const claimedItems = await db.claimWebhookQueueBatch({
      perAccountLimit: 11,
      maxTotal: 110,
    });

    let completed = 0;
    let retriedOrFailed = 0;
    let skippedExpired = 0;

    // Group concurrently by account bucket while keeping execution deterministic inside each account slice
    const byAccount = new Map();
    for (const item of claimedItems) {
      const key = String(item.instagram_account_id || "unknown");
      if (!byAccount.has(key)) byAccount.set(key, []);
      byAccount.get(key).push(item);
    }

    await Promise.allSettled(
      Array.from(byAccount.values()).map(async (accountItems) => {
        for (const item of accountItems) {
          const eventPayload =
            typeof item.payload === "string"
              ? JSON.parse(item.payload || "{}")
              : (item.payload || {});

          const createdMs = Date.parse(item.comment_created_at || item.created_at || "");
          if (Number.isFinite(createdMs) && Date.now() - createdMs >= QUEUE_MAX_AGE_MS) {
            await db.rescheduleOrFailWebhookQueueItem(item.id, {
              errorMessage: "Expired before dispatch (>6d 23h Meta window limit)",
              maxAttempts: 1,
            });
            skippedExpired++;
            continue;
          }

          try {
            const result = await processIncomingComment({
              ...eventPayload,
              commentId: eventPayload.commentId || item.comment_id,
              bypassBurstQueue: true,
            });

            if (result?.rateLimited && result?.lastRateLimitError) {
              await db.rescheduleOrFailWebhookQueueItem(item.id, {
                errorMessage: result.lastRateLimitError,
                maxAttempts: 3,
              });
              retriedOrFailed++;
            } else {
              await db.completeWebhookQueueItem(item.id);
              completed++;
            }
          } catch (err) {
            const isTransient = isMetaRateLimitError(err);
            await db.rescheduleOrFailWebhookQueueItem(item.id, {
              errorMessage: err.message,
              maxAttempts: isTransient ? 3 : 3,
            });
            retriedOrFailed++;
          }
        }
      })
    );

    return NextResponse.json({
      success: true,
      expiredCount: expiredCount + skippedExpired,
      claimedCount: claimedItems.length,
      completed,
      retriedOrFailed,
      tokenRefresh,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/cron/drain-queue",
      safeMessage: "Queue drain failed.",
    });
  }
}
