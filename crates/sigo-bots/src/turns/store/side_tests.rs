//! What the store promises of Side conversations.

use super::*;
use crate::memory::HeldMemory;
use crate::store::{BotStore, InsertBotRecord};
use sigo_store::ensure_private_dir;
use sigo_types::id::{BotId, ConversationId};
use uuid::Uuid;

mod changes;

pub(super) struct Bench {
    dir: std::path::PathBuf,
    bots: BotStore,
    pub(super) store: TurnStore,
    pub(super) bot: BotId,
}

impl Bench {
    pub(super) async fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-side-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        let bots = BotStore::open_in_state_dir(&dir).await.unwrap();
        let bot: BotId = "bot_1".parse().unwrap();
        bots.insert_bot_with_opening(InsertBotRecord {
            id: bot.clone(),
            environment_id: "env_test".parse().unwrap(),
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar_seed: 1,
            avatar_tone: 1,
            responsibility: String::new(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            now_ms: 1_000,
            memory_note_count: 0,
            notice_item_id: "item_notice".parse().unwrap(),
            created_notice_text: "Created".to_owned(),
            greeting_item_id: "item_greeting".parse().unwrap(),
            opening_turn_id: "turn_greeting".parse().unwrap(),
            opening_text: "Hello!".to_owned(),
            opening_preview: "Hello!".to_owned(),
        })
        .await
        .unwrap();
        let store = TurnStore::new(bots.sqlite().clone());
        Self {
            dir,
            bots,
            store,
            bot,
        }
    }

    pub(super) fn main(&self) -> ConversationId {
        ConversationId::owner(&self.bot)
    }

    pub(super) fn message(
        &self,
        conversation: &str,
        turn: &str,
        opens: bool,
        now_ms: i64,
    ) -> InsertUserTurnInput {
        InsertUserTurnInput {
            unanswerable: Unanswerable::Refuse,
            wanted_at: None,
            opens: opens.then_some(OpenedConversation::Side),
            conversation_id: conversation.parse().unwrap(),
            speaker: None,
            bot_id: self.bot.clone(),
            turn_id: turn.parse().unwrap(),
            operation_id: format!("op_{turn}").parse().unwrap(),
            display_text: format!("About {conversation}"),
            source: crate::MessageSource::TrustedDevice,
            quote: None,
            attachments: crate::attachments::MessageAttachments::default(),
            staged_in: None,
            prompt_text: format!("About {conversation}"),
            tainted: false,
            taint_source: None,
            reply_to_card_id: None,
            reply_to_title: None,
            reply: crate::turns::TurnReply::Always,
            now_ms,
        }
    }

    pub(super) async fn send(&self, input: InsertUserTurnInput) -> InsertUserTurnOutcome {
        match self
            .store
            .insert_user_turn_and_message(input)
            .await
            .unwrap()
        {
            UserTurnAdmission::Accepted(outcome) => *outcome,
            _ => panic!("the message was refused"),
        }
    }

    /// The owner opens `conversation` and the Bot answers.
    async fn talk(&self, conversation: &str, turn: &str, opens: bool, now_ms: i64) {
        self.send(self.message(conversation, turn, opens, now_ms))
            .await;
        self.finish(turn, now_ms + 10).await;
    }

    pub(super) async fn finish(&self, turn: &str, now_ms: i64) {
        self.store
            .settle_turn_done(&self.bot, &turn.parse().unwrap(), "Done.", &[], 10, now_ms)
            .await
            .unwrap()
            .unwrap();
    }

    async fn listed(&self) -> Vec<(String, bool)> {
        self.store
            .owner_conversations(&self.bot)
            .await
            .unwrap()
            .into_iter()
            .map(|listed| (listed.id.to_string(), listed.archived_at.is_some()))
            .collect()
    }

    /// The coding plan session that `conversation` would go on with.
    async fn session(&self, conversation: &ConversationId) -> Option<String> {
        for epoch in 0..3 {
            let cursor = self.store.get_cli_cursor(conversation, "codex", epoch);
            if let Some(cursor) = cursor.await.unwrap() {
                return Some(cursor.cli_session_id.to_string());
            }
        }
        None
    }

