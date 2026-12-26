CREATE TABLE `space_invite_links` (
	`space_id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`role` text NOT NULL,
	`expires` text NOT NULL,
	`expires_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "space_invite_links_role_check" CHECK(role in ('member', 'guest')),
	CONSTRAINT "space_invite_links_expires_check" CHECK(expires in ('never', '1d', '7d', '30d'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_invite_links_token_hash_idx` ON `space_invite_links` (`token_hash`);