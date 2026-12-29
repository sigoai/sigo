-- A call predating signature provenance cannot be upgraded by editing the Routine.
ALTER TABLE routine_hits ADD COLUMN webhook_verified INTEGER NOT NULL DEFAULT 0 CHECK(webhook_verified IN (0,1));
ALTER TABLE routine_hits ADD COLUMN entity_key TEXT;
ALTER TABLE routine_inbound_deliveries ADD COLUMN webhook_verified INTEGER NOT NULL DEFAULT 0 CHECK(webhook_verified IN (0,1));
UPDATE routine_hits SET tainted = 1, trigger_summary = 'Called without a signature' WHERE trigger_kind = 'webhook';
