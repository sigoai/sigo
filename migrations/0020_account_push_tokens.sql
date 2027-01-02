CREATE TABLE `account_push_tokens` (
	`account_id` text NOT NULL,
	`device` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`registered_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `device`)
);
--> statement-breakpoint
CREATE INDEX `account_push_tokens_token_idx` ON `account_push_tokens` (`token`);