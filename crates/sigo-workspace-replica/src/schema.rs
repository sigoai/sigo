use sigo_store::{Migration, SchemaPlan};

const MIG_1_CREATE_REPLICA: Migration = Migration {
    version: 1,
    name: "create_replica",
    sql: "
        CREATE TABLE replica_scopes (
          id TEXT PRIMARY KEY,
          service TEXT NOT NULL,
          synced_at INTEGER NOT NULL,
          default_id TEXT
        );
        CREATE TABLE replica_workspaces (
          scope_id TEXT NOT NULL REFERENCES replica_scopes(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, id)
        );
        CREATE TABLE replica_revoked_receipts (
          scope_id TEXT NOT NULL,
          receipt_id TEXT NOT NULL,
          PRIMARY KEY (scope_id, receipt_id)
        );
    ",
};

const MIG_2_REPLICATE_TASKS: Migration = Migration {
    version: 2,
    name: "replicate_tasks",
    sql: "
        CREATE TABLE replica_sync (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          synced_at INTEGER NOT NULL,
          PRIMARY KEY (scope_id, workspace_id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
        CREATE TABLE replica_entities (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          number INTEGER,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, workspace_id, collection, id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_sync(scope_id, workspace_id)
            ON DELETE CASCADE
        );
        CREATE INDEX replica_entity_number
          ON replica_entities(scope_id, workspace_id, collection, number);
    ",
};

const MIG_3_QUEUE_MUTATIONS: Migration = Migration {
    version: 3,
    name: "queue_workspace_mutations",
    sql: "
        CREATE TABLE replica_outbox (
          position INTEGER PRIMARY KEY AUTOINCREMENT,
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          mutation_id TEXT NOT NULL,
          mutation TEXT NOT NULL,
          queued_at INTEGER NOT NULL,
          first_attempt_at INTEGER,
          ack_seq INTEGER,
          result TEXT,
          error_code TEXT,
          finished_at INTEGER,
          UNIQUE (scope_id, workspace_id, mutation_id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
        CREATE INDEX replica_outbox_pending ON replica_outbox(scope_id, position)
          WHERE finished_at IS NULL;
    ",
};

const MIG_4_REFRESH_CONTENT_SNAPSHOT: Migration = Migration {
    version: 4,
    name: "refresh_workspace_content_snapshot",
    sql: "
        ALTER TABLE replica_sync ADD COLUMN needs_content_snapshot INTEGER NOT NULL DEFAULT 0;
        UPDATE replica_sync SET needs_content_snapshot = 1;
    ",
};

const MIG_5_STAGE_SNAPSHOTS: Migration = Migration {
    version: 5,
    name: "stage_workspace_snapshots",
    sql: "
        CREATE TABLE replica_snapshot_staging (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          number INTEGER,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, workspace_id, collection, id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
    ",
};

const MIG_6_REFRESH_ORDERED_TASK_SNAPSHOT: Migration = Migration {
    version: 6,
    name: "refresh_ordered_task_snapshot",
    sql: "
        ALTER TABLE replica_outbox ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
        UPDATE replica_entities
        SET data = json_set(data, '$.sortKey',
          CASE WHEN json_extract(data, '$.parentTaskId') IS NOT NULL
            THEN printf('a%020dV', COALESCE(json_extract(data, '$.number'), 0)) END)
        WHERE collection = 'tasks' AND json_extract(data, '$.sortKey') IS NULL;
        UPDATE replica_sync SET needs_content_snapshot = 1;
    ",
};

const MIG_7_RENAME_SUB_TASK_ORDER_KEY: Migration = Migration {
    version: 7,
    name: "rename_sub_task_order_key",
    sql: "
        UPDATE replica_entities
        SET data = json_remove(json_set(data, '$.subTaskOrderKey',
          json_extract(data, '$.sortKey')), '$.sortKey')
        WHERE collection = 'tasks' AND json_type(data, '$.sortKey') IS NOT NULL;
        UPDATE replica_outbox SET result = (
          WITH RECURSIVE
            positions AS (
              SELECT path, row_number() OVER (ORDER BY fullkey) AS n
              FROM json_tree(replica_outbox.result)
              WHERE key = 'sortKey'
                AND json_type(replica_outbox.result, path || '.parentTaskId') IS NOT NULL
            ),
            rewritten(data, n) AS (
              SELECT replica_outbox.result, 0
              UNION ALL
              SELECT json_remove(json_set(data, path || '.subTaskOrderKey',
                json_extract(data, path || '.sortKey')), path || '.sortKey'), positions.n
              FROM rewritten JOIN positions ON positions.n = rewritten.n + 1
            )
          SELECT data FROM rewritten ORDER BY n DESC LIMIT 1
        )
        WHERE ack_seq IS NOT NULL AND error_code IS NULL AND instr(result, 'sortKey') > 0;
        DELETE FROM replica_snapshot_staging;
        UPDATE replica_sync SET needs_content_snapshot = 1;
    ",
};

const MIG_8_MANUAL_ORDER: Migration = Migration {
    version: 8,
    name: "manual_task_order",
    sql: "
        UPDATE replica_entities SET data = json_set(data, '$.manualOrderKey',
          printf('a%d%016d%016dV', CASE json_extract(data, '$.priority')
              WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
              9007199254740991 - COALESCE(json_extract(data, '$.updatedAt'), 0),
              9007199254740991 - COALESCE(json_extract(data, '$.number'), 9007199254740991)))
        WHERE collection = 'tasks' AND json_type(data, '$.manualOrderKey') IS NULL;
        DELETE FROM replica_snapshot_staging;
        UPDATE replica_sync SET needs_content_snapshot = 1;
    ",
};

// Entries queued before versions were recorded were written against the first contract.
const MIG_9_RECORD_CONTRACT_VERSION: Migration = Migration {
    version: 9,
    name: "record_contract_version",
    sql: "
        ALTER TABLE replica_outbox ADD COLUMN contract_version INTEGER NOT NULL DEFAULT 1;
        CREATE TABLE replica_contract (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL
        );
    ",
};

// A Task view reads its discussion without scanning every comment of the Workspace. Comments have no
// number, so they no longer take part in the index of numbers.
const MIG_10_INDEX_TASK_COMMENTS: Migration = Migration {
    version: 10,
    name: "index_task_comments",
    sql: "
        DROP INDEX replica_entity_number;
        CREATE INDEX replica_entity_number
          ON replica_entities(scope_id, workspace_id, collection, number)
          WHERE number IS NOT NULL;
        CREATE INDEX replica_comment_threads_by_task
          ON replica_entities(scope_id, workspace_id, json_extract(data, '$.taskId'))
          WHERE collection = 'task_comment_threads';
        CREATE INDEX replica_comments_by_thread
          ON replica_entities(scope_id, workspace_id, json_extract(data, '$.threadId'))
          WHERE collection = 'task_comments';
    ",
};

// The CLI tells people once about changes that an older version queued and that were never sent.
const MIG_11_TELL_UNSENT_CHANGES: Migration = Migration {
    version: 11,
    name: "tell_unsent_changes",
    sql: "ALTER TABLE replica_outbox ADD COLUMN told_at INTEGER;",
};

const MIG_12_REJECTED_STARTS: Migration = Migration {
    version: 12,
    name: "rejected_work_starts",
    sql: "
        CREATE TABLE replica_rejected_starts (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          mutation_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          PRIMARY KEY (scope_id, workspace_id, mutation_id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
    ",
};

const MIG_13_COMMENT_SUBJECTS: Migration = Migration {
    version: 13,
    name: "index_comment_subjects",
    sql: "
        DROP INDEX replica_comment_threads_by_task;
        DROP INDEX replica_comments_by_thread;
        CREATE INDEX replica_comment_threads_by_subject
          ON replica_entities(scope_id, workspace_id, json_extract(data, '$.subject.kind'), json_extract(data, '$.subject.id'))
          WHERE collection = 'comment_threads';
        CREATE INDEX replica_comments_by_thread
          ON replica_entities(scope_id, workspace_id, json_extract(data, '$.threadId'))
          WHERE collection = 'comments';
    ",
};

const MIG_14_RECOVERY: Migration = Migration {
    version: 14,
    name: "workspace_recovery",
    sql: "
        ALTER TABLE replica_workspaces ADD COLUMN recovery_generation INTEGER NOT NULL DEFAULT 1;
        CREATE TABLE replica_retired_writes (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          mutation_id TEXT NOT NULL,
          PRIMARY KEY(scope_id, workspace_id, mutation_id),
          FOREIGN KEY(scope_id, workspace_id) REFERENCES replica_workspaces(scope_id,id) ON DELETE CASCADE
        );
        CREATE TRIGGER retire_workspace_write AFTER DELETE ON replica_outbox
          WHEN EXISTS (SELECT 1 FROM replica_workspaces WHERE scope_id=OLD.scope_id AND id=OLD.workspace_id)
        BEGIN
          INSERT OR IGNORE INTO replica_retired_writes VALUES(OLD.scope_id, OLD.workspace_id, OLD.mutation_id);
        END;
        ALTER TABLE replica_workspaces ADD COLUMN resetting INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE replica_outbox ADD COLUMN recovery_generation INTEGER NOT NULL DEFAULT 1;
    ",
};

const MIG_15_DELIVERIES: Migration = Migration {
    version: 15,
    name: "index_task_deliveries",
    sql: "
        CREATE INDEX replica_deliveries_by_task
          ON replica_entities(scope_id, workspace_id, json_extract(data, '$.taskId'))
          WHERE collection = 'task_deliveries';
    ",
};

pub(crate) const REPLICA_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "workspace_replica",
    migrations: &[
        MIG_1_CREATE_REPLICA,
        MIG_2_REPLICATE_TASKS,
        MIG_3_QUEUE_MUTATIONS,
        MIG_4_REFRESH_CONTENT_SNAPSHOT,
        MIG_5_STAGE_SNAPSHOTS,
        MIG_6_REFRESH_ORDERED_TASK_SNAPSHOT,
        MIG_7_RENAME_SUB_TASK_ORDER_KEY,
        MIG_8_MANUAL_ORDER,
        MIG_9_RECORD_CONTRACT_VERSION,
        MIG_10_INDEX_TASK_COMMENTS,
        MIG_11_TELL_UNSENT_CHANGES,
        MIG_12_REJECTED_STARTS,
        MIG_13_COMMENT_SUBJECTS,
        MIG_14_RECOVERY,
        MIG_15_DELIVERIES,
    ],
};
