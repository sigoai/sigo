CREATE TABLE `workspace_routes` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`binding_id` text NOT NULL,
	`recovery_generation` integer NOT NULL,
	`phase` text NOT NULL,
	`operation_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_routes_binding_id_unique` ON `workspace_routes` (`binding_id`);
--> statement-breakpoint
INSERT INTO workspace_routes SELECT id, id, 1, 'open', NULL FROM workspaces;
--> statement-breakpoint
CREATE TRIGGER workspace_initial_route AFTER INSERT ON workspaces
BEGIN
  INSERT INTO workspace_routes VALUES (NEW.id, NEW.id, 1, 'open', NULL);
END;
