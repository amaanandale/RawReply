# RawReply — Engineering Instructions & Guardrails (`AGENTS.md`)

> Permanent engineering ruleset for RawReply. Read `AGENTS.md` and `design.md` before every implementation task.

---

## Architecture Snapshot

- **Stack**: Next.js 16.4.5 (App Router), React, **JavaScript only (`.js`, `.jsx`, `.mjs`) — strictly no TypeScript**.
- **Deployment**: Vercel Serverless Functions (`https://rawreply.vercel.app`) with webhook routes pinned to `iad1` (`maxDuration = 15`) and queue drain cron pinned to `cle1` (`maxDuration = 60`, `vercel.json` schedule `"0 3 * * *"`).
- **Database**: Neon Serverless PostgreSQL (`DATABASE_URL`) via `pg.Pool` (control plane & migrations `lib/db/migrations/001`–`014`) + `@neondatabase/serverless` HTTP `neon()` (webhook hot path), with local file fallback (`data/auth_db.json`) for headless environments.
- **Security**: AES-256-GCM at-rest token encryption (`ENCRYPTION_SECRET`), salted bcrypt passwords (10 rounds), HS256 JWT access tokens (`15m`), SHA-256 single-use rotating refresh tokens (`30d`), and `crypto.timingSafeEqual` HMAC-SHA256 webhook verification (`X-Hub-Signature-256`).

---

## Non-Negotiable Engineering Guardrails

### 1. Never Break Existing Working Paths
- **Webhook Execution Lifecycle**: `POST /api/webhooks/meta` MUST continue awaiting `processIncomingComment`, which MUST await `Promise.allSettled([runPrivateDm(), runPublicReply()])` directly inside the request lifecycle (`maxDuration = 15`) and persist `automation_logs`, `automation_executions`, `comments`, and `captured_leads` before returning `200 EVENT_RECEIVED`. Never revert to fire-and-forget `after()` promises that risk Vercel dropping Private DMs or logs.
- **Plain-Text Private Reply Fallback**: Preserve standard plain-text Private Replies (`{ recipient: { comment_id: commentId }, message: { text: finalDmText } }`) and ensure that whenever `quick_replies` returns any 4xx error (e.g., `Code 100`), `sendInstagramPrivateReply` immediately catches and retries plain `{ text }`.
- **Top-Level Comment Targeting**: Preserve `parentId: value.parent_id || null` in `normalizeWebhookEvents` (`lib/meta/webhooks.js`) and `parentId || commentId` targeting in `replyToInstagramComment` (`lib/meta/client.js`) so nested Instagram replies do not fail with `Code 100 (subcode 33)`.
- **Post-Dispatch Deduplication**: Keep `isHotDedupSeen` read checks before execution and call `markHotDedup` ONLY after execution completes so transient failures never lock out future retries.
- **Flexible Facebook Matching & Endpoints**: Keep `'facebook'` and `'facebook_page'` interchangeable in automation matching, preserve `{post_id}` / `{page_id}_{post_id}` suffix matching, authenticate Facebook Page calls with decrypted `encrypted_page_token`, route Public Reply to `POST /{commentId}/comments`, and route Private DM to `POST /{pageId}/messages` with plain text (no Instagram `quick_replies`).

### 2. Strict Multi-Tenant & Auth Isolation
- **Session-Only `organization_id`**: Every customer API route MUST resolve `organizationId` exclusively from `getCurrentSession(req)`. Never trust client-supplied `organizationId`, and never fall back to `"default_org"` on authenticated routes.
- **Admin RBAC**: Every `/api/admin/*` route MUST enforce `requireSuperAdmin(req)` before executing any query or mutation.
- **Token Secrecy**: Never log decrypted OAuth/Page tokens, raw `DATABASE_URL`, or stack traces to clients or server logs. Always run tokens through `sanitizeAndValidateAccessToken` before outbound Meta Graph calls.
- **4-Account Slot Cap**: Preserve the maximum of 4 connected social accounts per customer organization workspace.

### 3. Meta Graph Client & Cache Coherency
- **Centralized Client (`lib/meta/client.js`)**: Route ALL Meta Graph API calls through `metaFetch` / `graphRequest` / exported helpers in `lib/meta/client.js`:
  - Preserve prefix host routing in `resolveGraphBaseUrl`: `IG*` -> `https://graph.instagram.com/v21.0`, `EAA*` -> `https://graph.facebook.com/v21.0`.
  - Keep `AbortSignal.timeout(4500)` default (`12000ms` for public comment replies) and `keepalive: true`.
  - Keep target-ID ordering (`["me", instagramAccountId]` for `IG*`, `[instagramAccountId, pageId, "me"]` for `EAA*`) and NEVER let `Code 100 (subcode 33)` on `/me/messages` abort the target-ID fallback loop.
