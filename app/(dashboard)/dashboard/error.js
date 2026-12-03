"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertCircle, RotateCcw, LayoutDashboard } from "lucide-react";

export default function DashboardErrorBoundary({ error, reset }) {
  useEffect(() => {
    console.error("[DashboardErrorBoundary]", error?.message || "Dashboard error");
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center shadow-xs space-y-4">
        <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <AlertCircle className="size-5" />
        </div>
        <h2 className="text-lg font-bold text-foreground">
          Dashboard View Interrupted
        </h2>
        <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
          A temporary error occurred while displaying this workspace section. Try reloading the view below.
        </p>
        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <button
            type="button"
            onClick={() => reset?.()}
            className="inline-flex flex-1 min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 transition-opacity"
          >
            <RotateCcw className="size-4" />
            Reload View
          </button>
          <Link
            href="/dashboard"
            className="inline-flex flex-1 min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted transition-colors"
          >
            <LayoutDashboard className="size-4" />
            Overview
          </Link>
        </div>
      </div>
    </div>
  );
}
