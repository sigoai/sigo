CREATE TABLE `workspace_cleanup_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`token` text,
	`intent` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_cleanup_pending_idx` ON `workspace_cleanup_deliveries` (`workspace_id`) WHERE "workspace_cleanup_deliveries"."intent" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `workspace_purges` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`roster_version` integer NOT NULL,
	`deleted_at` integer,
	`decided_at` integer NOT NULL,
	`reason` text NOT NULL,
	CONSTRAINT "workspace_purges_reason" CHECK("workspace_purges"."reason" in ('expiry', 'account'))
);
