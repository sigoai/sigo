// Rebuild under a new name so the Task comment foreign key stays valid throughout the copy.
export const rebuildOrderedTasksSql: string = `
  ALTER TABLE tasks RENAME TO task_legacy;
  ALTER TABLE task_comments RENAME TO task_comments_legacy;

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    title TEXT NOT NULL,
    status_id TEXT NOT NULL DEFAULT 'status_planned',
    priority TEXT NOT NULL DEFAULT 'none',
    owner_id TEXT,
    due_date TEXT,
    description_markdown TEXT NOT NULL DEFAULT '',
    description_source TEXT NOT NULL DEFAULT 'client',
    project_id TEXT,
    parent_task_id TEXT CHECK (parent_task_id <> id),
    sort_key TEXT CHECK ((parent_task_id IS NULL) = (sort_key IS NULL)),
    delete_root_id TEXT CHECK ((deleted_at IS NULL) = (delete_root_id IS NULL)),
    position_operation_id TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    deleted_by TEXT,
    deleted_by_name TEXT,
    CHECK (project_id IS NULL OR parent_task_id IS NULL)
  );

  WITH RECURSIVE projects(id, project_id) AS (
    SELECT id, project_id FROM task_legacy WHERE parent_task_id IS NULL
    UNION
    SELECT child.id, parent.project_id
      FROM task_legacy child JOIN projects parent ON child.parent_task_id = parent.id
  ),
  normalized AS (
    SELECT task.*,
      CASE
        WHEN parent.id IS NULL OR task.id = task.parent_task_id THEN NULL
        WHEN task.deleted_at IS NULL AND parent.deleted_at IS NOT NULL THEN NULL
        ELSE task.parent_task_id
      END AS new_parent,
      projects.project_id AS effective_project
    FROM task_legacy task
    LEFT JOIN task_legacy parent ON parent.id = task.parent_task_id
    LEFT JOIN projects ON projects.id = task.id
  )
  INSERT INTO tasks (
    id, number, title, status_id, priority, owner_id, due_date, description_markdown,
    description_source, project_id, parent_task_id, sort_key, delete_root_id,
    created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
  )
  SELECT id, number, title, status_id, priority, owner_id, due_date, description_markdown,
    description_source,
    CASE WHEN new_parent IS NULL THEN effective_project END,
    new_parent,
    CASE WHEN new_parent IS NOT NULL THEN printf('a%020dV', number) END,
    CASE WHEN deleted_at IS NOT NULL THEN id END,
    created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
  FROM normalized;

  CREATE TABLE task_comments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    author_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  INSERT INTO task_comments SELECT id, task_id, body, author_id, created_at FROM task_comments_legacy;
  DROP TABLE task_comments_legacy;
  DROP TABLE task_legacy;

  CREATE INDEX task_deleted_number_idx ON tasks (deleted_at, number);
  CREATE INDEX task_owner_idx ON tasks (owner_id) WHERE deleted_at IS NULL;
  CREATE INDEX task_deleted_at_idx ON tasks (deleted_at) WHERE deleted_at IS NOT NULL;
  CREATE INDEX task_parent_sort_idx ON tasks (parent_task_id, sort_key, id)
    WHERE parent_task_id IS NOT NULL AND deleted_at IS NULL;
  CREATE INDEX task_delete_root_idx ON tasks (delete_root_id) WHERE deleted_at IS NOT NULL;
  CREATE INDEX task_comments_task_created_idx ON task_comments (task_id, created_at, id);

  ALTER TABLE task_events ADD COLUMN payload_json TEXT;

  CREATE TABLE task_move_operations (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    positions_json TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
  );
`;
