/**
 * Standalone verification suite for RawReply Comment-to-DM pipelines.
 * Uses mocked global fetch and isolated in-memory stubs (zero network/DB mutations).
 *
 * Usage: node scripts/verify-comment-to-dm.mjs
 */

import assert from "node:assert/strict";
import { normalizeWebhookEvents } from "../lib/meta/webhooks.js";
import {
  metaFetch,
  MetaGraphError,
  sendInstagramPrivateReply,
  sendInstagramDirectMessage,
  replyToInstagramComment,
  truncateToUtf8Bytes,
} from "../lib/meta/client.js";
import {
  setCachedWebhookContext,
  invalidateAutomationCache,
  recordAccountPrivateReply,
  HOURLY_PRIVATE_REPLY_BURST_THRESHOLD,
} from "../lib/meta/runtime-cache.js";
import {
  processIncomingComment,
  matchCommentKeywords,
} from "../lib/meta/automation-runner.js";
import { validateSafeMessageLinks, extractSafeFirstHttpUrl } from "../lib/validations/url.js";
import { checkRateLimit } from "../lib/auth/rate-limiter.js";
import { serverError } from "../lib/http/response.js";
import { db } from "../lib/db/client.js";

function createMockResponse(status, jsonBody) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => jsonBody,
  };
}

function stubDbNoop() {
  const keys = [
    "findAutomationExecution",
    "recordAutomationExecution",
    "recordComment",
    "recordAutomationLog",
    "incrementAutomationExecution",
    "enqueueWebhookQueueItem",
  ];
  const originals = {};
  const recorded = { logs: [], executions: [] };

  for (const key of keys) {
    originals[key] = db[key];
  }

  db.findAutomationExecution = async () => null;
  db.recordAutomationExecution = async (payload) => {
    recorded.executions.push(payload);
    return { id: "exec_verify_1", ...payload };
  };
  db.recordComment = async () => ({ id: "cmt_verify_1" });
  db.recordAutomationLog = async (payload) => {
    recorded.logs.push(payload);
    return { id: "alog_verify_1", ...payload };
  };
  db.incrementAutomationExecution = async () => {};
  db.enqueueWebhookQueueItem = async () => ({ queued: true });

  return {
    recorded,
    restore() {
      for (const key of keys) {
        db[key] = originals[key];
      }
    },
  };
}

