"use client";

import * as React from "react";
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  RefreshCw,
  Loader2,
  MessageSquare,
  Send,
  ExternalLink,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Instagram, Facebook } from "@/components/shared/icons";

/**
 * Maps raw Meta error codes and messages into human-readable diagnostic badges
 */
export function getErrorBadgeInfo(errorCode, errorMessage, stepFailed) {
  const code = String(errorCode || "").toLowerCase();
  const msg = String(errorMessage || "").toLowerCase();

  if (code.includes("token_expired") || code === "190" || msg.includes("token") || msg.includes("session")) {
    return {
      label: "Token Expired",
      variant: "destructive",
      hint: "Reconnect account to refresh access token",
    };
  }

  if (
    code === "10" ||
    msg.includes("messaging window") ||
    msg.includes("24-hour") ||
    msg.includes("7 days") ||
    msg.includes("subcode 2534027")
  ) {
    return {
      label: "Messaging Window Closed",
      variant: "warning",
      hint: "Meta requires comment private replies within 7 days",
    };
  }

  if (
    code === "200" ||
    msg.includes("permission") ||
    msg.includes("allow access to messages") ||
    msg.includes("pages_messaging")
  ) {
    return {
      label: "Missing Permission",
      variant: "destructive",
      hint: 'Enable "Allow access to messages" in Instagram Settings > Messages',
    };
  }

  if (code === "368" || msg.includes("temporarily blocked") || msg.includes("spam")) {
    return {
      label: "Action Blocked by Meta",
      variant: "destructive",
      hint: "Meta anti-spam rate limit triggered",
    };
  }

  if (msg.includes("comment") && (msg.includes("deleted") || msg.includes("not found") || code === "100")) {
    return {
      label: "Comment Unavailable",
      variant: "secondary",
      hint: "The comment was deleted or is no longer accessible",
    };
  }

  if (stepFailed === "comment_reply") {
    return {
      label: "Public Reply Error",
      variant: "warning",
      hint: "Failed to post public comment reply",
    };
  }

  if (stepFailed === "private_dm") {
    return {
      label: "Direct Message Error",
      variant: "destructive",
      hint: "Failed to deliver private reply DM",
    };
  }

  return {
    label: "Meta Graph API Error",
    variant: "destructive",
    hint: "Error returned by Meta Graph API",
  };
}

