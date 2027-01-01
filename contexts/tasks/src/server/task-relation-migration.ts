/**
 * `Related to` keeps its smaller Task id in `task_id`, so each relation has one row. A Task is a
 * duplicate of one other Task at most.
 */
export const taskRelationsSql = `
  CREATE TABLE task_relations (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('blocked_by', 'related_to', 'duplicate_of')),
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    related_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    operation_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    CHECK (task_id <> related_task_id),
    CHECK (kind <> 'related_to' OR task_id < related_task_id)
  );
  CREATE INDEX task_relations_task_idx ON task_relations (task_id, kind);
  CREATE INDEX task_relations_related_idx ON task_relations (related_task_id, kind);
  CREATE UNIQUE INDEX task_relations_duplicate_idx ON task_relations (task_id)
    WHERE kind = 'duplicate_of';

  CREATE TABLE task_relation_operations (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    changes_json TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
  );

  CREATE TRIGGER task_batch_item_relation_set AFTER INSERT ON task_relations
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'edited'
    WHERE task_id IN (NEW.task_id, NEW.related_task_id) AND conflict IS NULL;
  END;
  CREATE TRIGGER task_batch_item_relation_removed AFTER DELETE ON task_relations
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'edited'
    WHERE task_id IN (OLD.task_id, OLD.related_task_id) AND conflict IS NULL;
  END;
`;
