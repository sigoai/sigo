//! A message is admitted, stored, confirmed to the chat app and then given to the Bot (ADR-0119).

use super::*;
use sigo_protocol::bots::v1::{BotSnapshotsServiceClient, GetOutsideConversationRequest};

const NOW: i64 = 1_800_000_000_000;

pub(super) struct Setup {
    pub(super) telegram: FakeTelegram,
    dir: PathBuf,
    clock: Arc<FakeClock>,
    pub(super) model: Arc<dyn ModelAccessPort>,
    brain: tokio::task::JoinHandle<()>,
}

impl Setup {
    pub(super) async fn new() -> Self {
        let (model, brain) = brain(None).await;
        Self {
            telegram: FakeTelegram::start().await,
            dir: std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4())),
            clock: Arc::new(FakeClock::new(UnixMs(NOW))),
            model,
            brain,
        }
    }

    pub(super) fn start(&self) -> Runtime {
        Runtime::start(
            self.dir.clone(),
            &self.telegram,
            Arc::clone(&self.clock),
            Some(Arc::clone(&self.model)),
        )
    }

    /// Another computer with the same model, onto which the Bot has moved, and its directory.
    pub(super) async fn start_moved(
        &self,
        bundle: &sigo_protocol::bots::v1::ImportMigrationRequest,
    ) -> (Runtime, PathBuf) {
        let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
        let runtime = Runtime::start_on(
            dir.clone(),
            &self.telegram,
            Arc::clone(&self.clock),
            Some(Arc::clone(&self.model)),
            "env-destination",
        );
        BotSnapshotsServiceClient::new(runtime.rpc.clone())
            .import_migration(bundle, RpcCallOptions::default())
            .await
            .unwrap();
        (runtime, dir)
    }

    /// Pushes the message and stops the Runtime at the boundary.
    pub(super) async fn crash_at(&self, runtime: Runtime, boundary: Boundary, update: Value) {
        let reached = self.telegram.stop_at(boundary).await;
        self.telegram.push(update).await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .expect("missed the boundary")
            .unwrap();
        if matches!(
            boundary,
            Boundary::BeforeDownload | Boundary::BeforeTurn | Boundary::BotCommitted
        ) {
            // From here on only this computer has the message.
            self.telegram.wait_for_ack().await;
        }
        runtime.stop().await;
    }

    /// Whether the text is anywhere in the database, also in what is not yet checkpointed.
    pub(super) fn on_disk(&self, text: &str) -> bool {
        ["bots.sqlite", "bots.sqlite-wal"].iter().any(|name| {
            std::fs::read(self.dir.join(name)).is_ok_and(|bytes| {
                bytes
                    .windows(text.len())
                    .any(|window| window == text.as_bytes())
            })
        })
    }

    pub(super) async fn end(self, runtime: Runtime) {
        runtime.stop().await;
        self.brain.abort();
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

pub(super) async fn said_by_the_owner(runtime: &Runtime, bot: &str) -> Vec<String> {
    runtime
        .bot(bot)
        .await
        .items
        .into_iter()
        .filter(|item| item.kind == "user_message")
        .map(|item| item.text)
        .collect()
}

/// The owner puts the Bot into a group, or takes it out.
fn membership(update: i64, chat: i64, joined: bool) -> Value {
    let mut event = groups::added(9);
    event["update_id"] = json!(update);
    let member = &mut event["my_chat_member"];
    member["chat"]["id"] = json!(chat);
    if !joined {
        let present = member["new_chat_member"].take();
        member["new_chat_member"] = member["old_chat_member"].take();
        member["old_chat_member"] = present;
    }
    event
}

const CRASHES: [Boundary; 4] = [
    Boundary::BeforeStored,
    Boundary::Stored,
    Boundary::BeforeTurn,
    Boundary::BotCommitted,
];

#[tokio::test]
async fn a_direct_message_has_one_turn_and_one_reply_wherever_the_runtime_stops() {
    for boundary in CRASHES {
        let setup = Setup::new().await;
        let runtime = setup.start();
        let (bot, _, _) = pair(&runtime, &setup.telegram).await;
        setup
            .crash_at(runtime, boundary, message(701, 9, "Only once"))
            .await;
        let runtime = setup.start();
        wait_for_replies(&setup.telegram, 1).await;
        // Telegram can send what it does not know to be confirmed once more.
        setup.telegram.push(message(701, 9, "Only once")).await;
        setup.telegram.push(message(702, 9, "The next one")).await;
        wait_for_replies(&setup.telegram, 2).await;
        runtime.settled(&setup.telegram).await;
        assert_eq!(
            said_by_the_owner(&runtime, &bot).await,
            ["Only once", "The next one"],
            "{boundary:?}"
        );
        assert_eq!(setup.telegram.sent().await.len(), 2, "{boundary:?}");
        setup.end(runtime).await;
    }
}

#[tokio::test]
async fn a_group_message_has_one_conversation_and_one_reply_wherever_the_runtime_stops() {
    for boundary in CRASHES {
        let setup = Setup::new().await;
        let runtime = setup.start();
        let (bot, _, _) = pair(&runtime, &setup.telegram).await;
        setup.telegram.push(groups::added(9)).await;
        runtime.settled(&setup.telegram).await;
        let question = groups::addressed(702, "@ada_bot only once");
        setup.crash_at(runtime, boundary, question.clone()).await;
        let runtime = setup.start();
        wait_for_replies(&setup.telegram, 1).await;
        setup.telegram.push(question).await;
        setup
            .telegram
            .push(groups::addressed(703, "@ada_bot another"))
            .await;
        wait_for_replies(&setup.telegram, 2).await;
        runtime.settled(&setup.telegram).await;
        let answered = setup
            .telegram
            .sent()
            .await
            .iter()
            .map(|sent| sent["reply_parameters"]["message_id"].clone())
            .collect::<Vec<_>>();
        assert_eq!(answered, [702, 703], "{boundary:?}");
        let conversations = runtime.bot(&bot).await.outside_conversations;
        assert_eq!(conversations.len(), 2, "{boundary:?}");
        let mut said = 0;
        for conversation in conversations {
            said += BotsServiceClient::new(runtime.rpc.clone())
                .get_outside_conversation(
                    &GetOutsideConversationRequest {
                        bot_id: bot.clone(),
                        conversation_id: conversation.id,
                    },
                    RpcCallOptions::default(),
                )
                .await
                .unwrap()
                .items
                .iter()
                .filter(|item| item.kind == "user_message")
                .count();
        }
        assert_eq!(said, 2, "{boundary:?}");
        setup.end(runtime).await;
    }
}

#[tokio::test]
async fn a_slow_start_holds_up_no_confirmation_and_a_repeat_starts_nothing() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, &setup.telegram).await;
    setup.telegram.push(groups::added(9)).await;
    runtime.settled(&setup.telegram).await;
    // The first start never ends, as far as this Runtime is concerned.
    let reached = setup.telegram.stop_at(Boundary::BeforeTurn).await;
    setup
        .telegram
        .push(groups::addressed(702, "@ada_bot slow"))
        .await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    for _ in 0..2 {
        setup.telegram.push(message(703, 9, "Direct")).await;
        setup.telegram.push(message(704, 8, "A stranger")).await;
        setup
            .telegram
            .push(groups::addressed(705, "@ada_bot more"))
            .await;
        setup.telegram.wait_for_ack().await;
    }
    setup.telegram.push(membership(706, -200, true)).await;
    setup.telegram.push(membership(707, -200, false)).await;
    setup.telegram.wait_for_ack().await;
    // Only what the same group says next waits for it.
    wait_for_replies(&setup.telegram, 1).await;
    runtime.answered(&bot, 1).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, ["Direct"]);
    let sent = setup.telegram.sent().await;
    assert!(sent.iter().all(|sent| sent["chat_id"] != -100), "{sent:?}");
    assert!(runtime.has_waiting_events());
    runtime.stop().await;

    let runtime = setup.start();
    wait_for_replies(&setup.telegram, 4).await;
    setup.telegram.push(message(703, 9, "Direct")).await;
    runtime.settled(&setup.telegram).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, ["Direct"]);
    let sent = setup.telegram.sent().await;
    let to = |chat: i64| sent.iter().filter(|sent| sent["chat_id"] == chat).count();
    assert_eq!((to(-100), to(9), to(8), sent.len()), (2, 1, 1, 4));
    assert_eq!(runtime.account(&bot).await.groups.len(), 1);
    setup.end(runtime).await;
}

