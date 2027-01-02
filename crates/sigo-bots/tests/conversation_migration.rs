//! Upgrade a populated bots.sqlite from the last single-conversation schema.

use std::fs;
use std::path::PathBuf;

use rusqlite::{Connection, types::Value};
use sigo_bots::{BotStore, ConversationKind, TurnStore, rehearse_bots, schema_plan};
use sigo_store::{SchemaPlan, StoreConfig, open_writer, rehearse_and_apply};
use uuid::Uuid;

/// Migration 51 adds a table and indexes beside the rows that are there.
#[test]
fn messages_keep_their_rows_when_they_get_their_indexes() {
    let sample = Sample::new();
    let plan = schema_plan();
    let before = plan.migrations.iter().position(|m| m.version == 51);
    let mut db = open_writer(&sample.path, &StoreConfig::default()).unwrap();
    let old = SchemaPlan {
        namespace: "bots",
        migrations: &plan.migrations[..before.unwrap()],
    };
    rehearse_and_apply(&sample.path, &mut db, &old).unwrap();
    db.execute_batch(
        "INSERT INTO bot_conversations (id,bot_id,kind,scope,title,title_source,opened_by_operation)
         VALUES ('side','aa','owner','side','Plan','first_words','op-side');
         INSERT INTO bot_turn_messages (id, bot_id, turn_id, seq, role, content, tainted, created_at,
             conversation_id, item_id, wanted_at, editing_until)
         VALUES ('held','aa','t2',4,'user','Wait',0,5,'aa','i2',5,9),
                ('said','aa','t2',5,'user','Go on',0,6,'aa',NULL,NULL,NULL);",
    )
    .unwrap();
    let tables = [
        "SELECT * FROM bot_turn_messages ORDER BY id",
        "SELECT * FROM bot_conversations ORDER BY id",
        "SELECT * FROM bot_turns ORDER BY id",
    ];
    let was = tables.map(|sql| rows(&db, sql));
    rehearse_and_apply(&sample.path, &mut db, &plan).unwrap();
    assert_eq!(tables.map(|sql| rows(&db, sql)), was);
    let none = Vec::<Vec<Value>>::new();
    for check in [
        "PRAGMA foreign_key_check",
        "SELECT * FROM bot_deleted_sides",
    ] {
        assert_eq!(rows(&db, check), none, "{check}");
    }
    db.execute(
        "INSERT INTO bot_deleted_sides VALUES ('aa', 'side', 'op-side')",
        [],
    )
    .unwrap();
    db.execute("DELETE FROM bot_bots WHERE id = 'aa'", [])
        .unwrap();
    assert_eq!(rows(&db, "SELECT * FROM bot_deleted_sides"), none);
}

struct Sample {
    path: PathBuf,
    db: Connection,
}

