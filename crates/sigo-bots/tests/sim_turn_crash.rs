//! Deterministic in-process crash simulation for the durable Bot turn state machine
//! (ADR-0085 section 3.1, `docs/bot-durable-turn-state-machine.md` sections 3-8).
//!
//! Generates arbitrary multi-turn traces with `proptest` + `FakeClock`, replays every
//! `TurnEffect` stream against both an in-memory oracle and a real SQLite WAL `bots.sqlite`
//! store, injects a crash at arbitrary `TurnEffect` boundaries, and calls the real startup
//! reconciliation after each crash while asserting the following invariants:
//! 1. zero silent double-execution (`<= 1` external sink call per `(conversation_id, tool_call_id)`);
//! 2. monotonic taint, and a model context that stays tainted until a clean start;
//! 3. lease discipline and intact non-expired parked decisions;
//! 4. lossless compaction and stale CLI cursor deletion;
//! 5. terminal immutability;
//! 6. one open card for each connection, and no turn that waits on a settled card;
//! 7. SQLite / oracle parity (`needs_you_count`, Decision card CAS version, partial unique index);
//! 8. one Routine hit has at most one conversation and one report;
//! 9. a conversation has at most one turn that runs. Admission keeps this, and the random traces
//!    start turns without it, so the Side boundaries check it where admission left the turns;
//! 10. one operation creates at most one conversation;
//! 11. a turn that waits for a slot still waits after a crash, and the line starts in the same
//!     order: the turns of the owner first, then the others, each as they arrived. The oracle is
//!     the machine of one conversation and knows no slots, so the random traces have no line;
//!     the waiting boundaries check this on a fixed one;
//! 12. a summary that is made behind a turn covers what it covered when it began: no message that came
//!     meanwhile, and no turn that has not ended. Before it is in place a crash leaves no trace of it;
//! 13. a message that came while a turn ran is in the conversation once, and a turn that was cut off
//!     after it was sent to the program keeps it. The joining boundaries check this.
//! 13. a turn that waits for a model is given to one at most once for each wait, whatever crashes and
//!     however many times its end is told (`model_waits.rs`).
//!
//! A message with an Attachment is cut off at every point between its first file and its turn, because
//! the files are outside of SQLite: one message has one set of Attachments, and every file a record.

mod common;

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::time::Duration;

use proptest::prelude::*;
use rusqlite::Connection;
use serde_json::Value;
use sigo_bots::{
    Attachment, AttachmentBytes, AttachmentKind, BotDurableState, CardStatus, CliCursorState,
    ConnectionWait, ConnectionWaitEnd, ConnectionWaitKind, ConstraintCandidate, DecisionCardState,
    ToolCallState, ToolCallStatus, ToolEffect, ToolExecutionResultState, TurnEffect, TurnEvent,
    TurnStatus, apply_effect, compaction_cut, context_tainted_conn, pending_intent_counts,
    reconcile_on_startup, sorted_cards, sorted_tool_calls, sorted_turns, step,
};
use sigo_bots::{BotStore, InsertBotRecord, OwnerChange, TurnStore};
use sigo_store::ensure_private_dir;
use sigo_types::id::{BotId, ConversationId, DecisionCardId, OperationId, ToolCallId, TurnId};
use sigo_types::test_support::PropTier;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use uuid::Uuid;

const BOT_ID: &str = "bot_sim";
const BASE_NOW: i64 = 1_760_000_000_000;
/// Less than the second image costs, so a compaction cuts whenever two turns are done.
const SIM_RETAINED_TOKENS: usize = 4_000;

