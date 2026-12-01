# RAWREPLY — DESIGN SPECIFICATION & ARCHITECTURE
Version: 2.1
Status: Permanent design specification, system architecture, and UI reference

---

## 1. SYSTEM & INFRASTRUCTURE ARCHITECTURE

- **Frontend & Backend Runtime**: Next.js 16.4.5 (App Router, JavaScript-only `.js`/`.jsx`), deployed on Vercel Serverless Functions.
- **Region Co-Location & Keep-Warm**: Webhook handlers ([`app/api/webhooks/meta/route.js`](app/api/webhooks/meta/route.js), [`app/api/webhooks/instagram/route.js`](app/api/webhooks/instagram/route.js)) export `preferredRegion = "iad1"` to run right next to Meta's US-East Graph API servers while warm invocations hit the 0ms in-memory cache; [`app/api/cron/drain-queue/route.js`](app/api/cron/drain-queue/route.js) exports `preferredRegion = "cle1"` alongside Neon (`us-east-2`). `vercel.json` runs the daily queue drain cron (`0 3 * * *` -> `GET /api/cron/drain-queue`), while `GET /api/webhooks/meta?ping=1` (fast `200 OK` without DB hit) and `GET /api/cron/drain-queue` (authenticated via `CRON_SECRET`) can also be triggered at higher frequency by an external scheduler.
- **Database Drivers**:
  - Control-plane & cron workers: `pg.Pool` (`lib/db/client.js`) with additive migrations (`001`–`014`) run via `scripts/migrate.js`.
  - Webhook hot path: `@neondatabase/serverless` HTTP driver (`neon(process.env.DATABASE_URL)`) executing a single SQL `JOIN` (`instagram_accounts` + active `automations`) on cache miss.
- **Centralized Meta Graph Client (`lib/meta/client.js`)**: Meta Graph API v21.0 with automatic token-prefix host routing (`IG*` -> `https://graph.instagram.com/v21.0`, `EAA*` -> `https://graph.facebook.com/v21.0`), `AbortSignal.timeout(4500)` on every outbound `fetch`, and normalized error codes (`190`, `10`, `200`, `4`, `17`, `32`, `613`, `80002`, `1772111`).

---

## 2. PRODUCT DESIGN PHILOSOPHY

RawReply is an enterprise-grade SaaS platform for Instagram comment automation, private direct message qualification, and verified lead collection.

The entire product strictly adheres to a **MOBILE-FIRST** design philosophy:
1. **Mobile phones** (primary viewport benchmark: 390px).
2. **Tablets** (768px – 1024px).
3. **Laptops** (1280px – 1440px).
4. **Large desktop displays** (1600px+).

Mobile is the primary user experience. Business owners frequently manage accounts, check leads, and review automations from their mobile devices. Every page and component must be fully responsive, legible, and functional on a 390px viewport before desktop enhancements are applied.

### Brand Personality
- **Professional**: Clean, enterprise-level design.
- **Modern**: Refined typography, subtle borders, high contrast.
- **Trustworthy**: Clear security indicators, transparent status feedback.
- **Efficient**: Minimal clicks, keyboard-friendly, rapid data hydration.
- **Restrained**: No unnecessary AI glow effects, cartoon graphics, or heavy animations.

---

## 3. COLOR SYSTEM & DESIGN TOKENS

RawReply uses a refined neutral SaaS palette with a distinctive primary brand accent:

### Brand Accent
- **Primary Brand Accent**: `#635BFF` (Deep Indigo / Violet)
- **Primary Foreground**: `#FFFFFF`
- **Primary Hover**: `#5248E5`
- **Primary Subdued**: `rgba(99, 91, 255, 0.1)`

### Surface & Background
- **Main Background**: `#FFFFFF` (Dark: `#0B0F19`)
- **Application / Canvas**: `#F8F9FC` (Dark: `#0F172A`)
- **Card / Surface**: `#FFFFFF` (Dark: `#1E293B`)
- **Secondary Surface / Subdued**: `#F1F3F7` (Dark: `#334155`)