async function testInstagramQuickReply400PlainTextFallback() {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), method: options.method || "GET", body });

    // First call sends quick_replies -> simulate Meta 400 (Code 100) rejection
    if (calls.length === 1) {
      return createMockResponse(400, {
        error: {
          message: "(#100) Quick replies are not supported for this private reply",
          type: "OAuthException",
          code: 100,
        },
      });
    }

    // Fallback plain-text call -> succeed
    return createMockResponse(200, {
      recipient_id: "ig_commenter_101",
      message_id: "m_ig_fallback_ok",
    });
  };

  try {
    const result = await sendInstagramPrivateReply({
      commentId: "1800555123",
      message: "Hey Amaan! Tap below for the link:",
      fallbackTextMessage: "Hey Amaan! Here is the link: https://rawreply.vercel.app",
      accessToken: "IGAA_valid_test_token_123",
      instagramAccountId: "17841400000001",
      quickReplies: [
        {
          content_type: "text",
          title: "Send details",
          payload: "RAWREPLY_SEND_LINK:auto_1",
        },
      ],
    });

    assert.equal(calls.length, 2, "Expected initial Quick Reply attempt plus plain-text fallback retry");
    assert.ok(
      calls[0].url.startsWith("https://graph.instagram.com/v21.0/me/messages"),
      `Expected IGAA token to route to graph.instagram.com/v21.0/me/messages, got ${calls[0].url}`
    );
    assert.ok(
      Array.isArray(calls[0].body?.message?.quick_replies),
      "First attempt should include quick_replies payload"
    );

    assert.ok(
      calls[1].url.startsWith("https://graph.instagram.com/v21.0/me/messages"),
      "Fallback retry must target graph.instagram.com/v21.0/me/messages"
    );
    assert.deepEqual(
      calls[1].body,
      {
        recipient: { comment_id: "1800555123" },
        message: { text: "Hey Amaan! Here is the link: https://rawreply.vercel.app" },
      },
      "Fallback retry must send clean plain-text Private Reply without quick_replies"
    );

    assert.equal(result.usedTextFallback, true);
    assert.equal(result.messageId, "m_ig_fallback_ok");
    console.log("PASS [1/7]: IGAA Private DM 400 quick_replies -> plain-text fallback");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testInstagramNestedCommentParentReplyRouting() {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({
      url: String(url),
      method: options.method || "GET",
      body: String(options.body || ""),
    });
    return createMockResponse(200, { id: "180099999_reply" });
  };

  try {
    const events = normalizeWebhookEvents({
      object: "instagram",
      entry: [
        {
          id: "17841400000001",
          time: 1764700000,
          changes: [
            {
              field: "comments",
              value: {
                id: "180022222_nested_child",
                parent_id: "180011111_top_parent",
                text: "Interested!",
                media: { id: "1790000001" },
                from: { id: "ig_user_77", username: "junaidshrf", name: "Junaid" },
              },
            },
          ],
        },
      ],
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].type, "instagram_comment");
    assert.equal(events[0].data.commentId, "180022222_nested_child");
    assert.equal(events[0].data.parentId, "180011111_top_parent");

    const replyRes = await replyToInstagramComment({
      commentId: events[0].data.commentId,
      parentId: events[0].data.parentId,
      message: "Hello Junaid, sent to your DM!",
      accessToken: "IGAA_valid_test_token_123",
    });

    assert.equal(calls.length, 1);
    assert.ok(
      calls[0].url.startsWith("https://graph.instagram.com/v21.0/180011111_top_parent/replies"),
      `Nested Instagram comment reply must target parent_id endpoint, got ${calls[0].url}`
    );
    assert.equal(replyRes.id, "180099999_reply");
    console.log("PASS [2/7]: Instagram nested comment (parent_id) -> /{parent_id}/replies routing");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testFacebookPageCommentMatchingAndRouting() {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const dbStub = stubDbNoop();

  globalThis.fetch = async (url, options = {}) => {
    calls.push({
      url: String(url),
      method: options.method || "GET",
      body: options.body ? JSON.parse(options.body) : null,
    });
    if (String(url).includes("/messages")) {
      return createMockResponse(200, { recipient_id: "psid_99", message_id: "m_fb_dm_ok" });
    }
    return createMockResponse(200, { id: "fb_reply_123" });
  };

  try {
    const events = normalizeWebhookEvents({
      object: "page",
      entry: [
        {
          id: "555111222",
          time: 1764700010,
          changes: [
            // Non-comment feed update -> ignored
            {
              field: "feed",
              value: { item: "status", verb: "add", post_id: "555111222_999888777", message: "New post" },
            },
            // Edited comment -> ignored
            {
              field: "feed",
              value: {
                item: "comment",
                verb: "edited",
                comment_id: "fb_c_ignored_edit",
                post_id: "555111222_999888777",
                message: "Price edited",
                from: { id: "user_42", name: "Amaan Ali" },
              },
            },
            // Self-comment from Page itself -> dropped
            {
              field: "feed",
              value: {
                item: "comment",
                verb: "add",
                comment_id: "fb_c_self",
                post_id: "555111222_999888777",
                message: "Thanks!",
                from: { id: "555111222", name: "RawReply Page" },
              },
            },
            // Valid customer comment -> processed
            {
              field: "feed",
              value: {
                item: "comment",
                verb: "add",
                comment_id: "fb_c_789",
                post_id: "555111222_999888777",
                message: "Price please",
                from: { id: "user_42", name: "Amaan Ali" },
              },
            },
          ],
        },
      ],
    });

    assert.equal(events.length, 1, "Only the valid non-self verb=add Facebook comment should normalize");
    const fbEvent = events[0];
    assert.equal(fbEvent.type, "facebook_comment");
    assert.equal(fbEvent.accountId, "555111222");
    assert.equal(fbEvent.data.commentId, "fb_c_789");
    assert.equal(fbEvent.data.postId, "555111222_999888777");

    // Seed cache with platform="facebook_page" while automation uses platform="facebook" & short post_id="999888777"
    invalidateAutomationCache();
    setCachedWebhookContext("555111222", "facebook", {
      account: {
        id: "555111222",
        organizationId: "org_verify",
        platform: "facebook_page",
        pageId: "555111222",
        facebookPageId: "555111222",
        username: "RawReply Page",
        name: "RawReply Page",
        status: "connected",
      },
      effectiveToken: "EAA_valid_page_access_token",
      automations: [
        {
          id: "auto_fb_verify_1",
          organization_id: "org_verify",
          platform: "facebook",
          account_id: "555111222",
          instagram_account_id: "555111222",
          post_id: "999888777",
          name: "FB Post Trigger",
          status: "active",
          trigger_type: "keyword",
          trigger_keywords: "price",
          keyword_match_type: "contains",
          public_reply_enabled: true,
          public_reply_text: "Hello {name}, check your Messenger!",
          dm_enabled: true,
          dm_message_text: "Hi {name}! Here is the price sheet.",
          safe_inbox_mode: true,
        },
      ],
    });

    const outcome = await processIncomingComment({
      commentId: fbEvent.data.commentId,
      parentId: fbEvent.data.parentId,
      postId: fbEvent.data.postId,
      text: fbEvent.data.text,
      commenterId: fbEvent.data.from.id,
      commenterName: fbEvent.data.from.rawName,
      commenterUsername: fbEvent.data.from.rawUsername || fbEvent.data.from.name,
      commentCreatedAt: fbEvent.data.createdAt,
      accountId: fbEvent.accountId,
      platform: fbEvent.platform,
    });

    assert.equal(outcome.processed, 1, "Facebook Page automation must match short post_id against pageId_postId");

    const dmCall = calls.find((c) => c.url.includes("/messages"));
    const commentCall = calls.find((c) => c.url.includes("/comments"));

    assert.ok(dmCall, "Expected Facebook Private DM POST call");
    assert.ok(
      dmCall.url.startsWith("https://graph.facebook.com/v21.0/555111222/messages"),
      `Facebook DM must route to /{page_id}/messages on graph.facebook.com, got ${dmCall.url}`
    );
    assert.ok(
      dmCall.url.includes("access_token=EAA_valid_page_access_token"),
      "Facebook DM must authenticate with Page Access Token"
    );
    assert.equal(dmCall.body?.recipient?.comment_id, "fb_c_789");
    assert.equal(dmCall.body?.message?.quick_replies, undefined, "Facebook Private Reply must omit Instagram quick_replies");
    assert.ok(
      dmCall.body?.message?.text?.includes("Amaan") &&
        dmCall.body?.message?.text?.includes("Here is the price sheet."),
      `Expected personalized plain-text Facebook DM, got ${JSON.stringify(dmCall.body)}`
    );

    assert.ok(commentCall, "Expected Facebook Public Reply POST call");
    assert.ok(
      commentCall.url.startsWith("https://graph.facebook.com/v21.0/fb_c_789/comments"),
      `Facebook Public Reply must route to /{comment_id}/comments on graph.facebook.com, got ${commentCall.url}`
    );
    assert.ok(
      commentCall.body?.message?.includes("Amaan"),
      `Expected personalized public reply greeting for Amaan, got ${JSON.stringify(commentCall.body)}`
    );
    assert.equal(dbStub.recorded.logs[0]?.status, "success");

    console.log("PASS [3/7]: Facebook Page {page_id}_{post_id} matching & /{page_id}/messages + /{comment_id}/comments");
  } finally {
    invalidateAutomationCache();
    dbStub.restore();
    globalThis.fetch = originalFetch;
  }
}

async function testUtf8ByteTruncationAndTagStripping() {
  // Multi-byte emoji (4 UTF-8 bytes each) + non-Latin characters totaling > 1,500 bytes
  const emojiHeavyText = "🔥✨📩 مرحبا नमस्ते ".repeat(65);
  assert.ok(Buffer.byteLength(emojiHeavyText, "utf8") > 1000, "Test fixture must exceed 1,000 UTF-8 bytes");

  const truncated = truncateToUtf8Bytes(emojiHeavyText, 980);
  const byteLen = Buffer.byteLength(truncated, "utf8");
  assert.ok(byteLen > 0 && byteLen <= 980, `Expected <= 980 UTF-8 bytes, got ${byteLen}`);
  assert.equal(truncated.includes("\uFFFD"), false, "Truncation must not split multi-byte UTF-8 characters");

  // Also verify sendInstagramDirectMessage applies 980-byte limit & strips deprecated HUMAN_AGENT tags
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), body: JSON.parse(options.body || "{}") });
    return createMockResponse(200, { recipient_id: "ig_user_55", message_id: "m_dm_utf8_ok" });
  };

  try {
    await sendInstagramDirectMessage({
      recipientId: "ig_user_55",
      message: emojiHeavyText,
      accessToken: "IGAA_valid_test_token_123",
      tag: "HUMAN_AGENT",
      messagingType: "MESSAGE_TAG",
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.tag, undefined, "Deprecated HUMAN_AGENT tag must be stripped");
    assert.equal(calls[0].body.messaging_type, undefined, "messaging_type must be stripped");
    const sentBytes = Buffer.byteLength(calls[0].body?.message?.text || "", "utf8");
    assert.ok(sentBytes > 0 && sentBytes <= 980, `Outbound DM payload exceeded 980 bytes (${sentBytes})`);
    console.log(`PASS [4/7]: UTF-8 emoji byte truncation (${byteLen} bytes <= 980) & legacy tag removal`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testLiveCommentsNoQueueAndAdIdTelemetry() {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const dbStub = stubDbNoop();
  let enqueuedCount = 0;
  db.enqueueWebhookQueueItem = async () => {
    enqueuedCount++;
    return { enqueued: true };
  };

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), body: options.body });
    if (String(url).includes("/messages")) {
      return createMockResponse(200, { recipient_id: "ig_live_1", message_id: "m_live_dm_ok" });
    }
    return createMockResponse(200, { id: "live_pub_ok" });
  };

  try {
    const events = normalizeWebhookEvents({
      object: "instagram",
      entry: [
        {
          id: "17841400009999",
          time: 1764700050,
          changes: [
            {
              field: "live_comments",
              value: {
                id: "1800777_live_comment",
                ad_id: "2385000999111",
                text: "Send live link!",
                media: { id: "1790000888" },
                from: { id: "ig_viewer_9", username: "live_viewer", name: "Viewer" },
              },
            },
          ],
        },
      ],
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].data.isLiveComment, true, "live_comments field must set isLiveComment=true");
    assert.equal(events[0].data.adId, "2385000999111", "ad_id must be preserved in normalized event");

    // Push account above hourly burst threshold; live_comments MUST still execute immediately and NEVER queue
    const accId = "17841400009999";
    for (let i = 0; i < HOURLY_PRIVATE_REPLY_BURST_THRESHOLD; i++) {
      recordAccountPrivateReply(accId);
    }

    invalidateAutomationCache();
    setCachedWebhookContext(accId, "instagram", {
      account: {
        id: accId,
        instagramBusinessId: accId,
        organizationId: "org_verify",
        platform: "instagram",
        username: "livehost",
        status: "connected",
      },
      effectiveToken: "IGAA_valid_live_token_123",
      automations: [
        {
          id: "auto_live_1",
          organization_id: "org_verify",
          platform: "instagram",
          account_id: accId,
          instagram_account_id: accId,
          post_id: "1790000888",
          name: "Live Trigger",
          status: "active",
          trigger_type: "any",
          public_reply_enabled: false,
          dm_enabled: true,
          dm_message_text: "Hey {name}! Sent live link.",
        },
      ],
    });

    const res = await processIncomingComment({
      commentId: events[0].data.commentId,
      parentId: events[0].data.parentId,
      adId: events[0].data.adId,
      isLiveComment: events[0].data.isLiveComment,
      postId: events[0].data.postId,
      text: events[0].data.text,
      commenterId: events[0].data.from.id,
      commenterName: events[0].data.from.rawName,
      commenterUsername: events[0].data.from.rawUsername,
      accountId: events[0].accountId,
      platform: events[0].platform,
    });

    assert.equal(res.processed, 1, "live_comments must execute immediately even above hourly threshold");
    assert.equal(enqueuedCount, 0, "live_comments must NEVER spill into webhook_queue");
    assert.equal(dbStub.recorded.logs[0]?.details?.ad_id, "2385000999111");
    assert.equal(dbStub.recorded.logs[0]?.details?.is_live_comment, true);
    console.log("PASS [5/7]: live_comments fast-path non-queuing & ad_id telemetry");
  } finally {
    invalidateAutomationCache();
    dbStub.restore();
    globalThis.fetch = originalFetch;
  }
}

