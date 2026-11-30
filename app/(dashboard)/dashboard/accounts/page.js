import { Suspense } from "react";
import { cookies } from "next/headers";
import { getCurrentSession } from "@/lib/auth/session";
import { PageHeader } from "@/components/shared/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { accountStore } from "@/lib/storage/account-store";
import { AccountsClient } from "@/components/dashboard/accounts-client";
import { META_DEFAULT_APP_ID, META_DEFAULT_APP_SECRET } from "@/lib/meta/constants";

export const metadata = {
  title: "Connected Accounts — RawReply",
  description: "Connect and manage Instagram Professional accounts and Facebook Pages for automated comment-to-DM workflows.",
};

async function AccountsDataWrapper() {
  let organizationId = "default_org";
  try {
    const cookieStore = await cookies();
    const session = await getCurrentSession({ cookies: cookieStore });
    if (session?.organizationId) {
      organizationId = session.organizationId;
    }
  } catch {
    // Local dev
  }

  const isConfigured = Boolean(
    (process.env.META_APP_ID || META_DEFAULT_APP_ID) &&
    (process.env.META_APP_SECRET || META_DEFAULT_APP_SECRET)
  );

  const accounts = await accountStore.listAccounts(organizationId);
  return (
    <AccountsClient
      initialAccounts={accounts}
      isConfigured={isConfigured}
    />
  );
}

export default function AccountsPage() {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <PageHeader
        title="Connected Accounts"
        description="Connect your Instagram Professional accounts via the official Meta Unified Login API v21.0."
      />

      {/* Main Account Management Interface with Suspense boundary */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <AccountsDataWrapper />
      </Suspense>
    </div>
  );
}
