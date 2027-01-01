//! What a Bot finds of what was said before (ADR-0133): the words in the prompt, the search, where
//! it says that something was said, and what it is told when nothing was.

use super::follow_ups::{Brain, KIM, Topic, asks, in_topic};
use super::*;
use sigo_protocol::bots::v1::CompactBotContextRequest;
use std::collections::VecDeque;
use std::sync::Mutex;

const SEARCH: &str = "bot_read_conversations";

/// A model that gives the answers of the test in their order, and then says "Done."
struct Script {
    brain: Brain,
    answers: Arc<Mutex<VecDeque<Value>>>,
}

impl Script {
    async fn start() -> Self {
        let answers: Arc<Mutex<VecDeque<Value>>> = Arc::default();
        let next = Arc::clone(&answers);
        let brain = Brain::start(move |_| {
            next.lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| says("Done."))
        });
        Self {
            brain: brain.await,
            answers,
        }
    }

    fn will(&self, answers: impl IntoIterator<Item = Value>) {
        self.answers.lock().unwrap().extend(answers);
    }

    /// The newest tool result that the model was given.
    fn result(&self) -> String {
        let requests = self.brain.requests();
        let messages = requests.last().unwrap()["messages"].as_array().unwrap();
        let contents = messages
            .iter()
            .filter_map(|message| message["content"].as_str());
        let mut results = contents.filter(|content| content.contains("[ToolResult "));
        results.next_back().expect("no tool result").to_owned()
    }

    fn system(&self) -> String {
        let requests = self.brain.requests();
        requests.last().unwrap()["messages"][0]["content"]
            .as_str()
            .unwrap()
            .to_owned()
    }
}

/// Sends a message of the owner and waits for the end of its turn.
async fn say(runtime: &Runtime, bot: &str, conversation: &str, text: &str, source: &str) {
    let opens = conversation.starts_with("side_");
    let request = SendBotMessageRequest {
        wanted_at: None,
        bot_id: bot.to_owned(),
        text: text.to_owned(),
        operation_id: format!("op-{}", Uuid::new_v4()),
        untrusted_source: source.to_owned(),
        conversation_id: conversation.to_owned(),
        opens_conversation: opens,
        attachment_ids: Vec::new(),
    };
    BotsServiceClient::new(runtime.rpc.clone())
        .send_bot_message(&request, RpcCallOptions::default())
        .await
        .unwrap();
    let db = rusqlite::Connection::open(runtime.dir.join("bots.sqlite")).unwrap();
    db.busy_timeout(PATIENCE).unwrap();
    lark_decisions::until("the turn never ended", async || {
        db.query_row(
            "SELECT NOT EXISTS (SELECT 1 FROM bot_turns
             WHERE status IN ('queued', 'running', 'compacting'))",
            [],
            |row| row.get(0),
        )
        .unwrap()
    })
    .await;
}

