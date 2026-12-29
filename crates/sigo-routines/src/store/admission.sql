ALTER TABLE routine_hits RENAME TO prior_hits;
CREATE TABLE routine_hits (
    id TEXT PRIMARY KEY NOT NULL,
    operation_id TEXT NOT NULL UNIQUE,
    routine_id TEXT NOT NULL REFERENCES routine_routines(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL, turn_id TEXT NOT NULL UNIQUE, conversation_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL, instructions TEXT NOT NULL,
    trigger_kind TEXT NOT NULL, trigger_summary TEXT NOT NULL, trigger_input TEXT NOT NULL,
    manual INTEGER NOT NULL, scheduled_for INTEGER NOT NULL, created_at INTEGER NOT NULL,
    tainted INTEGER NOT NULL, push_suppressed_reason TEXT,
    status TEXT NOT NULL CHECK(status IN ('working','waiting','capacity','reported','quiet','failed','superseded')),
    report TEXT, finished_at INTEGER, failure_reason TEXT, next_step TEXT,
    CHECK ((status = 'reported') = (report IS NOT NULL)),
    CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
    CHECK ((status = 'failed') = (next_step IS NOT NULL)),
    CHECK ((status IN ('reported','quiet','failed','superseded')) = (finished_at IS NOT NULL))
);
INSERT INTO routine_hits SELECT * FROM prior_hits ORDER BY rowid;
DROP TABLE prior_hits;
CREATE INDEX routine_hits_recent ON routine_hits(routine_id, created_at DESC);

DELETE FROM routine_hits
WHERE status = 'waiting' AND trigger_kind IN ('schedule','condition')
  AND rowid NOT IN (
    SELECT MAX(rowid) FROM routine_hits
    WHERE status = 'waiting' AND trigger_kind IN ('schedule','condition')
    GROUP BY routine_id
  );
CREATE UNIQUE INDEX routine_hits_latest_wait ON routine_hits(routine_id)
    WHERE status IN ('waiting','capacity') AND trigger_kind IN ('schedule','condition');
