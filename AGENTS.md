# RawReply — Engineering Instructions

> This is the permanent engineering instruction document for the RawReply project.
> Read this file and `design.md` before every implementation task.

---

## Architecture Overview

- **Framework**: Next.js 16.4.5 (App Router).
- **Runtime & Deployment**: Node.js on Vercel Serverless Functions (`https://rawreply.vercel.app`).
- **Language**: JavaScript only (`.js`, `.jsx`, `.mjs`) — strictly **no TypeScript**.
- **Database Architecture**:
  - Primary: Neon Serverless PostgreSQL (`DATABASE_URL`) with connection pooling (`pg.Pool`), SSL enabled, and migration runner (`lib/db/migrations/`).
  - Fallback: Local persistent file-based JSON store (`data/auth_db.json` / `/tmp/data/auth_db.json`) for headless environments where `DATABASE_URL` is unavailable.
- **Cryptography & Security**:
  - Token Encryption at rest: AES-256-GCM authenticated encryption (`ENCRYPTION_SECRET`) with initialization vector (`iv`) and auth tag (`tag`) stored alongside ciphertext for all Meta/Instagram access tokens, page tokens, and Microsoft tokens (`lib/crypto/encryption.js`).
  - Passwords: Salted bcrypt hashing with 10 rounds (`lib/auth/password.js`).
  - Webhook Signatures: HMAC-SHA256 signature verification (`X-Hub-Signature-256`) using `META_APP_SECRET`.
  - State Cookies: HMAC-SHA256 signed tamper-proof HttpOnly cookies (`rawreply_meta_oauth_state`) with 10-minute TTL.
- **Modularity**:
  - Keep components modular and reusable under `components/ui/` and `components/shared/`.
  - Server-side business logic and stores in `lib/`.
  - Prefer React Server Components for pages and data loading; use Client Components (`"use client"`) only where interactive state, popups, or hooks are needed.
  - Zero tolerance for leaked secrets: never import server modules in client components.

---

## Authentication, Multi-Tenancy & RBAC

### Custom JWT Session Management
- **Access Tokens**: Short-lived (15 minutes) signed JWT (`JWT_ACCESS_SECRET`, HS256) stored in HttpOnly, SameSite=Lax cookies (`rawreply_access_token`).
- **Refresh Tokens**: Cryptographically random 32-byte hex strings stored as SHA-256 hashes at rest in the `sessions` table (30-day lifetime). Handled via HttpOnly cookie (`rawreply_refresh_token`).
- **Token Rotation & Reuse Attack Detection**:
  - Refreshing tokens issues a new access token and automatically rotates the refresh token.
  - If an expired or already-rotated refresh token is reused, all sessions for that user family are immediately revoked.
- **Route Protection**:
  - Next.js 16 Edge Proxy (`proxy.js`) protects `/dashboard(.*)` and `/admin(.*)`.
  - Server-side session verification via `getCurrentSession(req)` enforces valid user identity and active organization context on every API request.

### Multi-Tenancy & Workspace Isolation
- Every business customer belongs to an **Organization** (`organizations`).
- Every query operating on accounts, automations, media, leads, or executions **MUST strictly filter by `organization_id`**. Never rely on client-supplied organization IDs without verifying session membership.
- Users belong to organizations via `organization_members` with roles:
  - **`owner`**: Full workspace access, billing, workspace settings, integrations, and member management.
  - **`admin`**: Manage automations, connected accounts, and integrations; access qualified leads; invite members.
  - **`member`**: View automations and qualified leads.
- **Super Admin Role**:
  - Identified by `platform_role === 'super_admin'` or matching `SUPER_ADMIN_EMAIL`.
  - Has access to `/admin` routes (system health, customers overview, audit logs, error logs).
  - Normal customer users have `platform_role === 'customer'`.

---

## Meta & Instagram Integration Architecture

### Meta Unified Login Architecture: Instagram Professional & Facebook OAuth
RawReply connects social accounts via Meta's official OAuth dialog (`https://www.facebook.com/dialog/oauth`):

