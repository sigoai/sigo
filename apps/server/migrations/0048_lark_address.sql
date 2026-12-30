CREATE TABLE `workspace_addresses` (
	`address` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `workspaces` ADD `address` text;