impl Sample {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-conversations-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let path = dir.join("bots.sqlite");
        let mut db = open_writer(&path, &StoreConfig::default()).unwrap();
        rehearse_and_apply(&path, &mut db, &sigo_tasks::schema_plan()).unwrap();
        let old = SchemaPlan {
            namespace: "bots",
            migrations: &schema_plan().migrations[..17],
        };
        rehearse_and_apply(&path, &mut db, &old).unwrap();
        db.execute_batch(r#"
            INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed, avatar_tone,
                responsibility, runtime, agent_driver, status, created_at, updated_at,
                last_activity_at, last_message_preview, last_message_seq, read_seq,
                soul_updated_at, soul_updated_by, memory_updated_at, memory_updated_by)
            VALUES ('aa','env','A','blank',1,2,'','local','pi','active',1,2,3,'latest',9,4,1,'user',1,'user'),
                   ('bb','env','B','blank',1,2,'','local','pi','paused',1,2,3,'other',4,4,1,'user',1,'user'),
                   ('cc','env','C','blank',1,2,'','local','pi','active',1,2,3,'',0,0,1,'user',1,'user');
            INSERT INTO bot_conversation_items VALUES
                ('aa',4,'i1','user_message','t1','{"source":{"kind":"trusted_device"}}',1),
                ('aa',9,'i2','user_message','t2','{"source":{"kind":"untrusted","label":"Web"}}',3),
                ('bb',4,'i3','system_notice',NULL,'{}',2);
            INSERT INTO bot_turns VALUES
                ('t1','aa','op1','user','done',0,1,2,0,NULL,NULL,NULL,'hello',2),
                ('t2','aa','op2','user','parked_decision',1,3,NULL,1,'web','q','call','check',4);
            INSERT INTO bot_turn_messages VALUES ('m','aa','t2',3,'tool','fetch','call','result',1,4);
            INSERT INTO bot_tool_idempotency VALUES
                ('aa','call','t2','fetch','read','{}','hash','parked',NULL,NULL,NULL,'q',1,4);
            INSERT INTO bot_decision_cards VALUES
                ('q','aa','question','intent','pending',1,'{"answerableOn":"trusted_device"}',
                    NULL,NULL,NULL,NULL,3,4,10,NULL),
                ('r','bb','question','intent','answered',2,'{"answerableOn":"typing"}',
                    '{"source":{"kind":"trusted_device"}}','owner',NULL,NULL,1,2,NULL,2);
            INSERT INTO bot_compaction_mirror VALUES ('aa',2,'summary','[]',4,1,2);
            INSERT INTO bot_cli_cursors VALUES ('aa','codex',2,'session',3,'prefix',4);
        "#).unwrap();
        Self { path, db }
    }
}

impl Drop for Sample {
    fn drop(&mut self) {
        fs::remove_dir_all(self.path.parent().unwrap()).unwrap();
    }
}

