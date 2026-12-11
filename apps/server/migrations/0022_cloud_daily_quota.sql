ALTER TABLE `cloud_account_plans` RENAME COLUMN "monthly_limit_seconds" TO "daily_limit_seconds";--> statement-breakpoint
ALTER TABLE `cloud_account_plans` DROP COLUMN `trial_ends_at`;--> statement-breakpoint
DROP INDEX `cloud_runtime_buckets_account_month_idx`;--> statement-breakpoint
ALTER TABLE `cloud_runtime_buckets` RENAME COLUMN "month" TO "day";--> statement-breakpoint
CREATE UNIQUE INDEX `cloud_runtime_buckets_account_day_idx` ON `cloud_runtime_buckets` (`account_id`,`day`);--> statement-breakpoint
DROP INDEX `cloud_runtime_ledger_account_month_idx`;--> statement-breakpoint
ALTER TABLE `cloud_runtime_ledger` RENAME COLUMN "month" TO "day";--> statement-breakpoint
CREATE INDEX `cloud_runtime_ledger_account_day_idx` ON `cloud_runtime_ledger` (`account_id`,`day`);