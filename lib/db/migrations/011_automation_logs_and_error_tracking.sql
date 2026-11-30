-- 011_automation_logs_and_error_tracking.sql
-- Enriches automation_executions and creates automation_logs table for multi-account Instagram and Facebook tracking

ALTER TABLE automation_executions ADD COLUMN IF NOT EXISTS account_username VARCHAR(255);
ALTER TABLE automation_executions ADD COLUMN IF NOT EXISTS automation_name VARCHAR(255);
ALTER TABLE automation_executions ADD COLUMN IF NOT EXISTS trigger_type VARCHAR(64) DEFAULT 'comment';
ALTER TABLE automation_executions ADD COLUMN IF NOT EXISTS step_failed VARCHAR(64);
ALTER TABLE automation_executions ADD COLUMN IF NOT EXISTS error_code VARCHAR(64);

CREATE TABLE IF NOT EXISTS automation_logs (
    id VARCHAR(64) PRIMARY KEY,
    organization_id VARCHAR(64) NOT NULL,
    automation_id VARCHAR(64) NULL,
    automation_name VARCHAR(255) NULL,
    account_id VARCHAR(64) NULL,
    account_username VARCHAR(255) NULL,
    platform VARCHAR(64) DEFAULT 'instagram' NOT NULL,
    trigger_type VARCHAR(64) DEFAULT 'comment' NOT NULL, -- 'comment' | 'dm'
    status VARCHAR(32) NOT NULL, -- 'success' | 'partial_error' | 'failed'
    step_failed VARCHAR(64) NULL, -- 'webhook_lookup' | 'comment_reply' | 'private_dm' | 'token_expired'
    error_code VARCHAR(64) NULL,
    error_message TEXT NULL,
    details JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_automation_logs_org ON automation_logs(organization_id);
CREATE INDEX IF NOT EXISTS idx_automation_logs_platform ON automation_logs(platform);
CREATE INDEX IF NOT EXISTS idx_automation_logs_status ON automation_logs(status);
CREATE INDEX IF NOT EXISTS idx_automation_logs_created ON automation_logs(created_at DESC);