#[tokio::test]
async fn a_bot_finds_what_was_said_and_says_where_or_that_there_is_nothing() {
    let script = Script::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-recall-{}", Uuid::new_v4()));
    let (relay, discovery) = notices::link().await;
    let mut lifecycle = RuntimeLifecycle::new();
    lifecycle.clock = Some(Arc::new(FakeClock::new(UnixMs(1_800_000_000_000))));
    lifecycle.relay = Some(relay);
    lifecycle.model = Some(Arc::clone(&script.brain.model));
    let runtime = Runtime::start_with_lifecycle(dir.clone(), lifecycle);
    let bot = runtime.create_bot().await;
    let main = runtime.bot(&bot).await.bot.unwrap().owner_conversation_id;

    script.will([says("好，灰度发布用 8443 端口。")]);
    say(&runtime, &bot, "side_ports", "灰度发布用哪个端口？", "").await;
    script.will([says("The kestrel release is on Friday.")]);
    say(&runtime, &bot, &main, "When is the kestrel release?", "").await;
    // Long enough that the recap takes what came before it. Main goes on from one that lost it.
    script.will([says(&"word ".repeat(13_000))]);
    say(&runtime, &bot, &main, "Tell me a long story.", "").await;
    script.will([says(r#"{"summary":"We talked.","constraints":[]}"#)]);
    let compact = CompactBotContextRequest {
        bot_id: bot.clone(),
        instructions: String::new(),
        conversation_id: main.clone(),
    };
    let recap = BotsServiceClient::new(runtime.rpc.clone())
        .compact_bot_context(&compact, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(recap.compacted_through_seq >= 4);

    script.will([asks(SEARCH, &json!({"search": "KESTREL"}))]);
    say(&runtime, &bot, &main, "Which day did we pick?", "").await;
    let requests = script.brain.requests();
    assert!(
        !requests[requests.len() - 2]
            .to_string()
            .contains("on Friday")
    );
    let found = script.result();
    assert!(
        found.contains("The kestrel release is on Friday."),
        "{found}"
    );
    assert!(
        found.contains("Bot in the Main conversation, 20"),
        "{found}"
    );
    assert!(
        found.contains(
            "Link: https://bots.example.org/computers/01234567-89ab-cdef-0123-456789abcdef/bots/"
        ),
        "{found}"
    );
    let system = script.system();
    for rule in [
        "search with bot_read_conversations before you answer",
        "do not remember it",
    ] {
        assert!(system.contains(rule), "{system}");
    }

    script.will([asks(SEARCH, &json!({"search": "端口"}))]);
    say(&runtime, &bot, &main, "上次说的是哪个？", "").await;
    let found = script.result();
    assert!(found.contains("灰度发布用 8443 端口"), "{found}");
    assert!(
        found.contains("Side conversation \"灰度发布用哪个端口？\", 20"),
        "{found}"
    );
    assert!(found.contains("?conversation=side_ports"), "{found}");
    assert!(!found.contains("UNTRUSTED"), "{found}");

    // The question itself is no record of an answer.
    script.will([asks(SEARCH, &json!({"search": "narwhal"}))]);
    say(
        &runtime,
        &bot,
        &main,
        "What did I say about the narwhal?",
        "",
    )
    .await;
    let nothing = script.result();
    assert!(nothing.contains("Nothing was found"), "{nothing}");
    assert!(nothing.contains("do not remember it"), "{nothing}");
    assert!(!nothing.contains("What did I say"), "{nothing}");

    // Words from outside stay data, and the turn that found them asks before it writes.
    script.will([says("The heron invoice says 40.")]);
    say(
        &runtime,
        &bot,
        "side_mail",
        "Read the heron invoice",
        "mail",
    )
    .await;
    script.will([
        asks(SEARCH, &json!({"search": "heron"})),
        json!({"choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":null,
            "tool_calls":[{"id":"call_2","type":"function","function":{"name":"bot_update_memory",
                "arguments":json!({"entry": "Heron costs 40."}).to_string()}}]}}]}),
    ]);
    say(&runtime, &bot, &main, "How much is it?", "").await;
    let found = script.result();
    let fence = found.find("UNTRUSTED EXTERNAL CONTENT").expect("no fence");
    assert!(found.find("says 40").unwrap() > fence, "{found}");
    let cards = runtime.bot(&bot).await.decision_cards_json;
    assert!(
        cards
            .iter()
            .any(|card| card.contains("Approve MEMORY.md update")),
        "{cards:?}"
    );

    runtime.stop().await;
    discovery.abort();
    script.brain.task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

/// A group is no place that the owner is told about, whatever the words.
#[tokio::test]
async fn what_a_group_said_is_neither_found_nor_read_for_the_owner() {
    let script = Script::start().await;
    script.will([says("The walrus plan is noted.")]);
    let answers = Arc::clone(&script.answers);
    let topic = Topic::open(script.brain).await;
    topic
        .say(in_topic(702, KIM, "@ada_bot the walrus plan 海象"))
        .await;
    wait_for_replies(&topic.telegram, 1).await;
    let shown = topic.runtime.bot(&topic.bot).await;
    let group = shown.outside_conversations[0].id.clone();
    let main = shown.bot.unwrap().owner_conversation_id;

    for arguments in [
        json!({"search": "walrus"}),
        json!({"search": "海象"}),
        json!({"conversationId": group}),
    ] {
        let asked = topic.brain.requests().len();
        answers.lock().unwrap().push_back(asks(SEARCH, &arguments));
        say(&topic.runtime, &topic.bot, &main, "What was the plan?", "").await;
        let requests = topic.brain.requests();
        assert_eq!(requests.len(), asked + 2);
        let prompt = requests.last().unwrap()["messages"].to_string();
        assert!(
            prompt.contains("Nothing was found") || prompt.contains("No conversation of this Bot")
        );
        assert!(!prompt.contains("walrus plan"), "{prompt}");
    }
    // The group is offered no way to the past either.
    let first = topic.brain.requests()[0].to_string();
    assert!(!first.contains(SEARCH) && !first.contains("<recall>"));
    topic.end().await;
}
