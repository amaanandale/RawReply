# RAWREPLY — ENTERPRISE SYSTEM ARCHITECTURE & DESIGN SPECIFICATION (`DESIGN.md` / `design.md`)

> Version: 3.0  
> Status: Permanent system design architecture, security model, database specification, and UI governance reference.

---

## 1. Executive Architecture & Design Philosophy

RawReply is a multi-tenant, real-time social automation and lead qualification SaaS platform built on **Next.js 16.4.5 (App Router, JavaScript-only `.js`/`.jsx`)**, deployed on **Vercel Serverless Functions**, and backed by **Neon Serverless PostgreSQL** with a local encrypted/JSON fallback for headless test environments.

### Core Architectural Principles
1. **Multi-Tenant Isolation by Default**: Every business workspace maps to a `VARCHAR(64)` `organization_id`. Customer routes derive `organizationId` strictly from verified server sessions (`getCurrentSession(req)`), never trusting client-supplied tenant IDs.
2. **Fault-Isolated Execution**: Inbound comment webhooks (`POST /api/webhooks/meta`) run private DM delivery (`runPrivateDm`) and public comment reply (`runPublicReply`) concurrently via `Promise.allSettled([runPrivateDm(), runPublicReply()])` inside the request lifecycle (`maxDuration = 15`), ensuring one slow or failing Meta endpoint never blocks or drops the other.
3. **Zero-Silent-Drop Guarantees**: Every eligible comment execution records an authoritative trace (`automation_executions`, `automation_logs`, `comments`, `webhook_events`, and `system_errors` on failure) plus a fair per-account persistent spillover queue (`webhook_queue`) under viral bursts or upstream rate limits.
4. **Hot-Path Latency Engineering**:
   - Webhook routes (`app/api/webhooks/meta/route.js`, `app/api/webhooks/instagram/route.js`) declare `preferredRegion = "iad1"` (US East, co-located with Meta's Graph API edge) and expose `GET /api/webhooks/meta?ping=1` for keep-warm heartbeats without DB overhead.
   - A 5-minute in-memory runtime cache (`lib/meta/runtime-cache.js`) eliminates DB round-trips on warm invocations (`0ms` DB lookup), backed on cache miss by a single Neon HTTP `JOIN` (`@neondatabase/serverless` `neon()`) and live `pg.Pool` fallback.
   - Zero extra `GET` profile fetches on incoming comments — `{name}` / `{username}` interpolation reads directly from Meta's webhook `value.from` payload.
5. **Horizontal Serverless Scalability**: All hot-path deduplication and rate limiting gracefully bridge stateless Vercel lambdas via durable PostgreSQL uniqueness constraints (`webhook_events.dedup_key`, `webhook_queue.comment_id`, `automation_executions`) and `FOR UPDATE OF q SKIP LOCKED` row-level queue locking (`preferredRegion = "cle1"` alongside Neon `us-east-2`).

---

## 2. End-to-End System Topology

```
                          ┌────────────────────────────────────────┐
                          │   Browser / Mobile Client (390px+)     │
                          │  /dashboard/*  ·  /admin/*  ·  OAuth   │
                          └───────────┬──────────────────┬─────────┘
                                      │                  │
                         HttpOnly JWT │                  │ Meta Popup OAuth
                         + Refresh    │                  ▼
                                      │       ┌──────────────────────┐
                                      ▼       │ Meta Graph API v21.0 │
                     ┌────────────────────┐   │  graph.instagram.com │
                     │ Edge Proxy         │   │  graph.facebook.com  │
                     │ (proxy.js)         │   └──────────┬───────────┘
                     │ HS256 JWT Check    │              │
                     └────────┬───────────┘              │ X-Hub-Signature-256
                              │                          │ (POST /api/webhooks/meta)
                              ▼                          ▼
     ┌───────────────────────────────────┐    ┌──────────────────────────────────────┐
     │ App Router API & RSC Control Plane│    │ Webhook Hot Path (iad1, maxDur=15s)  │
     │ - /api/auth/* (JWT/Refresh/OAuth) │    │ 1. timingSafeEqual HMAC Verify       │
     │ - /api/automations/* (invalidate) │    │ 2. Self-Echo & 5m Dedup Read Check   │
     │ - /api/accounts/* (4-slot limit)  │    │ 3. 0ms Map Cache -> Neon HTTP JOIN   │
     │ - /api/leads/* & /api/admin/*     │    │    -> db.findAccountByAnyId Fallback │
     └────────────────┬──────────────────┘    │ 4. 700/hr Burst Guard -> webhook_queue│
                      │                       │ 5. Promise.allSettled([              │
                      │                       │      runPrivateDm(),                 │
                      │                       │      runPublicReply()                │
                      │                       │    ])                                │
                      │                       │ 6. Mark Dedup + Persist Logs/Leads   │
                      │                       └──────────┬───────────────────────────┘
                      │                                  │
                      ▼                                  ▼
     ┌────────────────────────────────────────────────────────────────────────────────┐
     │                    Neon Serverless PostgreSQL (Migrations 001–014)             │
     │  pg.Pool (control plane & cle1 cron)   ·   neon() HTTP (webhook hot-path JOIN) │
     │  users · sessions · organizations · instagram_accounts (AES-256-GCM tokens)    │
     │  automations · automation_logs · automation_executions · captured_leads        │
     │  webhook_events · webhook_queue (FOR UPDATE SKIP LOCKED) · system_errors       │
     └────────────────────────────────────────┬───────────────────────────────────────┘
                                              │
                                              ▼
                               ┌──────────────────────────────────┐
                               │ Cron Drain Worker (cle1, max=60s)│
                               │ GET /api/cron/drain-queue        │
                               │ CRON_SECRET · 11/account/min     │
                               │ Expire >6d 23h · Retry <=3x      │
                               └──────────────────────────────────┘
```

---

## 3. Multi-Tenant Security, Authentication & RBAC Model

### Custom Dual-Token Session Lifecycle (`lib/auth/session.js`, `lib/auth/tokens.js`, `lib/auth/cookies.js`)
- **Access Token (`rawreply_access_token`)**: Short-lived (15 minutes) HS256 JWT (`JWT_ACCESS_SECRET`), carrying `{ sub: userId, sid: sessionId, org: organizationId, rol: role, adm: isSuperAdmin }`, delivered via `HttpOnly`, `SameSite=Lax`, `Secure` (production) cookies.
- **Refresh Token (`rawreply_refresh_token`)**: Cryptographically random 32-byte hex secret stored exclusively as a SHA-256 hash (`refresh_token_hash`) inside the `sessions` table with a 30-day TTL.
- **Single-Use Rotation & Reuse Detection**: Every `/api/auth/refresh` call rotates the refresh token and invalidates the predecessor hash. Presentation of an expired or previously rotated token triggers immediate revocation of all active sessions for that user family.
- **Edge Proxy & API Enforcement**:
  - `proxy.js` validates JWT cookies at the edge across `/`, `/dashboard/:path*`, `/admin/:path*`, `/api/:path*`, and auth routes, attaching verified headers and redirecting unauthorized requests to `/login`.
  - Every customer API handler calls `getCurrentSession(req)` to enforce valid session state and active `organizationId` membership; every `/api/admin/*` route enforces `requireSuperAdmin(req)` (`platform_role === 'super_admin'` or `SUPER_ADMIN_EMAIL`).
  - Workspace RBAC roles in `organization_members`: `owner`, `admin`, and `member`.

### Cryptographic Controls
- **Token Encryption at Rest (`lib/crypto/encryption.js`)**: All Meta User Access Tokens, Instagram tokens, Facebook Page Access Tokens, and Microsoft OAuth tokens are encrypted with **AES-256-GCM** (`ENCRYPTION_SECRET` SHA-256 key) serialized as `ivHex:authTagHex:cipherHex`. Double-encryption and serialized JSON strings are explicitly rejected.
- **Token Guard (`sanitizeAndValidateAccessToken` in `lib/meta/client.js`)**: Every outbound Meta request validates that the token is a trimmed, non-empty, decrypted string (never `iv:tag:cipher` hex or JSON).
- **Webhook Authenticity (`verifyWebhookSignature` in `lib/meta/webhooks.js`)**: Rejects requests lacking valid `X-Hub-Signature-256` computed via HMAC-SHA256 (`META_APP_SECRET`) using constant-time `crypto.timingSafeEqual`.

---

## 4. Relational Data Model & Indexing Strategy (Neon PostgreSQL)

Schema changes are strictly **additive-only** via sequential numbered migrations (`lib/db/migrations/001` through `014`) executed by `scripts/migrate.js` using `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. Every tenant table isolates records using `organization_id VARCHAR(64)`.

### Core Table Groups

1. **Identity, Sessions & Workspaces (`001`, `002`, `007`, `008`)**
   - `users` (`id`, `email UNIQUE`, `password_hash`, `platform_role`, `status`) — `idx_users_email`
   - `organizations` (`id`, `name`, `slug UNIQUE`) — `idx_organizations_slug`
   - `organization_members` (`organization_id`, `user_id`, `role`, `UNIQUE (organization_id, user_id)`) — `idx_org_members_org`, `idx_org_members_user`
   - `invitations` (`token_hash UNIQUE`, `organization_id`, `email`, `role`, `expires_at`, `accepted_at`)
   - `sessions` (`refresh_token_hash UNIQUE`, `user_id`, `active_organization_id`, `revoked_at`, `expires_at`) — `idx_sessions_refresh_token_hash`, `idx_sessions_user`
   - `auth_tokens` (`token_hash UNIQUE`, `user_id`, `type`, `expires_at`, `used_at`)
   - Legacy/extended parity tables in `007`: `user_credentials`, `otp_verifications`, `password_reset_tokens`, `user_sessions`, `organization_settings`.

2. **Connected Social Accounts & Media (`003`, `005`, `006`, `009`, `010`)**
   - `instagram_accounts`: Stores connected Instagram Professional (`platform = 'instagram'`) and Facebook Pages (`platform = 'facebook_page'` / `'facebook'`), supporting `id`, `organization_id`, `instagram_business_id`, `instagram_user_id`, `instagram_business_account_id`, `page_id`, `facebook_page_id`, `page_name`, `username`, `login_provider`, `encrypted_access_token`, `encrypted_page_token`, `webhook_subscription_status`, `status`, with `UNIQUE (organization_id, instagram_business_id)` and workspace slot limit of **4 connected accounts**.
   - `instagram_media`: Caches recent Instagram posts/Reels and Facebook Page posts (`id`, `organization_id`, `account_id`, `media_id`, `media_type`, `caption`, `thumbnail_url`, `media_url`, `permalink`, `published_at`).

3. **Automations, Logs & Execution Traces (`004`, `005`, `011`, `012`, `013`, `014`)**
   - `automations`: `id`, `organization_id`, `instagram_account_id`, `account_id`, `platform`, `post_id`, `trigger_type` (`'any' | 'keyword'`), `trigger_keyword`, `trigger_keywords`, `keyword_match_type` (`'contains' | 'exact'`), `public_reply_enabled`, `public_reply_text`, `dm_enabled`, `dm_message_text`, `anti_spam_protection`, `safe_inbox_mode BOOLEAN DEFAULT true NOT NULL`, `status`.
   - `automation_executions`: Per-trigger execution status (`public_reply_status`, `dm_status`, `status`, `step_failed`, `error_code`, `duration_ms`).
   - `automation_logs` (`011`, `012`, `014`): Structured per-execution diagnostics and latency breakdown (`platform`, `trigger_type`, `status`, `step_failed`, `error_code`, `error_message`, `meta_delivery_lag_ms`, `db_lookup_ms`, `public_reply_ms`, `private_dm_ms`, `total_processing_ms`, `duration_ms`, `details JSONB`). Indexed by `idx_automation_logs_org`, `idx_automation_logs_platform`, `idx_automation_logs_status`, `idx_automation_logs_created (created_at DESC)`.

4. **Comments, Messaging, Leads & Deduplication (`003`, `006`, `007`)**
   - `comments`, `conversations`, `messages`, `instagram_comments`: Ephemeral comment history and DM thread tracking.
   - `captured_leads`: Qualified leads **strictly requiring a valid normalized E.164 phone number**; prevents duplicate `(phone_number, source_post_id)` captures and tracks `exported_to_excel`.
   - `webhook_events`: Durable webhook deduplication keyed by `dedup_key` (`comment_id` or `msg_<mid>`).

5. **Viral Queue & Governance (`002`, `003`, `007`, `014`)**
   - `webhook_queue`: `id UUID PRIMARY KEY`, `organization_id VARCHAR(64)`, `instagram_account_id`, `comment_id TEXT UNIQUE`, `payload JSONB`, `status` (`'pending' | 'processing' | 'completed' | 'failed' | 'expired'`), `attempts INT`, `next_attempt_at TIMESTAMPTZ`, `comment_created_at TIMESTAMPTZ`, `last_error TEXT`, `created_at TIMESTAMPTZ`. Composite index `idx_webhook_queue_pending (status, next_attempt_at, instagram_account_id)` powers lock-free multi-worker claiming via `FOR UPDATE OF q SKIP LOCKED`.
   - `system_errors`, `login_events`, `system_audit_logs`, `audit_logs`, `admin_actions`, `subscriptions`, `lead_export_logs`, `data_deletion_requests`.

```mermaid
erDiagram
    users ||--o{ organization_members : belongs_to
    organizations ||--o{ organization_members : has
    users ||--o{ sessions : owns
    organizations ||--o{ instagram_accounts : connects
    organizations ||--o{ instagram_media : caches
    organizations ||--o{ automations : defines
    automations ||--o{ automation_executions : records
    automations ||--o{ automation_logs : traces
    organizations ||--o{ webhook_queue : buffers
    organizations ||--o{ captured_leads : qualifies
    organizations ||--o{ webhook_events : deduplicates
    organizations ||--o{ system_errors : logs
```

---

## 5. Meta OAuth & Tri-Channel Popup Lifecycle

### Dual Login Flows
1. **Instagram Professional (`GET /api/auth/meta/authorize?platform=instagram&popup=1` -> `/api/auth/meta/callback`)**:
   - Launches Meta Unified Login dialog (`https://www.facebook.com/dialog/oauth` with `config_id`, `prompt=login`, `override_default_response_type=true`, `display=popup`) or accepts IGAA/IGQ & EAA tokens.
   - Token exchange (`exchangeCodeForUserToken`) attempts unified code exchange without `redirect_uri` first, automatically retrying with `redirect_uri` if required, then upgrades via `exchangeForLongLivedToken` (`graph.instagram.com/access_token` for `IG*`, `graph.facebook.com/v21.0/oauth/access_token` for `EAA*`).
   - Account discovery checks `graph.instagram.com/v21.0/me` (for `IG*`), `/me/assigned_instagram_accounts`, `/me/accounts`, `/me/assigned_pages`, and `/me/businesses`.
   - Subscribes Instagram webhooks (`comments,messages`) and caches up to 24 posts/Reels into `instagram_media`.
2. **Facebook Page (`GET /api/auth/meta/authorize?platform=facebook&popup=1` -> `/api/auth/facebook/callback` or `/api/auth/meta/callback`)**:
   - Discovers Pages via `GET /me/accounts` (`fetchUserFacebookPages`), saves the Page with `platform: "facebook_page"` (`encrypted_page_token` + `encrypted_access_token`), and calls `POST https://graph.facebook.com/v21.0/{pageId}/subscribed_apps?subscribed_fields=feed,messages` using the decrypted **Page Access Token**.

### Stateless HMAC State & Tri-Channel Popup Completion (`lib/meta/oauth-state.js`)
- State tokens encode `{ organizationId, userId, platform, returnTo, popup, iat, exp, nonce }` signed with HMAC-SHA256 (`10m` TTL). Validating directly from the signed `state` query parameter avoids `401` errors caused by cross-site `SameSite` cookie drops.
- OAuth callbacks return a self-closing HTML document (never redirecting `/dashboard` inside the popup) broadcasting `{ type: "META_OAUTH_COMPLETE", success, platform, username }` across:
  1. `BroadcastChannel("rawreply_oauth")`
  2. `localStorage.setItem("rawreply_oauth_complete", ...)`
  3. `window.opener?.postMessage(..., "*")`
- Parent dashboard tabs listen on all three channels, call `popupRef.current?.close()`, display status feedback, and refresh overview/media state in-place.

---

## 6. Fault-Isolated Real-Time Comment-to-DM Engine

### Webhook Ingestion & Routing (`app/api/webhooks/meta/route.js`, `lib/meta/webhooks.js`, `lib/meta/client.js`, `lib/meta/automation-runner.js`)
1. **Payload Normalization (`normalizeWebhookEvents`)**:
   - **Instagram (`object: "instagram"`)**: Extracts `commentId`, `parentId: val.parent_id || null`, `postId: val.media?.id || val.post_id`, `text: val.text || ""`, `commenterId`, `rawName`, `rawUsername`.
   - **Facebook Page (`object: "page"`)**: Requires `change.field === "feed"`, `val.item === "comment"`, and `val.verb === "add"`. Extracts `accountId: entry.id`, `commentId`, `postId: val.post_id`, `text: val.message || ""`, `commenterId`, `commenterName`, and drops self-comments (`commenterId === entry.id`).
   - **Direct Messages & Postbacks (`entry.messaging`)**: Drops echo loops (`message.is_echo === true` or `senderId === recipientId`) and normalizes `instagram_message`, `facebook_message`, `instagram_postback`, and `facebook_postback`.
2. **Self-Healing Runtime Context (`resolveWebhookRuntimeContext`)**:
   - Checks 5-minute `Map` cache keyed by `${accountId}:${platformGroup}`.
   - Cache miss queries Neon HTTP `JOIN` (`instagram_accounts` + `automations`), falling back to `db.findAccountByAnyId` + `accountStore.listAllAccounts()` + `db.listAutomations`.
   - If a warm cache hit matches zero eligible automations or zero keywords, forces a live DB refresh (`forceRefresh: true`) to defeat cross-instance stale caches.
   - Cache is coherently invalidated via `invalidateAutomationCache` inside every `/api/automations/**` and `/api/accounts/**` mutation (`saveAccount`, `disconnectAccount`).
3. **Flexible Platform & `post_id` Matching (`filterEligibleAutomations`)**:
   - Treats `facebook` and `facebook_page` interchangeably.
   - Matches `account_id` / `instagram_account_id` across `[id, instagramBusinessId, pageId, facebookPageId]`.
   - Matches `post_id` across exact match or suffix match (`cleanPostId.endsWith('_' + cleanAutoPostId)` or `cleanAutoPostId.endsWith('_' + cleanPostId)`).
4. **Concurrent Dispatch & Safe Execution**:
   - Awaits `Promise.allSettled([runPrivateDm(), runPublicReply()])` directly inside the webhook request lifecycle before returning `200 EVENT_RECEIVED`.
   - **Host Routing (`resolveGraphBaseUrl`)**: Routes `IG*` tokens to `https://graph.instagram.com/v21.0` and `EAA*` tokens to `https://graph.facebook.com/v21.0`, enforcing `AbortSignal.timeout(4500)` (`12000ms` for public comment replies) and `keepalive: true`.
   - **Instagram Endpoints**:
     - Public Reply: `POST /{parentId || commentId}/replies` (`replyToInstagramComment`) so nested replies target the top-level comment ID and avoid `Code 100 (subcode 33)`.
     - Private DM: `POST /{target}/messages` (`sendInstagramPrivateReply`) ordering `["me", instagramAccountId]` for `IG*` tokens and `[instagramAccountId, pageId, "me"]` for `EAA*` tokens. Supports optional `quick_replies` (2-step Safe Inbox opener) with automatic immediate fallback to `{ recipient: { comment_id: commentId }, message: { text: finalDmText } }` on any 4xx error (`Code 100`, etc.), while never aborting target-ID fallbacks on `subcode 33` (`does not exist`).
     - If Meta returns `Code 100` (`invalid for a private reply`) on a comment where the user already has an open 24h DM thread, automatically falls back to `sendInstagramDirectMessage` (`recipient: { id: commenterId }`).
   - **Facebook Page Endpoints (Page Access Token `encrypted_page_token`)**:
     - Public Reply: `POST https://graph.facebook.com/v21.0/{commentId}/comments` with `{ message: finalPublicReply }`.
     - Private DM: `POST https://graph.facebook.com/v21.0/{pageId}/messages` with plain-text `{ recipient: { comment_id: commentId }, message: { text: finalDmText } }` (no Instagram `quick_replies`).
   - **Post-Dispatch Deduplication**: Reads `isHotDedupSeen` before dispatching and calls `markHotDedup` only after execution completes, preventing failed lambdas from poisoning retries.

---

## 7. Viral Traffic Pacing & Hybrid Spillover Queue (`webhook_queue`)

- **Rolling Per-Account Rate Tracker (`lib/meta/runtime-cache.js`)**: Records timestamps of successful Private Replies over a rolling 60-minute window against `HOURLY_PRIVATE_REPLY_BURST_THRESHOLD = 700` (safely below Meta's 750/hr automated ceiling).
- **Spillover Conditions**:
  1. Pre-dispatch burst check: If an account reaches `>= 700` private replies in the past 60 minutes, the event is immediately persisted into `webhook_queue` (`status = 'pending'`, `ON CONFLICT (comment_id) DO NOTHING`), logged with `errorCode = 'BURST_SPILLOVER'`, and acknowledged with `200 OK`.
  2. Post-dispatch rate-limit resilience: Any upstream Meta rate-limit/transient error (`4`, `17`, `32`, `613`, `80002`, or HTTP `>= 500`) spills cleanly into `webhook_queue`.
- **Fair Bulkhead Cron Drain (`GET /api/cron/drain-queue`)**:
  - Secured by `CRON_SECRET` (`Bearer` or `x-cron-secret`); configured daily in `vercel.json` (`0 3 * * *`) for Vercel Hobby compatibility and callable every minute by an external scheduler.
  - Marks items older than **6 days 23 hours** as `'expired'` (honoring Meta's strict 7-day Private Reply window).
  - Claims up to **11 pending items per `instagram_account_id`** per run (max 110 total, `~660/hr` sustained per account) via `FOR UPDATE OF q SKIP LOCKED`, ensuring one viral account never starves other tenants.
  - Retries up to **3 attempts** with exponential backoff before transitioning to `'failed'`.

---

## 8. Observability, Latency Telemetry & Error Taxonomy

- **Step-by-Step Timing Metrics (`automation_logs` & UI Expandable Trace)**:
  - `meta_delivery_lag_ms`: Delta between webhook arrival and Meta `comment.created_at`.
  - `db_lookup_ms`: Cache or Neon `JOIN` resolution time (`cache_hit` boolean included).
  - `private_dm_ms` & `public_reply_ms`: Independent execution timings of concurrent steps.
  - `total_processing_ms`: End-to-end execution duration.
- **Normalized Meta Error Taxonomy (`normalizeMetaError` in `lib/meta/client.js`)**:
  - `190`: Token Expired / Revoked (`isTokenExpired`).
  - `10` / `200` / `allow access to messages`: Permission or Messaging Disabled (`isPermissionError`).
  - `100 (subcode 33)`: Wrong Graph object / missing comment moderation permission (`isWrongObjectOrEndpoint` when `"does not exist"`).
  - `100 (invalid for a private reply)` / `1772111`: Ineligible comment, duplicate private reply, nested reply without 24h thread, or user privacy block.
  - `4`, `17`, `32`, `613`, `80002`, HTTP `5xx`, `UPSTREAM_TIMEOUT`: Rate limit / transient faults triggering `webhook_queue` spillover.
- **Diagnostics UI (`components/dashboard/automation-logs-section.jsx`)**: Displays Platform/Status filter pills, HTTP status + normalized error codes, exact Meta Graph API error traces, and remediation hints on `/dashboard` and `/dashboard/activity`.

---

## 9. Frontend Architecture, UI/UX Standards & Design Tokens

### Mobile-First Viewport Hierarchy & Responsive Layout
1. **Mobile (`390px` primary benchmark)**: Thumb-friendly `>= 44px` touch targets, 2-column media selector grid (`grid-cols-2 sm:grid-cols-3 lg:grid-cols-4`), card-based leads/logs views.
2. **Tablet (`768px–1024px`)**, **Laptop (`1280px–1440px`)**, and **Desktop (`1600px+`)**: Collapsible sidebar navigation, searchable data tables, and side-by-side analytics.

### Hydration & Modal Isolation Standards
- **RSC + Client Boundaries**: Pages load initial state in Server Components and isolate hooks, popups, and forms inside `"use client"` components (`components/dashboard/*`, `components/admin/*`). Never import server DB/crypto modules into client bundles.
- **Portal Modal Blocking**: Interactive builder/simulator overlays render via `createPortal(..., document.body)` in `fixed inset-0 z-[100]`, apply `inert` to the underlying dashboard container while open, and lock `document.body.style.overflow = "hidden"`.

### Brand Tokens & Status Indicators
- **Primary Brand Accent**: `#635BFF` (Hover `#5248E5`, Subdued `rgba(99, 91, 255, 0.1)`)
- **Surfaces**: Background `#FFFFFF` / Dark `#0B0F19`, Canvas `#F8F9FC` / Dark `#0F172A`, Card `#FFFFFF` / Dark `#1E293B`
- **Status Palette**: Connected `#16A34A`, Warning `#D97706`, Error `#DC2626`, Info `#2563EB`, Facebook `#1877F2`, Instagram `#f09433 -> #bc1888`
- **Shared Primitives**: Standardized under `components/ui/` and `components/shared/` (shadcn/ui conventions).
