import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { createAccessToken } from "@/lib/auth/tokens";
import { setAuthCookies } from "@/lib/auth/cookies";
import { getMetaRedirectUri } from "@/lib/meta/constants";
import {
  validateAndConsumeOAuthState,
  STATE_COOKIE_NAME,
} from "@/lib/meta/oauth-state";
import {
  exchangeCodeForUserToken,
  exchangeForLongLivedToken,
  fetchAllInstagramAccounts,
  fetchUserFacebookPages,
  subscribePageToWebhooks,
  subscribeInstagramAccountToWebhooks,
  fetchInstagramMedia,
  graphRequest,
  instagramFetch,
  sanitizeAndValidateAccessToken,
} from "@/lib/meta/client";
import { db } from "@/lib/db/client";
import { accountStore } from "@/lib/storage/account-store";
import { logSystemError, ERROR_CATEGORIES, ERROR_SEVERITIES } from "@/lib/monitoring/error-logger";

/**
 * GET /api/auth/meta/callback
 * Handles the Meta Instagram API with Unified Login callback:
 * 1. Safely checks for Meta authorization denials/errors.
 * 2. Strictly validates the OAuth state and HttpOnly cookie BEFORE token exchange.
 * 3. Enforces single-use state consumption to prevent replay attacks.
 * 4. Preserves organization-level account isolation.
 * 5. Exchanges the authorization code for long-lived credentials and saves the account with AES-256-GCM encryption.
 */
export async function GET(req) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const stateParam = searchParams.get("state");
  const errorParam = searchParams.get("error");
  const errorDescription = searchParams.get("error_description");

  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ||
    `${req.headers.get("x-forwarded-proto") || "http"}://${req.headers.get("host") || "localhost:3000"}`;
  const accountsRedirectUrl = new URL("/dashboard/accounts", appUrl);

  // Helper to clear the state cookie on any terminal redirect response
  function redirectWithClearedCookie(url) {
    const res = NextResponse.redirect(url);
    res.cookies.delete(STATE_COOKIE_NAME);
    return res;
  }

  /**
   * Returns a polished HTML page that:
   * 1. Broadcasts completion via BroadcastChannel('rawreply_oauth'), localStorage, and window.opener.postMessage
   *    so the original RawReply dashboard tab updates immediately.
   * 2. Attempts window.close() immediately (and on timer), closing the popup automatically.
   * 3. NEVER redirects or loads /dashboard inside the popup window.
   */
  function popupResponse({ success, username, platform = "instagram", error, accessTokenToSync }) {
    const isFb = platform === "facebook" || platform === "facebook_page";
    const platformLabel = isFb ? "Facebook Page" : "Instagram";

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>RawReply — ${success ? `${platformLabel} Connected!` : "Connection Failed"}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 1.5rem;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 1rem;
      padding: 2rem 1.75rem;
      max-width: 400px;
      width: 100%;
      text-align: center;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -2px rgba(0, 0, 0, 0.05);
    }
    .icon {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 1rem;
    }
    .icon-success {
      background: #ecfdf5;
      color: #059669;
    }
    .icon-error {
      background: #fef2f2;
      color: #dc2626;
    }
    h2 {
      font-size: 1.25rem;
      font-weight: 700;
      margin-bottom: 0.5rem;
      color: #0f172a;
    }
    p {
      font-size: 0.875rem;
      color: #64748b;
      line-height: 1.5;
      margin-bottom: 1.25rem;
    }
    .badge {
      display: inline-block;
      padding: 0.35rem 0.75rem;
      border-radius: 9999px;
      background: #f1f5f9;
      color: #334155;
      font-weight: 600;
      font-size: 0.8125rem;
      margin-bottom: 1.5rem;
    }
    .btn {
      display: block;
      width: 100%;
      padding: 0.75rem 1rem;
      border-radius: 0.5rem;
      font-size: 0.875rem;
      font-weight: 600;
      cursor: pointer;
      border: none;
      transition: background 0.15s ease;
      text-decoration: none;
    }
    .btn-primary {
      background: #059669;
      color: #ffffff;
    }
    .btn-primary:hover {
      background: #047857;
    }
    .subtext {
      margin-top: 1rem;
      font-size: 0.8125rem;
      color: #64748b;
      line-height: 1.4;
    }
  </style>
