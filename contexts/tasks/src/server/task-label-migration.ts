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

export const taskLabelUndoSql: string = `
  CREATE TABLE task_label_assignment_writes (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES task_labels(id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK (scope IN ('raw', 'canonical')),
    version INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    actor_name TEXT,
    PRIMARY KEY (task_id, label_id, scope)
  ) WITHOUT ROWID;

  CREATE TABLE task_label_undo_operations (
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
    PRIMARY KEY (actor_id, operation_id)
  ) WITHOUT ROWID;

  CREATE TABLE task_label_undo_targets (
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    scopes_json TEXT NOT NULL,
    PRIMARY KEY (actor_id, operation_id, task_id),
    FOREIGN KEY (actor_id, operation_id)
      REFERENCES task_label_undo_operations (actor_id, operation_id) ON DELETE CASCADE
  ) WITHOUT ROWID;
`;

export const taskLabelGroupsSql: string = `
  CREATE TABLE task_label_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    selection TEXT NOT NULL CHECK (selection IN ('one', 'many'))
  );
  CREATE INDEX task_labels_group_idx ON task_labels (group_id) WHERE group_id IS NOT NULL;
  CREATE TABLE task_label_group_writes (
    scope TEXT NOT NULL CHECK (scope IN ('group', 'membership')),
    id TEXT NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY (scope, id)
  ) WITHOUT ROWID;
  CREATE TABLE task_label_group_undo (
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    receipt_json TEXT NOT NULL,
    PRIMARY KEY (actor_id, operation_id)
  ) WITHOUT ROWID;
`;

export const taskLabelRestoreUndoSql: string = `
  ALTER TABLE task_labels ADD COLUMN catalog_version INTEGER NOT NULL DEFAULT 0;

  CREATE TRIGGER task_label_catalog_version AFTER UPDATE OF updated_at ON task_labels
  BEGIN
    UPDATE task_labels SET catalog_version = OLD.catalog_version + 1 WHERE id = NEW.id;
  END;

  CREATE TABLE task_label_undo_restores (
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    label_id TEXT NOT NULL,
    archived_at INTEGER NOT NULL,
    catalog_version INTEGER NOT NULL,
    PRIMARY KEY (actor_id, operation_id, label_id),
    FOREIGN KEY (actor_id, operation_id)
      REFERENCES task_label_undo_operations (actor_id, operation_id) ON DELETE CASCADE
  ) WITHOUT ROWID;
`;
