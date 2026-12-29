export const TASK_MENTION_OUTBOX_SQL = `
  CREATE TABLE task_mention_outbox (
    account_id TEXT PRIMARY KEY,
    -- Rises with every change in this Workspace, so that a late write never wins over a newer one.
    revision INTEGER NOT NULL
  );
`;
