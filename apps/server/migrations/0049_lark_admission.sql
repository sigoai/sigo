DROP TRIGGER workspace_explainer_record_departure;--> statement-breakpoint
CREATE TABLE `__new_workspace_memberships` (
	`workspace_id` text NOT NULL,
	`account_id` text NOT NULL,
	`role` text NOT NULL,
	`verified_at` integer,
	`verification_deadline` integer,
	`paused` integer DEFAULT 0 NOT NULL CHECK (paused = 0 OR (paused = 1 AND role = 'member')),
	`joined_at` integer NOT NULL,
	`invited_by` text,
	`via` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `account_id`),
	CONSTRAINT "workspace_memberships_role_check" CHECK(role in ('owner', 'member', 'guest')),
	CONSTRAINT "workspace_memberships_via_check" CHECK(via in ('created', 'invitation', 'link', 'request', 'transfer', 'lark'))
);
--> statement-breakpoint
INSERT INTO `__new_workspace_memberships`("workspace_id", "account_id", "role", "verified_at", "verification_deadline", "paused", "joined_at", "invited_by", "via") SELECT "workspace_id", "account_id", "role", "verified_at", NULL, "paused", "joined_at", "invited_by", "via" FROM `workspace_memberships`;--> statement-breakpoint
DROP TABLE `workspace_memberships`;--> statement-breakpoint
ALTER TABLE `__new_workspace_memberships` RENAME TO `workspace_memberships`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_memberships_owner_idx` ON `workspace_memberships` (`workspace_id`) WHERE role = 'owner';--> statement-breakpoint
CREATE INDEX `workspace_memberships_account_idx` ON `workspace_memberships` (`account_id`);--> statement-breakpoint
ALTER TABLE `workspace_lark_apps` ADD `auto_join` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TRIGGER workspace_explainer_record_departure
AFTER DELETE ON workspace_memberships
WHEN OLD.role <> 'owner' AND EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id)
BEGIN
  INSERT INTO workspace_explainer_departures (workspace_id, account_id, author_name, due_at)
  VALUES (OLD.workspace_id, OLD.account_id, (SELECT name FROM accounts WHERE id = OLD.account_id), 0);
END;
