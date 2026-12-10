CREATE TABLE `space_member_events` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`kind` text NOT NULL,
	`actor_account_id` text,
	`subject_account_id` text,
	`subject_email` text,
	`role` text,
	`via` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `space_member_events_space_idx` ON `space_member_events` (`space_id`,`created_at`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_space_memberships` (
	`space_id` text NOT NULL,
	`account_id` text NOT NULL,
	`role` text NOT NULL,
	`joined_at` integer NOT NULL,
	`invited_by` text,
	`via` text NOT NULL,
	PRIMARY KEY(`space_id`, `account_id`),
	CONSTRAINT "space_memberships_role_check" CHECK(role in ('owner', 'member', 'guest')),
	CONSTRAINT "space_memberships_via_check" CHECK(via in ('created', 'invitation', 'link', 'request', 'transfer'))
);
--> statement-breakpoint
INSERT INTO `__new_space_memberships`("space_id", "account_id", "role", "joined_at", "invited_by", "via") SELECT "space_id", "account_id", CASE WHEN "role" = 'owner' THEN 'owner' ELSE 'member' END, "joined_at", NULL, CASE WHEN "role" = 'owner' THEN 'created' ELSE 'invitation' END FROM `space_memberships`;--> statement-breakpoint
DROP TABLE `space_memberships`;--> statement-breakpoint
ALTER TABLE `__new_space_memberships` RENAME TO `space_memberships`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `space_memberships_owner_idx` ON `space_memberships` (`space_id`) WHERE role = 'owner';--> statement-breakpoint
CREATE INDEX `space_memberships_account_idx` ON `space_memberships` (`account_id`);--> statement-breakpoint
ALTER TABLE `spaces` ADD `members_can_invite` integer DEFAULT true NOT NULL;--> statement-breakpoint
INSERT INTO `space_member_events` ("id", "space_id", "kind", "actor_account_id", "subject_account_id", "subject_email", "role", "via", "created_at") SELECT lower(hex(randomblob(16))), "space_id", 'joined', "account_id", "account_id", NULL, "role", "via", "joined_at" FROM `space_memberships` WHERE "role" = 'owner';
