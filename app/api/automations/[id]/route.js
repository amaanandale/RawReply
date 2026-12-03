import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { accountStore } from "@/lib/storage/account-store";
import { invalidateAutomationCache } from "@/lib/meta/runtime-cache";
import { validateSafeMessageLinks } from "@/lib/validations/url";
import { badRequest, serverError } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

export async function GET(req, { params }) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "Automation ID is required." }, { status: 400 });
  }

  try {
    const automation = await db.findAutomationById(id);
    if (!automation) {
      return NextResponse.json({ error: "Automation not found." }, { status: 404 });
    }

    // Organization-level boundary check
    if (automation.organization_id !== session.organizationId && !session.isSuperAdmin) {
      return NextResponse.json({ error: "Forbidden: You do not own this automation." }, { status: 403 });
    }

    const [executions, accounts] = await Promise.all([
      db.listAutomationExecutions(id, { limit: 50 }),
      accountStore.listAccounts(automation.organization_id),
    ]);

    const account = accounts.find(
      (a) =>
        a.id === automation.account_id ||
        a.id === automation.instagram_account_id ||
        a.instagramBusinessId === automation.instagram_account_id ||
        a.pageId === automation.instagram_account_id ||
        a.facebookPageId === automation.instagram_account_id
    );

    const effectivePlatform = automation.platform || account?.platform || "instagram";

    return NextResponse.json({
      success: true,
      automation: {
        id: automation.id,
        name: automation.name,
        platform: effectivePlatform,
        organizationId: automation.organization_id,
        accountId: automation.account_id || automation.instagram_account_id,
        instagramAccountId: automation.instagram_account_id || automation.account_id,
        instagramUsername: account?.username || account?.pageName || account?.name || null,
        accountName: account?.name || account?.pageName || account?.username || null,
        accountProfilePicture: account?.profilePictureUrl || null,
        postId: automation.post_id,
        postCaption: automation.post_caption,
        postThumbnailUrl: automation.post_thumbnail_url,
        postPermalink: automation.post_permalink,
        triggerType: automation.trigger_type,
        triggerKeywords: automation.trigger_keywords ? automation.trigger_keywords.split(",") : [],
        keywordMatchType: automation.keyword_match_type || "contains",
        publicReplyEnabled: Boolean(automation.public_reply_enabled),
        publicReplyText: automation.public_reply_text,
        dmEnabled: Boolean(automation.dm_enabled),
        dmMessageText: automation.dm_message_text,
        antiSpamProtection: (automation.safe_inbox_mode ?? automation.anti_spam_protection ?? true) !== false,
        safeInboxMode: (automation.safe_inbox_mode ?? automation.anti_spam_protection ?? true) !== false,
        status: automation.status || "active",
        executionCount: automation.execution_count || 0,
        lastExecutedAt: automation.last_executed_at || null,
        createdAt: automation.created_at,
        updatedAt: automation.updated_at,
      },
      executions,
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: `/api/automations/${id}`,
      organizationId: session.organizationId,
      safeMessage: "Failed to load automation.",
    });
  }
}

export async function PATCH(req, { params }) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "Automation ID is required." }, { status: 400 });
  }

  try {
    const existing = await db.findAutomationById(id);
    if (!existing) {
      return NextResponse.json({ error: "Automation not found." }, { status: 404 });
    }

    if (existing.organization_id !== session.organizationId && !session.isSuperAdmin) {
      return NextResponse.json({ error: "Forbidden: You do not own this automation." }, { status: 403 });
    }

    const body = await req.json();
    const updates = {};

    if (body.name !== undefined) updates.name = String(body.name).trim();
    if (body.status !== undefined) updates.status = body.status === "active" ? "active" : "paused";
    if (body.publicReplyEnabled !== undefined) updates.public_reply_enabled = Boolean(body.publicReplyEnabled);
    if (body.publicReplyText !== undefined) {
      const trimmedPub = String(body.publicReplyText).trim();
      const pubUrlCheck = validateSafeMessageLinks(trimmedPub);
      if (!pubUrlCheck.valid) return badRequest(pubUrlCheck.error);
      updates.public_reply_text = trimmedPub;
    }
    if (body.dmEnabled !== undefined) updates.dm_enabled = Boolean(body.dmEnabled);
    if (body.dmMessageText !== undefined) {
      const trimmedDm = String(body.dmMessageText).trim();
      const dmUrlCheck = validateSafeMessageLinks(trimmedDm);
      if (!dmUrlCheck.valid) return badRequest(dmUrlCheck.error);
      updates.dm_message_text = trimmedDm;
    }
    if (body.safeInboxMode !== undefined || body.antiSpamProtection !== undefined) {
      const enabled = Boolean(body.safeInboxMode ?? body.antiSpamProtection);
      updates.safe_inbox_mode = enabled;
      updates.anti_spam_protection = enabled;
    }
    if (body.triggerType !== undefined) updates.trigger_type = body.triggerType;
    if (body.keywordMatchType !== undefined) updates.keyword_match_type = body.keywordMatchType;

    if (body.triggerKeywords !== undefined) {
      updates.trigger_keywords = Array.isArray(body.triggerKeywords)
        ? body.triggerKeywords.map((k) => k.trim()).filter(Boolean).join(",")
        : String(body.triggerKeywords).trim();
    }

    const updated = await db.updateAutomation(id, updates);
    invalidateAutomationCache(
      existing.organization_id,
      existing.account_id || existing.instagram_account_id
    );

    return NextResponse.json({
      success: true,
      automation: updated,
      message: "Automation updated successfully.",
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: `/api/automations/${id}`,
      organizationId: session.organizationId,
      safeMessage: "Failed to update automation.",
    });
  }
}

export async function DELETE(req, { params }) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "Automation ID is required." }, { status: 400 });
  }

  try {
    const existing = await db.findAutomationById(id);
    if (!existing) {
      return NextResponse.json({ error: "Automation not found." }, { status: 404 });
    }

    if (existing.organization_id !== session.organizationId && !session.isSuperAdmin) {
      return NextResponse.json({ error: "Forbidden: You do not own this automation." }, { status: 403 });
    }

    await db.deleteAutomation(id);
    invalidateAutomationCache(
      existing.organization_id,
      existing.account_id || existing.instagram_account_id
    );

    return NextResponse.json({
      success: true,
      message: "Automation deleted successfully.",
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: `/api/automations/${id}`,
      organizationId: session.organizationId,
      safeMessage: "Failed to delete automation.",
    });
  }
}

export const PUT = PATCH;


