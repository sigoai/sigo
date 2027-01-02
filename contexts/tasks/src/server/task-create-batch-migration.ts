// Installed after the outcome column exists, including on databases with older batch receipts.
export const taskBatchOutcomeGuard = `
  CREATE TRIGGER task_batch_item_outcome AFTER UPDATE OF outcome_id ON tasks
  WHEN NEW.outcome_id IS NOT OLD.outcome_id
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'edited'
    WHERE task_id = NEW.id AND conflict IS NULL;
    DELETE FROM task_field_writes WHERE task_id = NEW.id AND field = 'projectId';
  END;
`;

export const taskCreateBatchSql = `
  CREATE TABLE task_create_batches (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    result_json TEXT NOT NULL,
    undone_mutation_id TEXT
  );

  CREATE TABLE task_create_batch_items (
    task_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES task_create_batches(id) ON DELETE CASCADE,
    conflict TEXT CHECK (conflict IN ('edited', 'moved', 'deleted', 'child', 'comment'))
  );

  -- Record later work even if it is reverted or shares a timestamp with batch creation.
  CREATE TRIGGER task_batch_item_updated AFTER UPDATE ON tasks
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'deleted'
    WHERE task_id = NEW.id AND conflict IS NULL AND NEW.deleted_at IS NOT NULL;

    UPDATE task_create_batch_items SET conflict = 'moved'
    WHERE task_id = NEW.id AND conflict IS NULL
      AND (NEW.position_operation_id IS NOT OLD.position_operation_id
        OR NEW.parent_task_id IS NOT OLD.parent_task_id OR NEW.sort_key IS NOT OLD.sort_key);

    UPDATE task_create_batch_items SET conflict = 'edited'
    WHERE task_id = NEW.id AND conflict IS NULL
      AND (NEW.title IS NOT OLD.title OR NEW.status_id IS NOT OLD.status_id
        OR NEW.owner_id IS NOT OLD.owner_id OR NEW.priority IS NOT OLD.priority
        OR NEW.due_date IS NOT OLD.due_date OR NEW.description_markdown IS NOT OLD.description_markdown
        OR NEW.project_id IS NOT OLD.project_id OR NEW.deleted_at IS NOT OLD.deleted_at);

    UPDATE task_create_batch_items SET conflict = 'child'
    WHERE task_id = NEW.parent_task_id AND conflict IS NULL
      AND NEW.parent_task_id IS NOT OLD.parent_task_id;
  END;

  CREATE TRIGGER task_batch_item_new_child AFTER INSERT ON tasks
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'child'
    WHERE task_id = NEW.parent_task_id AND conflict IS NULL;
  END;

  CREATE TRIGGER task_batch_item_new_comment AFTER INSERT ON task_comments
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'comment'
    WHERE task_id = NEW.task_id AND conflict IS NULL;
  END;
`;
