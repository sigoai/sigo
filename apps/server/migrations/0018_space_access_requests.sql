CREATE TABLE `space_access_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`account_id` text NOT NULL,
	`message` text,
	`status` text NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`created_at` integer NOT NULL,
	CONSTRAINT "space_access_requests_status_check" CHECK(status in ('pending', 'approved', 'declined', 'withdrawn'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_access_requests_space_account_pending_idx` ON `space_access_requests` (`space_id`,`account_id`) WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX `space_access_requests_space_status_idx` ON `space_access_requests` (`space_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `space_access_requests_account_space_created_idx` ON `space_access_requests` (`account_id`,`space_id`,`created_at`);