export function AutomationLogsSection({ title = "Automation & Error Logs", description = "Real-time execution traces, delivery statuses, and Meta Graph API error diagnostics." }) {
  const [logs, setLogs] = React.useState([]);
  const [loading, setLoading] = React.useState(true);
  const [platformFilter, setPlatformFilter] = React.useState("all"); // 'all' | 'instagram' | 'facebook_page'
  const [statusFilter, setStatusFilter] = React.useState("all"); // 'all' | 'errors_only' | 'delivered'
  const [expandedLogId, setExpandedLogId] = React.useState(null);

  const fetchLogs = React.useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (platformFilter !== "all") params.set("platform", platformFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);

      const res = await fetch(`/api/automations/logs?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setLogs(data.logs || []);
      }
    } catch (err) {
      console.warn("[AutomationLogs] Fetch error:", err.message);
    } finally {
      setLoading(false);
    }
  }, [platformFilter, statusFilter]);

  React.useEffect(() => {
    let ignore = false;
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (platformFilter !== "all") params.set("platform", platformFilter);
        if (statusFilter !== "all") params.set("status", statusFilter);

        const res = await fetch(`/api/automations/logs?${params.toString()}`);
        if (res.ok && !ignore) {
          const data = await res.json();
          setLogs(data.logs || []);
        }
      } catch (err) {
        console.warn("[AutomationLogs] Fetch error:", err.message);
      } finally {
        if (!ignore) {
          setLoading(false);
        }
      }
    }, 0);

    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [platformFilter, statusFilter]);

  const toggleExpand = (id) => {
    setExpandedLogId((prev) => (prev === id ? null : id));
  };

  return (
    <Card className="border-border bg-card shadow-xs">
      <CardHeader className="pb-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Activity className="size-4 text-primary-accent" />
              <CardTitle className="text-base font-bold text-foreground">{title}</CardTitle>
            </div>
            <CardDescription className="text-xs text-muted-foreground mt-0.5">
              {description}
            </CardDescription>
          </div>

          <Button
            variant="outline"
            size="xs"
            onClick={fetchLogs}
            disabled={loading}
            className="text-xs self-start sm:self-auto shrink-0"
          >
            <RefreshCw className={`size-3 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "Refreshing..." : "Refresh Logs"}
          </Button>
        </div>

        {/* Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border/60 mt-3">
          {/* Platform Filters */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-muted-foreground mr-1">Platform:</span>
            <button
              onClick={() => setPlatformFilter("all")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                platformFilter === "all"
                  ? "bg-foreground text-background font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              All
            </button>
            <button
              onClick={() => setPlatformFilter("instagram")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors inline-flex items-center gap-1 ${
                platformFilter === "instagram"
                  ? "bg-primary-accent text-white font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              <Instagram className="size-3" />
              Instagram
            </button>
            <button
              onClick={() => setPlatformFilter("facebook_page")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors inline-flex items-center gap-1 ${
                platformFilter === "facebook_page"
                  ? "bg-[#1877F2] text-white font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              <Facebook className="size-3" />
              Facebook Page
            </button>
          </div>

          {/* Status Filters */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-muted-foreground mr-1">Status:</span>
            <button
              onClick={() => setStatusFilter("all")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                statusFilter === "all"
                  ? "bg-foreground text-background font-semibold"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              All
            </button>
            <button
              onClick={() => setStatusFilter("errors_only")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors inline-flex items-center gap-1 ${
                statusFilter === "errors_only"
                  ? "bg-destructive text-destructive-foreground font-semibold"
                  : "bg-muted text-muted-foreground hover:text-destructive"
              }`}
            >
              <AlertCircle className="size-3" />
              Errors Only
            </button>
            <button
              onClick={() => setStatusFilter("delivered")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors inline-flex items-center gap-1 ${
                statusFilter === "delivered"
                  ? "bg-emerald-600 text-white font-semibold"
                  : "bg-muted text-muted-foreground hover:text-emerald-700"
              }`}
            >
              <CheckCircle2 className="size-3" />
              Delivered
            </button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {loading && logs.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <Loader2 className="size-6 animate-spin text-muted-foreground mx-auto" />
            <p className="text-xs text-muted-foreground">Loading automation traces...</p>
          </div>
        ) : logs.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <CheckCircle2 className="size-8 text-emerald-600/70 mx-auto" />
            <h4 className="text-sm font-semibold text-foreground">
              {statusFilter === "errors_only"
                ? "No Automation Errors Recorded"
                : "No Automation Logs Yet"}
            </h4>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              {statusFilter === "errors_only"
                ? "All comment replies and private messages are delivering normally without Meta Graph API failures."
                : "When users comment on your connected posts or send messages, live execution logs will appear here."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/70 border-t border-border/70">
            {logs.map((log) => {
              const isFb = log.platform === "facebook" || log.platform === "facebook_page";
              const isSuccess = log.status === "success";
              const isPartial = log.status === "partial_error";
              const isFailed = log.status === "failed";
              const badgeInfo = (!isSuccess && log.errorMessage)
                ? getErrorBadgeInfo(log.errorCode, log.errorMessage, log.stepFailed)
                : null;
              const isExpanded = expandedLogId === log.id;

              return (
                <div
                  key={log.id}
                  className="p-3.5 sm:p-4 hover:bg-muted/10 transition-colors space-y-2"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {/* Platform & Account Indicator */}
                      <div className="flex items-center gap-1.5">
                        {isFb ? (
                          <div className="flex size-6 items-center justify-center rounded-full bg-blue-50 text-[#1877F2] border border-blue-200">
                            <Facebook className="size-3.5" />
                          </div>
                        ) : (
                          <div className="flex size-6 items-center justify-center rounded-full bg-pink-50 text-pink-700 border border-pink-200">
                            <Instagram className="size-3.5" />
                          </div>
                        )}
                        <span className="font-bold text-xs text-foreground">
                          {log.accountUsername ? (isFb ? log.accountUsername : `@${log.accountUsername}`) : (isFb ? "Facebook Page" : "Instagram Account")}
                        </span>
                      </div>

                      {/* Automation Name */}
                      <span className="text-xs text-muted-foreground">
                        via <strong className="text-foreground font-semibold">{log.automationName || "Comment-to-DM Trigger"}</strong>
                      </span>

                      {/* Trigger Type */}
                      <Badge variant="outline" className="text-[10px] uppercase font-semibold">
                        {log.triggerType === "dm" ? (
                          <span className="inline-flex items-center gap-1">
                            <Send className="size-2.5 text-primary-accent" /> DM
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="size-2.5 text-emerald-600" /> Comment
                          </span>
                        )}
                      </Badge>
                    </div>

                    {/* Status Badge & Timestamp */}
                    <div className="flex items-center gap-2 self-start sm:self-auto">
                      {isSuccess && (
                        <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-xs font-semibold inline-flex items-center gap-1">
                          <CheckCircle2 className="size-3" /> Delivered
                        </Badge>
                      )}
                      {isPartial && (
                        <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200 text-xs font-semibold inline-flex items-center gap-1">
                          <AlertTriangle className="size-3" /> Partial
                        </Badge>
                      )}
                      {isFailed && (
                        <Badge variant="destructive" className="text-xs font-semibold inline-flex items-center gap-1">
                          <AlertCircle className="size-3" /> Failed
                        </Badge>
                      )}
                      <span className="text-[11px] text-muted-foreground font-mono">
                        {log.createdAt ? new Date(log.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Recent"}
                      </span>
                    </div>
                  </div>

                  {/* Diagnostic Badges & Summary */}
                  {badgeInfo && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Badge
                        variant={badgeInfo.variant === "warning" ? "outline" : badgeInfo.variant}
                        className={
                          badgeInfo.variant === "warning"
                            ? "bg-amber-100/80 text-amber-900 border-amber-300 text-[11px] font-semibold"
                            : "text-[11px] font-semibold"
                        }
                      >
                        {badgeInfo.label}
                      </Badge>

                      {log.stepFailed && (
                        <span className="text-[11px] text-muted-foreground font-medium">
                          Failed at step: <code className="text-foreground bg-muted px-1.5 py-0.5 rounded text-[10px] font-mono">{log.stepFailed}</code>
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => toggleExpand(log.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-primary-accent hover:underline ml-auto font-medium"
                      >
                        <span>{isExpanded ? "Hide Details" : "Inspect Meta Error"}</span>
                        {isExpanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                      </button>
                    </div>
                  )}

                  {/* Expandable Meta Error Details */}
                  {isExpanded && log.errorMessage && (
                    <div className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-xs space-y-1.5 mt-2">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-destructive">
                        <span>Exact Meta Graph API Error Trace:</span>
                        {log.errorCode && <span className="font-mono">Code: {log.errorCode}</span>}
                      </div>
                      <p className="font-mono text-[11px] text-destructive/90 break-words bg-background/80 p-2 rounded border border-destructive/15">
                        {log.errorMessage}
                      </p>
                      {badgeInfo?.hint && (
                        <p className="text-[11px] text-muted-foreground">
                          <strong className="text-foreground">Suggested Fix:</strong> {badgeInfo.hint}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
