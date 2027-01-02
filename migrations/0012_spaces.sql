CREATE TABLE `space_key_aliases` (
	`space_id` text NOT NULL,
	`owner_account_id` text NOT NULL,
	`key` text NOT NULL,
	`retired_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_key_aliases_owner_key_idx` ON `space_key_aliases` (`owner_account_id`,`key`);--> statement-breakpoint
CREATE INDEX `space_key_aliases_space_idx` ON `space_key_aliases` (`space_id`);--> statement-breakpoint
CREATE TABLE `space_memberships` (
	`space_id` text NOT NULL,
	`account_id` text NOT NULL,
	`role` text NOT NULL,
	`joined_at` integer NOT NULL,
	PRIMARY KEY(`space_id`, `account_id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_memberships_owner_idx` ON `space_memberships` (`space_id`) WHERE role = 'owner';--> statement-breakpoint
CREATE INDEX `space_memberships_account_idx` ON `space_memberships` (`account_id`);--> statement-breakpoint
CREATE TABLE `spaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_account_id` text NOT NULL,
	`name` text NOT NULL,
	`key` text NOT NULL,
	`color` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `spaces_owner_key_idx` ON `spaces` (`owner_account_id`,`key`);--> statement-breakpoint
CREATE INDEX `spaces_deleted_at_idx` ON `spaces` (`deleted_at`);