fn rows(db: &Connection, sql: &str) -> Vec<Vec<Value>> {
    let mut stmt = db.prepare(sql).unwrap();
    let count = stmt.column_count();
    stmt.query_map([], |row| (0..count).map(|i| row.get(i)).collect())
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

const TABLES: &[(&str, &str)] = &[
    ("bot_conversation_items", "bot_id, seq"),
    ("bot_turns", "id"),
    ("bot_turn_messages", "id"),
    ("bot_tool_idempotency", "bot_id, pi_tool_call_id"),
    ("bot_decision_cards", "id"),
    ("bot_compaction_mirror", "bot_id"),
    ("bot_cli_cursors", "bot_id, adapter, compaction_epoch"),
];

#[test]
fn upgrading_keeps_every_row_in_its_bots_only_owner_conversation() {
    let sample = Sample::new();
    let db = &sample.db;
    let before: Vec<_> = TABLES
        .iter()
        .map(|(name, order)| {
            let sql = format!("SELECT * FROM {name} ORDER BY {order}");
            let columns = db
                .prepare(&sql)
                .unwrap()
                .column_names()
                .collect::<Vec<_>>()
                .join(", ");
            (columns, rows(db, &sql))
        })
        .collect();
    let read = rows(
        db,
        "SELECT id, last_message_seq, read_seq FROM bot_bots ORDER BY id",
    );
    assert!(rehearse_bots(&sample.path).unwrap().is_none());
    assert_eq!(
        rows(
            db,
            "SELECT bot_id, last_message_seq, read_seq FROM bot_conversations
        WHERE kind = 'owner' AND scope = 'main' ORDER BY bot_id"
        ),
        read
    );
    assert_eq!(
        rows(db, "SELECT bot_id FROM bot_conversations ORDER BY bot_id").len(),
        3
    );
    for ((name, order), (columns, expected)) in TABLES.iter().zip(before) {
        assert_eq!(
            rows(
                db,
                &format!("SELECT {columns} FROM {name} ORDER BY {order}")
            ),
            expected,
            "{name}"
        );
        let bot = if *name == "bot_decision_cards" {
            "scope_id"
        } else {
            "bot_id"
        };
        assert!(
            rows(
                db,
                &format!(
                    "SELECT * FROM {name} WHERE (conversation_id, {bot}) NOT IN
            (SELECT id, bot_id FROM bot_conversations WHERE kind = 'owner')"
                )
            )
            .is_empty(),
            "{name}"
        );
    }
    assert_eq!(
        rows(db, "PRAGMA foreign_key_check"),
        Vec::<Vec<Value>>::new()
    );
}

#[test]
fn a_late_failure_leaves_the_schema_data_and_ledger_untouched() {
    let sample = Sample::new();
    let db = &sample.db;
    // The last rebuild fails after the preceding tables have been replaced.
    db.execute_batch("CREATE TABLE bot_cli_cursors_new (id TEXT)")
        .unwrap();
    let schema = rows(db, "SELECT * FROM sqlite_schema ORDER BY name");
    let ledger = rows(
        db,
        "SELECT * FROM schema_migrations ORDER BY namespace, version",
    );
    let data: Vec<_> = TABLES
        .iter()
        .map(|(table, order)| rows(db, &format!("SELECT * FROM {table} ORDER BY {order}")))
        .collect();
    let error = rehearse_bots(&sample.path).unwrap_err();
    assert!(error.to_string().contains("bot_cli_cursors_new"), "{error}");
    assert_eq!(
        rows(db, "SELECT * FROM sqlite_schema ORDER BY name"),
        schema
    );
    assert_eq!(
        rows(
            db,
            "SELECT * FROM schema_migrations ORDER BY namespace, version"
        ),
        ledger
    );
    for ((table, order), expected) in TABLES.iter().zip(data) {
        assert_eq!(
            rows(db, &format!("SELECT * FROM {table} ORDER BY {order}")),
            expected
        );
    }
}

#[test]
fn pending_intents_and_tool_calls_are_unique_within_each_conversation() {
    let sample = Sample::new();
    rehearse_bots(&sample.path).unwrap();
    let db = &sample.db;
    db.execute_batch(
        "
        INSERT INTO bot_conversations (id, bot_id, kind, access_level)
        VALUES ('room', 'aa', 'outside', 'answer_only');
        INSERT INTO bot_decision_cards (id, scope_id, conversation_id, kind, intent_hash,
            status, payload_json, created_at, updated_at)
        VALUES ('q2', 'aa', 'room', 'question', 'intent', 'pending', '{}', 1, 1);
        INSERT INTO bot_tool_idempotency (bot_id, conversation_id, pi_tool_call_id, turn_id,
            tool_name, effect_class, args_json, args_hash, status, updated_at)
        VALUES ('aa', 'room', 'call', 't3', 'read_skill', 'read', '{}', 'hash', 'committed', 5);
    ",
    )
    .unwrap();
    let duplicate = db
        .execute(
            "
        INSERT INTO bot_decision_cards (id, scope_id, conversation_id, kind, intent_hash,
            status, payload_json, created_at, updated_at)
        VALUES ('q3', 'aa', 'room', 'question', 'intent', 'pending', '{}', 1, 1)",
            [],
        )
        .unwrap_err();
    assert_eq!(
        duplicate.sqlite_error_code(),
        Some(rusqlite::ErrorCode::ConstraintViolation)
    );
    assert_eq!(
        rows(
            db,
            "SELECT id FROM bot_decision_cards WHERE status = 'pending'"
        )
        .len(),
        2
    );
    assert_eq!(
        rows(
            db,
            "SELECT conversation_id FROM bot_tool_idempotency WHERE pi_tool_call_id = 'call'"
        )
        .len(),
        2
    );
}

#[tokio::test]
async fn owner_history_stays_separate_while_outside_decisions_reach_the_owner() {
    let sample = Sample::new();
    rehearse_bots(&sample.path).unwrap();
    sample.db.execute_batch(r##"
        INSERT INTO bot_conversations (id, bot_id, kind, access_level, title, source_label, last_message_seq)
            VALUES ('room','bb','outside','read','#eng','Telegram',4);
        INSERT INTO bot_conversation_items (bot_id, conversation_id, seq, id, kind, payload_json, created_at)
            VALUES ('bb','room',4,'outside-item','user_message','{}',1);
        INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status, tainted, started_at)
            VALUES ('outside','bb','room','op1','user','running',1,4);
        INSERT INTO bot_compaction_mirror (bot_id, conversation_id, compaction_epoch, summary,
            constraints_json, compacted_through_seq, tainted, updated_at)
            VALUES ('bb','room',2,'outside','[]',4,1,4);
        INSERT INTO bot_cli_cursors (bot_id, conversation_id, adapter, compaction_epoch,
            cli_session_id, synced_message_count, prefix_hash, updated_at)
            VALUES ('bb','room','codex',2,'outside-session',3,'prefix',4);
        INSERT INTO bot_decision_cards (id, scope_id, conversation_id, kind, intent_hash, status,
            payload_json, created_at, updated_at)
            VALUES ('outside-card','bb','room','question','intent','pending',
                '{"origin":{"conversationId":"room","speaker":"Mei","title":"#eng","sourceLabel":"Telegram"}}',1,1);
    "##).unwrap();
    let store = BotStore::open_path(sample.path.clone()).await.unwrap();
    let turns = TurnStore::new(store.sqlite().clone());
    let bot = "bb".parse().unwrap();
    let summary = store.get_bot(&bot).await.unwrap().unwrap();
    assert!(!summary.unread);
    let items = store.list_items(&bot).await.unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].id.as_str(), "i3");
    let state = turns.load_bot_durable_state(&bot).await.unwrap().unwrap();
    assert_eq!(state.conversation_kind, ConversationKind::MAIN);
    assert!(!state.context_tainted());
    assert_eq!(state.turns, []);
    assert_eq!(state.cli_cursors, []);
    assert!(state.compaction_mirror.is_none());
    assert_eq!(state.cards.len(), 1);
    assert_eq!(state.cards[0].id.as_str(), "r");
    assert!(
        turns
            .get_running_or_parked_turn(&bot)
            .await
            .unwrap()
            .is_none()
    );
    let card = turns
        .get_decision_card(&"outside-card".parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(card.bot_id, bot);
    assert_eq!(card.conversation_id.as_str(), "room");
    assert_eq!(card.kind, "question");
    assert_eq!(card.status, "pending");
    let origin = card.origin.as_ref().unwrap();
    assert_eq!(origin.conversation_id, card.conversation_id);
    assert_eq!(origin.speaker, "Mei");
    assert_eq!(origin.title, "#eng");
    assert_eq!(origin.source_label, "Telegram");
    assert!(
        turns
            .list_decision_cards(&bot)
            .await
            .unwrap()
            .contains(&card)
    );
    store.close().await;
}

