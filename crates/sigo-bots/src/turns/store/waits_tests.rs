//! What the store promises of a message that came while a turn ran, when its owner changes it, when that
//! turn takes it in and when that turn meets a limit.

use super::side_tests::Bench;
use super::waits::{PreparedPrompt, WaitingChange};
use crate::MessageAttachments;
use crate::records::{MessageWait, WaitReason};
use sigo_types::id::{ConversationItemId, TurnId};

const LIMIT: WaitReason = WaitReason::Limit {
    coding_plan: None,
    resets_at: None,
};

fn turn(id: &str) -> TurnId {
    id.parse().unwrap()
}

fn prompt(text: &str) -> PreparedPrompt {
    PreparedPrompt {
        content: text.to_owned(),
        tainted: false,
        taint_source: None,
    }
}

fn edit(text: &str) -> WaitingChange {
    WaitingChange::Edit {
        text: text.to_owned(),
        prompt: prompt(text),
    }
}

impl Bench {
    /// Sends a message of the owner to Main. Returns its item.
    async fn says_in_main(&self, turn: &str, at: i64) -> ConversationItemId {
        let message = self.message(self.main().as_str(), turn, false, at);
        self.send(message).await.user_item.id
    }

    /// `false` when it came too late.
    async fn changes(&self, items: &[&ConversationItemId], change: WaitingChange) -> bool {
        let items = items.iter().map(|item| (*item).clone()).collect();
        let changed = self
            .store
            .change_waiting(&self.bot, &self.main(), items, change, 5_000)
            .await;
        changed.unwrap().is_some()
    }

    async fn sent(&self) -> Option<TurnId> {
        let sent = self
            .store
            .send_waiting(&self.main(), &turn("turn_runs"), 6_000)
            .await;
        sent.unwrap().map(|(from, _)| from)
    }

    async fn prompts(&self, of: &str) -> Vec<String> {
        let messages = self.store.list_turn_messages(&self.main(), &turn(of)).await;
        let messages = messages.unwrap().into_iter();
        messages.map(|message| message.content).collect()
    }

    async fn claimed(&self) -> Vec<String> {
        let claimed = self.store.claim_waiting(&self.bot, 9_000).await.unwrap();
        claimed.iter().map(|turn| turn.id.to_string()).collect()
    }

    async fn item(&self, id: &ConversationItemId) -> crate::records::BotConversationItem {
        let item = self.store.owner_message(&self.bot, &self.main(), id).await;
        item.unwrap().unwrap()
    }

    async fn the_wait(&self) -> MessageWait {
        let mut waits = self.store.message_waits(&self.main()).await.unwrap();
        assert_eq!(waits.len(), 1, "one wait holds all that is said");
        waits.remove(0)
    }
}

#[tokio::test]
async fn a_message_that_comes_next_changes_until_it_is_sent_to_the_model() {
    let bench = Bench::new().await;
    bench.says_in_main("turn_runs", 2_000).await;
    let next = bench.says_in_main("turn_next", 3_000).await;
    assert!(bench.item(&next).await.waits);

    // While its words change, the turn that runs does not get it.
    let hold = WaitingChange::StartEdit { until: 99_000 };
    assert!(bench.changes(&[&next], hold).await);
    assert_eq!(bench.sent().await, None);
    assert!(bench.changes(&[&next], edit("Other words")).await);
    assert_eq!(bench.prompts("turn_next").await, ["Other words"]);

    // Taken back, it goes nowhere. Taken up again, it waits for the same turn.
    assert!(bench.changes(&[&next], WaitingChange::Cancel).await);
    assert_eq!(bench.sent().await, None);
    let again = WaitingChange::UndoCancel {
        prompt: prompt("Other words"),
    };
    assert!(bench.changes(&[&next], again).await);

    // From here on its words are fixed, also before the program has confirmed them.
    let from = bench.sent().await.expect("it goes into the turn that runs");
    assert!(bench.item(&next).await.joining);
    for late in [
        WaitingChange::StartEdit { until: 99_000 },
        edit("Too late"),
        WaitingChange::Cancel,
    ] {
        assert!(!bench.changes(&[&next], late).await);
    }
    let runs = turn("turn_runs");
    let taken = bench.store.take_sent(&runs, &from, 7_000).await.unwrap();
    assert_eq!(taken.len(), 1);
    assert!(!bench.changes(&[&next], WaitingChange::Cancel).await);
    assert!(!bench.item(&next).await.joining);
    assert_eq!(
        bench.prompts("turn_runs").await.last().unwrap(),
        "Other words"
    );
    bench.close().await;
}