1. **Instagram Professional Connection (`/api/auth/meta/authorize?platform=instagram`)**:
   - Initiated via `/api/auth/meta/authorize?platform=instagram&popup=1` (green "Continue with Instagram" button).
   - Dynamically constructs `https://www.facebook.com/dialog/oauth` using `buildInstagramUnifiedLoginUrl` with:
     - `client_id`: `process.env.META_APP_ID` (`1531237922145783`)
     - `config_id`: `process.env.META_CONFIG_ID || '3069610816721440'`
     - `redirect_uri`: `process.env.META_REDIRECT_URI || 'https://rawreply.vercel.app/api/auth/meta/callback'`
     - `response_type`: `'code'`
     - `override_default_response_type`: `'true'`
     - `display`: `'popup'`
     - `prompt`: `'login'` (forces Meta to display the "Log in with Instagram" option instead of auto-continuing an existing Facebook browser session)
     - `state`: Tamper-proof signed state token.
   - Meta's official dialog authorizes Instagram Business and Creator accounts (both standalone via `/me/assigned_instagram_accounts` and Facebook Page-linked via `/me/accounts`).
   - Any calls to `/api/auth/instagram/authorize` transparently redirect to this route to prevent Meta's `Invalid Request: Request parameters are invalid: Invalid platform app` error.
   - Exchanges code for system access token (attempting token exchange without `redirect_uri` first per Unified Login specification, with automatic fallback including `redirect_uri`), saves account in Neon with `platform = 'instagram'`, and syncs media.

2. **Facebook Page Login (`/api/auth/meta/authorize?platform=facebook`)**:
   - Initiated via `/api/auth/meta/authorize?platform=facebook&popup=1` ("Continue with Facebook" button).
   - Dynamically constructs `https://www.facebook.com/dialog/oauth` using `buildFacebookLoginUrl` with:
     - `client_id`: `process.env.META_APP_ID`
     - `redirect_uri`: `process.env.META_FB_PAGE_REDIRECT_URI || 'https://rawreply.vercel.app/api/auth/facebook/callback'`
     - `response_type`: `'code'`
     - `display`: `'popup'`
     - `config_id`: `process.env.META_FB_PAGE_CONFIG_ID` (if configured) or `scope: 'public_profile,pages_show_list,pages_read_engagement,pages_manage_engagement,pages_messaging'`
     - `state`: Tamper-proof signed state token with `platform: 'facebook_page'`.
   - Dedicated callback handled at `/api/auth/facebook/callback`, discovering Facebook Pages via `/me/accounts`, encrypting page access tokens, saving with `platform = 'facebook_page'`, and subscribing webhooks.

3. **Signed State & Resilient Post-Login Return (`lib/meta/oauth-state.js`)**:
   - Generates signed state token containing `{ organizationId, userId, platform, returnTo, popup, iat, exp, nonce }` verified with HMAC-SHA256 (`signature`). Because the state payload is signed and validated directly from the `state` query parameter, cross-site cookie drops (due to browser SameSite restrictions on redirect) never cause `401 Unauthorized` errors.
   - Popup window named `'rawreply_oauth_popup'` (`width=600,height=740,scrollbars=yes,resizable=yes`) with `popup=1` signed state.
   - Tri-channel client notification:
     - Dispatches on `new BroadcastChannel('rawreply_oauth')` for instant same-origin communication across tabs/popups.
     - Sets `localStorage.setItem('rawreply_oauth_complete', JSON.stringify({ ts: Date.now(), platform, success: true }))` to trigger the parent tab's `storage` event listener even when `window.opener` is severed.
     - Sends `window.opener?.postMessage({ type: 'META_OAUTH_COMPLETE', success: true, platform }, '*')`.
   - The parent dashboard tab listens across all 3 channels, refreshes accounts and overview data immediately, and actively closes `popupRef.current?.close()` using its opener handle.
   - The popup executes `attemptClose()` and never auto-redirects to `/dashboard`, keeping the user on their original dashboard tab without nesting `/dashboard` inside the popup.

4. **Automation Platform Isolation**:
   - Active automations strictly filter by account and platform: Instagram automations (`platform = 'instagram'`) and Facebook Page automations (`platform = 'facebook_page'` / `facebook`) execute through their respective Graph API endpoints and webhook channels without cross-contamination.

5. **Media Synchronization & Multi-Account Webhooks**:
   - Immediately fetches up to 24 recent posts and Reels and caches in Neon `instagram_media`.
   - Every connected account is automatically subscribed to Meta webhooks (`comments`, `messages`) upon authorization using its own decrypted access token.
   - On-demand webhook synchronization can be triggered per-account card via `POST /api/accounts/[id]/sync-webhooks`.

6. **Account Slots**:
   - Enforces a maximum limit of **4 connected accounts** per customer organization workspace.

---

## Real-Time Webhook Pipeline & Automation Engine

