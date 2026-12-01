-- 013_anti_spam_inbox_protection.sql
-- Adds anti_spam_protection boolean flag (default true) on automations for Quick Reply opener flow

ALTER TABLE automations ADD COLUMN IF NOT EXISTS anti_spam_protection BOOLEAN DEFAULT true NOT NULL;
