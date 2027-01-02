ALTER TABLE `workspace_memberships` ADD `paused` integer DEFAULT 0 NOT NULL CHECK (paused = 0 OR (paused = 1 AND role = 'member'));
