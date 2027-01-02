//! The three slots that every conversation but Main shares, and the turns that wait for one
//! (ADR-0116): a message of the owner goes before the turns of Outside conversations.

use super::*;
use sigo_protocol::bots::v1::{BotTurnWait, ListBotConversationsRequest, StreamBotsRequest};
use std::sync::Mutex;

/// One request that the model was sent, and the way to answer it.
struct Asked {
    request: String,
    answer: Option<tokio::sync::oneshot::Sender<String>>,
}

/// A model that answers a request only when the test says so, so that a turn holds its slot until
/// then. Requests of several turns are open at once.
struct HeldBrain {
    model: Arc<dyn ModelAccessPort>,
    asked: Arc<Mutex<Vec<Asked>>>,
    task: tokio::task::JoinHandle<()>,
}

impl HeldBrain {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&asked);
        let task = tokio::spawn(async move {
            loop {
                let (mut stream, request) = next_request(&listener).await;
                let (answer, answered) = tokio::sync::oneshot::channel();
                kept.lock().unwrap().push(Asked {
                    request: request.to_string(),
                    answer: Some(answer),
                });
                tokio::spawn(async move {
                    if let Ok(text) = answered.await {
                        respond(&mut stream, &says(&text)).await;
                    }
                });
            }
        });
        Self {
            model: Arc::new(HttpModelAccess {
                sees_images: false,
                protocol: "openai-completions",
                base_url,
            }),
            asked,
            task,
        }
    }

    /// Which of `words` the model was asked about, in the order the turns started.
    fn started(&self, words: &[&'static str]) -> Vec<&'static str> {
        let asked = self.asked.lock().unwrap();
        let named = asked.iter().filter_map(|asked| {
            let word = words.iter().find(|word| asked.request.contains(**word));
            word.copied()
        });
        named.collect()
    }

    /// Until the turn that holds `word` asks the model.
    async fn starts(&self, word: &'static str) {
        lark_decisions::until(
            &format!("the turn about {word} never started"),
            async || !self.started(&[word]).is_empty(),
        )
        .await;
    }

    /// Lets the turn that holds `word` end.
    async fn answer(&self, word: &'static str) {
        self.starts(word).await;
        let mut asked = self.asked.lock().unwrap();
        let open = asked.iter_mut().find(|asked| asked.request.contains(word));
        let answer = open.unwrap().answer.take().unwrap();
        answer.send(format!("About {word}.")).unwrap();
    }
}

const TURNS: [&str; 7] = [
    "alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf",
];

/// A mention in a topic of the group. Each topic is an Outside conversation of its own.
fn in_topic(id: i64, word: &str) -> Value {
    let mut input = groups::addressed(id, &format!("@ada_bot {word}"));
    input["message"]["chat"]["is_forum"] = json!(true);
    input["message"]["message_thread_id"] = json!(id);
    input
}

async fn say(runtime: &Runtime, bot: &str, conversation: &str, opens: bool, text: &str) {
    let request = SendBotMessageRequest {
        wanted_at: None,
        bot_id: bot.to_owned(),
        text: text.to_owned(),
        operation_id: format!("op-{}", Uuid::new_v4()),
        untrusted_source: String::new(),
        conversation_id: conversation.to_owned(),
        opens_conversation: opens,
        attachment_ids: Vec::new(),
    };
    BotsServiceClient::new(runtime.rpc.clone())
        .send_bot_message(&request, RpcCallOptions::default())
        .await
        .unwrap();
}

/// What the list of the owner's conversations says the Side conversation waits for.
async fn waiting_turn(runtime: &Runtime, bot: &str) -> Option<BotTurnWait> {
    let request = ListBotConversationsRequest {
        bot_id: bot.to_owned(),
    };
    let listed = BotsServiceClient::new(runtime.rpc.clone())
        .list_bot_conversations(&request, RpcCallOptions::default())
        .await
        .unwrap()
        .conversations;
    assert_eq!(listed[0].waiting_turn, None, "Main never waits for a slot");
    listed[1].waiting_turn.clone()
}

/// How many turns of the Bot have each status.
fn turns(runtime: &Runtime, status: &str) -> u32 {
    let db = rusqlite::Connection::open(runtime.dir.join("bots.sqlite")).unwrap();
    db.busy_timeout(PATIENCE).unwrap();
    db.query_row(
        "SELECT COUNT(*) FROM bot_turns WHERE status = ?1 AND kind = 'user'",
        [status],
        |row| row.get(0),
    )
    .unwrap()
}

/// Three topics of a group hold the three shared slots, and a fourth waits.
async fn a_bot_with_no_free_slot(
    dir: &std::path::Path,
    telegram: &FakeTelegram,
    clock: &Arc<FakeClock>,
) -> (Runtime, HeldBrain, String) {
    let brain = HeldBrain::start().await;
    let model = Some(Arc::clone(&brain.model));
    let runtime = Runtime::start(dir.to_owned(), telegram, Arc::clone(clock), model);
    let (bot, _, _) = pair(&runtime, telegram).await;
    telegram.push(groups::added(9)).await;
    for (id, word) in [(702, "alpha"), (703, "bravo"), (704, "charlie")] {
        telegram.push(in_topic(id, word)).await;
        brain.starts(word).await;
    }
    telegram.push(in_topic(705, "delta")).await;
    runtime.settled(telegram).await;
    assert_eq!(turns(&runtime, "queued"), 1);
    (runtime, brain, bot)
}

#[tokio::test]
async fn a_message_of_the_owner_goes_before_the_outside_turns_that_wait() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (runtime, brain, bot) = a_bot_with_no_free_slot(&dir, &telegram, &clock).await;

    // The owner writes in a Side conversation. It waits, behind nobody, and is not refused.
    say(&runtime, &bot, "side_echo", true, "echo").await;
    assert_eq!(turns(&runtime, "queued"), 2);
    // The list says what the conversation waits for: three chats of other people.
    let wait = waiting_turn(&runtime, &bot).await.unwrap();
    assert_eq!(
        (
            wait.busy_owner_conversations,
            wait.busy_outside_conversations
        ),
        (0, 3)
    );
    // Main has its own slot and answers at once.
    let main = runtime.bot(&bot).await.bot.unwrap().owner_conversation_id;
    say(&runtime, &bot, &main, false, "foxtrot").await;
    brain.starts("foxtrot").await;
    assert_eq!(
        brain.started(&TURNS),
        ["alpha", "bravo", "charlie", "foxtrot"]
    );
    brain.answer("foxtrot").await;

    // A slot is free: the turn of the owner starts, and the Outside turn that came before it waits on.
    brain.answer("alpha").await;
    brain.starts("echo").await;
    assert_eq!(turns(&runtime, "queued"), 1);
    assert_eq!(waiting_turn(&runtime, &bot).await, None);
    brain.answer("bravo").await;
    brain.starts("delta").await;
    assert_eq!(
        brain.started(&TURNS),
        ["alpha", "bravo", "charlie", "foxtrot", "echo", "delta"]
    );
    for word in ["charlie", "delta", "echo"] {
        brain.answer(word).await;
    }
    lark_decisions::until("a turn never ended", async || turns(&runtime, "done") == 6).await;
    runtime.stop().await;
    brain.task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn the_stream_says_when_a_turn_starts_and_what_the_next_one_waits_for() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (runtime, brain, bot) = a_bot_with_no_free_slot(&dir, &telegram, &clock).await;
    say(&runtime, &bot, "side_echo", true, "echo").await;
    say(&runtime, &bot, "side_golf", true, "golf").await;

    let follow = StreamBotsRequest {
        bot_id: bot.clone(),
        protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
        include_inbox: false,
    };
    let mut stream = BotsServiceClient::new(runtime.rpc.clone())
        .stream_bots(&follow, RpcCallOptions::default())
        .await
        .unwrap();
    // What the stream says a conversation waits for: the turns of the owner and of others that
    // hold the slots, or none.
    let mut told = async |conversation: &str, expected: Option<(u64, u64)>| {
        let read = async {
            loop {
                let frame = stream.recv().await.unwrap().unwrap();
                if frame.kind != "conversation_updated" {
                    continue;
                }
                let event: Value = serde_json::from_str(&frame.event_json).unwrap();
                let wait = &event["conversation"]["waitingTurn"];
                let busy = |of: &str| wait[of].as_u64().unwrap();
                let waits = (!wait.is_null()).then(|| {
                    (
                        busy("busyOwnerConversations"),
                        busy("busyOutsideConversations"),
                    )
                });
                if event["conversation"]["id"] == conversation && waits == expected {
                    return;
                }
            }
        };
        tokio::time::timeout(PATIENCE, read)
            .await
            .unwrap_or_else(|_| panic!("the stream never said {expected:?} of {conversation}"));
    };

    // A slot changes hands. The older turn of the owner has it, and the next one waits for other
    // turns than before.
    brain.answer("alpha").await;
    brain.starts("echo").await;
    told("side_echo", None).await;
    told("side_golf", Some((1, 2))).await;
    brain.answer("bravo").await;
    brain.starts("golf").await;
    told("side_golf", None).await;
    assert_eq!(
        brain.started(&TURNS),
        ["alpha", "bravo", "charlie", "echo", "golf"]
    );
    runtime.stop().await;
    brain.task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn turns_that_wait_are_kept_across_a_restart_and_start_in_the_same_order() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (runtime, brain, bot) = a_bot_with_no_free_slot(&dir, &telegram, &clock).await;
    say(&runtime, &bot, "side_echo", true, "echo").await;
    assert_eq!(turns(&runtime, "queued"), 2);
    runtime.stop().await;
    brain.task.abort();

    // The turns that ran start again, so all five wait for the three slots. The turn of the
    // owner goes first, and the Outside turns follow in the order they arrived.
    let brain = HeldBrain::start().await;
    let model = Some(Arc::clone(&brain.model));
    let runtime = Runtime::start(dir.clone(), &telegram, clock, model);
    for word in ["echo", "alpha", "bravo"] {
        brain.starts(word).await;
    }
    assert_eq!(turns(&runtime, "queued"), 2);
    let mut first = brain.started(&TURNS);
    first.sort_unstable();
    assert_eq!(first, ["alpha", "bravo", "echo"]);
    brain.answer("echo").await;
    brain.starts("charlie").await;
    assert_eq!(brain.started(&TURNS).len(), 4);
    brain.answer("alpha").await;
    brain.starts("delta").await;
    for word in ["bravo", "charlie", "delta"] {
        brain.answer(word).await;
    }
    lark_decisions::until("a turn never ended", async || turns(&runtime, "done") == 5).await;
    assert_eq!(turns(&runtime, "queued") + turns(&runtime, "running"), 0);
    runtime.stop().await;
    brain.task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}
