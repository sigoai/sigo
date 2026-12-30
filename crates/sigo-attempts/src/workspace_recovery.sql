-- Generation zero marks a legacy handoff with no proof of its origin.
ALTER TABLE attempt_workspace_tasks ADD COLUMN recovery_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE attempt_workspace_writes ADD COLUMN recovery_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE attempt_workspace_writes ADD COLUMN first_attempt_at INTEGER;
UPDATE attempt_workspace_writes SET first_attempt_at = 0;
