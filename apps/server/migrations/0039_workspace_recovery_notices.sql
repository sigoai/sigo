CREATE TABLE `workspace_recovery_notices` (
	`workspace_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`recovery_generation` integer NOT NULL,
	`point_at` integer NOT NULL,
	`frozen_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `recovery_generation`)
);
--> statement-breakpoint
CREATE TRIGGER workspace_remove_recovery_notices AFTER DELETE ON workspaces
BEGIN
  DELETE FROM workspace_recovery_notices WHERE workspace_id=OLD.id;
END;
