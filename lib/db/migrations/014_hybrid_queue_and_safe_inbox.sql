-- 014_hybrid_queue_and_safe_inbox.sql
-- Backward-compatible additive migration for:
-- 1. automations.safe_inbox_mode (synced with anti_spam_protection)
-- 2. automation_logs granular latency and error columns
-- 3. webhook_queue persistent viral-spike spillover table

-- 1. Safe Inbox Mode on automations
ALTER TABLE automations ADD COLUMN IF NOT EXISTS safe_inbox_mode BOOLEAN DEFAULT true NOT NULL;

UPDATE automations
SET safe_inbox_mode = COALESCE(anti_spam_protection, true)
WHERE safe_inbox_mode IS DISTINCT FROM COALESCE(anti_spam_protection, true);

-- 2. Granular status, error, and latency telemetry on automation_logs
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS status VARCHAR(32) DEFAULT 'success' NOT NULL;
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS step_failed VARCHAR(64) NULL;
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS error_code VARCHAR(64) NULL;
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS meta_delivery_lag_ms INTEGER NULL;
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS db_lookup_ms INTEGER NULL;
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS public_reply_ms INTEGER NULL;
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS private_dm_ms INTEGER NULL;
ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS total_processing_ms INTEGER NULL;

-- 3. Viral-Spike Spillover Queue (fair per-account bulkhead draining)
CREATE TABLE IF NOT EXISTS webhook_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id VARCHAR(64) NOT NULL,
  instagram_account_id TEXT NOT NULL,
  comment_id TEXT UNIQUE NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  comment_created_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_queue_pending
  ON webhook_queue (status, next_attempt_at, instagram_account_id);