### Typography Colors
- **Primary Heading & Text**: `#171923` (Dark: `#F8FAFC`)
- **Secondary Text**: `#667085` (Dark: `#94A3B8`)
- **Muted Text / Captions**: `#98A2B3` (Dark: `#64748B`)

### Borders & Dividers
- **Default Border**: `#E5E7EB` (Dark: `#334155`)
- **Subtle Divider**: `#EEF0F3` (Dark: `#1E293B`)
- **Focus Ring**: `rgba(99, 91, 255, 0.4)`

### Platform Identity Colors
- **Instagram Gradient**: `linear-gradient(45deg, #f09433, #dc2743, #bc1888)`
- **Facebook Blue**: `#1877F2`
- **Microsoft Green / Blue**: `#00A4EF` / `#107C41`

### Status Indicators
- **Success / Connected**: `#16A34A` (Background: `#F0FDF4`, Border: `#BBF7D0`)
- **Warning / Action Required**: `#D97706` (Background: `#FFFBEB`, Border: `#FDE68A`)
- **Error / Disconnected**: `#DC2626` (Background: `#FEF2F2`, Border: `#FECACA`)
- **Information**: `#2563EB` (Background: `#EFF6FF`, Border: `#BFDBFE`)

---

## 4. TYPOGRAPHY & SPACING

- **Font Family**: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif.
- **Base Font Size**: 14px on mobile, 14px–16px on desktop.
- **Headings**:
  - `H1` (Page Title): `text-xl sm:text-2xl font-bold tracking-tight text-foreground`
  - `H2` (Section Header): `text-base sm:text-lg font-bold text-foreground`
  - `H3` (Card Header): `text-sm sm:text-base font-semibold text-foreground`
  - `Caption`: `text-xs text-muted-foreground`
- **Spacing Scale**: 4px base (`p-1` = 4px, `p-2` = 8px, `p-3` = 12px, `p-4` = 16px, `p-6` = 24px, `p-8` = 32px).
- **Touch Target**: Minimum 44px height for interactive elements on mobile.

---

## 5. USER JOURNEYS & APPLICATION VIEWS

### 1. Authentication & Onboarding
- **Sign In (`/login`) & Sign Up (`/signup`)**:
  - Clean card form with email, password, and Google SSO option.
  - Inline client validation with Zod error messages.
  - Automatic redirect to `/dashboard` upon session cookie creation.
- **Password Recovery (`/forgot-password`, `/reset-password`)**:
  - Self-service email OTP / token recovery flow.

### 2. Dashboard Overview (`/dashboard`)
- **Four Core Metrics Bar**:
  - *Qualified Leads*: Count of verified phone number submissions.
  - *Active Automations*: Count of published trigger workflows.
  - *Connected Accounts*: Current social accounts connected.
  - *Leads Today*: Leads captured within the last 24 hours.
- **Getting Started Checklist**:
  - 4-step progress tracker (Connect Instagram -> Select Post -> Configure Questions -> Set Up Excel).
  - Step 1 opens the Meta Unified Login popup directly.
- **Connected Account Card**:
  - Displays primary connected `@username`, profile picture, platform badge (`IG Professional` / `Facebook Page`), and webhook status indicator.
  - Reconnect button opens the OAuth popup; Disconnect button safely unlinks.
  - Dual connection buttons ("Continue with Instagram" + "Continue with Facebook") when no account is connected.
- **Media Library & Quick Trigger Creator**:
  - Filter tabs: *All*, *Reels (Videos)*, *Images*.
  - Post cards show media thumbnail, caption preview, like/comment counts, and direct Instagram link.
  - Posts with active automations display an `Active` badge and an "Edit Automation" button.
  - Posts without automations display "Create Automation" which opens the **Quick Automation Builder Modal** (auto-populates post ID, thumbnail, trigger type, public comment reply, and private DM message).

### 3. Connected Accounts Management (`/dashboard/accounts`)
- **Workspace Social Account Slots**:
  - Visual capacity bar displaying `X of 4 slots used (Y remaining)`.
  - Disconnect action with confirmation dialog.