#[tokio::test]
async fn what_is_not_admitted_never_reaches_the_disk() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let account = runtime.submit(&bot, TOKEN).await.unwrap();
    let start = runtime.pair_link(&account.id).await;
    setup
        .telegram
        .push(message(700, 9, "written before pairing"))
        .await;
    setup.telegram.push(message(701, 9, &start)).await;
    setup
        .telegram
        .push(message(702, 8, "written by a stranger"))
        .await;
    setup
        .telegram
        .push(groups::addressed(703, "@ada_bot in an unknown group"))
        .await;
    let mut pending = groups::added(6);
    pending["update_id"] = json!(704);
    setup.telegram.push(pending).await;
    setup
        .telegram
        .push(groups::addressed(705, "@ada_bot in a pending group"))
        .await;
    setup
        .telegram
        .push(groups::addressed(706, "not for the Bot"))
        .await;
    let mut old = message(707, 9, "written two days ago");
    old["message"]["date"] = json!(NOW / 1000 - 172_800);
    setup.telegram.push(old).await;
    setup.telegram.push(message(708, 9, "for the Bot")).await;
    runtime.settled(&setup.telegram).await;
    for text in [
        "written before pairing",
        "written by a stranger",
        "in an unknown group",
        "in a pending group",
        "not for the Bot",
        "written two days ago",
    ] {
        assert!(!setup.on_disk(text), "{text}");
    }
    assert!(setup.on_disk("for the Bot"));
    assert_eq!(said_by_the_owner(&runtime, &bot).await, ["for the Bot"]);
    setup.end(runtime).await;
}

