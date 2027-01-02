CREATE TABLE `workspace_explainer_departures` (
	`generation` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`workspace_id` text NOT NULL,
	`account_id` text NOT NULL,
	`author_name` text,
	`due_at` integer
);
--> statement-breakpoint
CREATE INDEX `workspace_explainer_departures_subject_idx` ON `workspace_explainer_departures` (`workspace_id`,`account_id`,`generation`);--> statement-breakpoint
CREATE INDEX `workspace_explainer_departures_due_idx` ON `workspace_explainer_departures` (`due_at`);
--> statement-breakpoint
CREATE TRIGGER workspace_explainer_record_departure
AFTER DELETE ON workspace_memberships
WHEN OLD.role <> 'owner' AND EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id)
BEGIN
  INSERT INTO workspace_explainer_departures (workspace_id, account_id, author_name, due_at)
  VALUES (OLD.workspace_id, OLD.account_id, (SELECT name FROM accounts WHERE id = OLD.account_id), 0);
END;
--> statement-breakpoint
CREATE TRIGGER workspace_explainer_clear_departures
AFTER DELETE ON workspaces
BEGIN
  DELETE FROM workspace_explainer_departures WHERE workspace_id = OLD.id;
END;
