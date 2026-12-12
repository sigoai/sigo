CREATE TABLE `space_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`invited_by` text NOT NULL,
	`token_hash` text NOT NULL,
	`status` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`responded_at` integer,
	`accepted_by` text,
	CONSTRAINT "space_invitations_role_check" CHECK(role in ('member', 'guest')),
	CONSTRAINT "space_invitations_status_check" CHECK(status in ('pending', 'accepted', 'declined', 'revoked'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `space_invitations_space_email_pending_idx` ON `space_invitations` (`space_id`,`email`) WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX `space_invitations_token_hash_idx` ON `space_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `space_invitations_space_status_idx` ON `space_invitations` (`space_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `space_invitations_email_status_idx` ON `space_invitations` (`email`,`status`);--> statement-breakpoint
CREATE INDEX `space_invitations_inviter_created_idx` ON `space_invitations` (`invited_by`,`created_at`);