CREATE TABLE `account_push_deliveries` (
	`account_id` text NOT NULL,
	`device` text NOT NULL,
	`alert_id` text NOT NULL,
	`collapse_id` text NOT NULL,
	`token` text NOT NULL,
	`accepted_at` integer NOT NULL,
	`ticket` text,
	PRIMARY KEY(`account_id`, `alert_id`, `device`)
);
--> statement-breakpoint
CREATE INDEX `account_push_deliveries_subject_idx` ON `account_push_deliveries` (`account_id`,`collapse_id`);--> statement-breakpoint
CREATE INDEX `account_push_deliveries_due_idx` ON `account_push_deliveries` (`accepted_at`);