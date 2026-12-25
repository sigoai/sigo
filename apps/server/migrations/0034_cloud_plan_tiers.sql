PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_cloud_account_plans` (
	`account_id` text PRIMARY KEY NOT NULL,
	`plan` text NOT NULL,
	`daily_limit_seconds` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "cloud_account_plans_plan_check" CHECK(plan in ('free', 'pro', 'max'))
);
--> statement-breakpoint
INSERT INTO `__new_cloud_account_plans`("account_id", "plan", "daily_limit_seconds", "updated_at") SELECT "account_id", "plan", "daily_limit_seconds", "updated_at" FROM `cloud_account_plans` WHERE "plan" <> 'trial';--> statement-breakpoint
DROP TABLE `cloud_account_plans`;--> statement-breakpoint
ALTER TABLE `__new_cloud_account_plans` RENAME TO `cloud_account_plans`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_cloud_runtime_buckets` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`day` text NOT NULL,
	`plan` text NOT NULL,
	`limit_seconds` integer NOT NULL,
	`used_seconds` integer NOT NULL,
	`warning_notified_at` integer,
	`exhausted_at` integer,
	`updated_at` integer NOT NULL,
	CONSTRAINT "cloud_runtime_buckets_plan_check" CHECK(plan in ('free', 'pro', 'max'))
);
--> statement-breakpoint
INSERT INTO `__new_cloud_runtime_buckets`("id", "account_id", "day", "plan", "limit_seconds", "used_seconds", "warning_notified_at", "exhausted_at", "updated_at") SELECT "id", "account_id", "day", "plan", "limit_seconds", "used_seconds", "warning_notified_at", "exhausted_at", "updated_at" FROM `cloud_runtime_buckets` WHERE "plan" <> 'trial';--> statement-breakpoint
DROP TABLE `cloud_runtime_buckets`;--> statement-breakpoint
ALTER TABLE `__new_cloud_runtime_buckets` RENAME TO `cloud_runtime_buckets`;--> statement-breakpoint
CREATE UNIQUE INDEX `cloud_runtime_buckets_account_day_idx` ON `cloud_runtime_buckets` (`account_id`,`day`);