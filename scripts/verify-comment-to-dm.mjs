/**
 * Standalone verification suite for RawReply Comment-to-DM pipelines.
 * Uses mocked global fetch and isolated in-memory stubs (zero network/DB mutations).
 *
 * Usage: node scripts/verify-comment-to-dm.mjs
 */

import assert from "node:assert/strict";
import { normalizeWebhookEvents } from "../lib/meta/webhooks.js";
import {
  sendInstagramPrivateReply,
  replyToInstagramComment,
} from "../lib/meta/client.js";
import {
  setCachedWebhookContext,
  invalidateAutomationCache,
} from "../lib/meta/runtime-cache.js";
import { processIncomingComment } from "../lib/meta/automation-runner.js";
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
    console.log("PASS [1/3]: IGAA Private DM 400 quick_replies -> plain-text fallback");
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
    console.log("PASS [2/3]: Instagram nested comment (parent_id) -> /{parent_id}/replies routing");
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

    console.log("PASS [3/3]: Facebook Page {page_id}_{post_id} matching & /{page_id}/messages + /{comment_id}/comments");
  } finally {
    invalidateAutomationCache();
    dbStub.restore();
    globalThis.fetch = originalFetch;
  }
}

async function main() {
  console.log("=== RawReply Comment-to-DM Verification Suite ===");
  await testInstagramQuickReply400PlainTextFallback();
  await testInstagramNestedCommentParentReplyRouting();
  await testFacebookPageCommentMatchingAndRouting();
  console.log("ALL 3 VERIFICATION SCENARIOS PASSED.");
}

main().catch((err) => {
  console.error("VERIFICATION FAILED:", err);
  process.exit(1);
});
