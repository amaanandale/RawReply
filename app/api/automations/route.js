import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { accountStore } from "@/lib/storage/account-store";
import { invalidateAutomationCache } from "@/lib/meta/runtime-cache";
import { validateSafeMessageLinks } from "@/lib/validations/url";
import { badRequest, serverError, unauthorized } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

export async function GET(req) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const organizationId = session.organizationId;
  if (!organizationId) {
    return NextResponse.json({ error: "No active workspace found." }, { status: 400 });
  }

  const { searchParams } = new URL(req.url);
  const platformParam = searchParams.get("platform");

  try {
    const [automations, accounts] = await Promise.all([
      db.listAutomations(organizationId, { platform: platformParam || "" }),
      accountStore.listAccounts(organizationId),
    ]);

    let enriched = automations.map((a) => {
      const acc = accounts.find(
        (accItem) =>
          accItem.id === a.account_id ||
          accItem.id === a.instagram_account_id ||
          accItem.instagramBusinessId === a.instagram_account_id ||
          accItem.pageId === a.instagram_account_id ||
          accItem.facebookPageId === a.instagram_account_id
      );

      const effectivePlatform = a.platform || acc?.platform || "instagram";

      return {
        id: a.id,
        name: a.name,
        platform: effectivePlatform,
        organizationId: a.organization_id,
        accountId: a.account_id || a.instagram_account_id,
        instagramAccountId: a.instagram_account_id || a.account_id,
        instagramUsername: acc?.username || acc?.pageName || acc?.name || null,
        accountName: acc?.name || acc?.pageName || acc?.username || null,
        accountProfilePicture: acc?.profilePictureUrl || null,
        postId: a.post_id,
        postCaption: a.post_caption,
        postThumbnailUrl: a.post_thumbnail_url,
        postPermalink: a.post_permalink,
        triggerType: a.trigger_type,
        triggerKeyword: a.trigger_keyword,
        triggerKeywords: a.trigger_keywords ? a.trigger_keywords.split(",") : [],
        keywordMatchType: a.keyword_match_type || "contains",
        publicReplyEnabled: Boolean(a.public_reply_enabled),
        publicReplyText: a.public_reply_text,
        dmEnabled: Boolean(a.dm_enabled),
        dmMessageText: a.dm_message_text,
        antiSpamProtection: (a.safe_inbox_mode ?? a.anti_spam_protection ?? true) !== false,
        safeInboxMode: (a.safe_inbox_mode ?? a.anti_spam_protection ?? true) !== false,
        status: a.status || "active",
        executionCount: a.execution_count || 0,
        lastExecutedAt: a.last_executed_at || null,
        createdAt: a.created_at,
        updatedAt: a.updated_at,
      };
    });

    if (platformParam && platformParam !== "all") {
      enriched = enriched.filter((a) => a.platform === platformParam || a.platform === "all");
    }

    return NextResponse.json({
      success: true,
      automations: enriched,
      total: enriched.length,
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/automations",
      organizationId,
      safeMessage: "Failed to load automations.",
    });
  }
}

