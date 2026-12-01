import { NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { processIncomingComment } from "@/lib/meta/automation-runner";
import { isMetaRateLimitError } from "@/lib/meta/client";

export const preferredRegion = "cle1";
export const maxDuration = 60;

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
 * GET /api/cron/drain-queue
 * Fair bulkhead queue worker (scheduled every 1 minute):
 * 1. Marks items older than 6 days 23 hours as 'expired' (Meta 7-day private reply rule).
 * 2. Claims up to 11 pending items per instagram_account_id using FOR UPDATE SKIP LOCKED (~660/hr max per account).
 * 3. Processes claimed comment events and retries transient/rate-limit errors up to 3 attempts with exponential backoff.
 */
export async function GET(req) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    const expiredCount = await db.expireOldWebhookQueueItems();
    const claimedItems = await db.claimWebhookQueueBatch({
      perAccountLimit: 11,
      maxTotal: 110,
    });

    let completed = 0;
    let retriedOrFailed = 0;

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
      expiredCount,
      claimedCount: claimedItems.length,
      completed,
      retriedOrFailed,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    console.error("[CronDrainQueue] Worker error:", err.message);
    return NextResponse.json(
      { error: `Queue drain failed: ${err.message}` },
      { status: 500 }
    );
  }
}
