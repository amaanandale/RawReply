import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { accountStore } from "@/lib/storage/account-store";
import { integrationStore } from "@/lib/storage/integration-store";
import { isMicrosoftConfigured } from "@/lib/integrations/microsoft";
import { badRequest, serverError, unauthorized } from "@/lib/http/response";
import { ERROR_CATEGORIES } from "@/lib/monitoring/error-logger";

export async function GET(req) {
  const session = await getCurrentSession(req);
  if (!session || !session.user) {
    return unauthorized();
  }

  const organizationId = session.organizationId;
  if (!organizationId) {
    return badRequest("No active workspace found.");
  }

  try {
    // Instagram Accounts
    const igAccounts = await accountStore.listAccounts(organizationId);

    // Microsoft Integration
    const msIntegration = await integrationStore.getIntegration(organizationId);
    const isMsConfigured = isMicrosoftConfigured();

    return NextResponse.json({
      instagram: {
        connected: igAccounts.length > 0,
        accountsCount: igAccounts.length,
        accounts: igAccounts,
      },
      microsoftExcel: {
        isConfigured: isMsConfigured,
        connected: Boolean(msIntegration?.connected),
        accountEmail: msIntegration?.accountEmail || null,
        displayName: msIntegration?.displayName || null,
        selectedWorkbook: msIntegration?.selectedWorkbook || null,
        selectedWorksheet: msIntegration?.selectedWorksheet || null,
        lastSyncAt: msIntegration?.lastSyncAt || null,
      },
      googleSheets: {
        connected: false,
        status: "coming_soon",
      },
    });
  } catch (err) {
    return serverError(err, {
      category: ERROR_CATEGORIES.INTERNAL,
      endpoint: "/api/integrations/status",
      organizationId,
      safeMessage: "Failed to load integration status.",
    });
  }
}

