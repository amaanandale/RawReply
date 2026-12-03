import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db/client";
import { accountStore } from "@/lib/storage/account-store";
import { serverError } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

export async function GET(req) {
  const auth = await requireSuperAdmin(req);
  if (!auth.authorized) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search") || "";
    const status = searchParams.get("status") || "";
    const filter = searchParams.get("filter") || "";
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "20", 10)));
    const offset = (page - 1) * limit;

    const [customers, total] = await Promise.all([
      db.listAllCustomers({ search, status, filter, limit, offset }),
      db.countAllCustomers({ search, status, filter }),
    ]);

    const userIds = customers.map((c) => c.id);
    const [allUserOrgs, allConnectedAccounts] = await Promise.all([
      db.listOrganizationsForUsers(userIds),
      accountStore.listAllAccounts(),
    ]);

    const orgIds = allUserOrgs.map((o) => o.id);
    const automationCountsMap = await db.listAutomationCountsByOrganizations(orgIds);

    const orgsByUser = new Map();
    for (const org of allUserOrgs) {
      if (!orgsByUser.has(org.user_id)) orgsByUser.set(org.user_id, []);
      orgsByUser.get(org.user_id).push(org);
    }

    const connectedAccountsByOrg = new Map();
    for (const acc of allConnectedAccounts) {
      if (acc.status !== "connected") continue;
      connectedAccountsByOrg.set(
        acc.organizationId,
        (connectedAccountsByOrg.get(acc.organizationId) || 0) + 1
      );
    }

    const customersWithDetails = customers.map((c) => {
      const orgs = orgsByUser.get(c.id) || [];
      let connectedIgCount = 0;
      let automationsCount = 0;

      for (const org of orgs) {
        connectedIgCount += connectedAccountsByOrg.get(org.id) || 0;
        automationsCount += automationCountsMap.get(org.id) || 0;
      }

      return {
        ...c,
        auth_provider: c.auth_provider || "email_otp",
        email_verified: Boolean(c.email_verified_at || c.auth_provider === "google"),
        instagram_accounts_count: connectedIgCount,
        instagram_accounts_limit: 4,
        subscription_status: "Free Launch Plan — Active",
        automations_count: automationsCount,
        organizations: orgs.map((o) => ({ id: o.id, name: o.name, role: o.role })),
      };
    });

    let filteredResults = customersWithDetails;
    if (filter === "instagram") {
      filteredResults = filteredResults.filter((c) => c.instagram_accounts_count > 0);
    } else if (filter === "no_instagram") {
      filteredResults = filteredResults.filter((c) => c.instagram_accounts_count === 0);
    }

    return NextResponse.json({
      success: true,
      customers: filteredResults,
      pagination: {
        page,
        limit,
        total: filter === "instagram" || filter === "no_instagram" ? filteredResults.length : total,
        totalPages:
          Math.ceil(
            (filter === "instagram" || filter === "no_instagram" ? filteredResults.length : total) / limit
          ) || 1,
      },
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/admin/customers",
      safeMessage: "Failed to load customers.",
    });
  }
}
