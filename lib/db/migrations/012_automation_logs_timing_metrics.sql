-- 012_automation_logs_timing_metrics.sql
-- Adds duration_ms column to automation_logs and automation_executions for latency diagnostics

ALTER TABLE automation_logs ADD COLUMN IF NOT EXISTS duration_ms INTEGER NULL;
ALTER TABLE automation_executions ADD COLUMN IF NOT EXISTS duration_ms INTEGER NULL;