    pub(super) async fn close(self) {
        self.bots.close().await;
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_operation_creates_one_conversation_whatever_id_a_repeat_names() {
    let bench = Bench::new().await;
    // The same first message arrives twice at once, and the second names another ID.
    let mut first = bench.message("side_a", "turn_a", true, 2_000);
    let mut second = bench.message("side_b", "turn_b", true, 2_000);
    first.operation_id = "op_first".parse().unwrap();
    second.operation_id = "op_first".parse().unwrap();
    let (first, second) = tokio::join!(bench.send(first), bench.send(second));
    assert_eq!(first.turn.id, second.turn.id);
    assert_eq!(first.user_item.id, second.user_item.id);
    assert_eq!(
        first.user_item.conversation_id,
        second.user_item.conversation_id
    );
    let listed = bench.store.owner_conversations(&bench.bot).await.unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[1].id, first.user_item.conversation_id);
    assert_eq!(listed[1].title, format!("About {}", listed[1].id));
    assert_eq!(
        listed[1].title_source,
        Some(crate::records::TitleSource::FirstWords)
    );
    let sides = bench.store.side_conversations().await.unwrap();
    assert_eq!(sides, [listed[1].id.clone()].into());
    let created = first.user_item.conversation_id.clone();
    let items = bench
        .store
        .sqlite()
        .read_async(move |conn| crate::store::query_items_by_conversation(conn, &created))
        .await
        .unwrap();
    assert_eq!(items.len(), 1);

    // No message opens a conversation under the ID of one that is not a Side conversation.
    let outside: ConversationId = "group".parse().unwrap();
    bench
        .store
        .open_outside(
            &bench.bot,
            &outside,
            "Group".into(),
            "Source".into(),
            crate::OutsideAccess::AnswerOnly,
            1_000,
        )
        .await
        .unwrap();
    for taken in [bench.main().as_str(), "group"] {
        let refused = bench
            .store
            .insert_user_turn_and_message(bench.message(
                taken,
                &format!("turn_{taken}"),
                true,
                2_100,
            ))
            .await
            .unwrap();
        assert!(
            matches!(refused, UserTurnAdmission::WrongConversation),
            "{taken}"
        );
    }
    // A message that opens nothing finds no conversation under an ID that nobody created.
    let unknown = bench
        .store
        .insert_user_turn_and_message(bench.message("side_unknown", "turn_unknown", false, 2_200))
        .await
        .unwrap();
    assert!(!matches!(unknown, UserTurnAdmission::Accepted(_)));
    assert_eq!(bench.listed().await.len(), 2);
    bench.close().await;
}

#[tokio::test]
async fn an_answer_is_unread_until_a_device_has_shown_it() {
    let bench = Bench::new().await;
    let unread = async |since| {
        let replies = bench.store.unread_replies(since).await.unwrap();
        let named = |reply: UnreadReply| (reply.turn_id.to_string(), reply.title);
        replies.into_iter().map(named).collect::<Vec<_>>()
    };
    bench.talk("bot_1", "turn_main", false, 2_000).await;
    bench.talk("side_1", "turn_side", true, 3_000).await;
    // Telegram shows the answer to what was written there.
    let mut chat = bench.message("side_2", "turn_chat", true, 4_000);
    chat.source = crate::MessageSource::ChatAccount {
        label: "Telegram".to_owned(),
    };
    bench.send(chat).await;
    bench.finish("turn_chat", 4_010).await;

    let main = ("turn_main".to_owned(), None);
    let side = ("turn_side".to_owned(), Some("About side_1".to_owned()));
    assert_eq!(unread(0).await, [main, side.clone()]);
    assert_eq!(unread(2_500).await, std::slice::from_ref(&side));

    bench
        .store
        .mark_bot_read(&bench.bot, &bench.main(), u32::MAX, 5_000)
        .await
        .unwrap();
    assert_eq!(unread(0).await, [side]);

    // A message that the turn took in is answered with it, so there is one answer to tell of.
    bench
        .send(bench.message("bot_1", "turn_first", false, 6_000))
        .await;
    bench
        .send(bench.message("bot_1", "turn_joins", false, 6_001))
        .await;
    let first = "turn_first".parse().unwrap();
    let taken = bench.store.take_waiting(&first, 6_002).await.unwrap();
    assert_eq!(taken.len(), 1);
    bench.finish("turn_first", 6_010).await;
    assert_eq!(unread(5_000).await, [("turn_first".to_owned(), None)]);
    bench.close().await;
}

/// Every turn of the Bot reads the titles, and a turn that holds text from outside names nothing.
#[tokio::test]
async fn an_untrusted_first_message_gives_no_title() {
    let bench = Bench::new().await;
    let mut first = bench.message("side_1", "turn_1", true, 2_000);
    first.tainted = true;
    bench.send(first).await;
    let listed = bench.store.owner_conversations(&bench.bot).await.unwrap();
    assert_eq!(listed[1].title, "New conversation");
    bench.close().await;
}

#[tokio::test]
async fn side_conversations_share_three_slots_and_leave_main_its_own() {
    let bench = Bench::new().await;
    for side in 1..=3 {
        let opened = bench
            .send(bench.message(
                &format!("side_{side}"),
                &format!("turn_{side}"),
                true,
                2_000,
            ))
            .await;
        assert_eq!(opened.turn.status, "running", "side_{side}");
    }
    // The fourth waits for a slot, and Main still answers at once.
    let waiting = bench
        .send(bench.message("side_4", "turn_4", true, 2_000))
        .await;
    assert_eq!(waiting.turn.status, "queued");
    let main = bench
        .send(bench.message(bench.main().as_str(), "turn_main", false, 2_000))
        .await;
    assert_eq!(main.turn.status, "running");
    assert!(!main.steered);

    // A conversation has one turn at a time: its next message waits for the one that runs.
    let more = bench
        .send(bench.message("side_1", "turn_more", false, 2_100))
        .await;
    assert_eq!(more.turn.status, "queued");
    assert_eq!(more.turn.during_turn_id.unwrap().as_str(), "turn_1");
    let again = bench
        .send(bench.message(bench.main().as_str(), "turn_main_more", false, 2_100))
        .await;
    assert_eq!(again.turn.status, "queued");
    assert_eq!(again.turn.during_turn_id.unwrap().as_str(), "turn_main");
    let running: Vec<(String, u32)> = bench
        .store
        .sqlite()
        .read_async(|conn| {
            let mut stmt = conn.prepare(
                "SELECT conversation_id, COUNT(*) FROM bot_turns
                 WHERE status = 'running' GROUP BY conversation_id ORDER BY conversation_id",
            )?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
        .unwrap();
    assert_eq!(
        running,
        ["bot_1", "side_1", "side_2", "side_3"].map(|id| (id.to_owned(), 1))
    );
    bench.close().await;
}

#[tokio::test]
async fn a_new_message_brings_an_archived_conversation_back_to_the_top() {
    let bench = Bench::new().await;
    bench.talk("side_a", "turn_a", true, 2_000).await;
    bench.talk("side_b", "turn_b", true, 3_000).await;
    assert_eq!(
        bench.listed().await,
        [("bot_1", false), ("side_b", false), ("side_a", false)]
            .map(|(id, archived)| (id.to_owned(), archived))
    );
    bench
        .store
        .sqlite()
        .write_async(|conn| {
            conn.execute(
                "UPDATE bot_conversations SET archived_at = 3500 WHERE id = 'side_b'",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(
        bench.listed().await,
        [("bot_1", false), ("side_a", false), ("side_b", true)]
            .map(|(id, archived)| (id.to_owned(), archived))
    );
    // An archived conversation does not make the Bot unread.
    let unread = || async {
        bench
            .bots
            .get_bot(&bench.bot)
            .await
            .unwrap()
            .unwrap()
            .unread
    };
    assert!(unread().await);
    bench
        .store
        .mark_bot_read(&bench.bot, &"side_a".parse().unwrap(), u32::MAX, 3_600)
        .await
        .unwrap();
    bench
        .store
        .mark_bot_read(&bench.bot, &bench.main(), u32::MAX, 3_600)
        .await
        .unwrap();
    assert!(!unread().await);

    bench.talk("side_b", "turn_b2", false, 5_000).await;
    assert_eq!(
        bench.listed().await,
        [("bot_1", false), ("side_b", false), ("side_a", false)]
            .map(|(id, archived)| (id.to_owned(), archived))
    );
    bench.close().await;
}

#[tokio::test]
async fn each_conversation_goes_on_with_its_own_session_and_starts_fresh_alone() {
    let bench = Bench::new().await;
    bench.talk("side_a", "turn_a", true, 2_000).await;
    let side: ConversationId = "side_a".parse().unwrap();
    let session = |conversation: &ConversationId, id: &str| CliCursorRecord {
        conversation_id: conversation.clone(),
        bot_id: bench.bot.clone(),
        adapter: "codex".into(),
        compaction_epoch: 0,
        cli_session_id: id.parse().unwrap(),
        synced_message_count: 1,
        prefix_hash: "hash".into(),
        updated_at: 2_100,
        memory: HeldMemory::default(),
    };
    bench
        .store
        .upsert_cli_cursor(
            session(&bench.main(), "main-session"),
            crate::attachments::PicturesSeen::default(),
        )
        .await
        .unwrap();
    bench
        .store
        .upsert_cli_cursor(
            session(&side, "side-session"),
            crate::attachments::PicturesSeen::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        bench.session(&bench.main()).await.as_deref(),
        Some("main-session")
    );
    assert_eq!(bench.session(&side).await.as_deref(), Some("side-session"));

    bench
        .store
        .start_clean_context(&bench.bot, &side, 3_000)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(bench.session(&side).await, None);
    assert_eq!(
        bench.session(&bench.main()).await.as_deref(),
        Some("main-session")
    );

    bench
        .store
        .upsert_cli_cursor(
            session(&side, "side-again"),
            crate::attachments::PicturesSeen::default(),
        )
        .await
        .unwrap();
    bench
        .store
        .start_clean_context(&bench.bot, &bench.main(), 4_000)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(bench.session(&bench.main()).await, None);
    assert_eq!(bench.session(&side).await.as_deref(), Some("side-again"));
    bench.close().await;
}

/// How many turns run in each conversation that has more than one.
async fn crowded(bench: &Bench) -> Vec<(String, u32)> {
    bench
        .store
        .sqlite()
        .read_async(|conn| {
            let mut stmt = conn.prepare(
                "SELECT conversation_id, COUNT(*) FROM bot_turns
                 WHERE status IN ('running', 'compacting')
                 GROUP BY conversation_id HAVING COUNT(*) > 1",
            )?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
        .unwrap()
}

#[tokio::test]
async fn a_bot_is_working_while_it_answers_in_any_conversation() {
    let bench = Bench::new().await;
    let working = || async {
        let [listed] = bench.bots.list_bots().await.unwrap().try_into().unwrap();
        let read = bench.bots.get_bot(&bench.bot).await.unwrap().unwrap();
        assert_eq!(listed.in_progress_count, read.in_progress_count);
        read.in_progress_count
    };
    assert_eq!(working().await, 0);
    bench
        .send(bench.message("side_a", "turn_a", true, 2_000))
        .await;
    assert_eq!(working().await, 1);
    // Its answer in the Side conversation goes on while another one ends.
    bench.talk("side_b", "turn_b", true, 2_100).await;
    assert_eq!(working().await, 1);
    bench
        .store
        .settle_turn_done(
            &bench.bot,
            &"turn_a".parse().unwrap(),
            "Done.",
            &[],
            10,
            2_200,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(working().await, 0);
    bench.close().await;
}

#[tokio::test]
async fn after_a_crash_a_conversation_runs_one_turn_and_a_repeat_opens_nothing() {
    let bench = Bench::new().await;
    let main = bench.main().to_string();
    let first: Vec<_> = ["side_a", "side_b"]
        .iter()
        .map(|side| bench.message(side, &format!("turn_{side}"), true, 2_000))
        .collect();
    let mut opened = Vec::new();
    for message in &first {
        opened.push(bench.send(message.clone()).await);
    }
    bench
        .send(bench.message(&main, "turn_main", false, 2_000))
        .await;
    assert_eq!(crowded(&bench).await, []);

    // Sigo stops with all three turns running, and starts again.
    let report = bench
        .store
        .reconcile_on_startup(3_000, "Test Mac")
        .await
        .unwrap();
    assert_eq!(report.interrupted_turns.len(), 3);
    assert_eq!(crowded(&bench).await, []);

    // The first messages arrive again, one of them under a new ID. Neither opens a conversation
    // or starts a turn.
    for (mut message, opened) in first.into_iter().zip(&opened) {
        if message.conversation_id.as_str() == "side_b" {
            message.conversation_id = "side_b_again".parse().unwrap();
        }
        message.now_ms = 3_100;
        let again = bench.send(message).await;
        assert_eq!(again.turn.id, opened.turn.id);
        assert_eq!(again.user_item.id, opened.user_item.id);
        assert_eq!(
            again.user_item.conversation_id,
            opened.user_item.conversation_id
        );
    }
    assert_eq!(
        bench.listed().await,
        [(main.as_str(), false), ("side_a", false), ("side_b", false)]
            .map(|(id, archived)| (id.to_owned(), archived))
    );

    // Each conversation takes its next message as one new turn. Those that come while it runs wait in
    // one turn together.
    for (conversation, turn) in [
        ("side_a", "next_a"),
        ("side_b", "next_b"),
        (main.as_str(), "next_main"),
    ] {
        let next = bench
            .send(bench.message(conversation, turn, false, 3_200))
            .await;
        assert!(!next.steered, "{conversation}");
        assert_eq!(next.turn.status, "running", "{conversation}");
        let more = bench
            .send(bench.message(conversation, &format!("{turn}_more"), false, 3_300))
            .await;
        assert_eq!(more.turn.status, "queued", "{conversation}");
        assert!(more.user_item.waits && !more.steered, "{conversation}");
        let last = bench
            .send(bench.message(conversation, &format!("{turn}_last"), false, 3_400))
            .await;
        assert!(last.steered, "{conversation}");
        assert_eq!(last.turn.id, more.turn.id);
    }
    assert_eq!(crowded(&bench).await, []);
    bench.close().await;
}

/// ADR-0124: an Attachment is seen in its own conversation only.
#[tokio::test]
async fn another_conversation_reads_the_words_and_nothing_of_what_came_with_them() {
    let bench = Bench::new().await;
    bench.talk("side_a", "turn_a", true, 2_000).await;
    let mut alone = bench.message("side_a", "turn_b", false, 3_000);
    alone.display_text = String::new();
    let alone = bench.send(alone).await.user_item;
    let bot = bench.bot.clone();
    let id = alone.id.clone();
    bench
        .store
        .sqlite()
        .write_async(move |conn| {
            conn.execute(
                "INSERT INTO bot_attachments (id, bot_id, conversation_id, item_id, position, name,
                    media_type, size, sha256, bytes, stored_size, created_at)
                 SELECT 'att_' || seq, bot_id, conversation_id, id, 0, 'secret-plan.log',
                    'application/octet-stream', 4, printf('%064d', 1), 'kept', 4, 5
                 FROM bot_conversation_items WHERE conversation_id = 'side_a'
                   AND kind = 'user_message' AND bot_id = ?1",
                [bot.as_str()],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    // The conversation itself has them.
    let own = bench.store.find_item_by_id(&bench.bot, &id).await.unwrap();
    assert_eq!(own.unwrap().attachments[0].name, "secret-plan.log");

    let side = "side_a".parse().unwrap();
    let part = bench.store.read_part(&bench.bot, &side, None, 8_192);
    let part = part.await.unwrap().unwrap();
    let words: Vec<_> = part.messages.iter().map(|one| one.text.as_str()).collect();
    assert_eq!(words, ["About side_a", "Done."]);
    assert!(!format!("{part:?}").contains("secret-plan"));
    bench.close().await;
}