```
[User Comments on IG Post / Reel or FB Page Post]
               │
               ▼
   [Meta Webhook Delivery] (Vercel iad1 co-located with Meta US-East edge)
   POST /api/webhooks/instagram (or /api/webhooks/meta)
   GET  /api/webhooks/meta?ping=1  (2-minute keep-warm cron)
               │
               ├─► Constant-time HMAC-SHA256 verification (X-Hub-Signature-256)
               ├─► Echo-loop guard & 5-minute in-memory TTL dedup (comment_id / mid)
               ▼
   [0ms Hot Cache & Neon HTTP JOIN] (`lib/meta/runtime-cache.js` + `@neondatabase/serverless`)
   Resolves { account, decryptedToken, automations } in 0ms on cache hit (5m TTL),
   invalidated coherently on any /api/automations/* or /api/accounts/* mutation.
   Supports both `{name}` / `{username}` interpolation cleanly from payload.
               │
               ├─► Hourly Private-Reply Burst Counter >= 700/hr?
               │   └─► YES: Enqueue into `webhook_queue` (`status = 'pending'`) & return 200 OK
               ▼
   [Hot-Path Private DM + Safe Inbox 2-Step Flow]
   Private DM fires immediately on hot path (`keepalive: true`, 4.5s timeout):
   - If Safe Inbox Mode (`safe_inbox_mode ?? anti_spam_protection ?? true`) & DM contains URL:
     Step 1: Send rotated conversational opener + Quick Reply (`RAWREPLY_SEND_LINK:<id>`)
             (automatically falls back to plain-text "Reply 'YES'" opener if rejected)
     Step 2: On Quick Reply tap OR affirmative reply ("yes"/"send"/"link"), deliver full
             DM + `web_url` link button into Primary Inbox
   - If no URL (or Safe Inbox Mode off): send direct Private Reply (`recipient: { comment_id }`)
   - On Meta rate limit (4, 17, 32, 613, 80002): spill cleanly into `webhook_queue`
               │
               ▼
   [Post-Response Background `after()` (`Public Reply` + Isolated Logging)]
   `200 EVENT_RECEIVED` returns right after Private DM completes (~1.5–2.7s Server Total);
   `after()` runs `POST /{commentId}/replies` then persists `webhook_events`, `comments`,
   `automation_executions`, `automation_logs` (recording both `private_dm_ms` &
   `public_reply_ms`), `system_errors`, and `captured_leads`.

[Fair Bulkhead Queue Drain] (`GET /api/cron/drain-queue` via daily `"0 3 * * *"` cron or external `CRON_SECRET` scheduler)
Claims up to 11 items per `instagram_account_id` per minute (`FOR UPDATE SKIP LOCKED`),
expires items > 6d 23h old (`'expired'`), and retries transient errors up to 3 attempts.
```

### Automation Execution Logging & Diagnostics
- **`automation_executions`, `automation_logs`, & `webhook_queue`**: Schema managed via additive migrations `011`–`014` (`014_hybrid_queue_and_safe_inbox.sql`). `automation_logs` tracks `platform` (`instagram`, `facebook_page`), `account_username`, `automation_name`, `trigger_type`, `status` (`success`, `partial_error`, `failed`, `queued`), `step_failed`, `error_code` (normalized Meta codes `190`, `10`, `200`, `4`, `17`, `32`, `613`, `80002`, `1772111` with remediation hints), `meta_delivery_lag_ms`, `db_lookup_ms`, `public_reply_ms`, `private_dm_ms`, and `total_processing_ms`.
- **Dashboard Automation & Error Logs Section (`components/dashboard/automation-logs-section.jsx`)**: Real-time diagnostic viewer on `/dashboard` and `/dashboard/activity` featuring Platform filter pills, Status filter pills, and human-readable remediation badges.
- **Test Simulator (`/api/automations/test-simulate`)**: Diagnostic API allowing users to test trigger keyword matching, comment reply formatting, and DM payload construction directly in the UI without waiting for live Meta events.

---

## 3-Section Guided Automation Workflow
The automation builder (`components/dashboard/automations-manager.jsx`) and dashboard quick trigger (`components/dashboard/dashboard-overview-client.jsx`) guide users through three mobile-first steps:
1. **Section 1 — Choose Trigger Condition**: Any Comment vs. Specific Keywords with quick-pick chips (`PRICE`, `DETAILS`, `LINK`, `SEND`, `INFO`, `LOCATION`, `BROCHURE`).
2. **Section 2 — Public Comment Reply**: Editable input with personalized `"Hello {name} ..."` reply presets and `+ {name}` insertion tag.
3. **Section 3 — Direct Message (DM) & Done**: Compact DM textarea (no cluttered preview card), **Safe Inbox Mode (Keep DMs out of Hidden/Spam)** toggle (default ON, synced across `safe_inbox_mode` and `anti_spam_protection`), and thumb-friendly **Save Automation** CTA.

