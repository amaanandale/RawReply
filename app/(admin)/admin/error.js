"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ShieldAlert, RotateCcw } from "lucide-react";

export default function AdminErrorBoundary({ error, reset }) {
  useEffect(() => {
    console.error("[AdminErrorBoundary]", error?.message || "Admin view error");
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center shadow-xs space-y-4">
        <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <ShieldAlert className="size-5" />
        </div>
        <h2 className="text-lg font-bold text-foreground">
          Admin Console Error
        </h2>
        <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
          An unexpected error interrupted this admin panel view. Retry below or return to Admin Home.
        </p>
        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <button
            type="button"
            onClick={() => reset?.()}
            className="inline-flex flex-1 min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 transition-opacity"
          >
            <RotateCcw className="size-4" />
            Retry
          </button>
          <Link
            href="/admin"
            className="inline-flex flex-1 min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted transition-colors"
          >
            Admin Home
          </Link>
        </div>
      </div>
    </div>
  );
}
