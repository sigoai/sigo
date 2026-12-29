// Keep sequence numbers (including purged ones) because a read identifies its last item by sequence.
// One stable kind:id key identifies a subject both here and in replica changes.
export const NOTIFICATION_MIGRATION = `
  CREATE TABLE comment_followers (
    subject_key TEXT NOT NULL,
    account_id TEXT NOT NULL,
    following INTEGER NOT NULL CHECK (following IN (0, 1)),
    PRIMARY KEY (subject_key, account_id)
  ) WITHOUT ROWID;
  CREATE INDEX comment_followers_account_idx ON comment_followers(account_id);
  INSERT INTO comment_followers SELECT 'task:' || task_id, account_id, following FROM task_followers;
  DROP TABLE task_followers;

  CREATE TABLE comment_update_items (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL, subject_key TEXT NOT NULL,
    kind TEXT NOT NULL, comment_id TEXT NOT NULL DEFAULT '',
    follows INTEGER NOT NULL, is_mention INTEGER NOT NULL DEFAULT 0,
    actor_id TEXT, actor_name TEXT, via TEXT, known_status_id TEXT,
    at INTEGER NOT NULL, read_by TEXT, read_at INTEGER,
    hidden INTEGER NOT NULL DEFAULT 0,
    UNIQUE (account_id, subject_key, kind, comment_id)
  );
  INSERT INTO comment_update_items
    SELECT i.seq,i.account_id,'task:' || i.task_id,i.kind,i.comment_id,i.follows,i.is_mention,
           i.actor_id,i.actor_name,i.via,i.known_status_id,i.at,i.read_by,i.read_at,t.deleted_at IS NOT NULL
    FROM task_update_items i JOIN tasks t ON t.id=i.task_id;
  UPDATE sqlite_sequence SET seq = max(seq, coalesce(
    (SELECT seq FROM sqlite_sequence WHERE name='task_update_items'),0))
    WHERE name='comment_update_items';
  DROP TABLE task_update_items;
  CREATE INDEX comment_update_items_subject_idx ON comment_update_items(subject_key);
  CREATE INDEX comment_update_items_read_idx ON comment_update_items(account_id,read_at) WHERE read_at IS NOT NULL;
  ALTER TABLE task_mention_outbox RENAME TO comment_mention_outbox;
  -- Even already published mentions need the new D1 shape. Advance the counter so older writes lose.
  UPDATE ws_counters SET name='comment_mention_summary' WHERE name='task_mention_summary';
  INSERT INTO ws_counters(name,value) VALUES('comment_mention_summary',1)
    ON CONFLICT(name) DO UPDATE SET value=value+1;
  INSERT INTO comment_mention_outbox(account_id,revision)
    SELECT DISTINCT account_id,(SELECT value FROM ws_counters WHERE name='comment_mention_summary')
    FROM comment_update_items WHERE is_mention=1 AND read_by IS NULL
    ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision;
  DELETE FROM ws_alarms WHERE owner='tasks:mention-summary';
  INSERT INTO ws_alarms(owner,scheduled_at)
    SELECT 'comments:mention-summary',0 WHERE EXISTS (SELECT 1 FROM comment_mention_outbox);
`;