async function testMetaNonJson502GatewayHandling() {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => ({
    ok: false,
    status: 502,
    text: async () => "<html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1></body></html>",
  });

  try {
    let caught = null;
    try {
      await metaFetch("me/messages", {
        method: "POST",
        accessToken: "IGAA_valid_test_token_123",
      });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof MetaGraphError, "Non-JSON 502 must normalize to MetaGraphError");
    assert.equal(caught.status, 502);
    assert.equal(caught.isTransient, true, "502 non-JSON error must mark isTransient=true");
    assert.ok(
      caught.message.includes("non-JSON HTTP 502"),
      `Expected non-JSON HTTP 502 diagnostic message, got: ${caught.message}`
    );
    console.log("PASS [6/7]: Meta non-JSON HTML 502 graceful MetaGraphError normalization");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testSecurityUrlRateLimitAndKeywordGuards() {
  // 1. Safe URL validation
  assert.equal(validateSafeMessageLinks("Check https://rawreply.vercel.app/pricing today").valid, true);
  assert.equal(validateSafeMessageLinks("Click javascript:alert(1)").valid, false);
  assert.equal(validateSafeMessageLinks("Open data:text/html,<script>alert(1)</script>").valid, false);
  assert.equal(extractSafeFirstHttpUrl("javascript:alert(1) or https://example.com/ok"), "https://example.com/ok");

  // 2. Sliding-window rate limiter check
  const rlKey = `verify_rl_${Date.now()}`;
  assert.equal(checkRateLimit(rlKey, 2, 60_000).allowed, true);
  assert.equal(checkRateLimit(rlKey, 2, 60_000).allowed, true);
  assert.equal(checkRateLimit(rlKey, 2, 60_000).allowed, false);

  // 3. Empty / whitespace / emoji-only comment matching
  assert.equal(matchCommentKeywords({ commentText: "   ", triggerType: "any" }).matched, true);
  assert.equal(matchCommentKeywords({ commentText: "🔥", triggerType: "any" }).matched, true);
  assert.equal(
    matchCommentKeywords({ commentText: "   ", triggerType: "keyword", triggerKeywords: "price" }).matched,
    false
  );
  assert.equal(
    matchCommentKeywords({ commentText: "🔥", triggerType: "keyword", triggerKeywords: "🔥" }).matched,
    true
  );

  // 4. Safe generic 500 error helper (no raw DB leakage)
  const originalRecordSysErr = db.recordSystemError;
  db.recordSystemError = async () => ({ id: "syserr_verify" });
  try {
    const res = serverError(new Error("password authentication failed for user neondb_owner"), {
      endpoint: "/api/verify-test",
      safeMessage: "Failed to load resource.",
    });
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error, "Failed to load resource.");
    assert.equal(body.error.includes("neondb_owner"), false);
  } finally {
    db.recordSystemError = originalRecordSysErr;
  }

  console.log("PASS [7/7]: URL link guard, rate limiter, emoji/whitespace keywords, & safe 500 response");
}

async function main() {
  console.log("=== RawReply Production Readiness & Comment-to-DM Verification Suite ===");
  await testInstagramQuickReply400PlainTextFallback();
  await testInstagramNestedCommentParentReplyRouting();
  await testFacebookPageCommentMatchingAndRouting();
  await testUtf8ByteTruncationAndTagStripping();
  await testLiveCommentsNoQueueAndAdIdTelemetry();
  await testMetaNonJson502GatewayHandling();
  await testSecurityUrlRateLimitAndKeywordGuards();
  console.log("ALL 7 VERIFICATION SCENARIOS PASSED.");
}

main().catch((err) => {
  console.error("VERIFICATION FAILED:", err);
  process.exit(1);
});
