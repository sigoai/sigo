-- Match each unnamed Workspace to the next free spelling of its key.
-- The number of candidates per key need only cover current claims plus new rows.
INSERT INTO workspace_addresses (address, workspace_id)
SELECT address, id FROM workspaces WHERE address IS NOT NULL
ON CONFLICT(address) DO NOTHING;
--> statement-breakpoint
WITH RECURSIVE
  pending AS (
    SELECT id, lower(key) AS base,
      row_number() OVER (PARTITION BY lower(key) ORDER BY created_at, id) AS position
    FROM workspaces WHERE address IS NULL
  ),
  limits AS (
    SELECT base, count(*) + 1 + (
      SELECT count(*) FROM workspace_addresses
      WHERE address = base OR address GLOB base || '-[0-9]*'
    ) AS last FROM pending GROUP BY base
  ),
  candidates(base, n, last, address) AS (
    SELECT base, 1, last, base FROM limits
    UNION ALL
    SELECT base, n + 1, last, base || '-' || (n + 1) FROM candidates WHERE n < last
  ),
  available AS (
    SELECT base, address, row_number() OVER (PARTITION BY base ORDER BY n) AS position
    FROM candidates
    WHERE address NOT IN (SELECT address FROM workspace_addresses)
      AND address NOT IN ('admin','api','app','auth','blog','cli','docs','home','join','lark','login',
        'new','oauth','relay','root','sigo','v1','web','www','about','help','legal','terms','news','status')
  )
UPDATE workspaces SET address = (
  SELECT available.address FROM pending JOIN available USING (base, position)
  WHERE pending.id = workspaces.id
) WHERE address IS NULL;
--> statement-breakpoint
INSERT INTO workspace_addresses (address, workspace_id)
SELECT address, id FROM workspaces WHERE true
ON CONFLICT(address) DO NOTHING;
--> statement-breakpoint
-- Dropping the parent would cascade into its Lark apps even with deferred foreign keys.
CREATE TABLE saved_workspace_lark_apps AS SELECT * FROM workspace_lark_apps;
--> statement-breakpoint
DROP TRIGGER workspace_explainer_record_departure;
--> statement-breakpoint
CREATE TABLE `__new_workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_account_id` text NOT NULL,
	`address` text NOT NULL,
	`name` text NOT NULL,
	`key` text NOT NULL,
	`color` text NOT NULL,
	`version` integer NOT NULL,
	`roster_version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`members_can_invite` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_workspaces`("id", "owner_account_id", "address", "name", "key", "color", "version", "roster_version", "created_at", "updated_at", "deleted_at", "members_can_invite") SELECT "id", "owner_account_id", "address", "name", "key", "color", "version", "roster_version", "created_at", "updated_at", "deleted_at", "members_can_invite" FROM `workspaces`;--> statement-breakpoint
DROP TABLE `workspaces`;--> statement-breakpoint
ALTER TABLE `__new_workspaces` RENAME TO `workspaces`;--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_address_idx` ON `workspaces` (`address`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_owner_key_idx` ON `workspaces` (`owner_account_id`,`key`);--> statement-breakpoint
CREATE INDEX `workspaces_deleted_at_idx` ON `workspaces` (`deleted_at`);
--> statement-breakpoint
CREATE INDEX workspace_addresses_workspace_idx ON workspace_addresses(workspace_id);
--> statement-breakpoint
INSERT INTO workspace_lark_apps SELECT * FROM saved_workspace_lark_apps;
--> statement-breakpoint
DROP TABLE saved_workspace_lark_apps;
--> statement-breakpoint
CREATE TRIGGER workspace_initial_route AFTER INSERT ON workspaces
BEGIN
  INSERT INTO workspace_routes VALUES (NEW.id, NEW.id, 1, 'open', NULL);
END;
--> statement-breakpoint
CREATE TRIGGER workspace_remove_recovery_notices AFTER DELETE ON workspaces
BEGIN
  DELETE FROM workspace_recovery_notices WHERE workspace_id=OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER workspace_explainer_clear_departures
AFTER DELETE ON workspaces
BEGIN
  DELETE FROM workspace_explainer_departures WHERE workspace_id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER workspace_explainer_record_departure
AFTER DELETE ON workspace_memberships
WHEN OLD.role <> 'owner' AND EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id)
BEGIN
  INSERT INTO workspace_explainer_departures (workspace_id, account_id, author_name, due_at)
  VALUES (OLD.workspace_id, OLD.account_id, (SELECT name FROM accounts WHERE id = OLD.account_id), 0);
END;
--> statement-breakpoint
CREATE TRIGGER workspace_address_insert AFTER INSERT ON workspaces
BEGIN
  INSERT INTO workspace_addresses (address, workspace_id) VALUES (NEW.address, NEW.id)
  ON CONFLICT(address) DO UPDATE SET workspace_id = CASE
    WHEN workspace_id = NEW.id THEN NEW.id ELSE RAISE(ABORT, 'Workspace address taken') END;
END;
--> statement-breakpoint
CREATE TRIGGER workspace_address_change AFTER UPDATE OF address ON workspaces
BEGIN
  INSERT INTO workspace_addresses (address, workspace_id) VALUES (NEW.address, NEW.id)
  ON CONFLICT(address) DO UPDATE SET workspace_id = CASE
    WHEN workspace_id = NEW.id THEN NEW.id ELSE RAISE(ABORT, 'Workspace address taken') END;
END;
