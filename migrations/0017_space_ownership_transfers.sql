CREATE TABLE `space_ownership_transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`from_account_id` text NOT NULL,
	`to_account_id` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`responded_at` integer,
	CONSTRAINT "space_ownership_transfers_status_check" CHECK(status in ('pending', 'accepted', 'declined', 'canceled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_ownership_transfers_space_pending_idx` ON `space_ownership_transfers` (`space_id`) WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX `space_ownership_transfers_to_status_idx` ON `space_ownership_transfers` (`to_account_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `space_ownership_transfers_space_status_idx` ON `space_ownership_transfers` (`space_id`,`status`,`created_at`);