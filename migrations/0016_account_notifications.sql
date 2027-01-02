CREATE TABLE `account_notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`read_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `account_notifications_account_unread_idx` ON `account_notifications` (`account_id`,`read_at`,`created_at`);