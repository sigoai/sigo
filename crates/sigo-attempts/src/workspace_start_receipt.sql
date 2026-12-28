ALTER TABLE attempt_workspace_requirements ADD COLUMN start_settled INTEGER NOT NULL DEFAULT 0
    CHECK (start_settled IN (0, 1));

-- Only outstanding starts and recent reports can still have a receipt in the replica.
UPDATE attempt_workspace_requirements AS r SET start_settled = 1
WHERE cancellation_reason IS NOT NULL OR EXISTS (
    SELECT 1 FROM attempt_history a
    WHERE a.task_id = r.task_id AND a.requirements_version = r.version
      AND a.ended_at < unixepoch() * 1000 - 86400000
      AND NOT EXISTS (SELECT 1 FROM attempt_workspace_writes WHERE task_id = a.task_id)
);