- **Dual Connection Actions**:
  - **Continue with Instagram**: Primary emerald button (`bg-emerald-600 hover:bg-emerald-700 text-white`) triggering Meta Unified Login with Instagram onboarding (`/api/auth/meta/authorize?platform=instagram&popup=1` -> `https://www.facebook.com/dialog/oauth` with `config_id: process.env.META_CONFIG_ID || '3069610816721440'`, `prompt=login`, `override_default_response_type=true`, and no conflicting scope or Instagram App ID).
  - **Continue with Facebook**: Clean emerald-accent outline button triggering Facebook Page OAuth (`/api/auth/meta/authorize?platform=facebook&popup=1` -> `https://www.facebook.com/dialog/oauth` with redirect to `/api/auth/facebook/callback`).
  - Both open in a 600x740 popup (`rawreply_oauth_popup`, `width=600,height=740,scrollbars=yes,resizable=yes`). State is verified directly via an HMAC-SHA256 signed state token (bypassing SameSite cookie drops). On completion, the callback dispatches across BroadcastChannel (`rawreply_oauth`), localStorage (`rawreply_oauth_complete`), and window.opener.postMessage, while the parent dashboard tab immediately closes the popup via `popupRef.current?.close()` and re-fetches account and overview data. The popup never redirects to `/dashboard` inside itself.
- **Webhook Synchronization**:
  - "Sync Webhooks" button on each account card triggers `POST /api/accounts/[id]/sync-webhooks` to immediately subscribe or re-verify that account's comments and messages webhooks with Meta using its own decrypted tokens.
- **Instagram Professional Setup Guide**:
  - Expandable banner with 3-step illustrated instructions on switching personal accounts to Creator/Business in the Instagram mobile app and linking to a Facebook Page.

### 4. Automations Workflow Manager (`/dashboard/automations`)
- **Two Posts Per Row on Mobile**:
  - Post selector grid renders 2 items per row on mobile devices (`grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3`) with aspect-ratio thumbnails, 2-line caption previews, and emerald selection borders.
- **Guided 3-Section Automation Builder (`automations-manager.jsx` & `dashboard-overview-client.jsx`)**:
  - **Section 1 — Choose Trigger Condition**: Any Comment vs. Specific Keywords with quick-pick chips (`PRICE`, `DETAILS`, `LINK`, `SEND`, `INFO`, `LOCATION`, `BROCHURE`).
  - **Section 2 — Public Comment Reply**: Editable input with personalized greeting chips (`"Hello {name}, sent you the details in DM! 📩"`, `"Hello {name}! Just messaged you the link ✨"`, `"Hello {name}, check your inbox for all info 🙌"`, `"Hello {name}! Shared everything in your DM ✅"`) and `+ {name}` insertion tag.
  - **Section 3 — Direct Message (DM) & Done**: Compact mobile-first DM textarea (with `+ {name}` helper and no cluttering preview card), **Safe Inbox Mode (Keep DMs out of Hidden/Spam)** toggle (default ON), and thumb-friendly **Save Automation** CTA.
- **Automation Cards Grid**:
  - Filter by Active, Paused, or All.
  - Card displays targeted post thumbnail, automation title, trigger keywords, public reply preview, DM preview, and execution count.
  - Toggle switch to pause or activate the automation instantly.
  - "Edit Automation" opens the guided 3-section modal to update trigger rules, reply text, and DM qualification messages.
  - **Test Trigger Pipeline Modal**: Diagnostic simulator (`/api/automations/test-simulate`) that lets users simulate an incoming Instagram comment and verifies keyword matching, public reply generation, and private DM payload formatting in real time without waiting for live Meta webhooks.
- **Automation & Error Logs Section (`components/dashboard/automation-logs-section.jsx`)**:
  - Embedded in both `/dashboard` and `/dashboard/activity` with Platform filter pills (All, Instagram, Facebook Page), Status filter pills (All, Errors Only, Delivered), and human-readable error badges (Messaging Window Closed, Token Expired, Missing Permission, Action Blocked) displaying exact Meta Graph API error messages.