#[tokio::test]
async fn attachments_leave_the_stored_messages_as_they_were() {
    let mut sample = Sample::new();
    let plan = SchemaPlan {
        namespace: "bots",
        migrations: &schema_plan().migrations[..35],
    };
    rehearse_and_apply(&sample.path, &mut sample.db, &plan).unwrap();
    sample
        .db
        .execute_batch(
            "INSERT INTO bot_turn_messages (id, bot_id, conversation_id, turn_id, seq, role, content,
                 tainted, created_at)
             VALUES ('kept-message', 'aa', 'aa', 't1', 90, 'user', 'My own words', 1, 7)",
        )
        .unwrap();
    let stored = |db: &Connection| {
        [
            "SELECT id, turn_id, seq, role, content, tainted, created_at FROM bot_turn_messages ORDER BY id",
            "SELECT id, conversation_id, seq, kind, turn_id, payload_json FROM bot_conversation_items ORDER BY id",
            "SELECT id, conversation_id, status, prompt_text, updated_at FROM bot_turns ORDER BY id",
        ]
        .map(|query| rows(db, query))
    };
    let before = stored(&sample.db);
    rehearse_bots(&sample.path).unwrap();
    assert_eq!(stored(&sample.db), before);

    let store = BotStore::open_path(sample.path.clone()).await.unwrap();
    let items = store.list_items(&"aa".parse().unwrap()).await.unwrap();
    assert_ne!(items.len(), 0);
    assert!(items.iter().all(|item| item.attachments.is_empty()));
    let messages = TurnStore::new(store.sqlite().clone())
        .list_turn_messages(&"aa".parse().unwrap(), &"t1".parse().unwrap())
        .await
        .unwrap();
    let kept = messages.last().unwrap();
    assert_eq!(kept.content, "My own words");
    assert_eq!(
        (kept.attachments.len(), kept.skipped_attachments.len()),
        (0, 0)
    );
    store.close().await;
}

