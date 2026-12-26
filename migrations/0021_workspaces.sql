-- Renames the shared container from Space to Workspace (ADR-0056): every `space*` table, column, index, and named
-- CHECK constraint is recreated under the workspace name with its rows copied, and account notification rows are
-- rewritten to the renamed kind and payload keys.
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_account_id` text NOT NULL,
	`name` text NOT NULL,
	`key` text NOT NULL,
	`color` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`members_can_invite` integer DEFAULT true NOT NULL
);--> statement-breakpoint
INSERT INTO `workspaces`("id", "owner_account_id", "name", "key", "color", "version", "created_at", "updated_at", "deleted_at", "members_can_invite") SELECT "id", "owner_account_id", "name", "key", "color", "version", "created_at", "updated_at", "deleted_at", "members_can_invite" FROM `spaces`;--> statement-breakpoint
DROP TABLE `spaces`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_owner_key_idx` ON `workspaces` (`owner_account_id`,`key`);--> statement-breakpoint
CREATE INDEX `workspaces_deleted_at_idx` ON `workspaces` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `workspace_memberships` (
	`workspace_id` text NOT NULL,
	`account_id` text NOT NULL,
	`role` text NOT NULL,
	`joined_at` integer NOT NULL,
	`invited_by` text,
	`via` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `account_id`),
	CONSTRAINT "workspace_memberships_role_check" CHECK(role in ('owner', 'member', 'guest')),
	CONSTRAINT "workspace_memberships_via_check" CHECK(via in ('created', 'invitation', 'link', 'request', 'transfer'))
);--> statement-breakpoint
INSERT INTO `workspace_memberships`("workspace_id", "account_id", "role", "joined_at", "invited_by", "via") SELECT "space_id", "account_id", "role", "joined_at", "invited_by", "via" FROM `space_memberships`;--> statement-breakpoint
DROP TABLE `space_memberships`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_memberships_owner_idx` ON `workspace_memberships` (`workspace_id`) WHERE role = 'owner';--> statement-breakpoint
CREATE INDEX `workspace_memberships_account_idx` ON `workspace_memberships` (`account_id`);--> statement-breakpoint
CREATE TABLE `workspace_member_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`actor_account_id` text,
	`subject_account_id` text,
	`subject_email` text,
	`role` text,
	`via` text,
	`created_at` integer NOT NULL
);--> statement-breakpoint
INSERT INTO `workspace_member_events`("id", "workspace_id", "kind", "actor_account_id", "subject_account_id", "subject_email", "role", "via", "created_at") SELECT "id", "space_id", "kind", "actor_account_id", "subject_account_id", "subject_email", "role", "via", "created_at" FROM `space_member_events`;--> statement-breakpoint
DROP TABLE `space_member_events`;--> statement-breakpoint
CREATE INDEX `workspace_member_events_workspace_idx` ON `workspace_member_events` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `workspace_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`invited_by` text NOT NULL,
	`token_hash` text NOT NULL,
	`status` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`responded_at` integer,
	`accepted_by` text,
	CONSTRAINT "workspace_invitations_role_check" CHECK(role in ('member', 'guest')),
	CONSTRAINT "workspace_invitations_status_check" CHECK(status in ('pending', 'accepted', 'declined', 'revoked'))
);--> statement-breakpoint
INSERT INTO `workspace_invitations`("id", "workspace_id", "email", "role", "invited_by", "token_hash", "status", "expires_at", "created_at", "responded_at", "accepted_by") SELECT "id", "space_id", "email", "role", "invited_by", "token_hash", "status", "expires_at", "created_at", "responded_at", "accepted_by" FROM `space_invitations`;--> statement-breakpoint
DROP TABLE `space_invitations`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_invitations_workspace_email_pending_idx` ON `workspace_invitations` (`workspace_id`,`email`) WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_invitations_token_hash_idx` ON `workspace_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `workspace_invitations_workspace_status_idx` ON `workspace_invitations` (`workspace_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `workspace_invitations_email_status_idx` ON `workspace_invitations` (`email`,`status`);--> statement-breakpoint
CREATE INDEX `workspace_invitations_inviter_created_idx` ON `workspace_invitations` (`invited_by`,`created_at`);--> statement-breakpoint
CREATE TABLE `workspace_invite_links` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`role` text NOT NULL,
	`expires` text NOT NULL,
	`expires_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "workspace_invite_links_role_check" CHECK(role in ('member', 'guest')),
	CONSTRAINT "workspace_invite_links_expires_check" CHECK(expires in ('never', '1d', '7d', '30d'))
);--> statement-breakpoint
INSERT INTO `workspace_invite_links`("workspace_id", "token_hash", "enabled", "role", "expires", "expires_at", "created_by", "created_at", "updated_at") SELECT "space_id", "token_hash", "enabled", "role", "expires", "expires_at", "created_by", "created_at", "updated_at" FROM `space_invite_links`;--> statement-breakpoint
DROP TABLE `space_invite_links`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_invite_links_token_hash_idx` ON `workspace_invite_links` (`token_hash`);--> statement-breakpoint
CREATE TABLE `workspace_key_aliases` (
	`workspace_id` text NOT NULL,
	`owner_account_id` text NOT NULL,
	`key` text NOT NULL,
	`retired_at` integer NOT NULL
);--> statement-breakpoint
INSERT INTO `workspace_key_aliases`("workspace_id", "owner_account_id", "key", "retired_at") SELECT "space_id", "owner_account_id", "key", "retired_at" FROM `space_key_aliases`;--> statement-breakpoint
DROP TABLE `space_key_aliases`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_key_aliases_owner_key_idx` ON `workspace_key_aliases` (`owner_account_id`,`key`);--> statement-breakpoint
CREATE INDEX `workspace_key_aliases_workspace_idx` ON `workspace_key_aliases` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `workspace_access_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`account_id` text NOT NULL,
	`message` text,
	`status` text NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`created_at` integer NOT NULL,
	CONSTRAINT "workspace_access_requests_status_check" CHECK(status in ('pending', 'approved', 'declined', 'withdrawn'))
);--> statement-breakpoint
INSERT INTO `workspace_access_requests`("id", "workspace_id", "account_id", "message", "status", "decided_by", "decided_at", "created_at") SELECT "id", "space_id", "account_id", "message", "status", "decided_by", "decided_at", "created_at" FROM `space_access_requests`;--> statement-breakpoint
DROP TABLE `space_access_requests`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_access_requests_workspace_account_pending_idx` ON `workspace_access_requests` (`workspace_id`,`account_id`) WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX `workspace_access_requests_workspace_status_idx` ON `workspace_access_requests` (`workspace_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `workspace_access_requests_account_workspace_created_idx` ON `workspace_access_requests` (`account_id`,`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `workspace_ownership_transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`from_account_id` text NOT NULL,
	`to_account_id` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`responded_at` integer,
	CONSTRAINT "workspace_ownership_transfers_status_check" CHECK(status in ('pending', 'accepted', 'declined', 'canceled'))
);--> statement-breakpoint
INSERT INTO `workspace_ownership_transfers`("id", "workspace_id", "from_account_id", "to_account_id", "status", "created_at", "responded_at") SELECT "id", "space_id", "from_account_id", "to_account_id", "status", "created_at", "responded_at" FROM `space_ownership_transfers`;--> statement-breakpoint
DROP TABLE `space_ownership_transfers`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_ownership_transfers_workspace_pending_idx` ON `workspace_ownership_transfers` (`workspace_id`) WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX `workspace_ownership_transfers_to_status_idx` ON `workspace_ownership_transfers` (`to_account_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `workspace_ownership_transfers_workspace_status_idx` ON `workspace_ownership_transfers` (`workspace_id`,`status`,`created_at`);--> statement-breakpoint
UPDATE `account_notifications` SET `kind` = 'removed_from_workspace' WHERE `kind` = 'removed_from_space';--> statement-breakpoint
UPDATE `account_notifications` SET `payload` = json_set(json_remove(`payload`, '$.spaceId', '$.spaceName', '$.spaceColor'), '$.workspaceId', json_extract(`payload`, '$.spaceId'), '$.workspaceName', json_extract(`payload`, '$.spaceName'), '$.workspaceColor', json_extract(`payload`, '$.spaceColor')) WHERE json_valid(`payload`) AND json_type(`payload`, '$.spaceId') IS NOT NULL;
