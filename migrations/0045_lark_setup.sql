CREATE TABLE `lark_apps` (
	`id` text PRIMARY KEY NOT NULL,
	`region` text NOT NULL,
	`app_id` text NOT NULL,
	`encrypted_secret` text NOT NULL,
	`tenant_key` text NOT NULL,
	`company` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `lark_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`target` text NOT NULL,
	`client` text NOT NULL,
	`intent` text NOT NULL,
	`region` text NOT NULL,
	`app_id` text NOT NULL,
	`encrypted_secret` text NOT NULL,
	`expires_at` integer NOT NULL,
	`launch_hash` text,
	`state_hash` text,
	`browser_hash` text,
	`encrypted_verifier` text,
	`failure` text,
	`tenant_key` text,
	`open_id` text,
	`company` text,
	FOREIGN KEY (`owner`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lark_attempts_launch_hash_unique` ON `lark_attempts` (`launch_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `lark_attempts_state_hash_unique` ON `lark_attempts` (`state_hash`);--> statement-breakpoint
CREATE INDEX `lark_attempt_expiry_idx` ON `lark_attempts` (`expires_at`);--> statement-breakpoint
CREATE TABLE `lark_identities` (
	`region` text NOT NULL,
	`app_id` text NOT NULL,
	`open_id` text NOT NULL,
	`account_id` text NOT NULL,
	PRIMARY KEY(`region`, `app_id`, `open_id`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lark_identity_account_idx` ON `lark_identities` (`account_id`);--> statement-breakpoint
CREATE TABLE `workspace_lark_apps` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_lark_apps_connection_id_unique` ON `workspace_lark_apps` (`connection_id`);