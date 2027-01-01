/**
 * Delivery revisions (ADR-0132). `id` is the work that made one, so a report that is sent again finds
 * its revision for as long as the Task exists. The unique index numbers them without a gap for two.
 */
export const taskDeliveriesSql = `
  CREATE TABLE task_deliveries (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision > 0),
    environment_name TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    delivered_by TEXT NOT NULL,
    delivered_by_name TEXT,
    delivered_at INTEGER NOT NULL,
    report_json TEXT NOT NULL,
    decision_json TEXT,
    UNIQUE (task_id, revision)
  );

  CREATE TRIGGER task_batch_item_delivered AFTER INSERT ON task_deliveries
  BEGIN
    UPDATE task_create_batch_items SET conflict = 'edited'
    WHERE task_id = NEW.task_id AND conflict IS NULL;
  END;
`;
