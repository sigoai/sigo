-- The Bot doing the work wins over the creator. A missing creator leaves the owner in charge.
UPDATE task_tasks SET assignee_bot = COALESCE(
    (SELECT bot_id FROM bot_task_work WHERE task_id = task_tasks.id),
    (SELECT id FROM bot_bots WHERE id = task_tasks.created_by_bot)
);

DROP INDEX bot_task_work_bot_idx;
ALTER TABLE bot_task_work DROP COLUMN bot_id;
CREATE INDEX task_assignee_bot_idx ON task_tasks (assignee_bot) WHERE assignee_bot IS NOT NULL;
CREATE UNIQUE INDEX bot_attempts_unfinished_task_idx
    ON bot_attempts (task_id) WHERE ended_at IS NULL;

-- The standalone Tasks schema does not depend on Bots. Here a Bot assignee must exist locally.
CREATE TRIGGER task_assignee_on_create BEFORE INSERT ON task_tasks
WHEN NEW.assignee_bot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bot_bots WHERE id = NEW.assignee_bot)
BEGIN
    SELECT RAISE(ABORT, 'The assigned Bot is not on this computer.');
END;

CREATE TRIGGER task_assignee_on_change BEFORE UPDATE OF assignee_bot ON task_tasks
WHEN NEW.assignee_bot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM bot_bots WHERE id = NEW.assignee_bot)
BEGIN
    SELECT RAISE(ABORT, 'The assigned Bot is not on this computer.');
END;

CREATE TRIGGER bot_must_release_tasks BEFORE DELETE ON bot_bots
WHEN EXISTS (SELECT 1 FROM task_tasks WHERE assignee_bot = OLD.id)
BEGIN
    SELECT RAISE(ABORT, 'Release the Bot tasks before deleting the Bot.');
END;

CREATE TRIGGER task_removes_work AFTER DELETE ON task_tasks
BEGIN
    DELETE FROM bot_task_work WHERE task_id = OLD.id;
END;