/// The turn that runs meets its limit with one message that it read, one that was sent to its model and
/// one that waits behind them.
#[tokio::test]
async fn a_turn_that_meets_a_limit_takes_along_what_came_meanwhile_and_goes_on_once() {
    let bench = Bench::new().await;
    let runs = turn("turn_runs");
    let first = bench.says_in_main("turn_runs", 2_000).await;
    let read = bench.says_in_main("turn_read", 2_100).await;
    bench.store.take_waiting(&runs, 2_200).await.unwrap();
    let sent = bench.says_in_main("turn_sent", 2_300).await;
    assert_eq!(bench.sent().await, Some(turn("turn_sent")));
    let last = bench.says_in_main("turn_last", 2_400).await;

    let shown = bench
        .store
        .append_shown_text(&runs, "Half an answer".to_owned());
    shown.await.unwrap();
    let held = bench.store.hold_turn(&runs, LIMIT, 8_000);
    assert!(held.await.unwrap().is_some());
    let wait = bench.the_wait().await;
    let messages: Vec<_> = wait
        .messages
        .iter()
        .map(|message| (&message.id, message.can_edit, message.can_cancel))
        .collect();
    assert_eq!(
        messages,
        [
            (&first, false, true),
            (&read, false, false),
            (&sent, false, false),
            (&last, true, true),
        ]
    );
    assert_eq!(bench.claimed().await, Vec::<String>::new());
    assert!(!bench.changes(&[&sent], WaitingChange::Cancel).await);

    let unread = async || bench.store.unread_replies(0).await.unwrap();
    assert_eq!(unread().await, [], "half an answer is nothing to tell of");

    let settled = bench.store.settle_waits(&bench.bot, None, 8_500);
    settled.await.unwrap();
    assert_eq!(bench.claimed().await, ["turn_runs"]);
    assert_eq!(unread().await, []);
    assert_eq!(bench.claimed().await, Vec::<String>::new());
    let prompts = bench.prompts("turn_runs").await;
    let words = prompts.iter().filter(|one| one.starts_with("About"));
    assert_eq!(words.count(), 4, "each is there once: {prompts:?}");
    assert_eq!(
        prompts
            .iter()
            .filter(|one| *one == "Half an answer")
            .count(),
        1
    );
    bench.finish("turn_runs", 9_000).await;
    let replies = unread().await;
    let told: Vec<_> = replies
        .iter()
        .map(|reply| (reply.turn_id.as_str(), &*reply.text, reply.finished_at))
        .collect();
    assert_eq!(told, [("turn_runs", "Done.", 9_000)]);
    bench.close().await;
}

/// Canceling everything ends the turn with its first message, and the others with it.
#[tokio::test]
async fn all_messages_of_begun_work_can_be_canceled_at_once() {
    let bench = Bench::new().await;
    let runs = turn("turn_runs");
    let first = bench.says_in_main("turn_runs", 2_000).await;
    let read = bench.says_in_main("turn_read", 2_100).await;
    bench.store.take_waiting(&runs, 2_200).await.unwrap();
    let last = bench.says_in_main("turn_last", 2_300).await;
    let shown = bench
        .store
        .append_shown_text(&runs, "Half an answer".to_owned());
    shown.await.unwrap();
    let held = bench.store.hold_turn(&runs, LIMIT, 8_000);
    assert!(held.await.unwrap().is_some());

    let all = [&first, &read, &last];
    assert!(bench.changes(&all, WaitingChange::Cancel).await);
    assert_eq!(bench.store.message_waits(&bench.main()).await.unwrap(), []);
    bench
        .store
        .settle_waits(&bench.bot, None, 8_500)
        .await
        .unwrap();
    assert_eq!(bench.claimed().await, Vec::<String>::new());
    assert_eq!(bench.item(&last).await.kind, super::CANCELED_MESSAGE);
    bench.close().await;
}

