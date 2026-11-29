import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { createAccessToken } from "@/lib/auth/tokens";
import { setAuthCookies } from "@/lib/auth/cookies";
import { getFacebookRedirectUri } from "@/lib/meta/constants";
import {
  validateAndConsumeOAuthState,
  STATE_COOKIE_NAME,
} from "@/lib/meta/oauth-state";
import {
  exchangeCodeForUserToken,
  exchangeForLongLivedToken,
  fetchUserFacebookPages,
  subscribePageToWebhooks,
} from "@/lib/meta/client";
import { accountStore } from "@/lib/storage/account-store";

/**
 * GET /api/auth/facebook/callback
 * Handles the Facebook Page OAuth callback:
 * 1. Safely checks for authorization denials or errors.
 * 2. Strictly validates the signed OAuth state token (immune to cross-site cookie drops).
 * 3. Exchanges the authorization code for long-lived credentials.
 * 4. Discovers Facebook Pages and saves the primary page with platform = 'facebook_page'.
 * 5. Subscribes page webhooks.
 * 6. Returns the completion page with localStorage and postMessage broadcasting.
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

  function redirectWithClearedCookie(url) {
    const res = NextResponse.redirect(url);
    res.cookies.delete(STATE_COOKIE_NAME);
    return res;
  }

  function popupResponse({ success, username, platform = "facebook_page", error, accessTokenToSync }) {
    const targetUrl = `${appUrl}/dashboard/accounts?connected=1`;

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>RawReply — ${success ? "Facebook Page Connected!" : "Connection Failed"}</title>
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
      background: #eff6ff;
      color: #1877F2;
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
      background: #1877F2;
      color: #ffffff;
    }
    .btn-primary:hover {
      background: #166fe5;
    }
    .link {
      display: inline-block;
      margin-top: 0.875rem;
      font-size: 0.75rem;
      color: #64748b;
      text-decoration: underline;
      cursor: pointer;
    }
    .link:hover { color: #0f172a; }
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
      <h2>Facebook Page Connected!</h2>
      <p>Your Facebook Business Page was connected successfully.</p>
      ${username ? `<div class="badge">${username}</div>` : ""}
      <button class="btn btn-primary" onclick="handleDashboard()">Return to Dashboard</button>
      <a class="link" onclick="handleClose()">Close Window</a>
    ` : `
      <div class="icon icon-error">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="15" y1="9" x2="9" y2="15"></line>
          <line x1="9" y1="9" x2="15" y2="15"></line>
        </svg>
      </div>
      <h2>Connection Incomplete</h2>
      <p>${error || "Failed to connect Facebook Page. Please try again."}</p>
      <button class="btn btn-primary" onclick="handleDashboard()">Return to Dashboard</button>
      <a class="link" onclick="handleClose()">Close Window</a>
    `}
  </div>

  <script>
    var targetUrl = "${targetUrl}";
    var hasOpener = false;

    // 1. Write localStorage event (always reaches parent window across tabs and instances)
    try {
      localStorage.setItem('rawreply_oauth_complete', JSON.stringify({
        ts: Date.now(),
        platform: "${platform}",
        success: ${success ? "true" : "false"},
        username: ${JSON.stringify(username || null)}
      }));
    } catch(e) {}

    // 2. Direct postMessage to window.opener if accessible
    try {
      if (window.opener && typeof window.opener.postMessage === 'function') {
        hasOpener = true;
        window.opener.postMessage({ type: 'META_OAUTH_COMPLETE', success: ${success ? "true" : "false"}, platform: "${platform}", username: ${JSON.stringify(username || null)} }, '*');
      }
    } catch(e) {}

    // 3. Attempt window.close() if opener exists
    if (hasOpener) {
      try { window.close(); } catch(e) {}
    }

    // 4. If !window.opener (same-tab redirect), auto-redirect after 1.5s
    if (!hasOpener) {
      setTimeout(function() {
        window.location.replace(targetUrl);
      }, 1500);
    }

    function handleClose() {
      try { window.close(); } catch(e) {}
      setTimeout(function() {
        window.location.replace(targetUrl);
      }, 300);
    }

    function handleDashboard() {
      window.location.replace(targetUrl);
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

  let isPopupFlow = true;

  if (errorParam) {
    const msg = errorDescription || "Facebook authorization was cancelled or denied.";
    return popupResponse({ success: false, error: msg });
  }

  const session = await getCurrentSession(req);
  const cookieValue = req.cookies?.get?.(STATE_COOKIE_NAME)?.value;

  const validation = await validateAndConsumeOAuthState({
    stateParam,
    cookieValue,
    sessionOrgId: session?.organizationId,
    sessionUser: session?.user,
  });

  if (!validation.valid) {
    console.error("[FacebookOAuthCallback] State validation failed:", validation.error);
    return popupResponse({ success: false, error: validation.error || "State verification failed." });
  }

  isPopupFlow = Boolean(validation.popup);

  if (!code) {
    return popupResponse({ success: false, error: "Missing authorization code from Facebook." });
  }

  const { organizationId } = validation;
  const redirectUri = getFacebookRedirectUri(req);

  try {
    const tokenResponse = await exchangeCodeForUserToken({
      code,
      redirectUri,
    });
    const shortLivedToken = tokenResponse.access_token;
    const longLivedResponse = await exchangeForLongLivedToken(shortLivedToken);
    const longLivedUserToken = longLivedResponse.access_token;
    const expiresInSeconds = longLivedResponse.expires_in || 60 * 24 * 60 * 60;
    const tokenExpiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

    const facebookPages = await fetchUserFacebookPages(longLivedUserToken);
    if (!facebookPages || facebookPages.length === 0) {
      return popupResponse({
        success: false,
        error: "No Facebook Pages were found for your account. Please ensure you are an Administrator of at least one Facebook Page.",
      });
    }

    const isPlatform = organizationId === "org_platform_super_admin";
    if (!isPlatform) {
      const existingAccounts = await accountStore.listAccounts(organizationId);
      const isAlreadyConnected = existingAccounts.some(
        (a) => a.id === facebookPages[0].pageId || a.pageId === facebookPages[0].pageId
      );
      if (!isAlreadyConnected && existingAccounts.length >= 4) {
        return popupResponse({
          success: false,
          error: "Maximum limit of 4 connected accounts reached. Please disconnect an existing account first.",
        });
      }
    }

    const primaryPage = facebookPages[0];

    try {
      await subscribePageToWebhooks({
        pageId: primaryPage.pageId,
        pageAccessToken: primaryPage.pageToken,
      });
    } catch (whErr) {
      console.warn("[FacebookOAuthCallback] Webhook subscription warning:", whErr.message);
    }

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

    return popupResponse({
      success: true,
      username: primaryPage.pageName,
      platform: "facebook_page",
    });
  } catch (err) {
    console.error("[FacebookOAuthCallback] Exception:", err.message);
    return popupResponse({
      success: false,
      error: err.message || "Failed to complete Facebook Page connection.",
    });
  }
}
