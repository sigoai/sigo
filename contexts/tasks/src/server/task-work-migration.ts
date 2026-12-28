export const taskWorkSql = `
  ALTER TABLE tasks ADD COLUMN work_json TEXT;
  CREATE UNIQUE INDEX task_work_start_idx ON task_events (to_value)
    WHERE kind = 'work_started';
`;
