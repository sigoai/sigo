CREATE TABLE `bot_presence_snapshots` (
	`environment_id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`snapshot_seq` integer NOT NULL,
	`key_id` text,
	`ciphertext` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `bot_presence_snapshots_account_idx` ON `bot_presence_snapshots` (`account_id`);--> statement-breakpoint
CREATE TABLE `bot_read_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`environment_id` text NOT NULL,
	`account_id` text NOT NULL,
	`bot_id` text NOT NULL,
	`snapshot_seq` integer NOT NULL,
	`r2_key` text NOT NULL,
	`content_hash` text NOT NULL,
	`byte_length` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bot_read_snapshots_env_bot_idx` ON `bot_read_snapshots` (`environment_id`,`bot_id`);--> statement-breakpoint
CREATE INDEX `bot_read_snapshots_account_idx` ON `bot_read_snapshots` (`account_id`);--> statement-breakpoint
CREATE TABLE `cloud_account_plans` (
	`account_id` text PRIMARY KEY NOT NULL,
	`plan` text NOT NULL,
	`monthly_limit_seconds` integer NOT NULL,
	`trial_ends_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `cloud_environments` (
	`environment_id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`state` text NOT NULL,
	`active_backup_key` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cloud_environments_account_id_idx` ON `cloud_environments` (`account_id`);--> statement-breakpoint
CREATE TABLE `cloud_runtime_buckets` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`month` text NOT NULL,
	`plan` text NOT NULL,
	`limit_seconds` integer NOT NULL,
	`used_seconds` integer NOT NULL,
	`warning_notified_at` integer,
	`exhausted_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cloud_runtime_buckets_account_month_idx` ON `cloud_runtime_buckets` (`account_id`,`month`);--> statement-breakpoint
CREATE TABLE `cloud_runtime_ledger` (
	`settlement_id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`month` text NOT NULL,
	`seconds` integer NOT NULL,
	`recorded_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cloud_runtime_ledger_account_month_idx` ON `cloud_runtime_ledger` (`account_id`,`month`);--> statement-breakpoint
CREATE INDEX `cloud_runtime_ledger_environment_idx` ON `cloud_runtime_ledger` (`environment_id`,`recorded_at`);--> statement-breakpoint
CREATE TABLE `webhook_routes` (
	`route_id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`account_id` text NOT NULL,
	`bot_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`ingress_public_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_routes_token_hash_unique` ON `webhook_routes` (`token_hash`);--> statement-breakpoint
CREATE INDEX `webhook_routes_environment_idx` ON `webhook_routes` (`environment_id`);--> statement-breakpoint
CREATE INDEX `webhook_routes_account_idx` ON `webhook_routes` (`account_id`);