/// Stops with one message at the boundary, lets time pass, and counts its replies.
async fn replies_after(update: Value, boundary: Boundary, pause: Duration, expected: usize) {
    let case = format!("{update} {boundary:?} {pause:?}");
    let setup = Setup::new().await;
    let runtime = setup.start();
    pair(&runtime, &setup.telegram).await;
    setup.telegram.push(groups::added(9)).await;
    runtime.settled(&setup.telegram).await;
    setup.crash_at(runtime, boundary, update).await;
    setup.clock.advance(pause);
    let runtime = setup.start();
    runtime.settled(&setup.telegram).await;
    wait_for_replies(&setup.telegram, expected).await;
    // The reply to a later message comes after any other, so nothing can still be missing.
    let mut later = message(800, 9, "Later");
    later["message"]["date"] = json!(setup.clock.now().0 / 1000);
    setup.telegram.push(later).await;
    wait_for_replies(&setup.telegram, expected + 1).await;
    let sent = setup.telegram.sent().await;
    assert_eq!(sent.len(), expected + 1, "{case}");
    assert_eq!(sent[expected]["chat_id"], 9, "{case}");
    setup.end(runtime).await;
}

#[tokio::test]
async fn a_stored_message_is_answered_as_long_as_its_chat_waits_for_it() {
    let direct = || message(702, 9, "Direct");
    let group = || groups::addressed(702, "@ada_bot group");
    let minutes = |count: u64| Duration::from_secs(60 * count);
    let day = 24 * 60;
    for (update, boundary, pause, replies) in [
        (direct(), Boundary::BeforeTurn, minutes(day), 1),
        (direct(), Boundary::BeforeTurn, minutes(day + 1), 0),
        (direct(), Boundary::BotCommitted, minutes(day + 1), 1),
        (group(), Boundary::BeforeTurn, minutes(30), 1),
        (group(), Boundary::BeforeTurn, minutes(31), 0),
        (group(), Boundary::BotCommitted, minutes(31), 1),
    ] {
        replies_after(update, boundary, pause, replies).await;
    }
}