### 5. Qualified Leads & Excel Integration (`/dashboard/leads`)
- **Mobile Lead Cards**:
  - Shows customer phone number formatted as primary title.
  - Sub-details: Instagram `@username`, triggering post caption, captured timestamp, and Excel sync status badge.
- **Desktop Data Table**:
  - Searchable by phone number, username, or post ID.
  - Filter by date range and Excel sync status.
- **Export Actions**:
  - Instant CSV and Excel (`.xlsx`) downloads via `lib/export/xlsx.js`.
  - Automatic background synchronization to connected Microsoft OneDrive / SharePoint Excel workbooks.

### 6. Team & Workspace Management (`/dashboard/team`)
- Multi-user invitations with granular roles: `owner`, `admin`, `member`.
- Pending invitation cancellation and member removal.

### 7. Super Admin Portal (`/admin`)
- Platform-level management for operators (`platform_role === 'super_admin'`).
- Metrics overview, customer organizations list, system errors audit, and webhook diagnostic logs.

---

## 6. DATABASE SCHEMA (NEON POSTGRESQL)

The application runs on Neon PostgreSQL (`DATABASE_URL`) with sequential additive-only migrations (`001`–`014`), multi-tenant `VARCHAR(64)` `organization_id` isolation, and composite indexes (`idx_automation_logs_*`, `idx_webhook_queue_pending (status, next_attempt_at, instagram_account_id)`). Note: execution & latency telemetry is persisted in `automation_logs` and exposed alongside login/error events via `/api/automations/logs` and `/api/activity`.

```mermaid
erDiagram
    users ||--o{ organization_members : has
    organizations ||--o{ organization_members : contains
    users ||--o{ sessions : authenticates
    organizations ||--o{ instagram_accounts : owns
    organizations ||--o{ instagram_media : caches
    organizations ||--o{ automations : configures
    automations ||--o{ automation_executions : logs
    organizations ||--o{ comments : archives
    organizations ||--o{ captured_leads : collects
    organizations ||--o{ webhook_events : deduplicates
    organizations ||--o{ system_errors : tracks

    users {
        string id PK
        string email UK
        string password_hash
        string name
        string platform_role "customer | super_admin"
        timestamp created_at
    }

    organizations {
        string id PK
        string name
        string slug UK
        string plan "free | pro | enterprise"
        timestamp created_at
    }

    organization_members {
        string id PK
        string organization_id FK
        string user_id FK
        string role "owner | admin | member"
        timestamp created_at
    }

    sessions {
        string id PK
        string user_id FK
        string token_hash UK "SHA-256 hash of refresh token"
        timestamp expires_at
        boolean is_revoked
        timestamp created_at
    }

    instagram_accounts {
        string id PK
        string organization_id FK
        string platform "instagram | facebook_page | facebook"
        string instagram_business_id
        string page_id
        string page_name
        string username
        string name
        string profile_picture_url
        string account_type "BUSINESS | CREATOR | PAGE"
        text access_token "AES-256-GCM encrypted"
        text page_token "AES-256-GCM encrypted"
        timestamp token_expires_at
        string status "connected | disconnected | error"
        timestamp connected_at
    }

    instagram_media {
        string id PK "e.g. med_1784... or raw ID"
        string organization_id FK
        string account_id FK
        string caption
        string media_type "IMAGE | VIDEO | CAROUSEL_ALBUM"
        string media_url
        string thumbnail_url
        string permalink
        int like_count
        int comments_count
        timestamp published_at
        timestamp synced_at
    }

    automations {
        string id PK
        string organization_id FK
        string instagram_account_id FK
        string post_id
        string name
        string status "active | paused"
        string trigger_type "any | keyword"
        jsonb trigger_keywords "array of strings"
        string keyword_match_type "contains | exact"
        boolean public_reply_enabled
        string public_reply_text
        boolean dm_enabled
        string dm_message_text
        boolean anti_spam_protection "Synced with safe_inbox_mode (default true)"
        boolean safe_inbox_mode "2-step opener -> link delivery (default true)"
        timestamp created_at
    }

    automation_logs {
        string id PK
        string organization_id FK
        string automation_id FK
        string platform
        string trigger_type "comment | dm"
        string status "success | partial_error | failed | queued"
        string step_failed
        string error_code
        int meta_delivery_lag_ms
        int db_lookup_ms
        int public_reply_ms
        int private_dm_ms
        int total_processing_ms
        jsonb details
        timestamp created_at
    }

    webhook_queue {
        uuid id PK
        string organization_id FK "VARCHAR(64) matching organizations.id"
        string instagram_account_id
        string comment_id UK
        jsonb payload
        string status "pending | processing | completed | failed | expired"
        int attempts
        timestamp next_attempt_at
        timestamp comment_created_at
        string last_error
        timestamp created_at
    }

    automation_executions {
        string id PK
        string automation_id FK
        string organization_id FK
        string comment_id
        string commenter_id
        string commenter_username
        string trigger_text
        boolean public_reply_sent
        boolean dm_sent
        string status "completed | failed"
        text error_message
        timestamp executed_at
    }

    comments {
        string id PK "Meta comment ID"
        string organization_id FK
        string account_id FK
        string post_id
        string commenter_id
        string commenter_username
        string text
        timestamp commented_at
    }

    captured_leads {
        string id PK
        string organization_id FK
        string instagram_account_id FK
        string automation_id FK
        string post_id
        string commenter_id
        string commenter_username
        string phone_number "E.164 formatted"
        jsonb qualification_answers
        boolean exported_to_excel
        timestamp created_at
    }

    webhook_events {
        string id PK
        string dedup_key UK "comment_id or mid"
        string event_type
        jsonb payload
        string status "processed | duplicate | failed"
        timestamp received_at
    }

    system_errors {
        string id PK
        string organization_id FK
        string category "META_API | WEBHOOK | EXCEL | AUTH"
        string severity "info | warning | error | critical"
        string message
        jsonb metadata
        timestamp created_at
    }
```

