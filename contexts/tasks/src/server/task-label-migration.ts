export const taskLabelsSql: string = `
  CREATE TABLE task_labels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL,
    group_id TEXT,
    merged_into_id TEXT REFERENCES task_labels(id) ON DELETE CASCADE,
    archived_at INTEGER,
    deleted_at INTEGER,
    created_by TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (merged_into_id IS NULL OR merged_into_id <> id)
  );

  CREATE UNIQUE INDEX task_labels_live_name_idx ON task_labels (name_key)
    WHERE merged_into_id IS NULL AND deleted_at IS NULL;
  CREATE INDEX task_labels_merge_target_idx ON task_labels (merged_into_id)
    WHERE merged_into_id IS NOT NULL;

  CREATE TABLE task_label_assignments (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES task_labels(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, label_id)
  ) WITHOUT ROWID;

  CREATE INDEX task_label_assignments_by_label_idx ON task_label_assignments (label_id, task_id);
`;