#[tokio::test]
async fn a_message_the_bot_can_never_take_is_refused_and_holds_up_nothing() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, &setup.telegram).await;
    setup.telegram.push(groups::added(9)).await;
    let long = "a".repeat(40_000);
    setup.telegram.push(message(702, 9, &long)).await;
    setup
        .telegram
        .push(groups::addressed(703, &format!("@ada_bot {long}")))
        .await;
    wait_for_replies(&setup.telegram, 2).await;
    let refusal = "This message is too long. Send it in shorter parts.";
    assert!(
        setup
            .telegram
            .sent()
            .await
            .iter()
            .all(|sent| sent["text"] == refusal)
    );
    setup.telegram.push(message(704, 9, "Short")).await;
    setup
        .telegram
        .push(groups::addressed(705, "@ada_bot short"))
        .await;
    wait_for_replies(&setup.telegram, 4).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, ["Short"]);
    setup.end(runtime).await;
}

#[tokio::test]
async fn a_stored_message_moves_with_its_bot() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, &setup.telegram).await;
    setup.telegram.push(groups::added(9)).await;
    runtime.settled(&setup.telegram).await;
    let reached = setup.telegram.stop_at(Boundary::BeforeTurn).await;
    setup
        .telegram
        .push(message(702, 9, "Take this along"))
        .await;
    setup
        .telegram
        .push(groups::addressed(703, "@ada_bot and this"))
        .await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    setup.telegram.wait_for_ack().await;
    let bundle = runtime.check_migration(&bot).await;
    runtime.stop().await;

    let (runtime, destination) = setup.start_moved(&bundle).await;
    runtime.submit(&bot, TOKEN).await.unwrap();
    wait_for_replies(&setup.telegram, 2).await;
    runtime.settled(&setup.telegram).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, ["Take this along"]);
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    assert_eq!(setup.telegram.sent().await.len(), 2);
    setup.end(runtime).await;
    std::fs::remove_dir_all(destination).unwrap();
}

#[tokio::test]
async fn leaving_a_group_ends_what_was_stored_and_open_there() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, &setup.telegram).await;
    setup.telegram.push(groups::added(9)).await;
    setup
        .telegram
        .push(groups::addressed(702, "@ada_bot first"))
        .await;
    wait_for_replies(&setup.telegram, 1).await;
    let reached = setup.telegram.stop_at(Boundary::BeforeTurn).await;
    setup
        .telegram
        .push(groups::addressed(703, "@ada_bot second"))
        .await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    setup.telegram.push(membership(704, -100, false)).await;
    setup.telegram.wait_for_ack().await;
    runtime.stop().await;

    // The access ended with the confirmation, whatever else was still at work.
    let runtime = setup.start();
    assert_eq!(runtime.account(&bot).await.groups, []);
    setup.telegram.push(membership(705, -100, true)).await;
    runtime.settled(&setup.telegram).await;
    let outside = runtime.bot(&bot).await.outside_conversations;
    assert!(outside.iter().all(|conversation| conversation.ended));
    assert_eq!(runtime.account(&bot).await.groups.len(), 1);
    setup
        .telegram
        .push(groups::addressed(706, "@ada_bot third"))
        .await;
    wait_for_replies(&setup.telegram, 2).await;
    assert_eq!(
        setup.telegram.sent().await[1]["reply_parameters"]["message_id"],
        706
    );
    setup.end(runtime).await;
}

#[tokio::test]
async fn a_group_reply_that_was_at_work_goes_on_after_an_orderly_stop() {
    let mut setup = Setup::new().await;
    let (stuck, task, requested) = observing_brain(None, STUCK).await;
    let answering = std::mem::replace(&mut setup.model, stuck);
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, &setup.telegram).await;
    setup.telegram.push(groups::added(9)).await;
    setup
        .telegram
        .push(groups::addressed(702, "@ada_bot take your time"))
        .await;
    tokio::time::timeout(PATIENCE, requested)
        .await
        .unwrap()
        .unwrap();
    runtime.settled(&setup.telegram).await;
    runtime.stop().await;
    task.abort();
    setup.model = answering;
    let runtime = setup.start();
    wait_for_replies(&setup.telegram, 1).await;
    assert_eq!(setup.telegram.sent().await[0]["text"], "Hello from Ada.");
    assert_eq!(runtime.bot(&bot).await.outside_conversations.len(), 1);
    setup.end(runtime).await;
}
