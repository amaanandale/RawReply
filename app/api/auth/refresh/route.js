import { NextResponse } from "next/server";
import { getTokensFromRequest, setAuthCookies, clearAuthCookies } from "@/lib/auth/cookies";
import { refreshSession } from "@/lib/auth/session";
import { checkRateLimit, getClientIp } from "@/lib/auth/rate-limiter";
import { tooManyRequests } from "@/lib/http/response";

export async function POST(req) {
  const clientIp = getClientIp(req);
  const rateLimit = checkRateLimit(`refresh:${clientIp}`, 30, 60 * 1000);
  if (!rateLimit.allowed) {
    return tooManyRequests(
      `Too many token refresh requests. Please wait ${rateLimit.resetInSeconds} seconds.`,
      rateLimit.resetInSeconds
    );
  }

  const { refreshToken } = getTokensFromRequest(req);
  if (!refreshToken) {
    const res = NextResponse.json({ error: "Missing refresh token" }, { status: 401 });
    clearAuthCookies(res);
    return res;
  }

  const userAgent = req.headers.get("user-agent") || "";
  const result = await refreshSession(refreshToken, { userAgent, ipAddress: clientIp });
  if (!result.success) {
    const res = NextResponse.json({ error: result.error }, { status: 401 });
    clearAuthCookies(res);
    return res;
  }

  const response = NextResponse.json({
    success: true,
    userId: result.userId,
    organizationId: result.organizationId,
    role: result.role,
  });

  setAuthCookies(response, {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
  });

  return response;
}