---

## RawReply Business Rules

1. **Lead Qualification Rule**:
   - **Only customers who submit a valid phone number qualify as leads.**
   - Do not permanently save unqualified commenters as leads.
   - Unqualified commenters only have ephemeral comment logs in `comments` and execution traces in `automation_executions`.
2. **Idempotence**:
   - Same phone number + same post MUST NEVER create duplicate leads in `captured_leads`.
   - Prevent duplicate lead exports to Excel (`exported_to_excel` flag).
3. **Meta Messaging Policy Compliance**:
   - DMs initiated from comments use the Meta Private Replies API (`recipient: { comment_id }`), which operates within a 7-day window from comment creation.
   - Ongoing conversation follow-ups respect Meta's standard 24-hour messaging window.
4. **Lead Export Destination**:
   - Qualified leads are synced to Microsoft Excel via Microsoft Graph API (`/api/integrations/microsoft`).
   - Supports manual CSV/XLSX downloads and automated background workbook syncing.

---

## Code Quality & Guardrails

- **JavaScript Only**: Do not introduce TypeScript files (`.ts`, `.tsx`). All code must be idiomatic JavaScript with JSDoc where helpful.
- **No Test Files**: Do not generate test files (`*.test.js`, `*.spec.js`, `__tests__/`) in this workspace.
- **No Direct Git Push**: Never run `git push` unless explicitly asked by the user.
- **No Hardcoded Secrets**: All tokens, app secrets, and connection strings must come from environment variables.
- **Input Validation**: Use Zod schemas (`lib/validations/`) for external API and form input validation.
- **Error Handling**: Never expose stack traces or raw database connection strings to the client. Return sanitized error messages.
- **ESLint Cleanliness**: Ensure zero ESLint errors before completing tasks (`npm run lint`).
- **Production Build Cleanliness**: Code must cleanly compile via `npm run build`.

### Mandatory Hardening Rules for Future Sessions
1. **Session-Only `organization_id` Scoping & Token Secrecy**: Every customer API route must resolve `organizationId` exclusively from `getCurrentSession(req)` — never trust client-supplied organization IDs or fall back to `"default_org"`. Never log decrypted OAuth/page tokens or stack traces.
2. **`/api/admin/*` RBAC**: Every Super Admin route must call `requireSuperAdmin(req)` before executing any query or mutation.
3. **Centralized Meta Client & Host Routing**: Route all Meta Graph calls through `lib/meta/client.js` (`metaFetch`), preserving `IG*` -> `graph.instagram.com/v21.0` vs. `EAA*` -> `graph.facebook.com/v21.0` prefix routing and `AbortSignal.timeout(4500)`.
4. **Hot-Path & Cache Coherency**: Keep `/api/webhooks/meta` free of blocking DB log writes or extra `GET` profile fetches (defer logging into isolated `after()` `try/catch`). Invalidate the in-memory cache (`invalidateAutomationCache`) inside every `/api/automations/**` and `/api/accounts/**` mutation (including `accountStore.saveAccount`/`disconnectAccount`).
5. **Idempotency & Self-Echo Guard**: Reject self-comments (`commenterId` matching own account/page) and message echoes (`is_echo === true` / `senderId === recipientId`); deduplicate `comment_id` and `message.mid` with 5-minute TTL RAM keys plus database uniqueness.
6. **Additive-Only Migrations**: Create sequential `.sql` migrations using `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` with safe defaults — never drop columns or break older rows.
7. **Portal Modal Blocking**: Mount overlay modals via `createPortal(..., document.body)` at `z-[100]`, apply `inert` on the underlying dashboard container, and lock `document.body.style.overflow = "hidden"` while open.
8. **Verification Gate**: Always run both `npm run lint` and `npm run build` with zero errors before committing.

---

## Project Structure

