import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { leadStore } from "@/lib/storage/lead-store";
import { checkRateLimit, getClientIp } from "@/lib/auth/rate-limiter";
import { badRequest, serverError, tooManyRequests, unauthorized } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

/**
 * GET /api/leads
 * Lists paginated, filtered qualified leads for the authenticated organization.
 */
export async function GET(req) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return unauthorized();
  }
  if (!session.organizationId) {
    return badRequest("No active workspace found.");
  }

  const { searchParams } = new URL(req.url);
  const search = searchParams.get("search") || "";
  const status = searchParams.get("status") || "";
  const platform = searchParams.get("platform") || "";
  const automationId = searchParams.get("automationId") || "";
  const accountId = searchParams.get("accountId") || "";
  const startDate = searchParams.get("startDate") || "";
  const endDate = searchParams.get("endDate") || "";
  const sort = searchParams.get("sort") || "newest";
  const page = parseInt(searchParams.get("page") || "1", 10);
  const limit = parseInt(searchParams.get("limit") || "25", 10);

  try {
    const result = await leadStore.listLeads(session.organizationId, {
      search,
      status,
      platform,
      automationId,
      accountId,
      startDate,
      endDate,
      sort,
      page,
      limit,
    });

    const stats = await leadStore.getLeadStats(session.organizationId);

    return NextResponse.json({
      ...result,
      stats,
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/leads",
      organizationId: session.organizationId,
      safeMessage: "Failed to retrieve qualified leads",
    });
  }
}

/**
 * POST /api/leads
 * Creates or updates a qualified lead for the authenticated organization.
 * ONLY individuals who provide a valid international mobile number become leads.
 */
export async function POST(req) {
  const clientIp = getClientIp(req);
  const rateLimit = checkRateLimit(`lead_submit:${clientIp}`, 30, 60 * 1000);
  if (!rateLimit.allowed) {
    return tooManyRequests("Too many lead submissions. Please wait.", rateLimit.resetInSeconds);
  }

  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return unauthorized();
  }

  const organizationId = session.organizationId;
  if (!organizationId) {
    return badRequest("No active workspace found.");
  }

  const body = await req.json().catch(() => ({}));

  try {
    const result = await leadStore.createOrUpdateLead({
      ...body,
      organizationId,
    });

    return NextResponse.json(
      {
        success: true,
        lead: result.lead,
        isNew: result.isNew,
      },
      { status: result.isNew ? 201 : 200 }
    );
  } catch (err) {
    const msg = String(err?.message || "");
    const isValidationErr = msg.includes("Lead rejected") || msg.includes("required");
    if (isValidationErr) {
      return badRequest(msg);
    }
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/leads",
      organizationId,
      safeMessage: "Failed to process lead qualification",
    });
  }
}