/// A message that comes next waits for the model too when the Bot is paused, and then is the next again.
#[tokio::test]
async fn a_message_that_comes_next_does_not_go_into_the_turn_while_the_bot_is_held_back() {
    let bench = Bench::new().await;
    bench.says_in_main("turn_runs", 2_000).await;
    bench.says_in_main("turn_next", 3_000).await;
    let settle = |reason| bench.store.settle_waits(&bench.bot, reason, 4_000);
    settle(Some(LIMIT)).await.unwrap();
    assert_eq!(bench.the_wait().await.messages.len(), 1);
    assert_eq!(bench.sent().await, None);
    settle(None).await.unwrap();
    assert_eq!(bench.sent().await, Some(turn("turn_next")));
    // What was sent waits for nothing but its turn.
    settle(Some(LIMIT)).await.unwrap();
    assert_eq!(bench.store.message_waits(&bench.main()).await.unwrap(), []);
    bench.close().await;
}

/// What another message brought is as untrusted as its words, also in a message that was taken back.
#[tokio::test]
async fn a_message_that_is_taken_up_again_is_as_untrusted_as_before() {
    let bench = Bench::new().await;
    let (bot, main) = (bench.bot.clone(), bench.main());
    let staged = bench.store.sqlite().write_async(move |conn| {
        conn.execute(
            "INSERT INTO bot_attachments (id, bot_id, conversation_id, name, media_type, size, sha256,
                 quoted, bytes, stored_size, created_at)
             VALUES ('att_1', ?1, ?2, 'a.txt', 'text/plain', 1, ?3, 1, 'kept', 1, 1)",
            [bot.as_str(), main.as_str(), &"0".repeat(64)],
        )?;
        Ok(())
    });
    staged.await.unwrap();
    bench.says_in_main("turn_runs", 2_000).await;
    let mut message = bench.message(bench.main().as_str(), "turn_next", false, 3_000);
    message.attachments = MessageAttachments {
        ids: vec!["att_1".parse().unwrap()],
        skipped: Vec::new(),
    };
    let sent = bench.send(message).await;
    assert!(sent.turn.tainted);
    let item = sent.user_item.id;
    assert!(bench.changes(&[&item], WaitingChange::Cancel).await);
    let again = WaitingChange::UndoCancel {
        prompt: prompt("About it"),
    };
    assert!(bench.changes(&[&item], again).await);
    let turn = bench.item(&item).await.turn_id.unwrap();
    let turn = bench.store.get_turn(&turn).await.unwrap().unwrap();
    assert!(turn.tainted);
    assert_eq!(turn.taint_source.as_deref(), Some("quoted_message"));
    bench.close().await;
}

/// Nobody works on a message whose words its owner changes, so the review of its Task does not wait for it.
#[tokio::test]
async fn a_message_about_a_task_holds_up_no_review_while_its_words_change() {
    let bench = Bench::new().await;
    let (bot, task): (_, sigo_types::id::TaskId) = (bench.bot.clone(), "task_1".parse().unwrap());
    let (of_bot, of_task) = (bot.clone(), task.clone());
    let opened = bench
        .store
        .sqlite()
        .write_async(move |conn| super::open_task_tx(conn, &of_bot, &of_task, 1_000));
    let conversation = opened.await.unwrap();
    let through = async || bench.store.is_through_with(&bot, &task).await.unwrap();
    for name in ["turn_runs", "turn_next"] {
        bench
            .send(bench.message(conversation.as_str(), name, false, 2_000))
            .await;
    }
    bench.finish("turn_runs", 3_000).await;
    assert!(!through().await);
    let next = bench.store.messages_of(&turn("turn_next")).await.unwrap();
    let items = vec![next[0].id.clone()];
    let hold = WaitingChange::StartEdit { until: 99_000 };
    let held = bench
        .store
        .change_waiting(&bot, &conversation, items, hold, 3_500);
    assert!(held.await.unwrap().is_some());
    assert!(through().await);
    bench.close().await;
}