</head>
<body>
  <div class="card">
    ${success ? `
      <div class="icon icon-success">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      </div>
      <h2>${platformLabel} Connected!</h2>
      <p>Your ${isFb ? "Facebook Page" : "Instagram Professional account"} was connected successfully.</p>
      ${username ? `<div class="badge">${isFb ? username : "@" + username}</div>` : ""}
      <button class="btn btn-primary" onclick="handleClose()">Close Window</button>
      <p class="subtext">You can safely close this window. Your dashboard tab is already updated.</p>
    ` : `
      <div class="icon icon-error">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="15" y1="9" x2="9" y2="15"></line>
          <line x1="9" y1="9" x2="15" y2="15"></line>
        </svg>
      </div>
      <h2>Connection Incomplete</h2>
      <p>${error || "Failed to complete connection. Please try again."}</p>
      <button class="btn btn-primary" onclick="handleClose()">Close Window</button>
      <p class="subtext">Please close this window and try connecting again.</p>
    `}
  </div>

  <script>
    var payload = {
      type: "META_OAUTH_COMPLETE",
      success: ${success ? "true" : "false"},
      platform: "${platform}",
      username: ${JSON.stringify(username || null)},
      error: ${JSON.stringify(error || null)},
      ts: Date.now()
    };

    // 1. BroadcastChannel (highest reliability between tabs/popups of the same origin)
    try {
      if (typeof BroadcastChannel !== "undefined") {
        var bc = new BroadcastChannel("rawreply_oauth");
        bc.postMessage(payload);
        bc.close();
      }
    } catch(e) {}

    // 2. localStorage (reaches parent window across all tabs and opener states)
    try {
      localStorage.setItem("rawreply_oauth_complete", JSON.stringify(payload));
    } catch(e) {}

    // 3. postMessage to window.opener if accessible
    try {
      if (window.opener && typeof window.opener.postMessage === "function") {
        window.opener.postMessage(payload, "*");
      }
    } catch(e) {}

    // 4. Attempt automatic self-closing
    function attemptClose() {
      try { window.close(); } catch(e) {}
    }

    attemptClose();
    setTimeout(attemptClose, 250);
    setTimeout(attemptClose, 800);

    function handleClose() {
      attemptClose();
    }
  </script>
