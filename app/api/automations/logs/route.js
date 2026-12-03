import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { serverError } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

/**
 * GET /api/automations/logs
 * Retrieves real-time automation execution & error logs for the organization.
 * Supports filtering by platform ('all', 'instagram', 'facebook_page') and status ('all', 'errors', 'delivered').
 */
export async function GET(req) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const organizationId = session.organizationId;
  if (!organizationId) {
    return NextResponse.json({ error: "Missing organization context" }, { status: 400 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const platform = searchParams.get("platform") || "all";
    const status = searchParams.get("status") || "all";
    const limit = parseInt(searchParams.get("limit") || "50", 10);
    const offset = parseInt(searchParams.get("offset") || "0", 10);

    const logs = await db.listAutomationLogs({
      organizationId,
      platform,
      status,
      limit: Math.min(100, Math.max(1, limit)),
      offset: Math.max(0, offset),
    });

    return NextResponse.json({
      success: true,
      logs,
      total: logs.length,
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/automations/logs",
      organizationId,
      safeMessage: "Failed to load automation logs.",
    });
  }
}