#[derive(Debug, Clone, Copy)]
enum SimOp {
    SendMessage {
        tainted: bool,
    },
    SteerMessage {
        tainted: bool,
    },
    ToolRead,
    ToolForeman,
    ToolOwnWrite {
        expires_ms: Option<u64>,
    },
    ToolExternalSend {
        expires_ms: Option<u64>,
    },
    ToolCallApproved,
    ToolCallCommitted {
        tainted_output: bool,
    },
    ToolCallReplayExisting,
    AnswerApprove,
    AnswerReject,
    AnswerStaleVersion,
    /// A call to a service whose connection does not work.
    CallNeedsConnection {
        service: u8,
    },
    /// The Bot asks for a service.
    AskForService {
        service: u8,
    },
    EndConnectionWait {
        end: WaitEnd,
    },
    /// The next turn whose card about a connection is settled goes on.
    GoOn,
    /// The call that waited for its connection runs.
    ConnectedCallRuns,
    AdvanceClock {
        advance_ms: u64,
    },
    CompactionRequired,
    CompactionCommit {
        unquoted_candidate: bool,
    },
    /// Both tries of a summary failed. What ends the Runtime before or between them leaves no effect.
    SummaryFailed,
    /// A summary is asked for behind a turn. It is kept in memory alone.
    SummaryBegins,
    /// It is done, and goes in place unless an answer is being written.
    SummaryGoesInPlace,
    StartCleanContext,
    ModelCompleted,
    StopTurn,
    ModelError,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WaitEnd {
    Granted,
    NotNow,
    Withdrawn,
}

fn op_strategy() -> impl Strategy<Value = SimOp> {
    prop_oneof![
        3 => any::<bool>().prop_map(|tainted| SimOp::SendMessage { tainted }),
        2 => any::<bool>().prop_map(|tainted| SimOp::SteerMessage { tainted }),
        2 => Just(SimOp::ToolRead),
        2 => Just(SimOp::ToolForeman),
        3 => prop::option::of(100u64..=900)
            .prop_map(|expires_ms| SimOp::ToolOwnWrite { expires_ms }),
        3 => prop::option::of(100u64..=900)
            .prop_map(|expires_ms| SimOp::ToolExternalSend { expires_ms }),
        2 => Just(SimOp::ToolCallApproved),
        3 => any::<bool>()
            .prop_map(|tainted_output| SimOp::ToolCallCommitted { tainted_output }),
        1 => Just(SimOp::ToolCallReplayExisting),
        2 => Just(SimOp::AnswerApprove),
        2 => Just(SimOp::AnswerReject),
        1 => Just(SimOp::AnswerStaleVersion),
        3 => (0u8..=1).prop_map(|service| SimOp::CallNeedsConnection { service }),
        1 => (0u8..=1).prop_map(|service| SimOp::AskForService { service }),
        3 => prop_oneof![
            2 => Just(WaitEnd::Granted),
            1 => Just(WaitEnd::NotNow),
            1 => Just(WaitEnd::Withdrawn),
        ]
        .prop_map(|end| SimOp::EndConnectionWait { end }),
        3 => Just(SimOp::GoOn),
        2 => Just(SimOp::ConnectedCallRuns),
        2 => (50u64..=700).prop_map(|advance_ms| SimOp::AdvanceClock { advance_ms }),
        1 => Just(SimOp::CompactionRequired),
        2 => any::<bool>().prop_map(|unquoted_candidate| SimOp::CompactionCommit { unquoted_candidate }),
        2 => Just(SimOp::SummaryFailed),
        2 => Just(SimOp::SummaryBegins),
        3 => Just(SimOp::SummaryGoesInPlace),
        1 => Just(SimOp::StartCleanContext),
        2 => Just(SimOp::ModelCompleted),
        1 => Just(SimOp::StopTurn),
        1 => Just(SimOp::ModelError),
    ]
}

fn trace_strategy() -> impl Strategy<Value = Vec<(SimOp, Option<u8>)>> {
    (
        any::<bool>().prop_map(|tainted| SimOp::SendMessage { tainted }),
        prop::collection::vec((op_strategy(), prop::option::of(any::<u8>())), 0..=8),
    )
        .prop_map(|(first, rest)| {
            let mut trace = vec![(first, None)];
            trace.extend(rest);
            trace
        })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StepOutcome {
    Applied,
    Crashed,
    Rejected,
    Skipped,
}

struct SimDriver {
    bot_id: BotId,
    state_dir: PathBuf,
    bot_store: BotStore,
    turn_store: TurnStore,
    inspect: Connection,
    oracle: BotDurableState,
    clock: FakeClock,
    sink: HashMap<(ConversationId, ToolCallId), u32>,
    /// Whether any turn became tainted since the last clean context start.
    untrusted_since_clean_start: bool,
    /// The checkpoint that the summary in the making follows, and the last message it covers.
    summary: Option<(Option<u32>, u32)>,
    next_turn: u32,
    next_call: u32,
    next_op: u32,
    next_text: u32,
}

impl SimDriver {
    async fn new() -> Self {
        let state_dir =
            std::env::temp_dir().join(format!("sigo-sim-turn-crash-{}", Uuid::new_v4()));
        ensure_private_dir(&state_dir).expect("create state dir");
        let bot_store = BotStore::open_in_state_dir(&state_dir)
            .await
            .expect("open bots store");
        bot_store
            .insert_bot_with_opening(InsertBotRecord {
                id: BOT_ID.parse().unwrap(),
                environment_id: "env_sim".parse().unwrap(),
                name: "SimBot".to_owned(),
                preset: "blank".to_owned(),
                avatar_seed: 1,
                avatar_tone: 1,
                responsibility: "Deterministic crash simulation".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                now_ms: BASE_NOW,
                memory_note_count: 0,
                notice_item_id: "item_seed_notice".parse().unwrap(),
                created_notice_text: "Created".to_owned(),
                greeting_item_id: "item_seed_greeting".parse().unwrap(),
                opening_turn_id: "turn_opening".parse().unwrap(),
                opening_text: "Hello!".to_owned(),
                opening_preview: "Hello!".to_owned(),
            })
            .await
            .expect("seed bot");
        let turn_store = TurnStore::new(bot_store.sqlite().clone());
        turn_store
            .upsert_cli_cursor_state(&CliCursorState {
                bot_id: BOT_ID.parse().unwrap(),
                adapter: "sim-adapter-a".to_owned(),
                compaction_epoch: 0,
                cli_session_id: "sess_epoch_0".parse().unwrap(),
                synced_message_count: 1,
                prefix_hash: "hash_epoch_0".to_owned(),
                updated_at: BASE_NOW,
            })
            .await
            .expect("seed cursor epoch 0");
        turn_store
            .upsert_cli_cursor_state(&CliCursorState {
                bot_id: BOT_ID.parse().unwrap(),
                adapter: "sim-adapter-b".to_owned(),
                compaction_epoch: 1,
                cli_session_id: "sess_epoch_1".parse().unwrap(),
                synced_message_count: 2,
                prefix_hash: "hash_epoch_1".to_owned(),
                updated_at: BASE_NOW,
            })
            .await
            .expect("seed cursor epoch 1");
        let mut oracle = turn_store
            .load_bot_durable_state(&BOT_ID.parse().unwrap())
            .await
            .expect("load state")
            .expect("seeded bot state");
        "Sim Mac".clone_into(&mut oracle.computer_name);
        let clock = FakeClock::new(UnixMs(BASE_NOW));
        let db_path = state_dir.join("bots.sqlite");
        let inspect = Connection::open(&db_path).expect("open inspect connection");
        let journal_mode: String = inspect
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("journal mode");
        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
        assert!(
            oracle
                .cli_cursors
                .iter()
                .any(|cursor| cursor.compaction_epoch == 0)
        );
        Self {
            bot_id: BOT_ID.parse().unwrap(),
            state_dir,
            bot_store,
            turn_store,
            inspect,
            oracle,
            clock,
            sink: HashMap::new(),
            untrusted_since_clean_start: false,
            summary: None,
            next_turn: 1,
            next_call: 1,
            next_op: 1,
            next_text: 1,
        }
    }

    fn next_turn_id(&mut self) -> TurnId {
        let id = format!("turn_sim_{}", self.next_turn);
        self.next_turn += 1;
        id.parse().unwrap()
    }

    fn next_op_id(&mut self) -> OperationId {
        let id = format!("op_sim_{}", self.next_op);
        self.next_op += 1;
        id.parse().unwrap()
    }

    fn next_text(&mut self) -> String {
        let n = self.next_text;
        self.next_text += 1;
        if n.is_multiple_of(3) {
            format!("MUST: keep checks deterministic {n}")
        } else {
            format!("message {n}")
        }
    }

    /// The machine does not store Attachments. The store adds them to the item of the message.
    fn attach_an_image(&mut self, turn: &TurnId) {
        let Some(item) = self
            .oracle
            .items
            .iter_mut()
            .find(|item| item.turn_id.as_ref() == Some(turn) && item.kind == "user_message")
        else {
            return;
        };
        let id = format!("att_{turn}");
        self.inspect
            .execute(
                "INSERT INTO bot_attachments (id, bot_id, conversation_id, item_id, position, name,
                     media_type, size, sha256, width, height, bytes, stored_size, created_at)
                 VALUES (?1, ?2, ?2, ?3, 0, 'a.png', 'image/png', 9, ?4, 2, 1, 'kept', 9, 1)",
                [&id, BOT_ID, item.id.as_str(), &"0".repeat(64)],
            )
            .expect("attach an image");
        item.attachments = vec![Attachment {
            id: id.parse().unwrap(),
            name: "a.png".to_owned(),
            media_type: "image/png".to_owned(),
            size: 9,
            kind: AttachmentKind::Image {
                width: 2,
                height: 1,
            },
            bytes: AttachmentBytes::Kept,
            quoted: false,
        }];
    }

    async fn assert_parity(&self) {
        let mut loaded = self
            .turn_store
            .load_bot_durable_state(&self.bot_id)
            .await
            .expect("load durable state")
            .expect("bot state exists");
        loaded.computer_name.clone_from(&self.oracle.computer_name);
        assert_eq!(loaded.bot_id, self.oracle.bot_id);
        assert_eq!(loaded.conversation_id, self.oracle.conversation_id);
        assert_eq!(loaded.conversation_kind, self.oracle.conversation_kind);
        assert_eq!(loaded.bot_name, self.oracle.bot_name);
        assert_eq!(loaded.bot_active, self.oracle.bot_active);
        assert_eq!(loaded.needs_you_count, self.oracle.needs_you_count);
        assert_eq!(
            sorted_turns(&loaded),
            sorted_turns(&self.oracle),
            "turns parity"
        );
        assert_eq!(
            sorted_tool_calls(&loaded),
            sorted_tool_calls(&self.oracle),
            "tool_calls parity"
        );
        assert_eq!(
            sorted_cards(&loaded),
            sorted_cards(&self.oracle),
            "cards parity"
        );
        assert_eq!(
            context_tainted_conn(&self.inspect, &self.oracle.conversation_id).unwrap(),
            self.oracle.context_tainted(),
            "taint parity"
        );
        assert_eq!(
            loaded.compaction_mirror, self.oracle.compaction_mirror,
            "compaction mirror parity"
        );
        assert_eq!(
            loaded.summary_failed_at, self.oracle.summary_failed_at,
            "summary failure parity"
        );
        let mut loaded_cursors = loaded.cli_cursors.clone();
        loaded_cursors.sort_by(|a, b| {
            a.adapter
                .cmp(&b.adapter)
                .then_with(|| a.compaction_epoch.cmp(&b.compaction_epoch))
        });
        let mut oracle_cursors = self.oracle.cli_cursors.clone();
        oracle_cursors.sort_by(|a, b| {
            a.adapter
                .cmp(&b.adapter)
                .then_with(|| a.compaction_epoch.cmp(&b.compaction_epoch))
        });
        assert_eq!(loaded_cursors, oracle_cursors, "cli cursors parity");
        let mut loaded_items = loaded.items.clone();
        loaded_items.sort_by_key(|item| item.seq);
        let mut oracle_items = self.oracle.items.clone();
        oracle_items.sort_by_key(|item| item.seq);
        assert_eq!(loaded_items, oracle_items, "items parity");
        let mut loaded_messages = loaded.turn_messages.clone();
        loaded_messages.sort_by(|a, b| {
            a.turn_id
                .cmp(&b.turn_id)
                .then_with(|| a.seq.cmp(&b.seq))
                .then_with(|| a.id.cmp(&b.id))
        });
        let mut oracle_messages = self.oracle.turn_messages.clone();
        oracle_messages.sort_by(|a, b| {
            a.turn_id
                .cmp(&b.turn_id)
                .then_with(|| a.seq.cmp(&b.seq))
                .then_with(|| a.id.cmp(&b.id))
        });
        assert_eq!(loaded_messages, oracle_messages, "turn messages parity");
        assert_eq!(
            loaded.needs_you_count,
            u32::try_from(
                self.oracle
                    .cards
                    .iter()
                    .filter(|card| card.status == CardStatus::Pending && card.kind != "setting")
                    .count()
            )
            .unwrap(),
            "needs_you_count parity"
        );
        let expected_pending = self
            .oracle
            .turns
            .iter()
            .any(|turn| turn.progress.status.holds_lease() || self.waits_on_settled_card(turn));
        assert_eq!(
            loaded.has_pending_durable_work(),
            expected_pending,
            "lease discipline"
        );
        assert_eq!(
            self.bot_store
                .has_pending_durable_work()
                .await
                .expect("store pending durable work"),
            expected_pending,
            "BotStore::has_pending_durable_work matches lease discipline"
        );
        for turn in &loaded.turns {
            if turn.progress.status == TurnStatus::ParkedDecision {
                let card = turn.progress.parked_card_id.as_ref();
                let card = card.and_then(|id| loaded.card(id)).expect("parked card");
                assert!(
                    card.status == CardStatus::Pending
                        || card.kind == "connector"
                        || (card.kind == "guardrail" && card.status == CardStatus::Answered),
                    "turn {} waits on a settled card",
                    turn.progress.id
                );
            }
        }
        let index_count: i64 = self
            .inspect
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name = 'bot_decision_cards_pending_intent_idx'",
                [],
                |row| row.get(0),
            )
            .expect("index query");
        assert_eq!(
            index_count, 1,
            "pending-intent partial unique index missing"
        );
        let mut stmt = self
            .inspect
            .prepare(
                "SELECT conversation_id, intent_hash FROM bot_decision_cards
                 WHERE status = 'pending'
                 GROUP BY conversation_id, intent_hash
                 HAVING COUNT(*) > 1",
            )
            .expect("prepare duplicate query");
        let duplicates: Vec<(String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("duplicate rows")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect duplicates");
        assert!(
            duplicates.is_empty(),
            "duplicate pending intents: {duplicates:?}"
        );
        let oracle_duplicates: Vec<_> = pending_intent_counts(&self.oracle)
            .into_iter()
            .filter(|(_, count)| *count > 1)
            .collect();
        assert!(
            oracle_duplicates.is_empty(),
            "oracle duplicate pending intents: {oracle_duplicates:?}"
        );
        let expected_counts = pending_intent_counts(&self.oracle);
        let mut pending_stmt = self
            .inspect
            .prepare(
                "SELECT conversation_id, intent_hash FROM bot_decision_cards WHERE status = 'pending'",
            )
            .expect("prepare pending query");
        let sqlite_counts: Vec<(ConversationId, String)> = pending_stmt
            .query_map([], |row| Ok((sigo_store::row_id(row, 0)?, row.get(1)?)))
            .expect("pending rows")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect pending");
        let mut sqlite_map: HashMap<(ConversationId, String), usize> = HashMap::new();
        for key in sqlite_counts {
            *sqlite_map.entry(key).or_insert(0) += 1;
        }
        assert_eq!(sqlite_map, expected_counts, "pending intent parity");
    }

    fn terminal_snapshot(&self) -> BTreeMap<TurnId, sigo_bots::TurnState> {
        let mut map = BTreeMap::new();
        for turn in &self.oracle.turns {
            if turn.progress.status.is_terminal() {
                assert!(
                    turn.progress.finished_at.is_some(),
                    "terminal turn missing finished_at"
                );
                map.insert(turn.progress.id.clone(), turn.clone());
            }
        }
        map
    }

    fn apply_oracle_checked(&mut self, effect: &TurnEffect) {
        let terminal_before = self.terminal_snapshot();
        let taint_before: BTreeMap<TurnId, bool> = self
            .oracle
            .turns
            .iter()
            .map(|turn| (turn.progress.id.clone(), turn.progress.tainted))
            .collect();
        let mirror_taint_before = self
            .oracle
            .compaction_mirror
            .as_ref()
            .is_some_and(|mirror| mirror.tainted);
        let items_before = self.oracle.items.clone();
        let epoch_before = self
            .oracle
            .compaction_mirror
            .as_ref()
            .map(|mirror| mirror.compaction_epoch);
        let through_before = self
            .oracle
            .compaction_mirror
            .as_ref()
            .map_or(0, |mirror| mirror.compacted_through_seq);

        if let TurnEffect::ExecuteTool {
            bot_id, call_id, ..
        } = effect
        {
            let count = self
                .sink
                .entry((ConversationId::owner(bot_id), call_id.clone()))
                .or_insert(0);
            *count += 1;
            assert!(
                *count <= 1,
                "silent double execution for ({bot_id}, {call_id}): {count}"
            );
        }
        if let TurnEffect::CommitCompactionCheckpoint { record, .. } = effect {
            match epoch_before {
                Some(prev) => assert_eq!(
                    record.compaction_epoch,
                    prev + 1,
                    "compaction epoch must advance strictly by one"
                ),
                None => assert_eq!(record.compaction_epoch, 1, "first compaction epoch"),
            }
        }

        let mirror_before = self.oracle.compaction_mirror.clone();
        apply_effect(&mut self.oracle, effect);
        if matches!(effect, TurnEffect::RecordSummaryFailure { .. }) {
            assert_eq!(
                self.oracle.compaction_mirror, mirror_before,
                "a failed summary replaced the one before"
            );
            assert!(self.oracle.summary_failed_at.is_some());
        }
        let clean_start = matches!(effect, TurnEffect::StartCleanContext { .. });
        if clean_start {
            self.untrusted_since_clean_start = false;
            assert!(self.oracle.cli_cursors.is_empty(), "old CLI session kept");
        }
        if self
            .oracle
            .turns
            .iter()
            .any(|turn| turn.progress.tainted && taint_before.get(&turn.progress.id) != Some(&true))
        {
            self.untrusted_since_clean_start = true;
        }

        for (turn_id, before) in &terminal_before {
            let after = self
                .oracle
                .turn(turn_id)
                .expect("terminal turn disappeared");
            assert_eq!(after, before, "terminal turn {turn_id} was mutated");
        }
        for turn in &self.oracle.turns {
            if turn.progress.status.is_terminal() {
                assert!(
                    turn.progress.finished_at.is_some(),
                    "terminal turn {} missing finished_at",
                    turn.progress.id
                );
            }
        }
        for (turn_id, tainted) in &taint_before {
            if *tainted {
                let after = self
                    .oracle
                    .turn(turn_id)
                    .is_some_and(|turn| turn.progress.tainted);
                assert!(after, "taint cleared on turn {turn_id}");
            }
        }
        if mirror_taint_before && !clean_start {
            assert!(
                self.oracle
                    .compaction_mirror
                    .as_ref()
                    .is_some_and(|mirror| mirror.tainted),
                "compaction mirror taint cleared"
            );
        }
        assert!(
            self.oracle.items.len() >= items_before.len(),
            "conversation items must be append-only"
        );
        for (index, item) in items_before.iter().enumerate() {
            assert_eq!(
                self.oracle.items.get(index),
                Some(item),
                "conversation items must never be deleted or rewritten"
            );
        }
        for pair in self.oracle.items.windows(2) {
            assert!(
                pair[0].seq < pair[1].seq,
                "conversation item seq must strictly increase"
            );
        }
        if let TurnEffect::CommitCompactionCheckpoint { record, .. } = effect {
            assert_eq!(
                self.oracle.summary_failed_at, None,
                "a failure outlived the next summary"
            );
            assert!(
                self.oracle
                    .cli_cursors
                    .iter()
                    .all(|cursor| cursor.compaction_epoch >= record.compaction_epoch),
                "stale CLI cursors must be deleted atomically on epoch advance"
            );
            let cut = items_before.iter().filter(|item| {
                item.seq > through_before && item.seq <= record.compacted_through_seq
            });
            let left: Vec<_> = cut.flat_map(|item| &item.attachments).collect();
            for one in left.iter().rev().take(20) {
                assert!(
                    record.summary.contains(&format!("id {}", one.id)),
                    "an image left the context without its name: {}",
                    record.summary
                );
            }
            if record
                .constraints
                .iter()
                .any(|entry| entry.source_quote == "fabricated-quote-not-present-in-transcript")
            {
                panic!("unverified candidate survived compaction");
            }
            assert!(
                record
                    .constraints
                    .iter()
                    .all(|entry| entry.verified && !entry.source_quote.trim().is_empty()),
                "all compaction constraints must be verbatim verified"
            );
        }
    }

    async fn apply_effect_checked(&mut self, effect: &TurnEffect) {
        self.apply_oracle_checked(effect);
        self.turn_store
            .apply_turn_effect(effect)
            .await
            .expect("apply effect to SQLite");
        self.assert_parity().await;
    }

    async fn crash_and_reconcile(&mut self) {
        self.summary = None;
        let now = self.clock.now();
        let parked_before: Vec<(TurnId, DecisionCardId, u32, Option<i64>)> = self
            .oracle
            .turns
            .iter()
            .filter(|turn| turn.progress.status == TurnStatus::ParkedDecision)
            .filter_map(|turn| {
                let card_id = turn.progress.parked_card_id.clone()?;
                let card = self.oracle.card(&card_id)?;
                let expires_at = card.expires_at;
                (card.status == CardStatus::Pending).then_some((
                    turn.progress.id.clone(),
                    card_id,
                    card.version,
                    expires_at,
                ))
            })
            .collect();
        let taint_before: BTreeMap<TurnId, bool> = self
            .oracle
            .turns
            .iter()
            .map(|turn| (turn.progress.id.clone(), turn.progress.tainted))
            .collect();
        let mirror_taint_before = self
            .oracle
            .compaction_mirror
            .as_ref()
            .is_some_and(|mirror| mirror.tainted);

        // Real SQLite startup reconciliation runs independently.
        let report = self
            .turn_store
            .reconcile_on_startup(now.0, "Sim Mac")
            .await
            .expect("startup reconciliation");

        // In-memory oracle reconciliation derives from the pure function.
        let effects = reconcile_on_startup(self.oracle.clone(), now);
        let mut expected_expired = Vec::new();
        let mut expected_interrupted = Vec::new();
        let mut expected_uncertain = Vec::new();
        for effect in &effects {
            match effect {
                TurnEffect::ExpireDecisionCard { card, .. } => {
                    expected_expired.push(card.id.clone());
                }
                TurnEffect::InterruptTurn {
                    turn,
                    uncertain_tool_calls,
                    ..
                } => {
                    expected_interrupted.push(turn.id.clone());
                    for call in uncertain_tool_calls {
                        expected_uncertain.push((call.call_id.clone(), call.tool_name.clone()));
                    }
                }
                _ => {}
            }
            self.apply_oracle_checked(effect);
        }
        assert_eq!(
            report.expired_cards, expected_expired,
            "expired card report"
        );
        assert_eq!(
            report.interrupted_turns, expected_interrupted,
            "interrupted turn report"
        );
        assert_eq!(
            report.uncertain_tools, expected_uncertain,
            "uncertain tool report"
        );
        let parked_after: Vec<TurnId> = self
            .oracle
            .turns
            .iter()
            .filter(|turn| turn.progress.status == TurnStatus::ParkedDecision)
            .map(|turn| turn.progress.id.clone())
            .collect();
        assert_eq!(
            report.preserved_parked_turns, parked_after,
            "preserved parked turn report"
        );

        // SQLite / oracle parity after independent reconciliation.
        self.assert_parity().await;

        // Invariant 3: non-expired parked turns and their cards survive crashes intact.
        for (turn_id, card_id, version, expires_at) in parked_before {
            if expires_at.is_none_or(|expired_at| expired_at > now.0) {
                let turn = self
                    .oracle
                    .turn(&turn_id)
                    .expect("parked turn disappeared after crash");
                assert_eq!(turn.progress.status, TurnStatus::ParkedDecision);
                assert_eq!(turn.progress.parked_card_id.as_ref(), Some(&card_id));
                let card = self
                    .oracle
                    .card(&card_id)
                    .expect("parked card disappeared after crash");
                assert_eq!(card.status, CardStatus::Pending);
                assert_eq!(card.version, version);
            }
        }
        assert!(
            !self
                .oracle
                .turns
                .iter()
                .any(|turn| turn.progress.status == TurnStatus::ParkedDecision
                    && turn.progress.parked_card_id.is_none()),
            "parked turn lost its card id"
        );

        // Taint never clears across crash/restart reconciliation.
        for (turn_id, tainted) in &taint_before {
            if *tainted {
                assert!(
                    self.oracle
                        .turn(turn_id)
                        .is_some_and(|turn| turn.progress.tainted),
                    "taint cleared across crash on {turn_id}"
                );
            }
        }
        if mirror_taint_before {
            assert!(
                self.oracle
                    .compaction_mirror
                    .as_ref()
                    .is_some_and(|mirror| mirror.tainted),
                "compaction mirror taint cleared across crash"
            );
        }

        // Invariant 1: replaying an interrupted uncertain tool returns outcome_unknown, never
        // re-executes, and stays uncertain.
        let uncertain: Vec<ToolCallState> = self
            .oracle
            .tool_calls
            .iter()
            .filter(|call| call.status == ToolCallStatus::Uncertain)
            .cloned()
            .collect();
        for call in uncertain {
            let args: Value = serde_json::from_str(&call.args_json).unwrap_or(Value::Null);
            let event = TurnEvent::ToolCall {
                turn_id: call.turn_id.clone(),
                call_id: call.call_id.clone(),
                tool_name: call.tool_name.clone(),
                effect: call.effect,
                args,
                approved_for_call: false,
                expires_at: None,
            };
            let sink_before = self.sink.clone();
            let (_, replay_effects) = step(self.oracle.clone(), event, now)
                .expect("replay of interrupted tool must succeed");
            assert!(
                !replay_effects
                    .iter()
                    .any(|effect| matches!(effect, TurnEffect::ExecuteTool { .. })),
                "replayed uncertain tool must never re-execute"
            );
            assert!(
                replay_effects
                    .iter()
                    .any(|effect| matches!(effect, TurnEffect::RecordToolOutcomeUnknown { .. })),
                "replayed uncertain tool must return outcome_unknown"
            );
            for effect in &replay_effects {
                self.apply_effect_checked(effect).await;
            }
            assert_eq!(
                self.sink, sink_before,
                "sink changed during uncertain replay"
            );
            let updated = self
                .oracle
                .tool_call(&self.bot_id, &call.call_id)
                .expect("replayed tool call exists");
            assert_eq!(updated.status, ToolCallStatus::Uncertain);
            let code = updated
                .result
                .as_ref()
                .and_then(|result| result.details.as_ref())
                .and_then(|details| details.get("code"))
                .and_then(Value::as_str);
            assert_eq!(code, Some("outcome_unknown"));
        }
    }

    async fn execute_event(&mut self, event: TurnEvent, crash_pick: Option<u8>) -> StepOutcome {
        let sink_before = self.sink.clone();
        let gate_check = match &event {
            TurnEvent::ToolCall {
                turn_id,
                call_id,
                effect,
                approved_for_call,
                ..
            } if !approved_for_call && self.oracle.tool_call(&self.bot_id, call_id).is_none() => {
                let must_park = *effect == ToolEffect::ExternalSend
                    || (*effect == ToolEffect::OwnWrite && self.untrusted_since_clean_start);
                self.oracle
                    .turn(turn_id)
                    .map(|_| (must_park, call_id.clone()))
            }
            _ => None,
        };

        let result = step(self.oracle.clone(), event, self.clock.now());
        let Ok((next, effects)) = result else {
            assert_eq!(self.sink, sink_before, "rejected event changed sink");
            return StepOutcome::Rejected;
        };
        if let Some((must_park, ref call_id)) = gate_check {
            assert_eq!(
                effects
                    .iter()
                    .any(|effect| matches!(effect, TurnEffect::ParkTurn { .. })),
                must_park,
                "only external_send and own_write in an untrusted context park: {call_id}"
            );
            assert_eq!(
                effects
                    .iter()
                    .any(|effect| matches!(effect, TurnEffect::ExecuteTool { .. })),
                !must_park,
                "a tool call executes exactly when it does not park: {call_id}"
            );
        }
        let crash_at = crash_pick.map(|pick| usize::from(pick) % (effects.len() + 1));
        let apply_count = crash_at.unwrap_or(effects.len());
        for effect in &effects[..apply_count] {
            self.apply_effect_checked(effect).await;
        }
        if crash_at.is_some() {
            self.crash_and_reconcile().await;
            StepOutcome::Crashed
        } else {
            assert_eq!(self.oracle, next, "pure next snapshot mismatch");
            StepOutcome::Applied
        }
    }

    fn latest_turn_with_status(&self, statuses: &[TurnStatus]) -> Option<TurnId> {
        let mut turns: Vec<&sigo_bots::TurnState> = self
            .oracle
            .turns
            .iter()
            .filter(|turn| statuses.contains(&turn.progress.status))
            .collect();
        turns.sort_by(|a, b| {
            a.origin
                .started_at
                .cmp(&b.origin.started_at)
                .then_with(|| a.progress.id.cmp(&b.progress.id))
        });
        turns.last().map(|turn| turn.progress.id.clone())
    }

    fn first_pending_guardrail(&self) -> Option<DecisionCardState> {
        let mut cards: Vec<&DecisionCardState> = self
            .oracle
            .cards
            .iter()
            .filter(|card| card.kind == "guardrail" && card.status == CardStatus::Pending)
            .collect();
        cards.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        cards.first().map(|card| (*card).clone())
    }

    async fn run_op(&mut self, op: SimOp, crash_pick: Option<u8>) -> StepOutcome {
        let now_ms = self.clock.now().0;
        match op {
            SimOp::SendMessage { tainted } => {
                let turn_id = self.next_turn_id();
                let operation_id = self.next_op_id();
                let text = self.next_text();
                let display_text = if tainted {
                    format!("<untrusted_content nonce=\"sim\">{text}</untrusted_content>")
                } else {
                    text.clone()
                };
                let event = TurnEvent::SendMessage {
                    turn_id: turn_id.clone(),
                    operation_id,
                    display_text,
                    prompt_text: text,
                    tainted,
                    taint_source: tainted.then(|| "webhook:sim".to_owned()),
                };
                let outcome = self.execute_event(event, crash_pick).await;
                self.attach_an_image(&turn_id);
                outcome
            }
            SimOp::SteerMessage { tainted } => {
                let turn_id = self.next_turn_id();
                let operation_id = self.next_op_id();
                let text = self.next_text();
                let event = TurnEvent::SteerMessage {
                    turn_id,
                    operation_id,
                    display_text: text.clone(),
                    prompt_text: text,
                    tainted,
                    taint_source: tainted.then(|| "webhook:steer".to_owned()),
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::ToolRead => {
                self.run_new_tool_call("read_file", ToolEffect::Read, None, crash_pick)
                    .await
            }
            SimOp::ToolOwnWrite { expires_ms } => {
                self.run_new_tool_call(
                    "bot_update_memory",
                    ToolEffect::OwnWrite,
                    expires_ms,
                    crash_pick,
                )
                .await
            }
            SimOp::ToolExternalSend { expires_ms } => {
                self.run_new_tool_call(
                    "sim_external_send",
                    ToolEffect::ExternalSend,
                    expires_ms,
                    crash_pick,
                )
                .await
            }
            SimOp::ToolForeman => {
                self.run_new_tool_call("bot_restart_task", ToolEffect::Foreman, None, crash_pick)
                    .await
            }
            SimOp::ToolCallApproved => {
                let mut calls: Vec<ToolCallState> = self
                    .oracle
                    .tool_calls
                    .iter()
                    .filter(|call| {
                        call.status == ToolCallStatus::Parked
                            && self
                                .oracle
                                .turn(&call.turn_id)
                                .is_some_and(|turn| turn.progress.status == TurnStatus::Running)
                            && call.card_id.as_ref().is_some_and(|card_id| {
                                self.oracle.card(card_id).is_some_and(|card| {
                                    card.status == CardStatus::Answered
                                        && card
                                            .answer
                                            .as_ref()
                                            .and_then(|answer| answer.get("decision"))
                                            .and_then(Value::as_str)
                                            == Some("approve")
                                })
                            })
                    })
                    .cloned()
                    .collect();
                calls.sort_by(|a, b| {
                    a.updated_at
                        .cmp(&b.updated_at)
                        .then_with(|| a.call_id.cmp(&b.call_id))
                });
                let Some(call) = calls.last().cloned() else {
                    return StepOutcome::Skipped;
                };
                if let Some(crash_at) = crash_pick {
                    // Inject a crash before processing the approval execution when requested.
                    if crash_at == 255 {
                        self.crash_and_reconcile().await;
                        return StepOutcome::Crashed;
                    }
                }
                let args: Value = serde_json::from_str(&call.args_json).unwrap_or(Value::Null);
                let event = TurnEvent::ToolCall {
                    turn_id: call.turn_id,
                    call_id: call.call_id,
                    tool_name: call.tool_name,
                    effect: call.effect,
                    args,
                    approved_for_call: true,
                    expires_at: None,
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::ToolCallCommitted { tainted_output } => {
                let mut calls: Vec<ToolCallState> = self
                    .oracle
                    .tool_calls
                    .iter()
                    .filter(|call| call.status == ToolCallStatus::InFlight)
                    .cloned()
                    .collect();
                calls.sort_by(|a, b| {
                    a.updated_at
                        .cmp(&b.updated_at)
                        .then_with(|| a.call_id.cmp(&b.call_id))
                });
                let Some(call) = calls.last().cloned() else {
                    return StepOutcome::Skipped;
                };
                let event = TurnEvent::ToolCallCommitted {
                    turn_id: call.turn_id,
                    call_id: call.call_id.clone(),
                    tool_name: call.tool_name,
                    result: ToolExecutionResultState {
                        text: format!("result for {}", call.call_id),
                        is_error: false,
                        details: Some(serde_json::json!({ "tainted": tainted_output })),
                    },
                    tainted_output,
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::ToolCallReplayExisting => {
                let mut calls: Vec<ToolCallState> = self.oracle.tool_calls.clone();
                calls.sort_by(|a, b| a.call_id.cmp(&b.call_id));
                let Some(call) = calls.last().cloned() else {
                    return StepOutcome::Skipped;
                };
                let args: Value = serde_json::from_str(&call.args_json).unwrap_or(Value::Null);
                let event = TurnEvent::ToolCall {
                    turn_id: call.turn_id,
                    call_id: call.call_id,
                    tool_name: call.tool_name,
                    effect: call.effect,
                    args,
                    approved_for_call: false,
                    expires_at: None,
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::AnswerApprove | SimOp::AnswerReject => {
                let Some(card) = self.first_pending_guardrail() else {
                    return StepOutcome::Skipped;
                };
                let decision = if matches!(op, SimOp::AnswerApprove) {
                    "approve"
                } else {
                    "reject"
                };
                let answer = if decision == "approve" {
                    serde_json::json!({ "decision": "approve" })
                } else {
                    serde_json::json!({ "decision": "reject", "note": "sim decline" })
                };
                let event = TurnEvent::AnswerDecision {
                    card_id: card.id,
                    expected_version: card.version,
                    answer,
                    answered_by: "sim-device".to_owned(),
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::AnswerStaleVersion => {
                let Some(card) = self.first_pending_guardrail() else {
                    return StepOutcome::Skipped;
                };
                let event = TurnEvent::AnswerDecision {
                    card_id: card.id.clone(),
                    expected_version: card.version.saturating_add(1),
                    answer: serde_json::json!({ "decision": "approve" }),
                    answered_by: "sim-device".to_owned(),
                };
                let err = step(self.oracle.clone(), event, self.clock.now())
                    .expect_err("stale Decision card version must be rejected");
                assert!(matches!(
                    err,
                    sigo_bots::TurnError::StaleDecisionVersion { .. }
                ));
                StepOutcome::Rejected
            }
            SimOp::CallNeedsConnection { service } => {
                self.run_connection_wait(
                    "list_issues",
                    ToolEffect::ExternalSend,
                    service,
                    crash_pick,
                )
                .await
            }
            SimOp::AskForService { service } => {
                self.run_connection_wait(
                    "connectors_request",
                    ToolEffect::Read,
                    service,
                    crash_pick,
                )
                .await
            }
            SimOp::EndConnectionWait { end } => {
                let mut open =
                    self.oracle.cards.iter().filter(|card| {
                        card.kind == "connector" && card.status == CardStatus::Pending
                    });
                let Some(card) = open.next() else {
                    return StepOutcome::Skipped;
                };
                let event = TurnEvent::EndConnectionWait {
                    card_id: card.id.clone(),
                    expected_version: card.version,
                    end: match end {
                        WaitEnd::Granted => ConnectionWaitEnd::Granted,
                        WaitEnd::NotNow => ConnectionWaitEnd::NotNow {
                            answered_by: "sim-device".to_owned(),
                        },
                        WaitEnd::Withdrawn => ConnectionWaitEnd::Withdrawn {
                            reason: "Disconnected.".to_owned(),
                        },
                    },
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::GoOn => {
                let mut waiting = self.oracle.turns.iter();
                let Some(turn) = waiting.find(|turn| self.waits_on_settled_card(turn)) else {
                    return StepOutcome::Skipped;
                };
                let turn_id = turn.progress.id.clone();
                self.execute_event(TurnEvent::GoOn { turn_id }, crash_pick)
                    .await
            }
            SimOp::ConnectedCallRuns => {
                let Some(call) = self.oracle.tool_calls.iter().find(|call| {
                    call.status == ToolCallStatus::Parked
                        && self
                            .oracle
                            .turn(&call.turn_id)
                            .is_some_and(|turn| turn.progress.status == TurnStatus::Running)
                        && call
                            .card_id
                            .as_ref()
                            .and_then(|id| self.oracle.card(id))
                            .is_some_and(|card| card.kind == "connector")
                }) else {
                    return StepOutcome::Skipped;
                };
                let event = TurnEvent::ToolCall {
                    turn_id: call.turn_id.clone(),
                    call_id: call.call_id.clone(),
                    tool_name: call.tool_name.clone(),
                    effect: call.effect,
                    args: serde_json::from_str(&call.args_json).unwrap(),
                    approved_for_call: false,
                    expires_at: None,
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::AdvanceClock { advance_ms } => {
                self.clock.advance(Duration::from_millis(advance_ms));
                let event = TurnEvent::AdvanceClock;
                let before_epoch = self.oracle.cards.len();
                let outcome = self.execute_event(event, crash_pick).await;
                assert!(self.oracle.cards.len() >= before_epoch);
                outcome
            }
            SimOp::CompactionRequired => {
                let Some(turn_id) = self.latest_turn_with_status(&[TurnStatus::Running]) else {
                    return StepOutcome::Skipped;
                };
                let event = TurnEvent::CompactionRequired { turn_id };
                self.execute_event(event, crash_pick).await
            }
            SimOp::CompactionCommit { unquoted_candidate } => {
                let turn_id = self.latest_turn_with_status(&[TurnStatus::Compacting]);
                let candidates = if unquoted_candidate {
                    vec![ConstraintCandidate {
                        id: None,
                        text: "Fabricated rule".to_owned(),
                        source_quote: "fabricated-quote-not-present-in-transcript".to_owned(),
                    }]
                } else {
                    Vec::new()
                };
                let event = TurnEvent::CompactionCommit {
                    turn_id,
                    summary: "Summary of the simulation".to_owned(),
                    through: compaction_cut(&self.oracle, SIM_RETAINED_TOKENS),
                    candidates,
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::SummaryBegins => {
                if self.summary.is_none() {
                    let through = compaction_cut(&self.oracle, SIM_RETAINED_TOKENS);
                    self.summary = Some((self.compaction_epoch(), through));
                }
                StepOutcome::Applied
            }
            SimOp::SummaryGoesInPlace => self.put_summary_in_place(crash_pick).await,
            SimOp::SummaryFailed => {
                self.execute_event(TurnEvent::SummaryFailed, crash_pick)
                    .await
            }
            SimOp::StartCleanContext => {
                self.execute_event(TurnEvent::StartCleanContext, crash_pick)
                    .await
            }
            SimOp::ModelCompleted => {
                let Some(turn_id) = self.latest_turn_with_status(&[TurnStatus::Running]) else {
                    return StepOutcome::Skipped;
                };
                let reply_text = format!("Reply {}", self.next_text());
                let event = TurnEvent::ModelCompleted {
                    turn_id,
                    reply_text,
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::StopTurn => {
                let Some(turn_id) = self
                    .latest_turn_with_status(&[TurnStatus::Running, TurnStatus::ParkedDecision])
                else {
                    return StepOutcome::Skipped;
                };
                let event = TurnEvent::StopTurn {
                    turn_id,
                    partial_text: if now_ms % 2 == 0 {
                        String::new()
                    } else {
                        "partial reply".to_owned()
                    },
                };
                self.execute_event(event, crash_pick).await
            }
            SimOp::ModelError => {
                let Some(turn_id) =
                    self.latest_turn_with_status(&[TurnStatus::Running, TurnStatus::Compacting])
                else {
                    return StepOutcome::Skipped;
                };
                let _ = now_ms;
                let event = TurnEvent::ModelError {
                    turn_id,
                    failure_code: "model_error".to_owned(),
                    summary: "simulated model failure".to_owned(),
                    retry_item_id: None,
                };
                self.execute_event(event, crash_pick).await
            }
        }
    }

    async fn run_new_tool_call(
        &mut self,
        tool_name: &str,
        effect: ToolEffect,
        expires_ms: Option<u64>,
        crash_pick: Option<u8>,
    ) -> StepOutcome {
        let Some(turn_id) = self.latest_turn_with_status(&[TurnStatus::Running]) else {
            return StepOutcome::Skipped;
        };
        let call_id = format!("call_sim_{}", self.next_call).parse().unwrap();
        self.next_call += 1;
        let args = match effect {
            ToolEffect::Read => serde_json::json!({ "path": "src/lib.rs", "n": self.next_call }),
            ToolEffect::OwnWrite => {
                serde_json::json!({ "entry": format!("note {}", self.next_call) })
            }
            ToolEffect::Foreman => serde_json::json!({ "taskId": format!("t{}", self.next_call) }),
            ToolEffect::ExternalSend => {
                serde_json::json!({ "target": "#sim", "body": format!("body {}", self.next_call) })
            }
        };
        let expires_at = expires_ms.map(|ms| self.clock.now().0 + i64::try_from(ms).unwrap());
        let event = TurnEvent::ToolCall {
            turn_id,
            call_id,
            tool_name: tool_name.to_owned(),
            effect,
            args,
            approved_for_call: false,
            expires_at,
        };
        self.execute_event(event, crash_pick).await
    }

    fn waits_on_settled_card(&self, turn: &sigo_bots::TurnState) -> bool {
        turn.progress.status == TurnStatus::ParkedDecision
            && turn
                .progress
                .parked_card_id
                .as_ref()
                .and_then(|id| self.oracle.card(id))
                .is_some_and(|card| card.status != CardStatus::Pending)
    }

    async fn run_connection_wait(
        &mut self,
        tool_name: &str,
        effect: ToolEffect,
        service: u8,
        crash_pick: Option<u8>,
    ) -> StepOutcome {
        let Some(turn_id) = self.latest_turn_with_status(&[TurnStatus::Running]) else {
            return StepOutcome::Skipped;
        };
        let args = serde_json::json!({ "n": self.next_call });
        let event = TurnEvent::WaitForConnection(ConnectionWait {
            turn_id,
            call_id: format!("call_sim_{}", self.next_call).parse().unwrap(),
            tool_name: tool_name.to_owned(),
            effect,
            args,
            kind: if effect == ToolEffect::Read {
                ConnectionWaitKind::Request
            } else {
                ConnectionWaitKind::Call
            },
            intent_hash: format!("connection:{service}"),
            card_payload: serde_json::json!({
                "title": "Linear needs you to sign in again",
                "service": "Linear",
            }),
        });
        self.next_call += 1;
        self.execute_event(event, crash_pick).await
    }

    async fn assert_terminal_rejects_transitions(&mut self) {
        let now = self.clock.now();
        let terminals: Vec<TurnId> = self
            .oracle
            .turns
            .iter()
            .filter(|turn| turn.progress.status.is_terminal())
            .map(|turn| turn.progress.id.clone())
            .collect();
        for turn_id in terminals {
            let events = vec![
                TurnEvent::ToolCall {
                    turn_id: turn_id.clone(),
                    call_id: "call_terminal_probe".parse().unwrap(),
                    tool_name: "read_file".to_owned(),
                    effect: ToolEffect::Read,
                    args: serde_json::json!({ "path": "late" }),
                    approved_for_call: false,
                    expires_at: None,
                },
                TurnEvent::CompactionRequired {
                    turn_id: turn_id.clone(),
                },
                TurnEvent::CompactionCommit {
                    turn_id: Some(turn_id.clone()),
                    candidates: Vec::new(),
                    summary: "late".to_owned(),
                    through: compaction_cut(&self.oracle, SIM_RETAINED_TOKENS),
                },
                TurnEvent::ModelCompleted {
                    turn_id: turn_id.clone(),
                    reply_text: "late".to_owned(),
                },
                TurnEvent::StopTurn {
                    turn_id: turn_id.clone(),
                    partial_text: "late".to_owned(),
                },
                TurnEvent::ModelError {
                    turn_id: turn_id.clone(),
                    failure_code: "model_error".to_owned(),
                    summary: "late".to_owned(),
                    retry_item_id: None,
                },
            ];
            for event in events {
                let err = step(self.oracle.clone(), event, now)
                    .expect_err("terminal turn must reject transitions");
                assert!(
                    matches!(err, sigo_bots::TurnError::TerminalTurn { .. }),
                    "unexpected terminal error: {err:?}"
                );
            }
            let loaded = self
                .turn_store
                .load_bot_durable_state(&self.bot_id)
                .await
                .expect("load")
                .expect("state");
            let turn = loaded
                .turn(&turn_id)
                .expect("terminal turn exists in SQLite");
            assert_eq!(
                turn.progress.status,
                self.oracle.turn(&turn_id).unwrap().progress.status
            );
        }
    }
}

impl Drop for SimDriver {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.state_dir);
    }
}

#[tokio::test]
async fn clock_expires_cards_once_in_deadline_order_and_replays_to_the_same_state() {
    let mut driver = SimDriver::new().await;
    let mut cards = Vec::new();
    for deadline in [400, 200] {
        assert_eq!(
            driver
                .run_op(SimOp::SendMessage { tainted: true }, None)
                .await,
            StepOutcome::Applied
        );
        assert_eq!(
            driver
                .run_new_tool_call("send", ToolEffect::ExternalSend, Some(deadline), None)
                .await,
            StepOutcome::Applied
        );
        cards.push(driver.oracle.cards.last().unwrap().id.clone());
    }

    let snapshot = driver.oracle.clone();
    let prompt = snapshot
        .turns
        .last()
        .unwrap()
        .origin
        .prompt_text
        .as_ref()
        .unwrap()
        .as_ptr();
    let (unchanged, effects) = step(snapshot, TurnEvent::AdvanceClock, driver.clock.now()).unwrap();
    assert_eq!(
        unchanged
            .turns
            .last()
            .unwrap()
            .origin
            .prompt_text
            .as_ref()
            .unwrap()
            .as_ptr(),
        prompt
    );
    assert_eq!(effects.len(), 0);
    assert_eq!(unchanged, driver.oracle);

    let now = UnixMs(BASE_NOW + 500);
    let (next, effects) = step(unchanged, TurnEvent::AdvanceClock, now).unwrap();
    assert_eq!(
        next.turns
            .last()
            .unwrap()
            .origin
            .prompt_text
            .as_ref()
            .unwrap()
            .as_ptr(),
        prompt
    );
    let [
        TurnEffect::ExpireDecisionCard { card: first, .. },
        TurnEffect::ExpireDecisionCard { card: second, .. },
    ] = effects.as_slice()
    else {
        panic!("expected exactly two expirations");
    };
    assert_eq!(first.id, cards[1]);
    assert_eq!(second.id, cards[0]);
    for effect in &effects {
        driver.apply_effect_checked(effect).await;
    }
    assert_eq!(next, driver.oracle);
    assert_eq!(next.needs_you_count, 0);
    assert!(
        next.cards
            .iter()
            .all(|card| card.status == CardStatus::Expired && card.version == 2)
    );
    assert!(
        next.tool_calls
            .iter()
            .all(|call| call.status == ToolCallStatus::Committed)
    );
    assert!(driver.sink.is_empty());
    assert_eq!(step(next, TurnEvent::AdvanceClock, now).unwrap().1.len(), 0);
}

#[tokio::test]
async fn one_card_wakes_every_turn_that_waits_for_the_connection() {
    let send = SimOp::SendMessage { tainted: false };
    let call = SimOp::CallNeedsConnection { service: 0 };
    let applied = StepOutcome::Applied;
    let mut driver = SimDriver::new().await;
    for op in [send, call, send, SimOp::AskForService { service: 0 }] {
        assert_eq!(driver.run_op(op, None).await, applied);
    }
    assert_eq!(driver.oracle.cards.len(), 1);
    assert_eq!(driver.oracle.needs_you_count, 1);

    // The wait is the same after a crash.
    driver.crash_and_reconcile().await;
    let granted = SimOp::EndConnectionWait {
        end: WaitEnd::Granted,
    };
    assert_eq!(driver.run_op(granted, None).await, applied);
    let running = |driver: &SimDriver| {
        let turns = driver.oracle.turns.iter();
        turns
            .filter(|turn| turn.progress.status == TurnStatus::Running)
            .count()
    };
    assert_eq!(driver.oracle.needs_you_count, 0);
    // One goes on. The other still waits for its turn after a crash, and then goes on too.
    assert_eq!(running(&driver), 0);
    assert_eq!(driver.run_op(SimOp::GoOn, None).await, applied);
    assert_eq!(running(&driver), 1);
    assert_eq!(driver.run_op(SimOp::ConnectedCallRuns, None).await, applied);
    driver.crash_and_reconcile().await;
    assert_eq!(running(&driver), 0);
    assert!(driver.oracle.has_pending_durable_work());
    assert_eq!(driver.run_op(SimOp::GoOn, None).await, applied);
    assert_eq!(running(&driver), 1);
    assert_eq!(driver.sink.len(), 1);
    // The request for the service has its answer, and the call does not run again.
    assert_eq!(
        driver.run_op(SimOp::ConnectedCallRuns, None).await,
        StepOutcome::Skipped
    );
}

#[tokio::test]
async fn a_turn_whose_owner_said_not_now_does_not_ask_again() {
    let applied = StepOutcome::Applied;
    let call = SimOp::CallNeedsConnection { service: 0 };
    let mut driver = SimDriver::new().await;
    let not_now = SimOp::EndConnectionWait {
        end: WaitEnd::NotNow,
    };
    for op in [
        SimOp::SendMessage { tainted: false },
        call,
        not_now,
        SimOp::GoOn,
        call,
    ] {
        assert_eq!(driver.run_op(op, None).await, applied);
    }
    assert_eq!(driver.oracle.cards.len(), 1);
    assert!(driver.sink.is_empty());
    let calls = &driver.oracle.tool_calls;
    assert!(
        calls
            .iter()
            .all(|call| call.result.as_ref().is_some_and(|result| result.is_error))
    );

    // Another service, and another message, are another question.
    let other = SimOp::CallNeedsConnection { service: 1 };
    assert_eq!(driver.run_op(other, None).await, applied);
    assert_eq!(driver.oracle.cards.len(), 2);
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: false }, None)
            .await,
        applied
    );
    assert_eq!(driver.run_op(call, None).await, applied);
    assert_eq!(driver.oracle.cards.len(), 3);
}

#[tokio::test]
async fn stopping_one_turn_leaves_the_card_to_the_other_and_a_fresh_start_ends_both() {
    let applied = StepOutcome::Applied;
    let send = SimOp::SendMessage { tainted: true };
    let call = SimOp::CallNeedsConnection { service: 0 };
    let mut driver = SimDriver::new().await;
    for op in [send, call, send, call, SimOp::StopTurn] {
        assert_eq!(driver.run_op(op, None).await, applied);
    }
    assert_eq!(driver.oracle.cards[0].status, CardStatus::Pending);
    assert_eq!(driver.run_op(SimOp::StartCleanContext, None).await, applied);
    assert_eq!(driver.oracle.cards[0].status, CardStatus::Superseded);
    assert_eq!(driver.oracle.needs_you_count, 0);
    assert!(!driver.oracle.context_tainted());
    assert!(
        driver
            .oracle
            .turns
            .iter()
            .all(|turn| turn.progress.status.is_terminal())
    );

    // A guardrail still has to be answered first.
    let approval = SimOp::ToolExternalSend { expires_ms: None };
    for op in [send, approval] {
        assert_eq!(driver.run_op(op, None).await, applied);
    }
    assert_eq!(
        driver.run_op(SimOp::StartCleanContext, None).await,
        StepOutcome::Rejected
    );
}

#[tokio::test]
async fn sim_turn_crash_deterministic_boundaries_and_guardrails() {
    let mut driver = SimDriver::new().await;

    // Send a tainted message; the turn starts tainted and holds the active lease.
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: true }, None)
            .await,
        StepOutcome::Applied
    );
    let turn_id = driver
        .latest_turn_with_status(&[TurnStatus::Running])
        .expect("running turn");
    assert!(driver.oracle.turn(&turn_id).unwrap().progress.tainted);
    assert!(driver.oracle.has_pending_durable_work());

    // Tainted own_write parks behind a single-use guardrail card.
    let call_1 = driver
        .run_new_tool_call("bot_update_memory", ToolEffect::OwnWrite, None, None)
        .await;
    assert_eq!(call_1, StepOutcome::Applied);
    let parked_card = driver.first_pending_guardrail().expect("guardrail card");
    assert_eq!(parked_card.version, 1);
    assert_eq!(
        driver.oracle.turn(&turn_id).unwrap().progress.status,
        TurnStatus::ParkedDecision
    );
    assert!(!driver.oracle.has_pending_durable_work());
    assert!(driver.sink.is_empty());

    // Crash while parked: the non-expired parked decision and card survive intact.
    driver.crash_and_reconcile().await;
    let card_after_crash = driver.oracle.card(&parked_card.id).expect("card survived");
    assert_eq!(card_after_crash.status, CardStatus::Pending);
    assert_eq!(card_after_crash.version, 1);
    assert!(driver.oracle.turn(&turn_id).unwrap().progress.tainted);
    assert!(!driver.oracle.has_pending_durable_work());

    // Stale version is rejected; approval unlocks exactly one execution of this call.
    assert_eq!(
        driver.run_op(SimOp::AnswerStaleVersion, None).await,
        StepOutcome::Rejected
    );
    assert_eq!(
        driver.run_op(SimOp::AnswerApprove, None).await,
        StepOutcome::Applied
    );
    // Crash after the card settles, before the turn claims the slot.
    driver.crash_and_reconcile().await;
    assert_eq!(driver.run_op(SimOp::GoOn, None).await, StepOutcome::Applied);
    let parked_call = driver.oracle.tool_calls[0].clone();
    assert_eq!(parked_call.status, ToolCallStatus::Parked);
    // Approval is bound to the exact (bot_id, tool_call_id, args_hash): changed arguments fail.
    let mismatched_args_event = TurnEvent::ToolCall {
        turn_id: turn_id.clone(),
        call_id: parked_call.call_id.clone(),
        tool_name: parked_call.tool_name.clone(),
        effect: parked_call.effect,
        args: serde_json::json!({ "entry": "different untrusted note" }),
        approved_for_call: true,
        expires_at: None,
    };
    let mismatch_err = step(
        driver.oracle.clone(),
        mismatched_args_event,
        driver.clock.now(),
    )
    .expect_err("approval with changed arguments must fail closed");
    assert!(matches!(
        mismatch_err,
        sigo_bots::TurnError::ApprovalMismatch { .. }
    ));
    assert!(driver.sink.is_empty());
    assert_eq!(
        driver.run_op(SimOp::ToolCallApproved, None).await,
        StepOutcome::Applied
    );
    // Replaying the same tool call again never executes the side effect a second time.
    let replay_after_commit = TurnEvent::ToolCall {
        turn_id: turn_id.clone(),
        call_id: parked_call.call_id.clone(),
        tool_name: parked_call.tool_name.clone(),
        effect: parked_call.effect,
        args: serde_json::from_str(&parked_call.args_json).expect("args json"),
        approved_for_call: false,
        expires_at: None,
    };
    let (_, replay_effects) = step(
        driver.oracle.clone(),
        replay_after_commit,
        driver.clock.now(),
    )
    .expect("committed replay");
    assert!(
        !replay_effects
            .iter()
            .any(|effect| matches!(effect, TurnEffect::ExecuteTool { .. }))
    );
    let executed_once = driver
        .sink
        .get(&(BOT_ID.parse().unwrap(), parked_call.call_id.clone()))
        .copied()
        .unwrap_or(0);
    assert_eq!(executed_once, 1);
    assert_eq!(
        driver
            .run_op(
                SimOp::ToolCallCommitted {
                    tainted_output: false
                },
                None
            )
            .await,
        StepOutcome::Applied
    );
    assert_eq!(
        driver
            .oracle
            .tool_call(&driver.bot_id, &parked_call.call_id)
            .map(|call| call.status),
        Some(ToolCallStatus::Committed)
    );
    // Crash after execution before commit: in_flight becomes uncertain, no re-execution.
    let call_2: ToolCallId = "call_sim_boundary_after_exec".parse().unwrap();
    let tool_event = TurnEvent::ToolCall {
        turn_id: turn_id.clone(),
        call_id: call_2.clone(),
        tool_name: "sim_external_send".to_owned(),
        effect: ToolEffect::ExternalSend,
        args: serde_json::json!({ "target": "#sim", "body": "boundary" }),
        approved_for_call: false,
        expires_at: None,
    };
    assert_eq!(
        driver.execute_event(tool_event, None).await,
        StepOutcome::Applied
    );
    let card_2 = driver
        .first_pending_guardrail()
        .expect("new guardrail card");
    assert_ne!(
        card_2.id, parked_card.id,
        "taint did not escape to a reused card"
    );
    assert_eq!(
        driver.run_op(SimOp::AnswerApprove, None).await,
        StepOutcome::Applied
    );
    assert_eq!(driver.run_op(SimOp::GoOn, None).await, StepOutcome::Applied);
    let approved_event = TurnEvent::ToolCall {
        turn_id: turn_id.clone(),
        call_id: call_2.clone(),
        tool_name: "sim_external_send".to_owned(),
        effect: ToolEffect::ExternalSend,
        args: serde_json::json!({ "target": "#sim", "body": "boundary" }),
        approved_for_call: true,
        expires_at: None,
    };
    // Crash after ExecuteTool (effects: RecordToolInFlight + ExecuteTool, boundary 2).
    assert_eq!(
        driver.execute_event(approved_event, Some(2)).await,
        StepOutcome::Crashed
    );
    assert_eq!(
        driver
            .sink
            .get(&(BOT_ID.parse().unwrap(), call_2.clone()))
            .copied(),
        Some(1),
        "external sink executed exactly once before crash"
    );
    let uncertain_call = driver
        .oracle
        .tool_call(&driver.bot_id, &call_2)
        .expect("uncertain call exists");
    assert_eq!(uncertain_call.status, ToolCallStatus::Uncertain);
    assert_eq!(
        driver.oracle.turn(&turn_id).unwrap().progress.status,
        TurnStatus::Interrupted
    );
    assert!(driver.oracle.turn(&turn_id).unwrap().progress.tainted);

    // Crash during a fresh turn new external call BEFORE ExecuteTool: zero sink calls.
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: false }, None)
            .await,
        StepOutcome::Applied
    );
    let untainted_turn = driver
        .latest_turn_with_status(&[TurnStatus::Running])
        .expect("running turn");
    let before_exec_call: ToolCallId = "call_sim_boundary_before_exec".parse().unwrap();
    let before_event = TurnEvent::ToolCall {
        turn_id: untainted_turn.clone(),
        call_id: before_exec_call.clone(),
        tool_name: "sim_external_send".to_owned(),
        effect: ToolEffect::ExternalSend,
        args: serde_json::json!({ "target": "#sim", "body": "before" }),
        approved_for_call: false,
        expires_at: None,
    };
    assert_eq!(
        driver.execute_event(before_event, None).await,
        StepOutcome::Applied
    );
    let card_3 = driver.first_pending_guardrail().expect("guardrail card");
    assert_eq!(
        driver.run_op(SimOp::AnswerApprove, None).await,
        StepOutcome::Applied
    );
    assert_eq!(driver.run_op(SimOp::GoOn, None).await, StepOutcome::Applied);
    let before_approved = TurnEvent::ToolCall {
        turn_id: untainted_turn,
        call_id: before_exec_call.clone(),
        tool_name: "sim_external_send".to_owned(),
        effect: ToolEffect::ExternalSend,
        args: serde_json::json!({ "target": "#sim", "body": "before" }),
        approved_for_call: true,
        expires_at: None,
    };
    // Boundary 1: RecordToolInFlight applied, crash before ExecuteTool.
    assert_eq!(
        driver.execute_event(before_approved, Some(1)).await,
        StepOutcome::Crashed
    );
    assert!(
        !driver
            .sink
            .contains_key(&(BOT_ID.parse().unwrap(), before_exec_call.clone())),
        "boundary #1 crash must execute zero external calls"
    );
    assert_eq!(
        driver
            .oracle
            .tool_call(&driver.bot_id, &before_exec_call)
            .map(|call| call.status),
        Some(ToolCallStatus::Uncertain)
    );
    let _ = card_3;

    // Compaction crash boundaries before/after atomic commit, with stale cursors and
    // fabricated constraint candidates dropped.
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: false }, None)
            .await,
        StepOutcome::Applied
    );
    assert_eq!(
        driver.run_op(SimOp::CompactionRequired, None).await,
        StepOutcome::Applied
    );
    // Crash before commit (boundary 0): turn remains compacting and reconciles interrupted;
    // mirror/items stay untouched.
    assert_eq!(
        driver
            .run_op(
                SimOp::CompactionCommit {
                    unquoted_candidate: true
                },
                Some(0)
            )
            .await,
        StepOutcome::Crashed
    );
    assert!(driver.oracle.compaction_mirror.is_none());
    // The Runtime ends after the first try failed: nobody knows of it, and nothing is lost.
    let items = driver.oracle.items.len();
    assert_eq!(
        driver.run_op(SimOp::SummaryFailed, Some(0)).await,
        StepOutcome::Crashed
    );
    assert_eq!(driver.oracle.summary_failed_at, None);
    assert!(driver.oracle.items.len() >= items);
    // It ends right after both failed and that was kept.
    assert_eq!(
        driver.run_op(SimOp::SummaryFailed, None).await,
        StepOutcome::Applied
    );
    driver.crash_and_reconcile().await;
    assert!(driver.oracle.summary_failed_at.is_some());
    assert!(driver.oracle.compaction_mirror.is_none());
    assert!(
        driver
            .oracle
            .cli_cursors
            .iter()
            .any(|cursor| cursor.compaction_epoch == 0)
    );

    // Fresh turn compaction commit after barrier succeeds with epoch 1 and deletes epoch 0 cursor.
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: false }, None)
            .await,
        StepOutcome::Applied
    );
    assert_eq!(
        driver.run_op(SimOp::CompactionRequired, None).await,
        StepOutcome::Applied
    );
    assert_eq!(
        driver
            .run_op(
                SimOp::CompactionCommit {
                    unquoted_candidate: true
                },
                None
            )
            .await,
        StepOutcome::Applied
    );
    let mirror = driver
        .oracle
        .compaction_mirror
        .as_ref()
        .expect("compaction mirror");
    assert_eq!(mirror.compaction_epoch, 1);
    assert!(mirror.constraints.iter().all(|entry| entry.verified));
    // The first message is behind the cut, and its image has no other place left in the context.
    assert!(mirror.summary.contains("id att_turn_sim_1\n"));
    assert!(
        driver
            .oracle
            .cli_cursors
            .iter()
            .all(|cursor| cursor.compaction_epoch >= 1),
        "epoch 0 cursor deleted atomically"
    );
    // Crash immediately after commit leaves new checkpoint visible.
    driver.crash_and_reconcile().await;
    assert_eq!(
        driver
            .oracle
            .compaction_mirror
            .as_ref()
            .map(|mirror| mirror.compaction_epoch),
        Some(1)
    );

    // Decision expiry via clock advance.
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: false }, None)
            .await,
        StepOutcome::Applied
    );
    assert_eq!(
        driver
            .run_op(
                SimOp::ToolExternalSend {
                    expires_ms: Some(100)
                },
                None
            )
            .await,
        StepOutcome::Applied
    );
    let expiring = driver.first_pending_guardrail().expect("expiring card");
    assert_eq!(
        driver
            .run_op(SimOp::AdvanceClock { advance_ms: 200 }, None)
            .await,
        StepOutcome::Applied
    );
    let expired = driver.oracle.card(&expiring.id).expect("expired card");
    assert_eq!(expired.status, CardStatus::Expired);
    assert_eq!(expired.version, expiring.version + 1);

    // Stop advances to terminal aborted; terminal turns reject all later transitions.
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: false }, None)
            .await,
        StepOutcome::Applied
    );
    assert_eq!(
        driver.run_op(SimOp::StopTurn, None).await,
        StepOutcome::Applied
    );
    driver.assert_terminal_rejects_transitions().await;
}