- **Cache Fallback & Coherent Invalidation**:
  - On cache miss OR when a warm cache hit yields zero eligible automations / zero keyword matches, always fall back to live Neon DB (`forceRefresh: true` -> `findAccountByAnyId` + `listAutomations`).
  - Always invoke `invalidateAutomationCache(organizationId, accountId)` inside every `/api/automations/**` and `/api/accounts/**` mutation (including `accountStore.saveAccount` and `accountStore.disconnectAccount`).

### 4. Business Rules & Lead Qualification & Meta Edge-Case Invariants
- **Phone-Only Lead Qualification**: Only commenters/DMers who submit a valid normalized phone number (`validateAndNormalizePhone`) qualify as leads in `captured_leads`. Never promote unqualified commenters into `captured_leads`.
- **Lead Idempotence**: Same phone number + same `post_id` MUST never create duplicate `captured_leads` rows or duplicate Microsoft Excel exports.
- **7 Meta Graph API Comment-to-DM Edge-Case Invariants**:
  1. **Nested Sub-Comments**: Preserve `parentId: value.parent_id || null`; public replies target `POST /{parentId || commentId}/replies` (`Code 100 subcode 33` prevention), while Private DMs keep exact `recipient: { comment_id: commentId }`.
  2. **Boosted Posts & Ads (`ad_id`) Deduplication**: Extract `adId: value.ad_id || null` into `automation_logs.details.ad_id` and enforce idempotency via `UNIQUE (automation_id, comment_id)` + post-dispatch in-memory deduplication.
  3. **Live Comments (`live_comments`) Fast-Path Only**: Flag `isLiveComment: field === 'live_comments'` and NEVER enqueue `live_comments` into `webhook_queue` (Live comment replies expire immediately when the broadcast ends).
  4. **7-Day Private Reply Expiry Guard**: Expire standard queued comments older than `6 days 23 hours` (`comment_created_at < NOW() - INTERVAL '6 days 23 hours'`) before invoking Meta.
  5. **1,000-Byte UTF-8 DM Length Guard**: Always pass outbound DM text through `truncateToUtf8Bytes(text, 980)` (`Buffer.byteLength`, code-point safe) so multi-byte emojis and non-Latin text never hit Meta's 1,000-byte `Code 100` limit.
  6. **No Deprecated Messenger Tags**: Strip legacy tags (such as `HUMAN_AGENT` / `messaging_type`) from outbound Instagram `/messages` payloads via `stripDeprecatedMessageTags`.
  7. **60-Day Long-Lived Token Auto-Refresh**: Refresh tokens expiring within 10 days (or `token_expires_at IS NULL` older than 45 days) in `/api/cron/drain-queue` (`ig_refresh_token` for `IG*`, `fb_exchange_token` for `EAA*`), re-encrypt via `encryptToken`, update `token_expires_at`, and invalidate runtime cache.

### 5. Database, UI & Verification Standards
- **Additive-Only SQL Migrations**: All migrations in `lib/db/migrations/` MUST be sequential and idempotent using `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` with safe defaults. Never drop or break legacy columns; keep `safe_inbox_mode` and `anti_spam_protection` synchronized on writes.
- **Portal Modal Blocking & Mobile-First UI**: Mount overlay modals via `createPortal(..., document.body)` at `z-[100]`, apply `inert` on the underlying dashboard container while open, and lock `document.body.style.overflow = "hidden"`. Keep UI responsive down to `390px` viewports with `>= 44px` touch targets, and never import server modules into `"use client"` files.
- **No TypeScript / No Test Specs / No Unrequested Push**:
  - Do not create `.ts` or `.tsx` files.
  - Do not generate Jest/Vitest spec files (`*.test.js`, `*.spec.js`, `__tests__/`); verification scripts live under `scripts/*.mjs`.
  - Never run `git push` unless explicitly requested by the user.
- **Mandatory Pre-Commit Verification Gate**: Always run and pass with zero errors before committing:
  1. `npm run lint`
  2. `npm run build`
  3. Any relevant `node scripts/*.mjs` verification scripts (such as `node scripts/verify-comment-to-dm.mjs`).