```
app/
  (auth)/
    login/[[...sign-in]]/page.js    → Sign in page
    signup/[[...sign-up]]/page.js   → Registration page
    forgot-password/page.js         → Password recovery request
    reset-password/page.js          → Password reset confirmation
  (dashboard)/
    dashboard/
      page.js                       → Dashboard overview (metrics, checklist, media grid)
      accounts/page.js              → Connected social accounts & slots
      automations/page.js          → Comment-to-DM trigger automation workflows
      leads/page.js                 → Qualified leads management & exports
      integrations/page.js          → Meta, Excel, Google Sheets integrations
      team/page.js                  → Team members, invitations & workspace roles
      settings/page.js              → Workspace settings & security
  admin/                            → Super admin portal (/admin)
  api/
    accounts/                       → Account listing, disconnect, subscribe-webhooks
    auth/                           → Login, register, refresh, password reset, me
      facebook/callback/route.js    → Facebook Page OAuth callback (saves platform: facebook_page)
      instagram/authorize/route.js  → Direct Instagram OAuth initiator (forwarded to Meta Unified Login)
      instagram/callback/route.js   → Direct Instagram OAuth callback & media sync
      meta/authorize/route.js       → Meta Unified Login OAuth initiator (popup aware)
      meta/callback/route.js        → Meta OAuth callback (popup postMessage & localStorage return)
      meta/data-deletion/route.js   → Meta user data deletion callback
      microsoft/                    → Microsoft OAuth authorize & callback
    automations/                    → CRUD automations, /logs, & /test-simulate endpoint
    cron/
      drain-queue/route.js          → Fair bulkhead worker draining webhook_queue (0 3 * * *)
    dashboard/overview/route.js     → Overview metrics & primary account state
    instagram/media/route.js        → Cached media lookup & on-demand sync
    integrations/                   → Integration statuses & Microsoft workbooks/worksheets
    leads/                          → Qualified leads listing & Excel/CSV export
    webhooks/
      instagram/route.js            → Real-time Instagram comment & message webhook (iad1)
      meta/route.js                 → Meta Graph API feed, comments, & ping webhook (iad1)
components/
  dashboard/                        → Client components for dashboard views
    accounts-client.jsx             → Dual popup login buttons, slot limits, guide
    automation-logs-section.jsx     → Real-time latency & Meta Graph error diagnostics
    automations-manager.jsx         → Automation cards, Safe Inbox toggle, modal
    dashboard-overview-client.jsx   → Overview metrics, checklist, media grid, popup OAuth
    integrations-client.jsx         → Integration connection cards
    leads-client.jsx                → Qualified leads cards, filters, and export
    team-client.jsx                 → Team members management
  layout/                           → Sidebar, header, mobile bottom navigation
  shared/                           → Status badges, metric cards, empty states, icons
  ui/                               → Reusable UI primitives (Button, Card, Badge, Input, Table)
lib/
  auth/                             → JWT tokens, cookies, passwords, permissions, sessions
  crypto/                           → AES-256-GCM encryption & decryption
  db/                               → Neon PostgreSQL client (`lib/db/client.js`) & migrations 001–014
  events/                           → Durable webhook event deduplication store
  meta/                             → Centralized Graph client (`client.js`, 4.5s timeout, prefix routing),
                                      normalizer & rolling burst tracker (`webhooks.js`),
                                      5m hot cache & Safe Inbox tracker (`runtime-cache.js`),
                                      sub-1s automation runner (`automation-runner.js`)
  monitoring/                       → Structured error logger (`system_errors`) & login tracker
  storage/                          → Account store, lead store, integration store
  validations/                      → Zod schemas for auth, phone numbers, and automations
```

---

## Environment Variables Reference

All required environment variables are documented in `.env.example`:
- `DATABASE_URL`: Neon PostgreSQL connection string.
- `JWT_ACCESS_SECRET`: 32-byte secret for access token signing.
- `ENCRYPTION_SECRET`: 32-byte hex key for AES-256-GCM token encryption.
- `META_APP_ID`: Meta Facebook App ID (`1531237922145783`).
- `META_APP_SECRET`: Meta Facebook App Secret.
- `META_CONFIG_ID`: Meta Configuration ID (`1106955532119603`).
- `META_REDIRECT_URI`: OAuth callback URI (`https://rawreply.vercel.app/api/auth/meta/callback`).
- `META_WEBHOOK_VERIFY_TOKEN`: Webhook subscription verification token.
- `CRON_SECRET`: Shared bearer secret authenticating scheduled `/api/cron/drain-queue` calls.
- `NEXT_PUBLIC_APP_URL`: Base application URL.
- `MICROSOFT_CLIENT_ID` & `MICROSOFT_CLIENT_SECRET`: Azure Entra credentials for Excel sync.