</body>
</html>`;

    const res = new NextResponse(html, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
    res.cookies.delete(STATE_COOKIE_NAME);
    if (accessTokenToSync) {
      setAuthCookies(res, { accessToken: accessTokenToSync });
    }
    return res;
  }

  // Track whether this flow was opened in a popup (determined after state validation)
  let isPopupFlow = false;

  // 1. Handle user cancellation or Meta authorization denial safely
  if (errorParam) {
    console.warn(
      JSON.stringify({
        level: "warn",
        service: "MetaOAuthCallback",
        action: "oauth_denied_by_user_or_meta",
        error: errorParam,
        description: errorDescription,
        timestamp: new Date().toISOString(),
      })
    );

    // Try to detect popup from signed stateParam or cookie before state validation (best effort)
    if (stateParam && stateParam.includes(".")) {
      try {
        const [pb64] = stateParam.split(".");
        const parsed = JSON.parse(Buffer.from(pb64, "base64url").toString("utf8"));
        if (parsed.popup) isPopupFlow = true;
      } catch {}
    }
    if (!isPopupFlow) {
      try {
        const cv = req.cookies?.get?.(STATE_COOKIE_NAME)?.value;
        if (cv) {
          const raw = Buffer.from(cv, "base64url").toString("utf8");
          const { payload } = JSON.parse(raw);
          const parsed = JSON.parse(payload);
          if (parsed.popup) isPopupFlow = true;
        }
      } catch {}
    }

    if (isPopupFlow) {
      return popupResponse({
        success: false,
        error: errorDescription || "Instagram authorization was cancelled or denied by Meta.",
      });
    }

    accountsRedirectUrl.searchParams.set("error", "oauth_denied");
    accountsRedirectUrl.searchParams.set(
      "message",
      errorDescription || "Instagram authorization was cancelled or denied by Meta."
    );
    return redirectWithClearedCookie(accountsRedirectUrl.toString());
  }

  // 2. Resolve current session (if available) for organization authorization verification
  const session = await getCurrentSession(req);

  // 3. Read the HttpOnly state cookie
  const cookieValue = req.cookies?.get?.(STATE_COOKIE_NAME)?.value;

  // 4. Validate and consume OAuth state BEFORE exchanging the authorization code
  // Rejects missing, expired, mismatched, tampered, or previously used states.
  const validation = await validateAndConsumeOAuthState({
    stateParam,
    cookieValue,
    sessionOrgId: session?.organizationId,
    sessionUser: session?.user,
  });

  if (!validation.valid) {
    console.error(
      JSON.stringify({
        level: "error",
        service: "MetaOAuthCallback",
        action: "state_validation_rejected",
        code: validation.code,
        error: validation.error,
        timestamp: new Date().toISOString(),
      })
    );
    if (validation.popup) {
      return popupResponse({
        success: false,
        error: validation.error || "OAuth state verification failed. Please try connecting again.",
      });
    }
    accountsRedirectUrl.searchParams.set("error", validation.code || "invalid_state");
    accountsRedirectUrl.searchParams.set(
      "message",
      validation.error || "OAuth state verification failed. Please try connecting again."
    );
    return redirectWithClearedCookie(accountsRedirectUrl.toString());
  }

  // Determine if this OAuth flow was initiated in a popup window
  isPopupFlow = Boolean(validation.popup);

  // 5. Ensure authorization code is present
  if (!code) {
    console.warn(
      JSON.stringify({
        level: "warn",
        service: "MetaOAuthCallback",
        action: "missing_authorization_code",
        timestamp: new Date().toISOString(),
      })
    );

    if (isPopupFlow) {
      return popupResponse({ success: false, error: "Missing authorization code from Meta callback." });
    }

    accountsRedirectUrl.searchParams.set("error", "missing_code");
    accountsRedirectUrl.searchParams.set(
      "message",
      "Missing authorization code from Meta callback."
    );
    return redirectWithClearedCookie(accountsRedirectUrl.toString());
  }

  const { organizationId, platform = "instagram" } = validation;
  const redirectUri = getMetaRedirectUri(req);

  try {
    console.log(
      JSON.stringify({
        level: "info",
        service: "MetaOAuthCallback",
        action: "exchanging_code_for_token",
        organizationId,
        platform,
        redirectUri,
        timestamp: new Date().toISOString(),
      })
    );

    // 6. Exchange authorization code for short-lived token (store raw access_token string only)
    const tokenData = await exchangeCodeForUserToken({
      code,
      redirectUri,
    });
    if (!tokenData || typeof tokenData.access_token !== "string") {
      throw new Error("Meta OAuth token exchange did not return a valid access_token string.");
    }
    const shortLivedToken = sanitizeAndValidateAccessToken(
      tokenData.access_token,
      "MetaOAuthCallback:shortLivedToken"
    );

    // 7. Exchange for 60-day long-lived User token (routes IG* to graph.instagram.com, EAA* to graph.facebook.com)
    let longLivedUserToken = shortLivedToken;
    let expiresInSeconds = tokenData.expires_in || 60 * 24 * 60 * 60;
    try {
      const longLivedResponse = await exchangeForLongLivedToken(shortLivedToken);
      if (longLivedResponse && typeof longLivedResponse.access_token === "string" && longLivedResponse.access_token.trim()) {
        longLivedUserToken = sanitizeAndValidateAccessToken(
          longLivedResponse.access_token,
          "MetaOAuthCallback:longLivedToken"
        );
        if (longLivedResponse.expires_in) {
          expiresInSeconds = longLivedResponse.expires_in;
        }
      }
    } catch (exchangeErr) {
      console.warn(
        "[MetaOAuthCallback] Long-lived token exchange fallback to exchanged token:",
        exchangeErr.message
      );
    }
    const tokenExpiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

    const isPlatform = organizationId === "org_platform_super_admin";

    // ─────────────────────────────────────────────────────────────
    // BRANCH A: FACEBOOK PAGE CONNECTION FLOW
    // ─────────────────────────────────────────────────────────────
    if (platform === "facebook" || platform === "facebook_page") {
      const facebookPages = await fetchUserFacebookPages(longLivedUserToken);

      if (!facebookPages || facebookPages.length === 0) {
        if (isPopupFlow) {
          return popupResponse({
            success: false,
            platform: "facebook_page",
            error: "No Facebook Pages were found for your account. Please ensure you are an Administrator of at least one Facebook Page.",
          });
        }
        accountsRedirectUrl.searchParams.set("error", "no_facebook_pages");
        accountsRedirectUrl.searchParams.set(
          "message",
          "No Facebook Pages were found for your account. Please ensure you are an Administrator of at least one Facebook Page."
        );
        return redirectWithClearedCookie(accountsRedirectUrl.toString());
      }

      // Enforce 4-account limit for customer workspaces before saving
      if (!isPlatform) {
        const existingAccounts = await accountStore.listAccounts(organizationId);
        const isAlreadyConnected = existingAccounts.some(
          (a) => a.id === facebookPages[0].pageId || a.pageId === facebookPages[0].pageId
        );
        if (!isAlreadyConnected && existingAccounts.length >= 4) {
          if (isPopupFlow) {
            return popupResponse({
              success: false,
              platform: "facebook_page",
              error: "Maximum limit of 4 connected accounts reached. Please disconnect an existing account first.",
            });
          }
          accountsRedirectUrl.searchParams.set("error", "account_limit_reached");
          accountsRedirectUrl.searchParams.set(
            "message",
            "Maximum limit of 4 connected accounts reached. Please disconnect an existing account first."
          );
          return redirectWithClearedCookie(accountsRedirectUrl.toString());
        }
      }

      const primaryPage = facebookPages[0];

      // Save Facebook Page in AccountStore with platform = 'facebook_page' (encrypts pageToken -> encrypted_page_token)
      await accountStore.saveAccount({
        organizationId,
        platform: "facebook_page",
        instagramBusinessId: primaryPage.pageId,
        pageId: primaryPage.pageId,
        pageName: primaryPage.pageName,
        username: primaryPage.pageName,
        name: primaryPage.pageName,
        profilePictureUrl: primaryPage.profilePictureUrl,
        accountType: "PAGE",
        accessToken: longLivedUserToken,
        pageToken: primaryPage.pageToken,
        tokenExpiresAt,
      });

      // Decrypt stored encrypted_page_token (falling back to primaryPage.pageToken) and subscribe feed + messages webhooks
      let pageWebhookStatus = "subscribed";
      let pageWebhookError = null;
      try {
        const storedTokens = await accountStore
          .getDecryptedTokens(organizationId, primaryPage.pageId)
          .catch(() => null);
        const pageAccessToken = storedTokens?.pageToken || primaryPage.pageToken;
        if (!pageAccessToken) {
          throw new Error("Facebook Page access token is missing; cannot subscribe page webhooks.");
        }
        await subscribePageToWebhooks({
          pageId: primaryPage.pageId,
          pageAccessToken,
        });
      } catch (webhookErr) {
        pageWebhookStatus = "error";
        pageWebhookError = webhookErr.message;
        console.warn(
          JSON.stringify({
            level: "warn",
            service: "MetaOAuthCallback",
            action: "facebook_webhook_subscription_warning",
            pageId: primaryPage.pageId,
            error: webhookErr.message,
          })
        );
      }

      await db.updateInstagramAccountWebhook(primaryPage.pageId, {
        status: pageWebhookStatus,
        error: pageWebhookError,
      }).catch(() => {});

      console.log(
        JSON.stringify({
          level: "info",
          service: "MetaOAuthCallback",
          action: "facebook_page_connected_successfully",
          organizationId,
          pageId: primaryPage.pageId,
          pageName: primaryPage.pageName,
        })
      );

      const destinationUrl = isPlatform
        ? new URL("/admin/integrations", appUrl)
        : accountsRedirectUrl;

      destinationUrl.searchParams.set("success", "connected");
      destinationUrl.searchParams.set("platform", "facebook_page");
      destinationUrl.searchParams.set("username", primaryPage.pageName);

      if (isPopupFlow) {
        return popupResponse({ success: true, username: primaryPage.pageName, platform: "facebook_page" });
      }

      return redirectWithClearedCookie(destinationUrl.toString());
    }

    // ─────────────────────────────────────────────────────────────
    // BRANCH B: INSTAGRAM PROFESSIONAL ACCOUNT CONNECTION FLOW
    // Routes IG* tokens to graph.instagram.com/v21.0/me and EAA* tokens to graph.facebook.com/v21.0
    // ─────────────────────────────────────────────────────────────
    let availableInstagramAccounts = [];

    if (longLivedUserToken.startsWith("IG")) {
      try {
        const meRes = await instagramFetch(
          `me?fields=user_id,id,username,name,profile_picture_url,followers_count,account_type`,
          { accessToken: longLivedUserToken }
        );
        const igId = String(meRes.user_id || meRes.id || "");
        if (igId) {
          availableInstagramAccounts.push({
            instagram: {
              id: igId,
              username: meRes.username || `ig_${igId}`,
              name: meRes.name || meRes.username || "Instagram Account",
              profilePictureUrl: meRes.profile_picture_url || null,
              followersCount: meRes.followers_count || 0,
              accountType: meRes.account_type || "BUSINESS",
            },
            pageId: null,
            pageName: null,
            pageToken: longLivedUserToken,
            isUnifiedLogin: true,
            isStandalone: true,
          });
        }
      } catch (igMeErr) {
        console.warn("[MetaOAuthCallback] graph.instagram.com /me check note:", igMeErr.message);
      }
    } else {
      // 1. Standalone Instagram Accounts via /me/assigned_instagram_accounts (Meta Unified Login)
      try {
        const assignedRes = await graphRequest(
          `me/assigned_instagram_accounts?fields=id,username,name,profile_picture_url,followers_count&access_token=${encodeURIComponent(longLivedUserToken)}`
        );
        const assignedList = assignedRes.data || [];
        for (const item of assignedList) {
          if (!item.id) continue;
          availableInstagramAccounts.push({
            instagram: {
              id: item.id,
              username: item.username || `ig_${item.id}`,
              name: item.name || item.username || "Instagram Account",
              profilePictureUrl: item.profile_picture_url || null,
              followersCount: item.followers_count || 0,
              accountType: "BUSINESS",
            },
            pageId: null,
            pageName: null,
            pageToken: longLivedUserToken,
            isUnifiedLogin: true,
            isStandalone: true,
          });
        }
      } catch (assignedErr) {
        console.warn("[MetaOAuthCallback] /me/assigned_instagram_accounts check note:", assignedErr.message);
      }

      // 2. If empty, fall back to Facebook Pages via /me/accounts for Facebook-linked accounts
      if (availableInstagramAccounts.length === 0) {
        try {
          const pagesRes = await graphRequest(
            `me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name,profile_picture_url,followers_count}&access_token=${encodeURIComponent(longLivedUserToken)}`
          );
          const pagesList = pagesRes.data || [];
          for (const page of pagesList) {
            if (!page.instagram_business_account?.id) continue;
            const ig = page.instagram_business_account;
            availableInstagramAccounts.push({
              instagram: {
                id: ig.id,
                username: ig.username || `ig_${ig.id}`,
                name: ig.name || ig.username || page.name,
                profilePictureUrl: ig.profile_picture_url || null,
                followersCount: ig.followers_count || 0,
                accountType: "BUSINESS",
              },
              pageId: page.id,
              pageName: page.name,
              pageToken: page.access_token,
              isUnifiedLogin: false,
              isStandalone: false,
            });
          }
        } catch (pagesErr) {
          console.warn("[MetaOAuthCallback] /me/accounts check note:", pagesErr.message);
        }
      }
    }

    // 3. Fallback to comprehensive discovery if direct queries were empty
    if (availableInstagramAccounts.length === 0) {
      try {
        availableInstagramAccounts = await fetchAllInstagramAccounts(longLivedUserToken);
      } catch (fallbackErr) {
        console.warn("[MetaOAuthCallback] fetchAllInstagramAccounts fallback note:", fallbackErr.message);
      }
    }

    if (availableInstagramAccounts.length === 0) {
      // Diagnostic check: check if user has any Facebook Pages without Instagram linked
      let detectedPageName = null;
      try {
        const userPages = await fetchUserFacebookPages(longLivedUserToken);
        if (userPages && userPages.length > 0) {
          detectedPageName = userPages[0].pageName;
        }
      } catch (pageErr) {
        // Non-critical diagnostic check
      }

      const noIgMsg = detectedPageName
        ? `We detected your Facebook Page "${detectedPageName}", but no Instagram Professional account was assigned or linked. Please make sure your Instagram account is Professional and selected during Meta login.`
        : "No Instagram Professional (Business or Creator) account was found assigned or connected. Please make sure your Instagram account is Professional and selected during Meta login.";

      if (isPopupFlow) {
        return popupResponse({ success: false, error: noIgMsg });
      }

      accountsRedirectUrl.searchParams.set("error", "no_instagram_business_account");
      if (detectedPageName) {
        accountsRedirectUrl.searchParams.set("page_name", detectedPageName);
        accountsRedirectUrl.searchParams.set("message", noIgMsg);
      } else {
        accountsRedirectUrl.searchParams.set("message", noIgMsg);
      }
      return redirectWithClearedCookie(accountsRedirectUrl.toString());
    }

    // Connect Instagram Professional accounts (all discovered accounts up to the 4-account limit)
    const existingAccounts = !isPlatform ? await accountStore.listAccounts(organizationId) : [];
    const savedAccounts = [];

    for (const target of availableInstagramAccounts) {
      if (!isPlatform) {
        const isAlreadyConnected = existingAccounts.some(
          (a) => a.instagramBusinessId === target.instagram.id || a.id === target.instagram.id
        );
        if (!isAlreadyConnected && existingAccounts.length + savedAccounts.length >= 4) {
          console.warn("[MetaOAuthCallback] Workspace account limit (4) reached, skipping additional accounts");
          break;
        }
      }

      // 1. If a Facebook Page is attached, subscribe the page webhooks
      if (target.pageId && target.pageToken) {
        try {
          await subscribePageToWebhooks({
            pageId: target.pageId,
            pageAccessToken: target.pageToken,
          });
        } catch (webhookErr) {
          console.warn(
            JSON.stringify({
              level: "warn",
              service: "MetaOAuthCallback",
              action: "page_webhook_subscription_warning",
              pageId: target.pageId,
              error: webhookErr.message,
            })
          );
        }
      }

      // 2. Subscribe direct Instagram Account webhooks (comments, messages)
      const effectiveToken = sanitizeAndValidateAccessToken(
        target.pageToken || longLivedUserToken,
        `MetaOAuthCallback:${target.instagram.username}`
      );
      const tokenLoginProvider = effectiveToken.startsWith("IG") ? "instagram" : "facebook";

      try {
        await subscribeInstagramAccountToWebhooks({
          instagramBusinessId: target.instagram.id,
          accessToken: effectiveToken,
        });
      } catch (igWebhookErr) {
        console.warn(
          JSON.stringify({
            level: "warn",
            service: "MetaOAuthCallback",
            action: "ig_webhook_subscription_warning",
            instagramId: target.instagram.id,
            error: igWebhookErr.message,
          })
        );
      }

      // Durably save the account in AccountStore with AES-256-GCM encrypted raw access_token string
      await accountStore.saveAccount({
        organizationId,
        platform: "instagram",
        loginProvider: tokenLoginProvider,
        id: target.instagram.id,
        instagramBusinessId: target.instagram.id,
        username: target.instagram.username,
        name: target.instagram.name,
        profilePictureUrl: target.instagram.profilePictureUrl,
        accountType: target.instagram.accountType || "BUSINESS",
        pageId: target.pageId || null,
        pageName: target.pageName || target.instagram.name || target.instagram.username,
        accessToken: longLivedUserToken,
        pageToken: effectiveToken,
        tokenExpiresAt,
      });

      // Update webhook subscription status in database
      await db.updateInstagramAccountWebhook(target.instagram.id, {
        status: "subscribed",
        error: null,
      }).catch(() => {});

      // Immediately fetch and cache recent Instagram media into database
      try {
        const mediaResult = await fetchInstagramMedia({
          instagramAccountId: target.instagram.id,
          accessToken: effectiveToken,
          limit: 24,
        });
        if (mediaResult && mediaResult.data && mediaResult.data.length > 0) {
          await db.saveInstagramMedia(mediaResult.data, organizationId, target.instagram.id);
        }
      } catch (mediaSyncErr) {
        console.warn(
          JSON.stringify({
            level: "warn",
            service: "MetaOAuthCallback",
            action: "initial_media_sync_warning",
            username: target.instagram.username,
            error: mediaSyncErr.message,
          })
        );
      }

      savedAccounts.push(target);
    }

    if (savedAccounts.length === 0) {
      if (isPopupFlow) {
        return popupResponse({
          success: false,
          error: "Maximum limit of 4 connected accounts reached. Please disconnect an existing account first.",
        });
      }
      accountsRedirectUrl.searchParams.set("error", "account_limit_reached");
      accountsRedirectUrl.searchParams.set(
        "message",
        "Maximum limit of 4 connected accounts reached. Please disconnect an existing account first."
      );
      return redirectWithClearedCookie(accountsRedirectUrl.toString());
    }

    const primaryTarget = savedAccounts[0];

    console.log(
      JSON.stringify({
        level: "info",
        service: "MetaOAuthCallback",
        action: "accounts_connected_successfully",
        organizationId,
        count: savedAccounts.length,
        primaryUsername: primaryTarget.instagram.username,
      })
    );

    const returnPath = validation.returnTo || (platform === "facebook" ? "/dashboard/accounts" : "/dashboard");
    const destinationUrl = isPlatform
      ? new URL("/admin/integrations", appUrl)
      : new URL(returnPath, appUrl);

    destinationUrl.searchParams.set("success", "connected");
    destinationUrl.searchParams.set("platform", "instagram");
    destinationUrl.searchParams.set("username", primaryTarget.instagram.username);

    if (isPopupFlow) {
      return popupResponse({ success: true, username: primaryTarget.instagram.username, platform: "instagram" });
    }

    const redirectResponse = redirectWithClearedCookie(destinationUrl.toString());

    // Synchronize user session cookie so the browser lands in the exact workspace organization
    const activeUserId = session?.user?.id || validation.userId;
    if (activeUserId) {
      try {
        const freshAccessToken = await createAccessToken({
          userId: activeUserId,
          sessionId: session?.sessionId || `ses_${Date.now()}`,
          orgId: organizationId,
          role: session?.role || "owner",
          isSuperAdmin: Boolean(session?.isSuperAdmin),
        });
        setAuthCookies(redirectResponse, { accessToken: freshAccessToken });
      } catch (tokenErr) {
        console.warn("[MetaOAuthCallback] Session token sync note:", tokenErr.message);
      }
    }

    return redirectResponse;
  } catch (err) {
    console.error(
      JSON.stringify({
        level: "error",
        service: "MetaOAuthCallback",
        action: "oauth_flow_exception",
        error: err.message,
        status: err.status,
        code: err.code,
      })
    );

    if (isPopupFlow) {
      return popupResponse({ success: false, error: err.message || "Failed to complete Instagram account connection." });
    }

    accountsRedirectUrl.searchParams.set("error", "connection_failed");
    accountsRedirectUrl.searchParams.set(
      "message",
      err.message || "Failed to complete Instagram account connection."
    );
    return redirectWithClearedCookie(accountsRedirectUrl.toString());
  }
}
