export const taskWorkSql = `
  ALTER TABLE tasks ADD COLUMN work_json TEXT;
  CREATE UNIQUE INDEX task_work_start_idx ON task_events (to_value)
    WHERE kind = 'work_started';
`;

export const taskBatchWorkGuardSql = `
  UPDATE task_create_batch_items SET conflict = 'edited'
  WHERE conflict IS NULL AND task_id IN (
    SELECT task_id FROM task_events WHERE kind = 'work_started'
  );

  CREATE TRIGGER task_batch_item_work_changed AFTER UPDATE OF work_json ON tasks
  WHEN NEW.work_json IS NOT OLD.work_json
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'edited'
    WHERE task_id = NEW.id AND conflict IS NULL;
  END;
`;
