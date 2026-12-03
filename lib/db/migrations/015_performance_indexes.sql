-- 015_performance_indexes.sql
-- Additive composite indexes for fast multi-tenant filtering and sorting across automations, logs, executions, leads, and queue.

CREATE INDEX IF NOT EXISTS idx_automations_org_status_created
  ON automations (organization_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_automations_account_id
  ON automations (account_id);

CREATE INDEX IF NOT EXISTS idx_automation_logs_org_created
  ON automation_logs (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_automation_logs_org_platform_status
  ON automation_logs (organization_id, platform, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_executions_auto_created
  ON automation_executions (automation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_captured_leads_org_created
  ON captured_leads (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_queue_status_created
  ON webhook_queue (status, next_attempt_at, created_at ASC);