---

## 7. UI STATES & INTERACTION PATTERNS

### 1. Popup OAuth Flow Lifecycle
```
User clicks "Continue with Instagram"               User clicks "Continue with Facebook"
            │                                                      │
            ▼                                                      ▼
Popup: /api/auth/meta/authorize?platform=instagram   Popup: /api/auth/meta/authorize?platform=facebook
            │                                                      │
            ▼                                                      ▼
Meta Unified Login (prompt=login, config_id)         Meta Facebook OAuth (/api/auth/facebook/callback)
            │                                                      │
            ▼                                                      ▼
Callback: /api/auth/meta/callback                    Callback: /api/auth/facebook/callback
            │                                                      │
            └──────────────────────────┬───────────────────────────┘
                                       │
                                       ▼
                     Validates HMAC-signed state token
                   (Immune to cross-site cookie drops)
                                       │
                                       ▼
                     Exchanges code & upserts account in Neon
                   (platform: 'instagram' or 'facebook_page')
                                       │
                                       ▼
                 Callback executes tri-channel completion:
                 1. BroadcastChannel('rawreply_oauth').postMessage(...)
                 2. localStorage.setItem('rawreply_oauth_complete', ...)
                 3. window.opener?.postMessage({ type: 'META_OAUTH_COMPLETE' }, '*')
                 4. window.close() (immediate & timer; no /dashboard redirect)
                                       │
                                       ▼
                 Parent window (accounts-client / overview)
                 Listener catches BroadcastChannel, localStorage, or postMessage:
                 1. Actively closes popupRef.current?.close()
                 2. Displays green success banner
                 3. Calls refreshOverview() & fetchMedia()
                 4. Re-hydrates UI in-place (keeps user on dashboard tab)
```

### 2. Loading, Portal Modal & Skeleton Patterns
- Metric cards, media grids, and account lists display shimmering skeleton placeholders (`components/ui/skeleton.jsx`) during data fetching.
- Refresh buttons animate with `animate-spin` on the `RefreshCw` icon.
- **Portal Modal Blocking**: Interactive modals (such as Automation Builder & Quick Trigger) render via `createPortal(..., document.body)` in a full-viewport `fixed inset-0 z-[100]` backdrop, mark background containers `inert`, and lock `document.body.style.overflow = 'hidden'` so background clicks and scroll never leak through.