export async function POST(req) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const organizationId = session.organizationId;
  if (!organizationId) {
    return NextResponse.json({ error: "No active workspace found." }, { status: 400 });
  }

  try {
    const body = await req.json();
    const {
      name,
      platform = "instagram",
      accountId,
      instagramAccountId,
      postId,
      postCaption = null,
      postThumbnailUrl = null,
      postPermalink = null,
      triggerType = "any",
      triggerKeywords = [],
      keywordMatchType = "contains",
      publicReplyEnabled = true,
      publicReplyText = null,
      dmEnabled = true,
      dmMessageText = null,
      antiSpamProtection = true,
      safeInboxMode = null,
    } = body;

    const targetAccountId = accountId || instagramAccountId;

    // 1. Validation
    if (!name || typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Automation name is required." }, { status: 400 });
    }

    if (!targetAccountId) {
      return NextResponse.json({ error: "Please select a connected Instagram account or Facebook Page." }, { status: 400 });
    }

    if (!postId) {
      return NextResponse.json({ error: "Please select a post or video." }, { status: 400 });
    }

    // Must enable at least one action (public reply or DM)
    if (!publicReplyEnabled && !dmEnabled) {
      return NextResponse.json(
        { error: "Please enable at least one automation action: Public Comment Reply or Private DM." },
        { status: 400 }
      );
    }

    if (publicReplyEnabled && (!publicReplyText || !publicReplyText.trim())) {
      return NextResponse.json(
        { error: "Public comment reply message cannot be empty when enabled." },
        { status: 400 }
      );
    }

    if (dmEnabled && (!dmMessageText || !dmMessageText.trim())) {
      return badRequest("Private DM message cannot be empty when enabled.");
    }

    if (publicReplyEnabled) {
      const pubUrlCheck = validateSafeMessageLinks(publicReplyText);
      if (!pubUrlCheck.valid) return badRequest(pubUrlCheck.error);
    }

    if (dmEnabled) {
      const dmUrlCheck = validateSafeMessageLinks(dmMessageText);
      if (!dmUrlCheck.valid) return badRequest(dmUrlCheck.error);
    }

    // Keyword validation if keyword trigger selected
    if (triggerType === "keyword" && (!triggerKeywords || (Array.isArray(triggerKeywords) && triggerKeywords.length === 0))) {
      return NextResponse.json(
        { error: "Please configure at least one trigger keyword when using keyword matching." },
        { status: 400 }
      );
    }

    // 2. Validate that the chosen account belongs to user's workspace
    const accounts = await accountStore.listAccounts(organizationId);
    const account = accounts.find(
      (a) =>
        a.id === targetAccountId ||
        a.instagramBusinessId === targetAccountId ||
        a.pageId === targetAccountId ||
        a.facebookPageId === targetAccountId
    );

    if (!account) {
      return NextResponse.json(
        { error: "Selected account is not connected to this workspace." },
        { status: 404 }
      );
    }

    const effectivePlatform = platform || account.platform || "instagram";

    // 3. Format keywords
    const formattedKeywords = Array.isArray(triggerKeywords)
      ? triggerKeywords.map((k) => k.trim()).filter(Boolean).join(",")
      : (typeof triggerKeywords === "string" ? triggerKeywords.trim() : null);

    // 4. Save Automation
    const automation = await db.createAutomation({
      userId: session.user.id,
      organizationId,
      platform: effectivePlatform,
      accountId: account.id,
      instagramAccountId: account.id,
      name: name.trim(),
      triggerType: triggerType === "keyword" ? "keyword" : "any",
      postId: String(postId),
      postCaption: postCaption ? String(postCaption).trim() : null,
      postThumbnailUrl: postThumbnailUrl || null,
      postPermalink: postPermalink || null,
      triggerKeyword: formattedKeywords ? formattedKeywords.split(",")[0] : null,
      triggerKeywords: formattedKeywords,
      keywordMatchType: keywordMatchType === "exact" ? "exact" : "contains",
      publicReplyEnabled: Boolean(publicReplyEnabled),
      publicReplyText: publicReplyEnabled ? publicReplyText.trim() : null,
      dmEnabled: Boolean(dmEnabled),
      dmMessageText: dmEnabled ? dmMessageText.trim() : null,
      antiSpamProtection: (safeInboxMode ?? antiSpamProtection ?? true) !== false,
      safeInboxMode: (safeInboxMode ?? antiSpamProtection ?? true) !== false,
      status: "active",
    });

    invalidateAutomationCache(organizationId, account.id);

    return NextResponse.json({
      success: true,
      automation,
      message: "Automation published successfully and is now active.",
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/automations",
      organizationId,
      safeMessage: "Failed to create automation.",
    });
  }
}

