import crypto from "crypto";
export {
  getAccountHourlyReplyCount,
  recordAccountPrivateReply,
  isAccountBurstThrottled,
  HOURLY_PRIVATE_REPLY_BURST_THRESHOLD,
} from "./runtime-cache.js";

/**
 * Verifies the Meta HMAC-SHA256 signature from the X-Hub-Signature-256 header.
 * Uses timingSafeEqual to protect against timing attacks.
 */
export function verifyWebhookSignature({ rawBody, signatureHeader, appSecret }) {
  if (!signatureHeader || !appSecret) {
    return false;
  }

  const parts = signatureHeader.split("=");
  if (parts.length !== 2 || parts[0] !== "sha256") {
    return false;
  }

  const receivedHash = parts[1];
  const expectedHash = crypto
    .createHmac("sha256", appSecret)
    .update(rawBody)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(receivedHash, "hex"),
      Buffer.from(expectedHash, "hex")
    );
  } catch {
    return false;
  }
}

/**
 * Normalizes incoming Meta webhook events into standardized RawReply event objects.
 * Handles both Instagram graph comments (feed changes) and direct messaging events.
 */
export function normalizeWebhookEvents(payload) {
  if (!payload || !Array.isArray(payload.entry)) {
    return [];
  }

  const events = [];
  const isPageObject = payload.object === "page";

  for (const entry of payload.entry) {
    const entryId = entry.id; // Page ID or Instagram Business Account ID
    const entryTime = entry.time || Date.now();

    // 1. Check for Feed / Comment changes (Instagram comments or Facebook Page feed comments)
    if (Array.isArray(entry.changes)) {
      for (const change of entry.changes) {
        const val = change.value || {};
        const isFacebookFeedComment =
          isPageObject &&
          change.field === "feed" &&
          val.item === "comment" &&
          val.verb === "add";
        const isInstagramComment =
          !isPageObject &&
          (change.field === "comments" ||
            change.field === "live_comments" ||
            change.field === "feed") &&
          (val.item === "comment" || val.comment_id || val.id);

        if (isFacebookFeedComment || isInstagramComment) {
          const commenterId = val.from?.id || null;

          // Drop self-comments on Facebook Page (commenterId === page_id / entry.id)
          if (isPageObject && commenterId && entryId && String(commenterId) === String(entryId)) {
            continue;
          }

          const rawCommentId = String(val.comment_id || val.id || "").trim();
          if (!rawCommentId) {
            continue;
          }

          const normalizedDedupKey = rawCommentId.startsWith("comment_")
            ? rawCommentId
            : `comment_${rawCommentId}`;

          const platform = isPageObject ? "facebook" : "instagram";
          const eventType = isPageObject ? "facebook_comment" : "instagram_comment";
          const rawTs = val.created_time ?? entryTime;
          const normalizedCreatedAt =
            typeof rawTs === "number"
              ? new Date(rawTs < 1e12 ? rawTs * 1000 : rawTs).toISOString()
              : /^\d+$/.test(String(rawTs))
              ? new Date(Number(rawTs) < 1e12 ? Number(rawTs) * 1000 : Number(rawTs)).toISOString()
              : rawTs || new Date().toISOString();

          const commenterName = val.from?.name || null;
          const commenterUsername = val.from?.username || null;
          const isLiveComment = change.field === "live_comments";
          const adId = val.ad_id || val.ad?.id || null;

          events.push({
            id: `${normalizedDedupKey}_${entryTime}`,
            dedupKey: normalizedDedupKey,
            type: eventType,
            platform,
            accountId: entryId,
            timestamp: entryTime,
            data: {
              commentId: rawCommentId,
              postId: isPageObject ? (val.post_id || val.media?.id) : (val.media?.id || val.post_id),
              parentId: val.parent_id || null,
              adId,
              isLiveComment,
              text: isPageObject ? (val.message || val.text || "") : (val.text || val.message || ""),
              from: {
                id: commenterId,
                rawName: commenterName,
                rawUsername: commenterUsername,
                username: commenterUsername || commenterName || "User",
                name: commenterName || commenterUsername || "User",
              },
              createdAt: normalizedCreatedAt,
            },
          });
        }
      }
    }

    // 2. Check for Direct Messaging events (Instagram DMs or Facebook Messenger)
    if (Array.isArray(entry.messaging)) {
      for (const msg of entry.messaging) {
        const senderId = msg.sender?.id;
        const recipientId = msg.recipient?.id;
        const timestamp = msg.timestamp || entryTime;

        // Echo-loop guard: ignore self-sent echoes (is_echo or sender === recipient)
        if (msg.message?.is_echo === true || (senderId && recipientId && String(senderId) === String(recipientId))) {
          continue;
        }

        // Message received
        if (msg.message && !msg.message.is_echo) {
          const platform = isPageObject ? "facebook" : "instagram";
          const eventType = isPageObject ? "facebook_message" : "instagram_message";

          events.push({
            id: `msg_${msg.message.mid || `${senderId}_${timestamp}`}`,
            dedupKey: `msg_${msg.message.mid}`,
            type: eventType,
            platform,
            accountId: recipientId,
            timestamp,
            data: {
              mid: msg.message.mid,
              senderId,
              recipientId,
              text: msg.message.text || "",
              quickReply: msg.message.quick_reply || null,
              replyToMid: msg.message.reply_to?.mid || null,
            },
          });
        }

        // Postback button received
        if (msg.postback) {
          const postbackPlatform = isPageObject ? "facebook" : "instagram";
          const postbackType = isPageObject ? "facebook_postback" : "instagram_postback";
          events.push({
            id: `postback_${msg.postback.mid || `${senderId}_${timestamp}`}`,
            dedupKey: `postback_${msg.postback.mid || `${senderId}_${msg.postback.payload}_${timestamp}`}`,
            type: postbackType,
            platform: postbackPlatform,
            accountId: recipientId,
            timestamp,
            data: {
              senderId,
              recipientId,
              mid: msg.postback.mid,
              payload: msg.postback.payload,
              title: msg.postback.title,
            },
          });
        }
      }
    }
  }

  return events;
}