#[tokio::test]
async fn sim_turn_crash_model_error_and_reject_do_not_execute() {
    let mut driver = SimDriver::new().await;
    assert_eq!(
        driver
            .run_op(SimOp::SendMessage { tainted: false }, None)
            .await,
        StepOutcome::Applied
    );
    let turn_id = driver
        .latest_turn_with_status(&[TurnStatus::Running])
        .expect("running turn");
    assert!(!driver.oracle.turn(&turn_id).unwrap().progress.tainted);

    // An untrusted tool output latches taint monotonically on the turn.
    assert_eq!(
        driver.run_op(SimOp::ToolRead, None).await,
        StepOutcome::Applied
    );
    assert_eq!(
        driver
            .run_op(
                SimOp::ToolCallCommitted {
                    tainted_output: true
                },
                None
            )
            .await,
        StepOutcome::Applied
    );
    assert!(driver.oracle.turn(&turn_id).unwrap().progress.tainted);

    // Park and reject: side effect executes zero times.
    assert_eq!(
        driver
            .run_op(SimOp::ToolExternalSend { expires_ms: None }, None)
            .await,
        StepOutcome::Applied
    );
    let call = driver
        .oracle
        .tool_calls
        .iter()
        .find(|call| call.effect == ToolEffect::ExternalSend)
        .cloned()
        .expect("external tool call");
    assert_eq!(
        driver.run_op(SimOp::AnswerReject, None).await,
        StepOutcome::Applied
    );
    assert_eq!(driver.run_op(SimOp::GoOn, None).await, StepOutcome::Applied);
    assert!(
        !driver
            .sink
            .contains_key(&(BOT_ID.parse().unwrap(), call.call_id.clone())),
        "rejected tool must not execute"
    );
    assert_eq!(
        driver
            .oracle
            .tool_call(&driver.bot_id, &call.call_id)
            .map(|c| c.status),
        Some(ToolCallStatus::Committed)
    );
    assert_eq!(
        driver.oracle.turn(&turn_id).unwrap().progress.status,
        TurnStatus::Running
    );
    // Taint stays latched after rejection.
    assert!(driver.oracle.turn(&turn_id).unwrap().progress.tainted);

    // Model error settles failed with an Error Decision card and finished_at.
    assert_eq!(
        driver.run_op(SimOp::ModelError, None).await,
        StepOutcome::Applied
    );
    let failed = driver.oracle.turn(&turn_id).unwrap();
    assert_eq!(failed.progress.status, TurnStatus::Failed);
    assert!(failed.progress.finished_at.is_some());
    assert!(
        driver
            .oracle
            .cards
            .iter()
            .any(|card| card.kind == "error" && card.status == CardStatus::Pending),
        "model error opens Error Decision card"
    );
    assert!(!driver.oracle.has_pending_durable_work());
    driver.assert_terminal_rejects_transitions().await;
    let _ = sorted_turns(&driver.oracle);
    let _ = sorted_cards(&driver.oracle);
    let _ = sorted_tool_calls(&driver.oracle);
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]
    #[test]
    fn sim_turn_crash_random_traces_preserve_invariants(trace in trace_strategy()) {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        runtime.block_on(async {
        let mut driver = SimDriver::new().await;
        for (op, crash_pick) in trace {
            let _ = driver.run_op(op, crash_pick).await;
        }
        driver.assert_terminal_rejects_transitions().await;
        driver.assert_parity().await;
        driver.assert_one_conversation_for_each_operation();
        for count in driver.sink.values() {
            prop_assert!(*count <= 1, "silent double execution count {}", count);
        }
        Ok(())
        })?;
    }
}

