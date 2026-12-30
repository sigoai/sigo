CREATE TABLE `workspace_membership_alerts` (
	`id` text NOT NULL,
	`account_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`revision` text NOT NULL,
	`created_at` integer NOT NULL,
	`due` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`id`, `account_id`)
);
--> statement-breakpoint
CREATE INDEX `workspace_membership_alerts_workspace_idx` ON `workspace_membership_alerts` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `workspace_membership_alerts_due_idx` ON `workspace_membership_alerts` (`due`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_account_push_tokens` (
	`account_id` text NOT NULL,
	`device` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`registered_at` integer NOT NULL,
	`development` integer DEFAULT false NOT NULL,
	`encryption_key` text NOT NULL,
	`gateway_credential` text,
	PRIMARY KEY(`account_id`, `device`)
);
--> statement-breakpoint
INSERT INTO `__new_account_push_tokens`("account_id", "device", "token", "platform", "registered_at", "development", "encryption_key", "gateway_credential") SELECT "account_id", "device", "token", "platform", "registered_at", "development", "encryption_key", "gateway_credential" FROM `account_push_tokens` WHERE encryption_key IS NOT NULL;--> statement-breakpoint
DROP TABLE `account_push_tokens`;--> statement-breakpoint
ALTER TABLE `__new_account_push_tokens` RENAME TO `account_push_tokens`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `account_push_tokens_token_idx` ON `account_push_tokens` (`token`);