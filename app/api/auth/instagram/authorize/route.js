import { NextResponse } from "next/server";

/**
 * GET /api/auth/instagram/authorize
 * Transparent forwarder to /api/auth/meta/authorize?platform=instagram.
 *
 * In Meta's platform architecture, Instagram Professional accounts are connected via
 * Meta's Unified Login (facebook.com/dialog/oauth) with prompt=login, which renders the
 * "Log in with Instagram" button and Instagram account selection dialog.
 */
export async function GET(req) {
  const url = new URL(req.url);
  const searchParams = new URLSearchParams(url.searchParams);
  if (!searchParams.has("platform")) {
    searchParams.set("platform", "instagram");
  }

  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ||
    `${req.headers.get("x-forwarded-proto") || "http"}://${req.headers.get("host") || "localhost:3000"}`;

  const targetUrl = new URL("/api/auth/meta/authorize", appUrl);
  targetUrl.search = searchParams.toString();

  return NextResponse.redirect(targetUrl.toString());
}