### 3. Webhook Hot Path, Spillover Queue & 2-Step Safe Inbox Flow
- **Sub-1.5s Hot Path (`app/api/webhooks/meta/route.js` -> `lib/meta/automation-runner.js`)**:
  1. Constant-time `crypto.timingSafeEqual` HMAC-SHA256 verification (`X-Hub-Signature-256`).
  2. Self-echo & self-comment filtering (`is_echo === true`, `senderId === recipientId`, or `commenterId` matching own account/page) + 5-minute in-memory deduplication (`comment_id` / `message.mid`).
  3. 0ms `Map` hot cache (`lib/meta/runtime-cache.js`, 5m TTL, invalidated coherently on `/api/automations/**` and `/api/accounts/**` mutations), falling back to 1 Neon HTTP `JOIN` (`neon()`). Zero extra `GET` user profile calls—commenter display names are extracted directly from `value.from.name` / `value.from.username` and interpolated into `{name}` / `{username}`.
  4. Hot-path Private DM dispatch (`await runPrivateDm()`) completes in ~1.5–2.7s (`keepalive: true`, `AbortSignal.timeout(4500)`).
  5. Post-response `after()` / `try-catch` executes `runPublicReply()` (`POST /{comment_id}/replies`, preventing Meta's slow ~9s reply latency from blocking `Server Total`) followed by isolated persistence of `webhook_events`, `comments`, `automation_executions`, `automation_logs` (recording both `private_dm_ms` and `public_reply_ms` alongside `total_processing_ms`), and `captured_leads`.
- **Hybrid Fast-Path + Spillover Queue (`app/api/cron/drain-queue/route.js`)**:
  - Tracks a rolling 60-minute per-account private-reply count (`700/hr` threshold). Under `700/hr`, executes in ~1s (spilling into `webhook_queue` on rate-limit codes `4`, `17`, `32`, `613`, `80002`); at or above `700/hr`, enqueues (`status = 'pending'`, `ON CONFLICT (comment_id) DO NOTHING`) and returns `200 OK` immediately.
  - Scheduled daily in `vercel.json` (`0 3 * * *`) and triggerable per-minute via external schedulers (`CRON_SECRET`-authenticated): expires items older than `6 days 23 hours` (`'expired'`), claims up to **11 items per `instagram_account_id` per run** using `FOR UPDATE OF q SKIP LOCKED`, and retries transient failures up to 3 attempts with exponential backoff.
- **2-Step "Safe Inbox" DM Flow & Portal Modal Blocking**:
  - When `safe_inbox_mode ?? anti_spam_protection ?? true` is enabled and a DM contains an external URL, RawReply strips the link from the initial `recipient: { comment_id }` Private Reply, sends a rotated `"Hey {name}! 👋 ..."` greeting + Quick Reply (`RAWREPLY_SEND_LINK:<automation_id>`)—or falls back automatically to plain-text `"Reply 'YES'"`—and delivers the full DM + `web_url` link button into the Primary Inbox when the user taps the button or replies `"yes"` / `"send"` / `"link"`.
  - All builder modals mount via `createPortal(..., document.body)` at `z-[100]` with `inert` on the underlying dashboard container and locked `document.body.style.overflow`.
- **Normalized Meta Graph API Fault Tolerance (`lib/meta/client.js`)**: Meta codes `190`, `10`, `200`, `4`, `17`, `32`, `613`, `80002`, and `1772111` normalize into structured badges with actionable remediation hints in `automation_logs` and a one-click OAuth "Reconnect" button for expired tokens.

---

## 8. DESIGN GOVERNANCE

- **Single Source of Truth**: This document and `AGENTS.md` are the permanent specifications for RawReply design and engineering.
- **Component Reuse**: Standardize all interactions around `components/ui/` primitives based on shadcn/ui.
- **Mobile Validation**: Before submitting any frontend change, inspect the UI on a 390px viewport to guarantee zero horizontal overflow, comfortable 44px touch targets, and readable font sizes.