#[tokio::test]
async fn outside_crash_boundaries_reconcile_independently_with_equal_call_ids() {
    for boundary in 0..=3 {
        let driver = SimDriver::new().await;
        let owner = driver
            .turn_store
            .load_bot_durable_state(&driver.bot_id)
            .await
            .unwrap()
            .unwrap();
        for (room, turn) in [("one", "turn_one"), ("two", "turn_two")] {
            driver.inspect.execute(
                "INSERT INTO bot_conversations (id, bot_id, kind, access_level) VALUES (?1, ?2, 'outside', 'read')",
                [room, BOT_ID],
            ).unwrap();
            driver.inspect.execute(
                "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status, tainted, started_at)
                 VALUES (?1, ?2, ?3, 'op', 'user', 'running', 1, ?4)",
                rusqlite::params![turn, BOT_ID, room, BASE_NOW],
            ).unwrap();
            let conversation = room.parse().unwrap();
            let mut state = driver
                .turn_store
                .load_conversation_state(&conversation)
                .await
                .unwrap()
                .unwrap();
            let events = [
                TurnEvent::ToolCall {
                    turn_id: turn.parse().unwrap(),
                    call_id: "call_0".parse().unwrap(),
                    tool_name: "bot_read_tasks".into(),
                    effect: ToolEffect::Read,
                    args: serde_json::json!({}),
                    approved_for_call: false,
                    expires_at: None,
                },
                TurnEvent::ToolCallCommitted {
                    turn_id: turn.parse().unwrap(),
                    call_id: "call_0".parse().unwrap(),
                    tool_name: "bot_read_tasks".into(),
                    result: ToolExecutionResultState {
                        text: room.into(),
                        is_error: false,
                        details: None,
                    },
                    tainted_output: true,
                },
                TurnEvent::ModelCompleted {
                    turn_id: turn.parse().unwrap(),
                    reply_text: room.into(),
                },
            ];
            let end = if room == "one" { boundary } else { 2 };
            for event in events.into_iter().take(end) {
                let (next, effects) = step(state, event, driver.clock.now()).unwrap();
                for effect in effects {
                    driver.turn_store.apply_turn_effect(&effect).await.unwrap();
                }
                state = next;
            }
        }
        driver
            .turn_store
            .reconcile_on_startup(BASE_NOW + 1, "Sim Mac")
            .await
            .unwrap();
        for (room, turn) in [("one", "turn_one"), ("two", "turn_two")] {
            let state = driver
                .turn_store
                .load_conversation_state(&room.parse().unwrap())
                .await
                .unwrap()
                .unwrap();
            let end = if room == "one" { boundary } else { 2 };
            assert_eq!(
                state.turn(&turn.parse().unwrap()).unwrap().progress.status,
                if end == 3 {
                    TurnStatus::Done
                } else {
                    TurnStatus::Queued
                }
            );
            assert_eq!(state.cards, []);
            assert_eq!(state.tool_calls.len(), usize::from(end > 0));
            if end == 1 {
                assert_eq!(state.tool_calls[0].status, ToolCallStatus::Uncertain);
            }
            if end >= 2 {
                assert_eq!(state.tool_calls[0].result.as_ref().unwrap().text, room);
            }
            assert_eq!(
                state
                    .items
                    .iter()
                    .filter(|item| item.kind == "assistant_message")
                    .count(),
                usize::from(end == 3)
            );
        }
        let after = driver
            .turn_store
            .load_bot_durable_state(&driver.bot_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(after.items, owner.items);
        assert_eq!(after.cards, owner.cards);
        assert_eq!(after.cli_cursors, owner.cli_cursors);
        assert!(!after.context_tainted());
        let again = driver
            .turn_store
            .reconcile_on_startup(BASE_NOW + 2, "Sim Mac")
            .await
            .unwrap();
        assert!(again.interrupted_turns.is_empty() && again.uncertain_tools.is_empty());
    }
}

#[path = "sim_turn_crash/background.rs"]
mod background;
#[path = "sim_turn_crash/joining.rs"]
mod joining;
#[path = "sim_turn_crash/routine.rs"]
mod routine;
/// Runs `future` for `polls` polls and drops it there, as a crash cuts it off.
async fn cut_off<T>(polls: usize, future: impl Future<Output = T>) -> Option<T> {
    let mut future = std::pin::pin!(future);
    let mut left = polls;
    std::future::poll_fn(move |cx| {
        if left == 0 {
            return std::task::Poll::Ready(None);
        }
        left -= 1;
        future.as_mut().poll(cx).map(Some)
    })
    .await
}

fn attachment_files(state_dir: &std::path::Path, bot: &str) -> Vec<String> {
    let dir = state_dir.join("bots").join(bot).join("attachments");
    let mut names: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn a_message_with_an_image_survives_a_crash_at_every_point() {
    use sigo_protocol::bots::v1::{
        BotAvatar, CreateBotRequest, GetBotConversationRequest, NewBotAttachment,
        PutBotAttachmentRequest, SendBotMessageRequest, put_bot_attachment_request::Target,
    };

    let root = std::env::temp_dir().join(format!("sigo-sim-attachment-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let start = async || {
        common::open_state(
            &state_dir,
            "env-sim",
            Some("Sim Mac"),
            &common::FakeActivity::new(),
            Some(common::clock()),
            common::SavedSocket(None),
        )
        .await
    };
    let mut picture = std::io::Cursor::new(Vec::new());
    image::RgbImage::new(9, 7)
        .write_to(&mut picture, image::ImageFormat::Png)
        .unwrap();
    let picture = picture.into_inner();

    let state = start().await;
    let created = state
        .create_bot(CreateBotRequest {
            name: "Ada".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 3, tone: 2 }),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            ..Default::default()
        })
        .await
        .unwrap();
    let bot = created.bot.unwrap().id;
    state.close().await;

    // More polls than the two calls ever need, so that the last rounds end without a crash.
    let mut completed = 0;
    let mut expected = 0;
    for polls in 1..=40 {
        let put = PutBotAttachmentRequest {
            bot_id: bot.clone(),
            target: Some(Target::New(NewBotAttachment {
                conversation_id: bot.clone(),
                operation_id: format!("put-{polls}"),
                name: "shot.png".to_owned(),
            })),
            data: picture.clone(),
        };
        let say = |id: String| SendBotMessageRequest {
            bot_id: bot.clone(),
            conversation_id: bot.clone(),
            operation_id: format!("say-{polls}"),
            attachment_ids: vec![id],
            ..Default::default()
        };
        let state = start().await;
        let crashed = cut_off(polls, async {
            let stored = state.put_attachment(put.clone()).await.unwrap();
            let id = stored.attachment.unwrap().id;
            state.turns.send_message(say(id)).await.unwrap()
        })
        .await;
        completed += usize::from(crashed.is_some());
        state.shutdown();
        state.close().await;

        // Every file has its record, and every record its files.
        let state = start().await;
        let db = Connection::open(state_dir.join("bots.sqlite")).unwrap();
        let mut recorded: Vec<String> = db
            .prepare("SELECT id FROM bot_attachments")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .flat_map(|id| {
                let id = id.unwrap();
                [format!("{id}.model"), format!("{id}.preview"), id]
            })
            .collect();
        recorded.sort();
        assert_eq!(attachment_files(&state_dir, &bot), recorded, "{polls}");

        // The device does not know how far it came, and does both again.
        let stored = state.put_attachment(put).await.unwrap().attachment.unwrap();
        state
            .turns
            .send_message(say(stored.id.clone()))
            .await
            .unwrap();
        expected += 1;
        let read = GetBotConversationRequest {
            bot_id: bot.clone(),
            conversation_id: bot.clone(),
        };
        let items = state.get_bot_conversation(&read).await.unwrap().items;
        let messages: Vec<_> = items
            .iter()
            .filter(|item| item.kind == "user_message")
            .collect();
        assert_eq!(messages.len(), expected, "{polls}");
        assert!(messages.iter().all(|item| item.attachments.len() == 1));
        assert_eq!(messages.last().unwrap().attachments, [stored]);
        assert_eq!(attachment_files(&state_dir, &bot).len(), 3 * expected);
        state.shutdown();
        state.close().await;
    }
    assert!(completed > 0 && completed < 40, "{completed}");
    std::fs::remove_dir_all(root).unwrap();
}

#[path = "sim_turn_crash/model_waits.rs"]
mod model_waits;
#[path = "sim_turn_crash/side.rs"]
mod side;
#[path = "sim_turn_crash/waiting.rs"]
mod waiting;
