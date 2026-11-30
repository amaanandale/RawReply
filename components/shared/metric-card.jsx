import * as React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * Metric card for the dashboard overview.
 * Displays metric title, numeric value, icon, and contextual indicator.
 * Does NOT display fake percentage changes or fake trends.
 */
export function MetricCard({
  title,
  value,
  description,
  icon: Icon,
  badge,
  className,
}) {
  return (
    <Card className={cn("overflow-hidden border border-border bg-card shadow-2xs", className)}>
      <CardContent className="p-3 sm:p-5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[10px] sm:text-xs font-semibold text-muted-foreground uppercase tracking-wider truncate">
            {title}
          </span>
          {Icon && (
            <div className="flex size-6 sm:size-8 items-center justify-center rounded-md bg-muted/60 text-muted-foreground shrink-0">
              <Icon className="size-3.5 sm:size-4" />
            </div>
          )}
        </div>
        <div className="mt-2 sm:mt-3 flex items-baseline gap-2">
          <span className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
            {value}
          </span>
          {badge}
        </div>
        {description && (
          <p className="mt-1 text-[10px] sm:text-xs text-muted-foreground leading-normal line-clamp-2">
            {description}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

