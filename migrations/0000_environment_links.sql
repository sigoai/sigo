CREATE TABLE `environment_links` (
	`environment_id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`public_key` text NOT NULL,
	`linked_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `environment_links_account_id_idx` ON `environment_links` (`account_id`);