#[test]
fn scope_upgrade_preserves_outside_history_and_rejects_drift() {
    let mut sample = Sample::new();
    let db = &mut sample.db;
    let previous = SchemaPlan {
        namespace: "bots",
        migrations: &schema_plan().migrations[..31],
    };
    rehearse_and_apply(&sample.path, db, &previous).unwrap();
    db.execute_batch("
        INSERT INTO bot_conversations (id,bot_id,kind,access_level,read_seq) VALUES ('room','aa','outside','read',7);
        INSERT INTO bot_proposal_lines (card_id,position,kind) VALUES ('q',1,'asked');
    ").unwrap();
    assert!(rehearse_bots(&sample.path).unwrap().is_none());
    assert_eq!(
        rows(
            db,
            "SELECT read_seq FROM bot_conversations WHERE scope IS NULL AND kind='outside' AND id='room'"
        ),
        vec![vec![Value::Integer(7)]]
    );
    assert_eq!(
        rows(db, "SELECT card_id FROM bot_proposal_lines"),
        vec![vec![Value::Text("q".into())]]
    );
    for sql in [
        "UPDATE bot_conversations SET scope = 'main' WHERE id = 'room'",
        "UPDATE bot_conversations SET scope = NULL WHERE id = 'aa'",
        "INSERT INTO bot_conversations (id,bot_id,kind,scope) VALUES ('second','aa','owner','main')",
    ] {
        assert_eq!(
            db.execute(sql, []).unwrap_err().sqlite_error_code(),
            Some(rusqlite::ErrorCode::ConstraintViolation)
        );
    }
    db.execute("UPDATE schema_migrations SET checksum = 'changed' WHERE namespace = 'bots' AND version = 32", []).unwrap();
    assert!(rehearse_bots(&sample.path).unwrap().is_some());
}

#[tokio::test]
async fn main_is_selected_by_scope_even_when_an_outside_conversation_has_the_bot_id() {
    let sample = Sample::new();
    rehearse_bots(&sample.path).unwrap();
    sample.db.execute_batch("
        UPDATE bot_conversations SET id='main_cc' WHERE bot_id='cc';
        INSERT INTO bot_conversations (id,bot_id,kind,access_level) VALUES ('cc','cc','outside','read');
        INSERT INTO bot_conversation_items (bot_id,conversation_id,seq,id,kind,payload_json,created_at)
            VALUES ('cc','cc',1,'private','system_notice','{}',1);
        INSERT INTO bot_turns (id,bot_id,conversation_id,operation_id,kind,status,started_at)
            VALUES ('main-turn','cc','main_cc','op','user','running',1);
    ").unwrap();
    let store = BotStore::open_path(sample.path.clone()).await.unwrap();
    let turns = TurnStore::new(store.sqlite().clone());
    let bot = "cc".parse().unwrap();
    assert_eq!(store.list_items(&bot).await.unwrap(), []);
    let state = turns.load_bot_durable_state(&bot).await.unwrap().unwrap();
    assert_eq!(state.conversation_id.as_str(), "main_cc");
    assert!(!state.context_tainted());
    assert_eq!(
        turns
            .get_running_or_parked_turn(&bot)
            .await
            .unwrap()
            .unwrap()
            .id
            .as_str(),
        "main-turn"
    );
    store.close().await;
}

#[test]
fn side_upgrade_keeps_the_one_main_of_every_bot_and_rejects_drift() {
    let mut sample = Sample::new();
    let db = &mut sample.db;
    let previous = SchemaPlan {
        namespace: "bots",
        migrations: &schema_plan().migrations[..37],
    };
    rehearse_and_apply(&sample.path, db, &previous).unwrap();
    db.execute_batch(r#"
        INSERT INTO bot_conversations (id,bot_id,kind,access_level,read_seq,title,source_label,last_activity_at)
            VALUES ('room','aa','outside','read',7,'#eng','Telegram',5);
        INSERT INTO bot_conversations (id,bot_id,kind,scope,routine_context,webhook_verified,last_message_seq)
            VALUES ('hit','aa','owner','routine','{"routineId":"r1"}',1,2);
        INSERT INTO bot_conversation_items (bot_id,conversation_id,seq,id,kind,payload_json,created_at)
            VALUES ('aa','hit',2,'hit-item','assistant_message','{}',6);
        INSERT INTO bot_proposal_lines (card_id,position,kind) VALUES ('q',1,'asked');
        -- One that waits for its message comes first, so that the order of arrival is no order of ids.
        INSERT INTO bot_attachments (id,bot_id,conversation_id,item_id,position,name,media_type,size,
                sha256,width,height,bytes,removed_reason,stored_size,created_at)
            VALUES ('z','aa','room',NULL,NULL,'log.txt','application/octet-stream',4,
                    printf('%064d',1),NULL,NULL,'kept',NULL,4,9),
                ('b','aa','hit','hit-item',0,'shot.png','image/png',7,
                    printf('%064d',2),9,7,'kept',NULL,21,7),
                ('a','aa','aa',(SELECT id FROM bot_conversation_items WHERE conversation_id = 'aa' LIMIT 1),0,
                    'old.png','image/png',7,printf('%064d',3),9,7,'removed','by_owner',0,3);
        INSERT INTO bot_task_attachments (task_id,position,attachment_id,name) VALUES ('t',0,'b','shot.png');
        INSERT INTO bot_cli_sessions (adapter,cli_session_id,conversation_id,used_at)
            VALUES ('codex-app-server','s','hit',8);
        UPDATE bot_turn_messages SET attachment_ids = '["a"]', skipped_attachments = '[{"name":"x"}]';
    "#).unwrap();
    let conversations = "SELECT id, bot_id, kind, access_level, last_message_preview,
        last_message_seq, read_seq, title, source_label, ended, scope, routine_context,
        webhook_verified FROM bot_conversations ORDER BY id";
    let tables = [
        TABLES,
        &[
            ("bot_proposal_lines", "card_id, position"),
            ("bot_task_proposals", "task_id"),
            // Of the migration before this one, with their order of arrival.
            ("bot_attachments", "rowid"),
            ("bot_task_attachments", "task_id, position"),
            ("bot_cli_sessions", "cli_session_id"),
        ],
    ]
    .concat();
    let mut before: Vec<_> = tables
        .iter()
        .map(|(name, order)| {
            // Later migrations add two columns to each of these.
            let later = match *name {
                "bot_turns" => ", NULL, NULL",
                "bot_cli_cursors" => ", '', '', NULL",
                _ => "",
            };
            rows(db, &format!("SELECT *{later} FROM {name} ORDER BY {order}"))
        })
        .collect();
    // No turn from before has text that it showed and did not keep.
    let turns = tables.iter().position(|(name, _)| *name == "bot_turns");
    for turn in &mut before[turns.unwrap()] {
        turn.push(Value::Text(String::new()));
    }
    let kept = rows(db, conversations);
    let turn_order = rows(db, "SELECT id FROM bot_turns ORDER BY rowid");

    assert!(rehearse_bots(&sample.path).unwrap().is_none());

    assert_eq!(rows(db, conversations), kept);
    for ((name, order), expected) in tables.iter().zip(before) {
        let mut now = rows(db, &format!("SELECT * FROM {name} ORDER BY {order}"));
        // Later migrations add columns, and nothing is known of them for what was there.
        for (row, was) in now.iter_mut().zip(&expected) {
            let added = row.split_off(was.len());
            let unknown = |it: &Value| matches!(it, Value::Null | Value::Integer(0));
            assert!(added.iter().all(unknown), "{name}");
        }
        assert_eq!(now, expected, "{name}");
    }
    assert_eq!(
        rows(db, "SELECT id FROM bot_turns ORDER BY rowid"),
        turn_order
    );
    // An Attachment still belongs to its conversation, and goes with it.
    db.execute_batch("SAVEPOINT s; DELETE FROM bot_conversations WHERE id = 'hit';")
        .unwrap();
    assert_eq!(
        rows(db, "SELECT id FROM bot_attachments ORDER BY rowid"),
        [vec![Value::Text("z".into())], vec![Value::Text("a".into())]]
    );
    db.execute_batch("ROLLBACK TO s; RELEASE s;").unwrap();
    // Every Bot still has exactly one Main, with the messages it had and its read position.
    assert_eq!(
        rows(
            db,
            "SELECT bot_id, COUNT(*), MAX(last_message_seq), MAX(read_seq)
             FROM bot_conversations WHERE scope = 'main' GROUP BY bot_id ORDER BY bot_id"
        ),
        vec![
            vec![
                Value::Text("aa".into()),
                Value::Integer(1),
                Value::Integer(9),
                Value::Integer(4)
            ],
            vec![
                Value::Text("bb".into()),
                Value::Integer(1),
                Value::Integer(4),
                Value::Integer(4)
            ],
            vec![
                Value::Text("cc".into()),
                Value::Integer(1),
                Value::Integer(0),
                Value::Integer(0)
            ],
        ]
    );
    assert_eq!(
        rows(
            db,
            "SELECT COUNT(*) FROM bot_conversation_items i JOIN bot_conversations c
             ON c.id = i.conversation_id WHERE c.scope = 'main' AND c.bot_id = 'aa'"
        ),
        vec![vec![Value::Integer(2)]]
    );
    // No conversation is a Side conversation, archived or titled by the upgrade. An owner
    // conversation gets the time of its last message; an Outside conversation keeps its own.
    assert_eq!(
        rows(
            db,
            "SELECT id, last_activity_at, title_source, archived_at, opened_by_operation
             FROM bot_conversations ORDER BY id"
        ),
        [("aa", 3), ("bb", 2), ("cc", 0), ("hit", 6), ("room", 5)]
            .into_iter()
            .map(|(id, at)| vec![
                Value::Text(id.into()),
                Value::Integer(at),
                Value::Null,
                Value::Null,
                Value::Null
            ])
            .collect::<Vec<_>>()
    );
    assert_eq!(
        rows(db, "PRAGMA foreign_key_check"),
        Vec::<Vec<Value>>::new()
    );

    db.execute(
        "INSERT INTO bot_conversations (id,bot_id,kind,scope,title,title_source,opened_by_operation)
         VALUES ('side','aa','owner','side','Plan the week','first_words','op-side')",
        [],
    )
    .unwrap();
    for sql in [
        // A Side conversation has a title with a known source and the operation that created it.
        "INSERT INTO bot_conversations (id,bot_id,kind,scope) VALUES ('s2','aa','owner','side')",
        "INSERT INTO bot_conversations (id,bot_id,kind,scope,title,title_source,opened_by_operation)
            VALUES ('s3','aa','owner','side','','first_words','op3')",
        "INSERT INTO bot_conversations (id,bot_id,kind,scope,title,title_source,opened_by_operation)
            VALUES ('s4','aa','owner','side','T','model','op4')",
        "INSERT INTO bot_conversations (id,bot_id,kind,scope,title,title_source)
            VALUES ('s5','aa','owner','side','T','owner')",
        // One operation creates one conversation at most.
        "INSERT INTO bot_conversations (id,bot_id,kind,scope,title,title_source,opened_by_operation)
            VALUES ('s6','aa','owner','side','T','first_words','op-side')",
        // Only a Side conversation is archived or carries those columns.
        "UPDATE bot_conversations SET archived_at = 1 WHERE id = 'aa'",
        "UPDATE bot_conversations SET title_source = 'owner', title = 'T' WHERE id = 'aa'",
        "UPDATE bot_conversations SET opened_by_operation = 'op' WHERE id = 'hit'",
        "UPDATE bot_conversations SET scope = 'other' WHERE id = 'side'",
        "INSERT INTO bot_conversations (id,bot_id,kind,scope) VALUES ('second','aa','owner','main')",
    ] {
        assert_eq!(
            db.execute(sql, []).unwrap_err().sqlite_error_code(),
            Some(rusqlite::ErrorCode::ConstraintViolation),
            "{sql}"
        );
    }
    db.execute(
        "UPDATE bot_conversations SET archived_at = 9 WHERE id = 'side'",
        [],
    )
    .unwrap();
    db.execute("UPDATE schema_migrations SET checksum = 'changed' WHERE namespace = 'bots' AND version = 38", []).unwrap();
    assert!(rehearse_bots(&sample.path).unwrap().is_some());
}

/// Migration 44 keeps a short form of the results that were committed before it. A receipt that
/// cannot be read costs its own row and not the start of the Runtime.
#[test]
fn tool_results_from_before_are_cut_and_kept_for_the_search() {
    let sample = Sample::new();
    let plan = schema_plan();
    let before = plan
        .migrations
        .iter()
        .position(|m| m.version == 44)
        .unwrap();
    let mut db = open_writer(&sample.path, &StoreConfig::default()).unwrap();
    let old = SchemaPlan {
        namespace: "bots",
        migrations: &plan.migrations[..before],
    };
    rehearse_and_apply(&sample.path, &mut db, &old).unwrap();
    let long = format!("开头{}结尾", "x".repeat(5_000));
    let result = |text: &str| serde_json::json!({ "text": text, "isError": false }).to_string();
    db.execute_batch(
        "INSERT INTO bot_conversations (id, bot_id, kind, access_level)
         VALUES ('group', 'aa', 'outside', 'read')",
    )
    .unwrap();
    for (conversation, call, tool, status, json) in [
        ("aa", "long", "bot_read_tasks", "committed", result(&long)),
        ("aa", "short", "fetch", "committed", result("Two open.")),
        ("aa", "blank", "fetch", "committed", result(" ")),
        ("aa", "broken", "fetch", "committed", "{not json".to_owned()),
        ("aa", "unknown", "fetch", "uncertain", result("No end.")),
        (
            "aa",
            "file",
            "bot_read_attachment",
            "committed",
            result("A file."),
        ),
        (
            "group",
            "theirs",
            "fetch",
            "committed",
            result("Of a group."),
        ),
    ] {
        db.execute(
            "INSERT INTO bot_tool_idempotency (bot_id, conversation_id, pi_tool_call_id, turn_id,
                tool_name, effect_class, args_json, args_hash, status, result_json, updated_at)
             VALUES ('aa', ?1, ?2, 't1', ?3, 'read', '{}', 'hash', ?4, ?5, 7)",
            [conversation, call, tool, status, &json],
        )
        .unwrap();
    }
    rehearse_and_apply(&sample.path, &mut db, &plan).unwrap();
    let kept = rows(
        &db,
        "SELECT call_id, length(summary), substr(summary, 1, 2), substr(summary, -2), created_at
         FROM bot_tool_summaries ORDER BY call_id",
    );
    let text = |text: &str| Value::Text(text.to_owned());
    assert_eq!(
        kept,
        [
            [
                text("long"),
                Value::Integer(1_997),
                text("开头"),
                text("结尾"),
                Value::Integer(7)
            ],
            [
                text("short"),
                Value::Integer(9),
                text("Tw"),
                text("n."),
                Value::Integer(7)
            ],
        ]
    );
}
