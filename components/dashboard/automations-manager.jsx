"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Zap,
  Plus,
  Search,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Layers,
  MessageSquare,
  Send,
  Video,
  Image as ImageIcon,
  ExternalLink,
  Trash2,
  Edit,
  Clock,
  History,
  Check,
  X,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  ArrowRight,
  SlidersHorizontal,
  ChevronDown,
  Play,
  ShieldCheck,
} from "lucide-react";
import { Instagram, Facebook } from "@/components/shared/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";

const QUICK_KEYWORD_CHIPS = ["PRICE", "DETAILS", "LINK", "SEND", "INFO", "LOCATION", "BROCHURE"];

const PUBLIC_REPLY_PRESETS = [
  "Hello {name}, sent you the details in DM! 📩",
  "Hello {name}! Just messaged you the link ✨",
  "Hello {name}, check your inbox for all info 🙌",
  "Hello {name}! Shared everything in your DM ✅",
];

const DM_STARTER_PRESETS = [
  "Hi! Thanks for reaching out. Please reply with your phone number so our team can send you the full details.",
  "Hey there! Here is the link you requested. Reply with your phone number for our special discount!",
  "Hello! Thanks for your comment. Please share your phone number so we can connect you with an expert right away.",
];

export function AutomationsManager() {
  const searchParams = useSearchParams();
  const selectPostParam = searchParams.get("selectPost");
  const accountIdParam = searchParams.get("accountId");

  const [activeTab, setActiveTab] = React.useState("media"); // 'media' | 'automations'

  // Accounts state
  const [accounts, setAccounts] = React.useState([]);
  const [selectedAccountId, setSelectedAccountId] = React.useState(accountIdParam || "");
  const [accountsLoading, setAccountsLoading] = React.useState(true);

  // Media state
  const [mediaItems, setMediaItems] = React.useState([]);
  const [mediaLoading, setMediaLoading] = React.useState(false);
  const [mediaError, setMediaError] = React.useState(null);
  const [mediaPaging, setMediaPaging] = React.useState(null);
  const [loadingMore, setLoadingMore] = React.useState(false);

  // Automations state
  const [automations, setAutomations] = React.useState([]);
  const [automationsLoading, setAutomationsLoading] = React.useState(false);
  const [busyAutomationId, setBusyAutomationId] = React.useState(null);
  const [automationSearch, setAutomationSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("all"); // 'all' | 'active' | 'paused'
  const [platformFilter, setPlatformFilter] = React.useState("all"); // 'all' | 'instagram' | 'facebook'

  // Builder Modal state
  const [builderOpen, setBuilderOpen] = React.useState(false);
  const [selectedMediaForBuilder, setSelectedMediaForBuilder] = React.useState(null);
  const [editingAutomation, setEditingAutomation] = React.useState(null);

  // Execution History Modal state
  const [historyModalOpen, setHistoryModalOpen] = React.useState(false);
  const [historyAutomation, setHistoryAutomation] = React.useState(null);
  const [executions, setExecutions] = React.useState([]);
  const [historyLoading, setHistoryLoading] = React.useState(false);

  // Diagnostic Test Pipeline Modal state
  const [testModalOpen, setTestModalOpen] = React.useState(false);
  const [testAutomation, setTestAutomation] = React.useState(null);
  const [testCommentText, setTestCommentText] = React.useState("cost");
  const [testCommenterUsername, setTestCommenterUsername] = React.useState("demo_customer");
  const [testLoading, setTestLoading] = React.useState(false);
  const [testResult, setTestResult] = React.useState(null);

  // Builder Form Fields
  const [formName, setFormName] = React.useState("");
  const [formTriggerType, setFormTriggerType] = React.useState("any"); // 'any' | 'keyword'
  const [formKeywords, setFormKeywords] = React.useState("");
  const [formKeywordMatchType, setFormKeywordMatchType] = React.useState("contains"); // 'contains' | 'exact'
  const [formPublicReplyEnabled, setFormPublicReplyEnabled] = React.useState(true);
  const [formPublicReplyText, setFormPublicReplyText] = React.useState(
    "Hello {name}, sent you the details in DM! 📩"
  );
  const [formDmEnabled, setFormDmEnabled] = React.useState(true);
  const [formDmText, setFormDmText] = React.useState(
    "Hi! Thanks for your comment. Please reply with your mobile phone number so our team can send you the full details."
  );
  const [formAntiSpamProtection, setFormAntiSpamProtection] = React.useState(true);
  const publicReplyTextareaRef = React.useRef(null);
  const dmTextareaRef = React.useRef(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [formError, setFormError] = React.useState(null);
  const [formSuccess, setFormSuccess] = React.useState(null);
  const [wizardStep, setWizardStep] = React.useState(1); // 1: Trigger & Reply, 2: DM & Done

  const validateStep1 = () => {
    if (formTriggerType === "keyword" && !formKeywords.trim()) {
      setFormError("Please specify at least one trigger keyword or select 'Any Comment'.");
      return false;
    }
    if (formPublicReplyEnabled && !formPublicReplyText.trim()) {
      setFormError("Please enter a public comment reply message or disable public replies.");
      return false;
    }
    if (!formPublicReplyEnabled && !formDmEnabled) {
      setFormError("Please enable at least a Public Comment Reply or a Private DM.");
      return false;
    }
    setFormError(null);
    return true;
  };

  const handleNextStep1 = (e) => {
    if (e) e.preventDefault();
    if (validateStep1()) {
      setWizardStep(2);
    }
  };

  const validateStep2 = () => {
    if (formDmEnabled && !formDmText.trim()) {
      setFormError("Please enter a Direct Message (DM) to send to commenters.");
      return false;
    }
    setFormError(null);
    return true;
  };

  const handleToggleKeywordChip = (keyword) => {
    const current = formKeywords
      ? formKeywords.split(",").map((k) => k.trim()).filter(Boolean)
      : [];
    const lower = keyword.toLowerCase();
    const exists = current.some((k) => k.toLowerCase() === lower);
    let next;
    if (exists) {
      next = current.filter((k) => k.toLowerCase() !== lower);
    } else {
      next = [...current, keyword];
    }
    setFormKeywords(next.join(", "));
  };

  const handleSetPublicReplyPreset = (text) => {
    setFormPublicReplyText(text);
    if (!formPublicReplyEnabled) setFormPublicReplyEnabled(true);
  };

  const handleSetDmPreset = (text) => {
    setFormDmText(text);
    if (!formDmEnabled) setFormDmEnabled(true);
  };

  const handleInsertNameTag = (target) => {
    const token = "{name}";
    if (target === "reply") {
      const el = publicReplyTextareaRef.current;
      if (el && typeof el.selectionStart === "number") {
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const next = formPublicReplyText.slice(0, start) + token + formPublicReplyText.slice(end);
        setFormPublicReplyText(next);
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(start + token.length, start + token.length);
        });
      } else {
        setFormPublicReplyText((prev) => (prev ? `${prev.trimEnd()} ${token}` : `Hello ${token}, `));
      }
      if (!formPublicReplyEnabled) setFormPublicReplyEnabled(true);
      return;
    }

    const el = dmTextareaRef.current;
    if (el && typeof el.selectionStart === "number") {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = formDmText.slice(0, start) + token + formDmText.slice(end);
      setFormDmText(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    } else {
      setFormDmText((prev) => (prev ? `${prev.trimEnd()} ${token}` : `Hi ${token}! `));
    }
    if (!formDmEnabled) setFormDmEnabled(true);
  };

  // 1. Load Connected Social Accounts (Instagram + Facebook)
  const fetchAccounts = React.useCallback(async (signal = undefined) => {
    setAccountsLoading(true);
    try {
      const res = await fetch("/api/accounts", signal ? { signal } : undefined);
      if (res.ok && !signal?.aborted) {
        const data = await res.json();
        const accs = data.accounts || [];
        setAccounts(accs);
        if (accs.length > 0 && !selectedAccountId) {
          setSelectedAccountId(accs[0].id);
        }
      }
    } catch (err) {
      if (err?.name !== "AbortError") {
        console.error("Failed to load accounts:", err);
      }
    } finally {
      if (!signal?.aborted) {
        setAccountsLoading(false);
      }
    }
  }, [selectedAccountId]);

  React.useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchAccounts(controller.signal);
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fetchAccounts]);

  // 2. Load Media / Posts for Selected Account
  const fetchMedia = React.useCallback(async (accId, forceRefresh = false, cursor = null, signal = undefined) => {
    if (!accId) return;
    if (cursor) {
      setLoadingMore(true);
    } else {
      setMediaLoading(true);
      setMediaError(null);
    }

    try {
      let url = `/api/instagram/media?accountId=${encodeURIComponent(accId)}`;
      if (forceRefresh) url += "&refresh=true";
      if (cursor) url += `&after=${encodeURIComponent(cursor)}`;

      const res = await fetch(url, signal ? { signal } : undefined);
      const json = await res.json();

      if (!res.ok) {
        throw new Error(json.error || "Failed to load posts.");
      }

      if (signal?.aborted) return;

      if (cursor) {
        setMediaItems((prev) => [...prev, ...(json.media || [])]);
      } else {
        setMediaItems(json.media || []);
      }
      setMediaPaging(json.paging || null);
    } catch (err) {
      if (err?.name !== "AbortError") {
        setMediaError(err.message);
      }
    } finally {
      if (!signal?.aborted) {
        setMediaLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  React.useEffect(() => {
    if (selectedAccountId) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        fetchMedia(selectedAccountId, false, null, controller.signal);
      }, 0);
      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    }
  }, [selectedAccountId, fetchMedia]);

  // 3. Load Configured Automations
  const fetchAutomations = React.useCallback(async (signal = undefined) => {
    setAutomationsLoading(true);
    try {
      const res = await fetch("/api/automations", signal ? { signal } : undefined);
      if (res.ok && !signal?.aborted) {
        const json = await res.json();
        setAutomations(json.automations || []);
      }
    } catch (err) {
      if (err?.name !== "AbortError") {
        console.error("Failed to load automations:", err);
      }
    } finally {
      if (!signal?.aborted) {
        setAutomationsLoading(false);
      }
    }
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchAutomations(controller.signal);
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fetchAutomations]);

  const selectedAccount = accounts.find((a) => a.id === selectedAccountId);
  const isFacebookAccount = selectedAccount?.platform === "facebook";

  // Track auto-opened post from URL query param to prevent infinite reopen loops
  const autoOpenedPostIdRef = React.useRef(null);

  // Close Builder and clean up URL query params
  const handleCloseBuilder = React.useCallback(() => {
    setBuilderOpen(false);
    setEditingAutomation(null);
    setSelectedMediaForBuilder(null);
    setFormError(null);
    setFormSuccess(null);

    // Clean up ?selectPost=... from URL so closing/back/forward doesn't re-trigger it
    if (typeof window !== "undefined" && window.location.search) {
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has("selectPost")) {
          url.searchParams.delete("selectPost");
          const newUrl = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "");
          window.history.replaceState({}, "", newUrl);
        }
      } catch {
        // ignore url parsing errors in edge cases
      }
    }
  }, []);

  const isClient = React.useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const anyModalOpen = builderOpen || historyModalOpen || testModalOpen;

  // Lock background page scroll whenever any modal is open
  React.useEffect(() => {
    if (!anyModalOpen || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [anyModalOpen]);

  // Close builder on Escape key
  React.useEffect(() => {
    if (!builderOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") handleCloseBuilder();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [builderOpen, handleCloseBuilder]);

  // Open Builder for a Media Item
  const handleOpenBuilderForMedia = React.useCallback((media) => {
    setSelectedMediaForBuilder(media);
    setEditingAutomation(null);
    const platformLabel = isFacebookAccount ? "Facebook Page post" : "Instagram post";
    setFormName(`Automation for ${platformLabel}`);
    setFormTriggerType("any");
    setFormKeywords("");
    setFormKeywordMatchType("contains");
    setFormPublicReplyEnabled(true);
    setFormPublicReplyText("Hello {name}, sent you the details in DM! 📩");
    setFormDmEnabled(true);
    setFormDmText(
      "Hi! Thanks for reaching out. Please reply with your mobile phone number so our team can send you the full details."
    );
    setFormAntiSpamProtection(true);
    setFormError(null);
    setFormSuccess(null);
    setWizardStep(1);
    setBuilderOpen(true);
  }, [isFacebookAccount]);

  // Auto-open builder if navigated with selectPost query param (only once per post ID)
  React.useEffect(() => {
    if (selectPostParam && mediaItems.length > 0 && autoOpenedPostIdRef.current !== selectPostParam) {
      const targetMedia = mediaItems.find((m) => m.id === selectPostParam);
      if (targetMedia) {
        autoOpenedPostIdRef.current = selectPostParam;
        const timer = setTimeout(() => {
          handleOpenBuilderForMedia(targetMedia);
        }, 0);
        return () => clearTimeout(timer);
      }
    }
  }, [selectPostParam, mediaItems, handleOpenBuilderForMedia]);

  // Open Builder for Editing an Existing Automation
  const handleOpenEditAutomation = (auto, mediaItem = null) => {
    setEditingAutomation(auto);
    setSelectedMediaForBuilder({
      id: auto.postId || auto.post_id || mediaItem?.id,
      mediaType: mediaItem?.mediaType || "POST",
      caption: auto.postCaption || auto.post_caption || mediaItem?.caption || "",
      thumbnailUrl: auto.postThumbnailUrl || auto.post_thumbnail_url || mediaItem?.thumbnailUrl || mediaItem?.mediaUrl,
      permalink: auto.postPermalink || auto.post_permalink || mediaItem?.permalink,
      platform: auto.platform || selectedAccount?.platform || "instagram",
    });
    setFormName(auto.name || "");
    setFormTriggerType(auto.triggerType || auto.trigger_type || "comment");
    const rawKeywords = auto.triggerKeywords || auto.trigger_keywords || auto.triggerKeyword || auto.trigger_keyword;
    setFormKeywords(Array.isArray(rawKeywords) ? rawKeywords.join(", ") : (rawKeywords || ""));
    setFormKeywordMatchType(auto.keywordMatchType || auto.keyword_match_type || "contains");
    setFormPublicReplyEnabled(Boolean(auto.publicReplyEnabled ?? auto.public_reply_enabled));
    setFormPublicReplyText(auto.publicReplyText || auto.public_reply_text || "");
    setFormDmEnabled(Boolean(auto.dmEnabled ?? auto.dm_enabled));
    setFormDmText(auto.dmMessageText || auto.dm_message_text || auto.dm_text || "");
    setFormAntiSpamProtection(
      (auto.safeInboxMode ?? auto.safe_inbox_mode ?? auto.antiSpamProtection ?? auto.anti_spam_protection) !== false
    );
    setFormError(null);
    setFormSuccess(null);
    setWizardStep(1);
    setBuilderOpen(true);
  };

  // Submit Automation (Publish or Update)
  const handlePublishAutomation = async (e) => {
    if (e) e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setFormSuccess(null);

    // If submitted via Enter on Step 1, advance to Step 2
    if (wizardStep === 1) {
      if (validateStep1()) setWizardStep(2);
      return;
    }

    if (formTriggerType === "keyword" && !formKeywords.trim()) {
      setWizardStep(1);
      setFormError("Please specify at least one trigger keyword or select 'Any Comment'.");
      return;
    }
    if (formPublicReplyEnabled && !formPublicReplyText.trim()) {
      setWizardStep(1);
      setFormError("Please enter a public comment reply message or disable public replies.");
      return;
    }
    if (!formPublicReplyEnabled && !formDmEnabled) {
      setFormError("Please enable at least a Public Comment Reply or a Private DM.");
      return;
    }
    if (formDmEnabled && !formDmText.trim()) {
      setWizardStep(2);
      setFormError("Please enter a Direct Message (DM) to send to commenters.");
      return;
    }

    setSubmitting(true);

    try {
      const defaultAutoName = isFacebookAccount ? "Facebook Comment Automation" : "Instagram Comment Automation";
      const automationName = formName?.trim() || editingAutomation?.name || defaultAutoName;

      const payload = {
        name: automationName,
        platform: selectedAccount?.platform || "instagram",
        accountId: selectedAccountId,
        instagramAccountId: selectedAccountId,
        postId: selectedMediaForBuilder?.id,
        postCaption: selectedMediaForBuilder?.caption,
        postThumbnailUrl: selectedMediaForBuilder?.thumbnailUrl,
        postPermalink: selectedMediaForBuilder?.permalink,
        triggerType: formTriggerType,
        triggerKeywords: formKeywords ? formKeywords.split(",").map((k) => k.trim()).filter(Boolean) : [],
        keywordMatchType: formKeywordMatchType,
        publicReplyEnabled: formPublicReplyEnabled,
        publicReplyText: formPublicReplyText,
        dmEnabled: formDmEnabled,
        dmMessageText: formDmText,
        antiSpamProtection: formAntiSpamProtection,
        safeInboxMode: formAntiSpamProtection,
      };

      let res;
      if (editingAutomation) {
        res = await fetch(`/api/automations/${editingAutomation.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } else {
        res = await fetch("/api/automations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      }

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to publish automation.");
      }

      setFormSuccess(
        editingAutomation
          ? "Automation updated successfully!"
          : "Automation published successfully and is now active!"
      );

      // Refresh list
      await fetchAutomations();
      setTimeout(() => {
        handleCloseBuilder();
        setActiveTab("automations");
      }, 700);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  // Toggle Status (Active / Paused)
  const handleToggleStatus = async (auto, e) => {
    if (e) e.stopPropagation();
    if (busyAutomationId === auto.id) return;
    setBusyAutomationId(auto.id);
    const newStatus = auto.status === "active" ? "paused" : "active";
    try {
      const res = await fetch(`/api/automations/${auto.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok) {
        setAutomations((prev) =>
          prev.map((a) => (a.id === auto.id ? { ...a, status: newStatus } : a))
        );
      }
    } catch (err) {
      console.error("Failed to update status:", err);
    } finally {
      setBusyAutomationId(null);
    }
  };

  // Delete Automation
  const handleDeleteAutomation = async (id, name, e) => {
    if (e) e.stopPropagation();
    if (busyAutomationId === id) return;
    if (!confirm(`Are you sure you want to delete the automation "${name}"?`)) return;

    setBusyAutomationId(id);
    try {
      const res = await fetch(`/api/automations/${id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setAutomations((prev) => prev.filter((a) => a.id !== id));
      }
    } catch (err) {
      console.error("Failed to delete automation:", err);
    } finally {
      setBusyAutomationId(null);
    }
  };

  // View Execution History Modal
  const handleOpenHistory = async (auto, e) => {
    if (e) e.stopPropagation();
    setHistoryAutomation(auto);
    setHistoryModalOpen(true);
    setHistoryLoading(true);
    try {
      const res = await fetch(`/api/automations/${auto.id}/executions`);
      if (res.ok) {
        const json = await res.json();
        setExecutions(json.executions || []);
      }
    } catch (err) {
      console.error("Failed to load executions:", err);
    } finally {
      setHistoryLoading(false);
    }
  };

  // Open Test Pipeline Simulation Modal
  const handleOpenTestModal = (auto, e) => {
    if (e) e.stopPropagation();
    setTestAutomation(auto);
    const defaultKeyword = auto?.triggerKeywords?.[0] || auto?.triggerKeyword || "cost";
    setTestCommentText(defaultKeyword === "ANY_COMMENT" ? "Hello there!" : defaultKeyword);
    setTestCommenterUsername("demo_customer");
    setTestResult(null);
    setTestModalOpen(true);
  };

  // Run Pipeline Simulation
  const handleRunSimulation = async () => {
    if (!testAutomation) return;
    setTestLoading(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/automations/test-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: testAutomation.accountId || testAutomation.instagramAccountId,
          postId: testAutomation.postId,
          commentText: testCommentText,
          commenterUsername: testCommenterUsername,
        }),
      });
      const data = await res.json();
      setTestResult(data.diagnostic || { status: "failed", summary: data.error || "Simulation failed" });
    } catch (err) {
      setTestResult({ status: "failed", summary: err.message, steps: [] });
    } finally {
      setTestLoading(false);
    }
  };

  // Filter automations list by search, status, and platform
  const filteredAutomations = automations.filter((a) => {
    const matchesSearch =
      a.name.toLowerCase().includes(automationSearch.toLowerCase()) ||
      (a.postCaption && a.postCaption.toLowerCase().includes(automationSearch.toLowerCase())) ||
      (a.triggerKeyword && a.triggerKeyword.toLowerCase().includes(automationSearch.toLowerCase()));

    if (!matchesSearch) return false;
    if (statusFilter === "active" && a.status !== "active") return false;
    if (statusFilter === "paused" && a.status !== "paused") return false;

    if (platformFilter === "instagram" && (a.platform || "instagram") !== "instagram") return false;
    if (platformFilter === "facebook" && a.platform !== "facebook") return false;

    return true;
  });

  return (
    <>
      <div
        inert={anyModalOpen || undefined}
        aria-hidden={anyModalOpen ? "true" : undefined}
        className={`space-y-6 ${anyModalOpen ? "pointer-events-none select-none" : ""}`}
      >
      {/* Top Header & Mode Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
            Multi-Platform Comment Automations
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Select Instagram Reels, posts, or Facebook Page posts to launch automated comment-to-DM lead qualification workflows.
          </p>
        </div>

        {/* View Mode Switcher */}
        <div className="flex items-center rounded-lg border border-border bg-muted/30 p-1 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setActiveTab("media")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors flex items-center gap-1.5 ${
              activeTab === "media"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Video className="size-3.5" />
            <span>Select Media ({mediaItems.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("automations")}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors flex items-center gap-1.5 ${
              activeTab === "automations"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Zap className="size-3.5" />
            <span>Active Automations ({automations.length})</span>
          </button>
        </div>
      </div>

      {/* Sleek Connected Account Selector Bar */}
      <div className="rounded-xl border border-border bg-card p-2 sm:p-2.5 shadow-2xs flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
          {isFacebookAccount ? (
            <div className="flex size-8 items-center justify-center rounded-lg bg-[#1877F2]/10 text-[#1877F2] shrink-0">
              <Facebook className="size-4" />
            </div>
          ) : (
            <div className="flex size-8 items-center justify-center rounded-lg bg-pink-500/10 text-primary-accent shrink-0">
              <Instagram className="size-4" />
            </div>
          )}

          {accountsLoading ? (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span className="truncate">Loading accounts...</span>
            </div>
          ) : accounts.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-amber-600">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="truncate">No accounts connected</span>
              <Button size="sm" asChild variant="outline" className="h-7 text-xs ml-1">
                <Link href="/dashboard/accounts">Connect</Link>
              </Button>
            </div>
          ) : (
            <div className="relative flex-1 min-w-0 max-w-sm">
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="w-full appearance-none rounded-lg border border-input bg-muted/30 hover:bg-muted/50 px-3 py-1.5 pr-7 text-xs font-semibold text-foreground focus:outline-none focus:ring-1 focus:ring-primary-accent transition-colors truncate"
              >
                {accounts.map((acc) => {
                  const isFb = acc.platform === "facebook";
                  const label = isFb
                    ? `${acc.pageName || acc.name || acc.username} (Facebook Page)`
                    : `@${acc.username} (Instagram)`;
                  return (
                    <option key={acc.id} value={acc.id}>
                      {label}
                    </option>
                  );
                })}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            </div>
          )}
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => fetchMedia(selectedAccountId, true)}
          disabled={mediaLoading || accounts.length === 0}
          className="h-8 px-2.5 sm:px-3 text-xs shrink-0 font-medium"
        >
          <RefreshCw className={`size-3 sm:mr-1.5 ${mediaLoading ? "animate-spin" : ""}`} />
          <span className="hidden sm:inline">Refresh Posts</span>
          <span className="sm:hidden">Refresh</span>
        </Button>
      </div>

      {/* ────────────────────────────────────────────────────────── */}
      {/* TAB 1: MEDIA LIBRARY GALLERY                              */}
      {/* ────────────────────────────────────────────────────────── */}
      {activeTab === "media" && (
        <div className="space-y-4">
          {mediaError && (
            <div className="rounded-lg border border-destructive/20 bg-destructive/10 p-4 text-xs text-destructive flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-4 shrink-0" />
                <span>{mediaError}</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => fetchMedia(selectedAccountId, true)}
                disabled={mediaLoading}
                className="text-xs h-7"
              >
                Retry
              </Button>
            </div>
          )}

          {accounts.length === 0 ? (
            <Card className="border border-dashed border-border bg-card p-12 text-center text-xs text-muted-foreground space-y-3">
              <Layers className="size-10 mx-auto text-muted-foreground/40" />
              <h3 className="text-sm font-semibold text-foreground">Connect an Account to View Content</h3>
              <p className="max-w-md mx-auto text-muted-foreground leading-relaxed">
                RawReply retrieves actual Reels, videos, and posts from your Meta-authorized Instagram Professional accounts and Facebook Pages.
              </p>
              <Button asChild size="sm" className="mt-2 bg-primary-accent text-white">
                <Link href="/dashboard/accounts">Connect Account</Link>
              </Button>
            </Card>
          ) : mediaLoading && mediaItems.length === 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                <div key={i} className="rounded-lg border border-border bg-card overflow-hidden animate-pulse">
                  <div className="aspect-square bg-muted" />
                  <div className="p-3 space-y-2">
                    <div className="h-3 bg-muted rounded w-3/4" />
                    <div className="h-2 bg-muted rounded w-1/2" />
                    <div className="h-7 bg-muted rounded mt-2" />
                  </div>
                </div>
              ))}
            </div>
          ) : mediaItems.length === 0 ? (
            <Card className="border border-dashed border-border bg-card p-12 text-center text-xs text-muted-foreground space-y-3">
              <Video className="size-10 mx-auto text-muted-foreground/40" />
              <h3 className="text-sm font-semibold text-foreground">
                No Posts Found on this {isFacebookAccount ? "Facebook Page" : "Instagram Account"}
              </h3>
              <p className="max-w-md mx-auto text-muted-foreground leading-relaxed">
                We queried the official Meta Graph API for {selectedAccount?.pageName || `@${selectedAccount?.username}`}, but no eligible posts were returned. Publish a post, then click Refresh.
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => fetchMedia(selectedAccountId, true)}
                disabled={mediaLoading}
                className="mt-2 text-xs"
              >
                <RefreshCw className="size-3.5 mr-1.5" />
                Refresh from Meta
              </Button>
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
                {mediaItems.map((item) => {
                  const isVideo = item.mediaType === "VIDEO" || item.mediaType === "REELS";
                  const itemPlatform = item.platform || (isFacebookAccount ? "facebook" : "instagram");
                  const isItemFb = itemPlatform === "facebook";

                  // Find if an automation already exists for this post (normalizing 'med_' prefix)
                  const existingAuto = automations.find((a) => {
                    const aPostId = String(a.postId || a.post_id || "").replace(/^med_/, "");
                    const currentPostId = String(item.id || "").replace(/^med_/, "");
                    return aPostId && currentPostId && aPostId === currentPostId;
                  });

                  return (
                    <Card
                      key={item.id}
                      className={`border bg-card overflow-hidden shadow-xs transition-all flex flex-col justify-between group ${
                        existingAuto
                          ? "border-emerald-300 dark:border-emerald-800/60 ring-1 ring-emerald-500/10"
                          : "border-border hover:border-primary-accent/40"
                      }`}
                    >
                      {/* Media Thumbnail Container */}
                      <div className="relative aspect-square w-full bg-black/90 overflow-hidden">
                        {item.thumbnailUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={item.thumbnailUrl}
                            alt={item.caption || "Social Post"}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            loading="lazy"
                          />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground">
                            {isItemFb ? <Facebook className="size-8 opacity-40 mb-1 text-[#1877F2]" /> : <Video className="size-8 opacity-40 mb-1" />}
                            <span className="text-[10px]">Media Asset</span>
                          </div>
                        )}

                        {/* Media Type & Platform Badges */}
                        <div className="absolute top-1.5 left-1.5 flex flex-wrap items-center gap-1">
                          <Badge
                            className={`border-none text-[8.5px] sm:text-[9px] font-bold uppercase tracking-wider py-0.5 px-1.5 sm:px-2 ${
                              isItemFb
                                ? "bg-[#1877F2] text-white"
                                : "bg-black/75 backdrop-blur-xs text-white"
                            }`}
                          >
                            {isItemFb ? (
                              <Facebook className="size-2.5 mr-1 inline" />
                            ) : isVideo ? (
                              <Video className="size-3 mr-1 inline" />
                            ) : (
                              <ImageIcon className="size-3 mr-1 inline" />
                            )}
                            {item.mediaType}
                          </Badge>

                          {existingAuto && (
                            <Badge
                              className={`border-none text-[8.5px] sm:text-[9px] font-bold uppercase py-0.5 px-1.5 sm:px-2 backdrop-blur-xs shadow-xs flex items-center gap-1 ${
                                existingAuto.status === "active"
                                  ? "bg-emerald-600/90 text-white"
                                  : "bg-amber-600/90 text-white"
                              }`}
                            >
                              <span
                                className={`size-1.5 rounded-full ${
                                  existingAuto.status === "active"
                                    ? "bg-white animate-pulse"
                                    : "bg-amber-200"
                                }`}
                              />
                              {existingAuto.status === "active" ? "Active" : "Paused"}
                            </Badge>
                          )}
                        </div>

                        {/* External Link */}
                        {item.permalink && (
                          <a
                            href={item.permalink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="absolute top-1.5 right-1.5 rounded-full bg-black/60 p-1 text-white hover:bg-black/90 transition-colors"
                            title={`Open on ${isItemFb ? "Facebook" : "Instagram"}`}
                          >
                            <ExternalLink className="size-2.5 sm:size-3" />
                          </a>
                        )}
                      </div>

                      {/* Content & Action */}
                      <div className="p-2.5 sm:p-3.5 flex-1 flex flex-col justify-between text-xs space-y-2.5">
                        <div className="space-y-1">
                          <p className="text-[11px] font-medium text-foreground line-clamp-2 leading-relaxed">
                            {item.caption || "(No caption provided)"}
                          </p>
                          {item.publishedAt && (
                            <div className="text-[10px] text-muted-foreground pt-0.5">
                              <span>{new Date(item.publishedAt).toLocaleDateString()}</span>
                            </div>
                          )}
                        </div>

                        {existingAuto ? (
                          <div className="flex items-center gap-1.5 w-full pt-1">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleOpenEditAutomation(existingAuto, item)}
                              className="flex-1 text-[11px] sm:text-xs font-semibold border-emerald-500/50 bg-emerald-50/50 hover:bg-emerald-100/70 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/30 dark:hover:bg-emerald-900/50 dark:text-emerald-300 h-8 sm:h-9 px-1.5 sm:px-2.5 min-w-0"
                            >
                              <Edit className="size-3 sm:size-3.5 mr-1 shrink-0 text-emerald-600 dark:text-emerald-400" />
                              <span className="truncate">Edit</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={(e) => handleOpenTestModal(existingAuto, e)}
                              className="shrink-0 px-2 sm:px-2.5 text-xs font-semibold border-primary-accent/40 text-primary-accent hover:bg-primary-accent/10 h-8 sm:h-9"
                              title="Test trigger simulation"
                            >
                              <Sparkles className="size-3 sm:size-3.5" />
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() => handleOpenBuilderForMedia(item)}
                            className="w-full text-[11px] sm:text-xs font-semibold bg-primary-accent hover:bg-primary-accent/90 text-white h-8 sm:h-9 px-2 truncate"
                          >
                            <Zap className="size-3 sm:size-3.5 mr-1 shrink-0" />
                            <span className="truncate">Automate</span>
                          </Button>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>

              {/* Load More Pagination */}
              {mediaPaging?.cursors?.after && (
                <div className="pt-4 text-center">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => fetchMedia(selectedAccountId, false, mediaPaging.cursors.after)}
                    disabled={loadingMore}
                    className="text-xs min-h-[36px]"
                  >
                    {loadingMore ? <Loader2 className="size-3 animate-spin mr-1.5" /> : null}
                    Load More Posts
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ────────────────────────────────────────────────────────── */}
      {/* TAB 2: ACTIVE AUTOMATIONS DASHBOARD                        */}
      {/* ────────────────────────────────────────────────────────── */}
      {activeTab === "automations" && (
        <div className="space-y-4">
          {/* Search, Platform Pills, and Status Filters */}
          <Card className="border border-border bg-card shadow-xs">
            <CardContent className="p-3 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
              <div className="relative flex-1 max-w-sm">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                <Input
                  placeholder="Filter automations by name or keyword..."
                  value={automationSearch}
                  onChange={(e) => setAutomationSearch(e.target.value)}
                  className="pl-8 text-xs h-9"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Platform Filter */}
                <div className="flex items-center rounded-md border border-border bg-muted/40 p-0.5">
                  <button
                    type="button"
                    onClick={() => setPlatformFilter("all")}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                      platformFilter === "all" ? "bg-card text-foreground shadow-xs font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    All Platforms
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter("instagram")}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors inline-flex items-center gap-1 ${
                      platformFilter === "instagram" ? "bg-primary-accent text-white font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Instagram className="size-3" />
                    Instagram
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter("facebook")}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors inline-flex items-center gap-1 ${
                      platformFilter === "facebook" ? "bg-[#1877F2] text-white font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Facebook className="size-3" />
                    Facebook
                  </button>
                </div>

                {/* Status Filter */}
                <div className="flex items-center rounded-md border border-border bg-muted/40 p-0.5">
                  <button
                    type="button"
                    onClick={() => setStatusFilter("all")}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                      statusFilter === "all" ? "bg-card text-foreground shadow-xs font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    All Status
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter("active")}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                      statusFilter === "active" ? "bg-emerald-600 text-white font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter("paused")}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                      statusFilter === "paused" ? "bg-amber-600 text-white font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Paused
                  </button>
                </div>
              </div>
            </CardContent>
          </Card>

          {automationsLoading ? (
            <div className="py-12 flex flex-col items-center justify-center text-xs text-muted-foreground">
              <Loader2 className="size-5 animate-spin text-primary-accent mb-2" />
              <span>Loading automations...</span>
            </div>
          ) : filteredAutomations.length === 0 ? (
            <Card className="border border-dashed border-border bg-card p-12 text-center text-xs text-muted-foreground space-y-3">
              <Zap className="size-8 mx-auto text-muted-foreground/40" />
              <h3 className="text-sm font-semibold text-foreground">No Automations Configured</h3>
              <p className="max-w-md mx-auto text-muted-foreground leading-relaxed">
                You haven&apos;t built any comment-to-DM workflows matching your filter. Switch to the &ldquo;Select Media&rdquo; tab to pick a post and create your first automation.
              </p>
              <Button size="sm" onClick={() => setActiveTab("media")} className="mt-2 bg-primary-accent text-white">
                <Plus className="size-3.5 mr-1.5" />
                Create Automation from Media
              </Button>
            </Card>
          ) : (
            <div className="divide-y divide-border border border-border bg-card rounded-lg shadow-xs overflow-hidden">
              {filteredAutomations.map((auto) => {
                const isActive = auto.status === "active";
                const isAutoFb = auto.platform === "facebook";

                return (
                  <div
                    key={auto.id}
                    className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-muted/30 transition-colors text-xs"
                  >
                    <div className="flex items-start gap-3.5 flex-1 min-w-0">
                      {/* Post Thumbnail Preview */}
                      <div className="size-16 rounded-md bg-black/80 overflow-hidden shrink-0 border border-border relative">
                        {auto.postThumbnailUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={auto.postThumbnailUrl}
                            alt="Post Thumbnail"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                            {isAutoFb ? (
                              <Facebook className="size-5 text-[#1877F2] opacity-60" />
                            ) : (
                              <Video className="size-5 opacity-40" />
                            )}
                          </div>
                        )}
                        <span
                          className={`absolute bottom-0 right-0 p-1 rounded-tl-md text-white ${
                            isAutoFb ? "bg-[#1877F2]" : "bg-primary-accent"
                          }`}
                        >
                          {isAutoFb ? <Facebook className="size-2.5" /> : <Instagram className="size-2.5" />}
                        </span>
                      </div>

                      {/* Workflow Details */}
                      <div className="space-y-1.5 flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-foreground text-sm truncate">{auto.name}</span>
                          <Badge
                            variant="outline"
                            className={`text-[9px] uppercase font-bold py-0 ${
                              isActive
                                ? "text-emerald-700 bg-emerald-500/10 border-emerald-500/20"
                                : "text-amber-700 bg-amber-500/10 border-amber-500/20"
                            }`}
                          >
                            {auto.status}
                          </Badge>
                          <Badge
                            variant="outline"
                            className={`text-[9px] uppercase font-semibold py-0 ${
                              isAutoFb
                                ? "border-blue-200 bg-blue-50 text-[#1877F2]"
                                : "border-pink-200 bg-pink-50 text-pink-700"
                            }`}
                          >
                            {isAutoFb ? "Facebook" : "Instagram"}
                          </Badge>
                          {(auto.instagramUsername || auto.accountName) && (
                            <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                              {auto.instagramUsername || auto.accountName}
                            </span>
                          )}
                        </div>

                        {auto.postCaption && (
                          <p className="text-[11px] text-muted-foreground line-clamp-1 italic">
                            &ldquo;{auto.postCaption}&rdquo;
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground pt-1">
                          <span>
                            Trigger:{" "}
                            <strong className="text-foreground">
                              {auto.triggerType === "any"
                                ? "Any Comment"
                                : `Keywords: ${auto.triggerKeywords?.length ? auto.triggerKeywords.join(", ") : auto.triggerKeyword || "None"}`}
                            </strong>
                          </span>
                          <span>•</span>
                          <span>
                            Public Reply:{" "}
                            <strong className={auto.publicReplyEnabled ? "text-emerald-600" : "text-muted-foreground"}>
                              {auto.publicReplyEnabled ? "Enabled" : "Disabled"}
                            </strong>
                          </span>
                          <span>•</span>
                          <span>
                            Private DM:{" "}
                            <strong className={auto.dmEnabled ? "text-emerald-600" : "text-muted-foreground"}>
                              {auto.dmEnabled ? "Enabled" : "Disabled"}
                            </strong>
                          </span>
                          <span>•</span>
                          <span>
                            Executions: <strong className="text-foreground">{auto.executionCount || 0}</strong>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-2 shrink-0 self-end lg:self-center">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(e) => handleOpenTestModal(auto, e)}
                        className="text-xs h-8 border-primary-accent/30 text-primary-accent hover:bg-primary-accent/10"
                      >
                        <Sparkles className="size-3.5 mr-1 text-primary-accent" />
                        Test Trigger
                      </Button>

                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(e) => handleOpenHistory(auto, e)}
                        disabled={historyLoading}
                        className="text-xs h-8"
                      >
                        <History className="size-3.5 mr-1" />
                        History ({auto.executionCount || 0})
                      </Button>

                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(e) => handleToggleStatus(auto, e)}
                        disabled={busyAutomationId === auto.id}
                        className={`text-xs h-8 ${
                          isActive
                            ? "text-amber-700 border-amber-500/30 hover:bg-amber-50"
                            : "text-emerald-700 border-emerald-500/30 hover:bg-emerald-50"
                        }`}
                      >
                        {isActive ? "Pause" : "Activate"}
                      </Button>

                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleOpenEditAutomation(auto)}
                        className="text-xs h-8 px-2"
                      >
                        <Edit className="size-3.5" />
                      </Button>

                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={(e) => handleDeleteAutomation(auto.id, auto.name, e)}
                        disabled={busyAutomationId === auto.id}
                        className="text-xs h-8 px-2 text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ────────────────────────────────────────────────────────── */}
      {/* INTERACTIVE AUTOMATION BUILDER MODAL (PORTAL z-[100])      */}
      {/* ────────────────────────────────────────────────────────── */}
      </div>

      {isClient &&
        builderOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4 pointer-events-auto"
            onClick={(e) => {
              if (e.target === e.currentTarget) handleCloseBuilder();
            }}
          >
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-xl rounded-2xl border border-border bg-card text-card-foreground shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
            >
            {/* Modal Header (Pinned, shrink-0) */}
            <div className="shrink-0 flex items-center justify-between p-3.5 sm:p-4 border-b border-border bg-muted/20">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-foreground flex items-center gap-2">
                  <Zap className="hidden sm:inline-block size-4 text-primary-accent" />
                  <span>
                    {editingAutomation ? "Edit Automation Workflow" : "Configure Comment-to-DM"}
                  </span>
                  <Badge
                    variant="outline"
                    className={`text-[10px] uppercase font-bold py-0 ml-1 ${
                      isFacebookAccount
                        ? "border-blue-200 bg-blue-50 text-[#1877F2]"
                        : "border-pink-200 bg-pink-50 text-pink-700"
                    }`}
                  >
                    {isFacebookAccount ? "Facebook Page" : "Instagram"}
                  </Badge>
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Step {wizardStep} of 2: {wizardStep === 1 ? "Trigger & Public Reply" : "Direct Message & Done"}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseBuilder}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                title="Close"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* 2-Step Stepper Tabs (Pinned, shrink-0) */}
            <div className="shrink-0 border-b border-border bg-muted/10 px-3 py-2 sm:px-4">
              <div className="grid grid-cols-2 gap-2">
                {/* Step 1 Pill */}
                <button
                  type="button"
                  onClick={() => setWizardStep(1)}
                  className={`flex items-center justify-center gap-1.5 sm:gap-2 rounded-lg p-2 text-xs font-semibold transition-all border ${
                    wizardStep === 1
                      ? "border-primary-accent bg-primary-accent text-white shadow-xs"
                      : "border-emerald-500/40 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  }`}
                >
                  <span
                    className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                      wizardStep === 1
                        ? "bg-white text-primary-accent"
                        : "bg-emerald-600 text-white"
                    }`}
                  >
                    {wizardStep > 1 ? <Check className="size-3" /> : "1"}
                  </span>
                  <span className="truncate">1. Trigger & Reply</span>
                </button>

                {/* Step 2 Pill */}
                <button
                  type="button"
                  onClick={() => {
                    if (validateStep1()) setWizardStep(2);
                  }}
                  className={`flex items-center justify-center gap-1.5 sm:gap-2 rounded-lg p-2 text-xs font-semibold transition-all border ${
                    wizardStep === 2
                      ? "border-primary-accent bg-primary-accent text-white shadow-xs"
                      : "border-border bg-card text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <span
                    className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                      wizardStep === 2
                        ? "bg-white text-primary-accent"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    2
                  </span>
                  <span className="truncate">2. DM & Done</span>
                </button>
              </div>
            </div>

            {/* Modal Form Body (Scrollable flex-1) */}
            <form
              id="automation-builder-form"
              onSubmit={handlePublishAutomation}
              className="p-3.5 sm:p-5 overflow-y-auto overflow-x-hidden space-y-3.5 flex-1 text-xs"
            >
              {formError && (
                <div className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-destructive flex items-center gap-2">
                  <AlertTriangle className="size-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {formSuccess && (
                <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3 text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                  <span>{formSuccess}</span>
                </div>
              )}

              {/* ────────────────────────────────────────────────────────── */}
              {/* PAGE 1: TRIGGER & PUBLIC REPLY (STEP 1)                   */}
              {/* ────────────────────────────────────────────────────────── */}
              {wizardStep === 1 && (
                <div className="space-y-3.5">
                  {/* Selected Post Compact Banner (No Post ID) */}
                  <div className="p-2.5 sm:p-3 rounded-lg border border-border bg-muted/20 flex items-center gap-2.5">
                    <div className="size-10 rounded-md bg-black/80 overflow-hidden shrink-0 border border-border">
                      {selectedMediaForBuilder?.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={selectedMediaForBuilder.thumbnailUrl}
                          alt="Post thumbnail"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                          {isFacebookAccount ? <Facebook className="size-4 text-[#1877F2]" /> : <Video className="size-4 opacity-40" />}
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-foreground truncate">{selectedMediaForBuilder?.caption || "(No caption)"}</p>
                      <div className="flex items-center gap-2 text-[10px] text-muted-foreground mt-0.5">
                        <span className="truncate">Target: <strong className="text-foreground">{selectedAccount?.pageName || `@${selectedAccount?.username}`}</strong></span>
                        {selectedMediaForBuilder?.permalink && (
                          <>
                            <span>•</span>
                            <a
                              href={selectedMediaForBuilder.permalink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary-accent hover:underline inline-flex items-center gap-0.5 shrink-0"
                            >
                              <span>View</span>
                              <ExternalLink className="size-2.5" />
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* SECTION 1 — CHOOSE TRIGGER */}
                  <div className="space-y-2.5 p-3.5 sm:p-5 rounded-xl border border-border bg-card shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary-accent text-white font-bold text-[10px]">
                          1
                        </span>
                        <h3 className="font-bold text-xs sm:text-sm text-foreground truncate">
                          Trigger Condition
                        </h3>
                      </div>
                      <span className="text-[10px] text-muted-foreground shrink-0">When someone comments</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                      <div
                        onClick={() => setFormTriggerType("any")}
                        className={`p-2.5 rounded-lg border cursor-pointer transition-all ${
                          formTriggerType === "any"
                            ? "border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20 ring-1 ring-emerald-500"
                            : "border-border bg-card hover:border-emerald-500/40"
                        }`}
                      >
                        <div className="flex items-center justify-between mb-0.5">
                          <span className="font-bold text-foreground text-xs">Any Comment</span>
                          <input
                            type="radio"
                            checked={formTriggerType === "any"}
                            onChange={() => setFormTriggerType("any")}
                            className="text-emerald-600 focus:ring-emerald-500 size-3.5"
                          />
                        </div>
                        <p className="text-[10px] text-muted-foreground leading-tight">
                          Replies to every comment on this post
                        </p>
                      </div>

                      <div
                        onClick={() => setFormTriggerType("keyword")}
                        className={`p-2.5 rounded-lg border cursor-pointer transition-all ${
                          formTriggerType === "keyword"
                            ? "border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20 ring-1 ring-emerald-500"
                            : "border-border bg-card hover:border-emerald-500/40"
                        }`}
                      >
                        <div className="flex items-center justify-between mb-0.5">
                          <span className="font-bold text-foreground text-xs">Specific Keywords</span>
                          <input
                            type="radio"
                            checked={formTriggerType === "keyword"}
                            onChange={() => setFormTriggerType("keyword")}
                            className="text-emerald-600 focus:ring-emerald-500 size-3.5"
                          />
                        </div>
                        <p className="text-[10px] text-muted-foreground leading-tight">
                          Matches specific buyer keywords
                        </p>
                      </div>
                    </div>

                    {formTriggerType === "keyword" && (
                      <div className="p-2.5 sm:p-3 rounded-lg border border-border bg-muted/20 space-y-2.5 mt-1">
                        <Input
                          value={formKeywords}
                          onChange={(e) => setFormKeywords(e.target.value)}
                          placeholder="e.g. PRICE, DETAILS, LINK, SEND"
                          className="text-xs h-9 bg-card w-full"
                        />
                        <div className="flex flex-wrap gap-2">
                          {QUICK_KEYWORD_CHIPS.map((chip) => {
                            const isActive = formKeywords
                              .toLowerCase()
                              .split(",")
                              .map((k) => k.trim())
                              .includes(chip.toLowerCase());
                            return (
                              <button
                                key={chip}
                                type="button"
                                onClick={() => handleToggleKeywordChip(chip)}
                                className={`rounded-full px-2.5 py-1 text-[10px] font-bold transition-all border ${
                                  isActive
                                    ? "bg-emerald-600 text-white border-emerald-600 shadow-2xs"
                                    : "bg-card text-foreground border-border hover:border-emerald-500/60 hover:bg-muted/40"
                                }`}
                              >
                                +{chip}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[10px] text-muted-foreground">
                          <span>Match style:</span>
                          <label className="inline-flex items-center gap-1 cursor-pointer text-foreground">
                            <input
                              type="radio"
                              name="matchType"
                              value="contains"
                              checked={formKeywordMatchType === "contains"}
                              onChange={() => setFormKeywordMatchType("contains")}
                              className="size-3"
                            />
                            <span>Contains</span>
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer text-foreground">
                            <input
                              type="radio"
                              name="matchType"
                              value="exact"
                              checked={formKeywordMatchType === "exact"}
                              onChange={() => setFormKeywordMatchType("exact")}
                              className="size-3"
                            />
                            <span>Exact Word</span>
                          </label>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* SECTION 2 — PUBLIC COMMENT REPLY */}
                  <div className="space-y-2.5 p-3.5 sm:p-5 rounded-xl border border-border bg-card shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white font-bold text-[10px]">
                          2
                        </span>
                        <h3 className="font-bold text-xs sm:text-sm text-foreground flex items-center gap-1.5 truncate">
                          <MessageSquare className="size-3.5 text-emerald-600 shrink-0" />
                          <span className="truncate">Public Comment Reply</span>
                        </h3>
                      </div>
                      <label className="flex items-center gap-1.5 cursor-pointer font-medium text-xs shrink-0">
                        <input
                          type="checkbox"
                          checked={formPublicReplyEnabled}
                          onChange={(e) => setFormPublicReplyEnabled(e.target.checked)}
                          className="rounded size-3.5 text-emerald-600 focus:ring-emerald-500"
                        />
                        <span>{formPublicReplyEnabled ? "Enabled" : "Disabled"}</span>
                      </label>
                    </div>

                    {formPublicReplyEnabled ? (
                      <div className="space-y-2.5 pt-0.5">
                        {/* Personalized One-Tap Preset Reply Chips */}
                        <div className="flex flex-wrap gap-2">
                          {PUBLIC_REPLY_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => handleSetPublicReplyPreset(preset)}
                              className="rounded-full px-2.5 py-1 text-[10px] sm:text-[11px] font-medium transition-colors border border-border bg-muted/30 text-foreground hover:bg-emerald-50 hover:text-emerald-900 hover:border-emerald-300 dark:hover:bg-emerald-950/40 text-left break-words"
                            >
                              {preset}
                            </button>
                          ))}
                        </div>

                        <div className="space-y-1.5">
                          <textarea
                            ref={publicReplyTextareaRef}
                            rows={2}
                            value={formPublicReplyText}
                            onChange={(e) => setFormPublicReplyText(e.target.value)}
                            placeholder="e.g. Hello {name}, sent you the details in DM! 📩"
                            className="w-full rounded-md border border-input bg-card p-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary-accent resize-none"
                            maxLength={300}
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => handleInsertNameTag("reply")}
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 transition-colors"
                              >
                                + {"{name}"}
                              </button>
                              <span>Tap to insert commenter&apos;s name</span>
                            </div>
                            <span className="shrink-0">{formPublicReplyText.length}/300</span>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-muted-foreground italic">
                        Public replies disabled. Only private DMs will be sent.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* ────────────────────────────────────────────────────────── */}
              {/* PAGE 2: DIRECT MESSAGE (DM) & DONE (STEP 2)               */}
              {/* ────────────────────────────────────────────────────────── */}
              {wizardStep === 2 && (
                <div className="space-y-3.5">
                  <div className="space-y-3 p-3.5 sm:p-5 rounded-xl border border-border bg-card shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary-accent text-white font-bold text-[10px]">
                          3
                        </span>
                        <h3 className="font-bold text-xs sm:text-sm text-foreground flex items-center gap-1.5 truncate">
                          <Send className="size-3.5 text-primary-accent shrink-0" />
                          <span className="truncate">Direct Message (DM) & Done</span>
                        </h3>
                      </div>
                      <label className="flex items-center gap-1.5 cursor-pointer font-medium text-xs shrink-0">
                        <input
                          type="checkbox"
                          checked={formDmEnabled}
                          onChange={(e) => setFormDmEnabled(e.target.checked)}
                          className="rounded size-3.5 text-primary-accent focus:ring-primary-accent"
                        />
                        <span>{formDmEnabled ? "Enabled" : "Disabled"}</span>
                      </label>
                    </div>

                    {formDmEnabled ? (
                      <div className="space-y-3 pt-0.5">
                        {/* Single Starter Preset */}
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                            Recommended Lead Gate Preset:
                          </span>
                          <button
                            type="button"
                            onClick={() => handleSetDmPreset(DM_STARTER_PRESETS[0])}
                            className="text-[10px] text-primary-accent hover:underline font-semibold inline-flex items-center gap-1 shrink-0"
                          >
                            <Sparkles className="size-3" />
                            Apply Preset
                          </button>
                        </div>

                        <div
                          onClick={() => handleSetDmPreset(DM_STARTER_PRESETS[0])}
                          className="p-2.5 rounded-lg border border-primary-accent/30 bg-primary-accent/5 hover:bg-primary-accent/10 transition-colors cursor-pointer text-[11px] flex items-center justify-between gap-2"
                        >
                          <p className="text-foreground line-clamp-2 italic text-[11px] min-w-0">
                            &ldquo;{DM_STARTER_PRESETS[0]}&rdquo;
                          </p>
                          <span className="shrink-0 text-[10px] font-bold text-primary-accent px-2 py-0.5 rounded bg-primary-accent/10">
                            Apply
                          </span>
                        </div>

                        {/* Clean DM Message Editor (No Preview Card) */}
                        <div className="space-y-1.5">
                          <textarea
                            ref={dmTextareaRef}
                            rows={3}
                            value={formDmText}
                            onChange={(e) => setFormDmText(e.target.value)}
                            placeholder="e.g. Hi {name}! Thanks for reaching out. Please reply with your phone number..."
                            className="w-full rounded-md border border-input bg-card p-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary-accent resize-none"
                            maxLength={1000}
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => handleInsertNameTag("dm")}
                                className="inline-flex items-center gap-1 rounded-md border border-primary-accent/30 bg-primary-accent/5 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary-accent hover:bg-primary-accent/10 transition-colors"
                              >
                                + {"{name}"}
                              </button>
                              <span>Requires phone # to qualify lead</span>
                            </div>
                            <span className="shrink-0">{formDmText.length}/1000</span>
                          </div>
                        </div>

                        {/* Safe Inbox Mode (Anti-Spam) Toggle */}
                        <label className="flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-950/20 p-2.5 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={formAntiSpamProtection}
                            onChange={(e) => setFormAntiSpamProtection(e.target.checked)}
                            className="mt-0.5 rounded size-3.5 text-emerald-600 focus:ring-emerald-500 shrink-0"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <ShieldCheck className="size-3.5 text-emerald-600 shrink-0" />
                              <span className="text-[11px] font-bold text-foreground">
                                Safe Inbox Mode (Keep DMs out of Hidden/Spam)
                              </span>
                            </div>
                            <p className="text-[10px] text-muted-foreground leading-snug">
                              Keeps links out of Instagram Hidden Requests by sending a quick greeting button first, then delivering your link into Primary Inbox after tap or reply.
                            </p>
                          </div>
                        </label>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-border bg-muted/20 p-3 text-center text-xs text-muted-foreground">
                        Private DMs disabled. Only public comment replies will be sent.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </form>

            {/* Pinned Action Footer — Full-width & thumb-friendly Done button on mobile */}
            <div className="shrink-0 border-t border-border bg-muted/30 px-3.5 py-3 sm:px-5 sm:py-3">
              {wizardStep === 1 ? (
                <div className="flex items-center justify-between gap-2.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    onClick={handleCloseBuilder}
                    className="h-10 sm:h-9 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleNextStep1}
                    className="bg-primary-accent hover:bg-primary-accent/90 text-white h-10 sm:h-9 px-5 font-semibold text-xs shadow-xs"
                  >
                    <span>Next: Direct Message</span>
                    <ArrowRight className="size-3.5 ml-1" />
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() => setWizardStep(1)}
                    className="w-full sm:w-auto min-h-[40px] sm:min-h-[38px] px-4 text-xs font-semibold"
                  >
                    <ChevronLeft className="size-3.5 mr-1" />
                    <span>Back</span>
                  </Button>
                  <Button
                    type="submit"
                    form="automation-builder-form"
                    size="sm"
                    disabled={submitting}
                    className="w-full sm:w-auto min-h-[44px] sm:min-h-[38px] bg-emerald-600 hover:bg-emerald-700 text-white px-6 font-bold shadow-xs text-sm sm:text-xs"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="size-4 animate-spin mr-1.5" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <Check className="size-4 mr-1.5" />
                        <span>Done</span>
                      </>
                    )}
                  </Button>
                </div>
              )}
            </div>
            </div>
          </div>,
          document.body
        )}

      {/* ────────────────────────────────────────────────────────── */}
      {/* EXECUTION HISTORY MODAL (PORTAL z-[100])                   */}
      {/* ────────────────────────────────────────────────────────── */}
      {isClient &&
        historyModalOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4 pointer-events-auto"
            onClick={(e) => {
              if (e.target === e.currentTarget) setHistoryModalOpen(false);
            }}
          >
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-2xl rounded-xl border border-border bg-card text-card-foreground shadow-2xl overflow-hidden max-h-[85vh] flex flex-col"
            >
            <div className="flex items-center justify-between p-4 border-b border-border bg-muted/20">
              <div>
                <h3 className="font-bold text-sm text-foreground flex items-center gap-2">
                  <History className="size-4 text-primary-accent" />
                  <span>Execution History: {historyAutomation?.name}</span>
                  <Badge
                    variant="outline"
                    className={`text-[9px] uppercase font-bold py-0 ${
                      historyAutomation?.platform === "facebook"
                        ? "border-blue-200 bg-blue-50 text-[#1877F2]"
                        : "border-pink-200 bg-pink-50 text-pink-700"
                    }`}
                  >
                    {historyAutomation?.platform === "facebook" ? "Facebook" : "Instagram"}
                  </Badge>
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Real-time webhook triggers executed by this automation workflow.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryModalOpen(false)}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1 text-xs">
              {historyLoading ? (
                <div className="py-12 flex flex-col items-center justify-center text-muted-foreground">
                  <Loader2 className="size-5 animate-spin text-primary-accent mb-2" />
                  <span>Querying execution records...</span>
                </div>
              ) : executions.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground space-y-2">
                  <History className="size-8 mx-auto opacity-40" />
                  <p className="font-semibold text-foreground">No Executions Recorded Yet</p>
                  <p className="text-[11px]">When someone comments on your post, execution logs will appear here.</p>
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {executions.map((exec) => (
                    <div key={exec.id} className="py-3 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-foreground">
                          @{exec.commenter_username || exec.commenter_id || "Commenter"}
                        </span>
                        <div className="flex items-center gap-2">
                          <Badge
                            variant="outline"
                            className={`text-[9px] uppercase font-bold ${
                              exec.status === "success"
                                ? "text-emerald-700 bg-emerald-500/10 border-emerald-500/20"
                                : "text-destructive"
                            }`}
                          >
                            {exec.status}
                          </Badge>
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {new Date(exec.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                          </span>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground italic">
                        &ldquo;{exec.comment_text}&rdquo;
                      </p>
                      <div className="flex items-center gap-3 text-[10px] text-muted-foreground pt-0.5">
                        <span>Public Reply: <strong className="text-foreground">{exec.public_reply_status}</strong></span>
                        <span>•</span>
                        <span>Private DM: <strong className="text-foreground">{exec.dm_status}</strong></span>
                        {exec.matched_keyword && (
                          <>
                            <span>•</span>
                            <span>Matched: <strong className="text-primary-accent">{exec.matched_keyword}</strong></span>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-3 border-t border-border bg-muted/20 text-right">
              <Button variant="ghost" size="sm" onClick={() => setHistoryModalOpen(false)} className="text-xs">
                Close
              </Button>
            </div>
            </div>
          </div>,
          document.body
        )}

      {/* ────────────────────────────────────────────────────────── */}
      {/* TEST PIPELINE SIMULATION MODAL (PORTAL z-[100])            */}
      {/* ────────────────────────────────────────────────────────── */}
      {isClient &&
        testModalOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4 pointer-events-auto"
            onClick={(e) => {
              if (e.target === e.currentTarget) setTestModalOpen(false);
            }}
          >
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-2xl rounded-xl border border-border bg-card text-card-foreground shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            >
            <div className="flex items-center justify-between p-4 border-b border-border bg-muted/20">
              <div>
                <h3 className="font-bold text-sm text-foreground flex items-center gap-2">
                  <Sparkles className="size-4 text-primary-accent" />
                  <span>Test Automation Pipeline: {testAutomation?.name}</span>
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Simulate an incoming Meta comment event to verify account lookup, post matching, keyword triggers, and token encryption.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTestModalOpen(false)}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto flex-1 text-xs space-y-4">
              {/* Simulation Input Card */}
              <div className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-muted-foreground">Test Comment Text</label>
                    <Input
                      value={testCommentText}
                      onChange={(e) => setTestCommentText(e.target.value)}
                      placeholder="e.g. cost, pricing, link"
                      className="text-xs h-8"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-muted-foreground">Simulated Commenter Handle</label>
                    <Input
                      value={testCommenterUsername}
                      onChange={(e) => setTestCommenterUsername(e.target.value)}
                      placeholder="e.g. external_customer"
                      className="text-xs h-8"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[10px] text-muted-foreground">
                    Target Post: <strong className="font-mono text-foreground">{testAutomation?.postId || "All posts"}</strong>
                  </span>
                  <Button
                    size="sm"
                    onClick={handleRunSimulation}
                    disabled={testLoading}
                    className="h-8 text-xs bg-primary-accent text-white"
                  >
                    {testLoading ? <Loader2 className="size-3.5 animate-spin mr-1.5" /> : <Play className="size-3.5 mr-1.5" />}
                    Run Pipeline Simulation
                  </Button>
                </div>
              </div>

              {/* Diagnostic Results */}
              {testResult && (
                <div className="space-y-3">
                  <div
                    className={`rounded-lg border p-3 flex items-start gap-2.5 ${
                      testResult.status === "success"
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                        : testResult.status === "self_comment_warning"
                        ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                        : "border-destructive/30 bg-destructive/10 text-destructive"
                    }`}
                  >
                    {testResult.status === "success" ? (
                      <CheckCircle2 className="size-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-0.5 flex-1 min-w-0">
                      <p className="font-bold text-xs">
                        {testResult.status === "success"
                          ? "Pipeline Verification Passed"
                          : testResult.status === "self_comment_warning"
                          ? "Self-Comment Prevention Warning"
                          : "Pipeline Simulation Note"}
                      </p>
                      <p className="text-[11px] leading-relaxed">{testResult.summary}</p>
                    </div>
                  </div>

                  {/* Step Breakdown */}
                  {Array.isArray(testResult.steps) && testResult.steps.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="font-bold text-xs text-foreground uppercase tracking-wider text-[10px]">
                        Pipeline Step Breakdown
                      </h4>
                      <div className="divide-y divide-border border border-border rounded-lg bg-card overflow-hidden">
                        {testResult.steps.map((s) => (
                          <div key={s.step} className="p-3 flex items-start gap-3">
                            <span
                              className={`size-5 rounded-full flex items-center justify-center shrink-0 mt-0.5 text-[10px] font-bold ${
                                s.status === "pass"
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : s.status === "warning"
                                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : s.status === "info"
                                  ? "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                                  : "bg-destructive/15 text-destructive"
                              }`}
                            >
                              {s.status === "pass" ? "✓" : s.status === "warning" ? "!" : s.status === "info" ? "i" : "✕"}
                            </span>
                            <div className="space-y-0.5 flex-1 min-w-0">
                              <div className="flex items-center justify-between">
                                <span className="font-semibold text-foreground text-xs">{s.title}</span>
                                <Badge
                                  variant="outline"
                                  className={`text-[9px] uppercase font-bold py-0 ${
                                    s.status === "pass"
                                      ? "text-emerald-700 border-emerald-500/30"
                                      : s.status === "warning"
                                      ? "text-amber-700 border-amber-500/30"
                                      : s.status === "info"
                                      ? "text-blue-700 border-blue-500/30"
                                      : "text-destructive border-destructive/30"
                                  }`}
                                >
                                  {s.status}
                                </Badge>
                              </div>
                              <p className="text-[11px] text-muted-foreground leading-relaxed">{s.summary}</p>
                              {s.leadCapture && (
                                <p className="text-[10px] text-primary-accent font-medium pt-0.5">
                                  {s.leadCapture}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="p-3 border-t border-border bg-muted/20 text-right">
              <Button variant="ghost" size="sm" onClick={() => setTestModalOpen(false)} className="text-xs">
                Close
              </Button>
            </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
