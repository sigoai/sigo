//! The owner reads the answer of Claude Code and of Codex as it is written (SIGO-1579, SIGO-1585, ADR-0032). What was
//! shown is never taken away: it stays, or it is marked as withdrawn when the program ran something that it may not use.

#![cfg(unix)]

mod claude_chat;
mod common;
mod test_bench;

use std::time::Duration;

use claude_chat::{Agent, Chat, Turn, message, on_both, prompted};
use serde_json::{Value, json};
use sigo_bots::KeepCliProcesses;
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, GetBotConversationRequest, GetBotRequest, StopBotTurnRequest,
};
use sigo_rpc::RpcCallOptions;
use test_bench::{Reply, Script, Takes, TestBench, eventually, isolated};
use tokio::sync::broadcast::Receiver;

async fn open(agent: Agent, bench: TestBench) -> Chat {
    Chat::open_on(agent, bench, KeepCliProcesses::default()).await
}

/// What one device saw, from the events alone.
struct Watcher {
    events: Receiver<sigo_bots::StreamEventEnvelope>,
    /// The answer that is being written.
    text: String,
    statuses: Vec<String>,
}

impl Watcher {
    fn of(chat: &Chat) -> Self {
        Self {
            events: chat.state.subscribe_events(),
            text: String::new(),
            statuses: Vec::new(),
        }
    }

    async fn next(&mut self) -> Value {
        let event = tokio::time::timeout(Duration::from_secs(20), self.events.recv()).await;
        let event: Value = serde_json::from_str(&event.unwrap().unwrap().event_json).unwrap();
        match event["kind"].as_str().unwrap() {
            "part_delta" => {
                let at = usize::try_from(event["offset"].as_u64().unwrap()).unwrap();
                assert_eq!(at, self.text.encode_utf16().count(), "{event}");
                self.text.push_str(event["delta"].as_str().unwrap());
            }
            "part_reset" => self.text.clear(),
            "part_completed" if event["part"]["kind"] == "status" => {
                self.statuses.push(event["part"].to_string());
            }
            "part_completed" if event["part"]["kind"] == "text" => {
                let whole = event["part"]["text"].as_str().unwrap();
                assert!(whole.starts_with(self.text.trim()), "swapped: {event}");
                whole.clone_into(&mut self.text);
            }
            "part_started" if event["part"]["kind"] == "text" => self.text.clear(),
            _ => {}
        }
        event
    }

    async fn reads(&mut self, text: &str) {
        while self.text != text {
            self.next().await;
        }
    }

    /// How the turn ended.
    async fn end(&mut self, turn: &str) -> String {
        loop {
            let event = self.next().await;
            if event["kind"] == "turn_finished" && event["turnId"] == turn {
                return event["status"].as_str().unwrap().to_owned();
            }
        }
    }
}

/// Sends a message that is answered with `reply`.
async fn ask(chat: &Chat, bot: &str, text: &str, reply: Reply) -> (Script, String) {
    let script = chat.bench.brain_replies(&reply);
    let (_, turn) = chat.send(message(bot, text, Vec::new())).await;
    (script, turn)
}

/// What the Bot said, as a device that opens the conversation reads it: the kind and the words of each part.
async fn said(chat: &Chat, bot: &str) -> Vec<(String, String)> {
    let request = GetBotConversationRequest {
        bot_id: bot.to_owned(),
        conversation_id: bot.to_owned(),
    };
    let read = chat
        .bots
        .get_bot_conversation(&request, RpcCallOptions::default());
    let items = read.await.unwrap().items.into_iter();
    // The greeting comes first.
    let items = items
        .map(|item| serde_json::from_str::<Value>(&item.payload_json).unwrap())
        .filter(|item| item["kind"] == "assistant_message")
        .skip(1);
    items
        .flat_map(|item| item["parts"].as_array().unwrap().clone())
        .map(|part| {
            let text = |name: &str| part[name].as_str().unwrap().to_owned();
            (text("kind"), text("text"))
        })
        .collect()
}

/// What both said, from top to bottom, without the greeting.
async fn texts(chat: &Chat, bot: &str) -> Vec<String> {
    let request = GetBotConversationRequest {
        bot_id: bot.to_owned(),
        conversation_id: bot.to_owned(),
    };
    let read = chat
        .bots
        .get_bot_conversation(&request, RpcCallOptions::default());
    let items = read.await.unwrap().items.into_iter();
    let said = items.filter_map(|item| {
        let item: Value = serde_json::from_str(&item.payload_json).unwrap();
        let text = match item["kind"].as_str().unwrap() {
            "user_message" => &item["text"],
            "assistant_message" => &item["parts"][0]["text"],
            _ => return None,
        };
        Some(text.as_str().unwrap().to_owned())
    });
    said.skip(1).collect()
}

/// What the owner has read stays above what they sent after it, also with two messages, and when the
/// conversation is read again.
async fn messages_that_join_stay_below_what_was_read(agent: Agent, bench: TestBench) {
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    let mut watcher = Watcher::of(&chat);
    let note = |entry: &str| json!({ "entry": entry });
    let reply = Reply::when("I like tea")
        .write("First.")
        .work("bot_update_memory", note("Likes tea"), 1, Takes::Now)
        .write("Second.")
        .work("bot_update_memory", note("Likes cups"), 2, Takes::Now)
        .write("Third.");
    let (script, turn) = ask(&chat, &bot, "I like tea", reply).await;
    watcher.reads("First.").await;
    script.event("works").await;
    chat.send(message(&bot, "In a cup", Vec::new())).await;
    watcher.reads("Second.").await;
    script.nth_event("works", 2).await;
    chat.send(message(&bot, "With milk", Vec::new())).await;
    chat.send(message(&bot, "And sugar", Vec::new())).await;
    assert_eq!(watcher.end(&turn).await, "done");
    assert_eq!(
        texts(&chat, &bot).await,
        [
            "I like tea",
            "First.",
            "In a cup",
            "Second.",
            "With milk",
            "And sugar",
            "Third."
        ]
    );
    chat.close().await;
}
on_both!(messages_that_join_stay_below_what_was_read);

fn part(kind: &str, text: &str) -> (String, String) {
    (kind.to_owned(), text.to_owned())
}

async fn text_is_shown_as_it_is_written(agent: Agent, bench: TestBench) {
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    let mut watcher = Watcher::of(&chat);
    let reply = Reply::when("Tell me a story")
        .write("Once ")
        .write("upon \u{1f600}")
        .hang()
        .write(" a time.");
    let (script, turn) = ask(&chat, &bot, "Tell me a story", reply).await;
    watcher.reads("Once upon \u{1f600}").await;

    // A device that joins now, or comes back, starts with what was written.
    let request = GetBotConversationRequest {
        bot_id: bot.clone(),
        conversation_id: bot.clone(),
    };
    let read = chat
        .bots
        .get_bot_conversation(&request, RpcCallOptions::default());
    let active: Value = serde_json::from_str(&read.await.unwrap().active_turn_json).unwrap();
    let parts = active["parts"].as_array().unwrap();
    let text = parts.iter().find(|part| part["kind"] == "text").unwrap();
    assert_eq!(text["text"], "Once upon \u{1f600}");
    assert_eq!(said(&chat, &bot).await, []);

    script.wake();
    assert_eq!(watcher.end(&turn).await, "done");
    assert_eq!(watcher.text, "Once upon \u{1f600} a time.");
    let whole = [part("text", "Once upon \u{1f600} a time.")];
    assert_eq!(said(&chat, &bot).await, whole);
    chat.close().await;
}
on_both!(text_is_shown_as_it_is_written);

/// Both programs go on trying, Codex without an end.
async fn a_model_that_cannot_be_reached_is_named(agent: Agent, bench: TestBench) {
    const WORDS: &str = "Cannot reach the model, trying again";
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    let mut watcher = Watcher::of(&chat);
    let reply = Reply::when("Hello").lose_network().hang().write("Hi.");
    let (script, turn) = ask(&chat, &bot, "Hello", reply).await;
    while !watcher.statuses.concat().contains(WORDS) {
        watcher.next().await;
    }
    script.wake();
    assert_eq!(watcher.end(&turn).await, "done");
    assert!(watcher.statuses.pop().unwrap().contains("writing"));
    assert_eq!(said(&chat, &bot).await, [part("text", "Hi.")]);

    let note = json!({ "action": "add", "entry": "The owner likes tea" });
    let reply = Reply::when("I like tea")
        .call("bot_update_memory", note)
        .lose_network()
        .hang();
    let (_, turn) = ask(&chat, &bot, "I like tea", reply).await;
    assert_eq!(watcher.end(&turn).await, "failed");
    let request = GetBotRequest {
        bot_id: bot.clone(),
        protocol_version: sigo_bots::BOT_CONVERSATION_PROTOCOL_VERSION,
    };
    let cards = chat.state.get_bot(&request).await.unwrap();
    let card: Value = serde_json::from_str(&cards.decision_cards_json[0]).unwrap();
    let why = card["payload"]["summary"].as_str().unwrap();
    assert!(why.contains("could not be reached"), "{card}");
    let memory = chat.bench.state_dir().join("bots").join(&bot);
    let notes = || std::fs::read_to_string(memory.join("MEMORY.md")).unwrap();
    assert_eq!(notes().matches("likes tea").count(), 1);

    let script = chat
        .bench
        .brain_replies(&Reply::when("I like tea").write("I know."));
    let answer = AnswerDecisionCardRequest {
        bot_id: bot.clone(),
        card_id: card["id"].as_str().unwrap().to_owned(),
        expected_version: 1,
        answer_json: json!({ "decision": "retry" }).to_string(),
        ..Default::default()
    };
    let pressed = chat
        .bots
        .answer_decision_card(&answer, RpcCallOptions::default());
    pressed.await.unwrap();
    prompted(&script).await;
    watcher.reads("I know.").await;
    assert_eq!(notes().matches("likes tea").count(), 1);
    chat.close().await;
}
on_both!(a_model_that_cannot_be_reached_is_named);

#[test]
fn a_call_that_was_refused_does_not_end_the_answer() {
    isolated(
        a_call_that_was_refused_does_not_end_the_answer,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let mut watcher = Watcher::of(&chat);
            let reply = Reply::when("Run it")
                .write("I will try.")
                .call_foreign("Bash", "refused")
                .call_foreign("mcp__sigo__missing", "refused")
                .write("I have no Bash.");
            let (_, turn) = ask(&chat, &bot, "Run it", reply).await;
            assert_eq!(watcher.end(&turn).await, "done");
            let whole = [part("text", "I will try.\n\nI have no Bash.")];
            assert_eq!(said(&chat, &bot).await, whole);
            assert!(!watcher.statuses.concat().contains("Bash"));
            // The session goes on too.
            let next = chat.say(&bot, "Go on").await;
            assert_eq!(next.number(), 2);
            chat.close().await;
        },
    );
}

#[test]
fn a_call_that_ran_withdraws_the_answer() {
    isolated(a_call_that_ran_withdraws_the_answer, async |bench| {
        let chat = Chat::open(bench).await;
        let bot = chat.bot().await;
        let mut withdrawn = Vec::new();
        for (name, reply) in [
            ("ran", Reply::when("ran").write("Plum: ran.")),
            ("failed", Reply::when("failed").write("Plum: failed.")),
            ("untold", Reply::when("untold").write("Plum: untold.")),
            (
                "refusal without its mark",
                Reply::when("refusal without its mark").write("Plum: refusal without its mark."),
            ),
        ] {
            let mut watcher = Watcher::of(&chat);
            let reply = reply.call_foreign("Bash", name).write("It said hi.");
            let (_, turn) = ask(&chat, &bot, name, reply).await;
            assert_eq!(watcher.end(&turn).await, "failed", "{name}");
            withdrawn.push(part("withdrawn", &format!("Plum: {name}.")));
            assert_eq!(said(&chat, &bot).await, withdrawn, "{name}");
        }

        // The program offered the tool, so nobody waits for what comes of the call.
        let mut watcher = Watcher::of(&chat);
        let reply = Reply::when("offered")
            .offer("Bash")
            .write("Plum: offered.")
            .call_foreign("Bash", "untold")
            .hang();
        let (script, turn) = ask(&chat, &bot, "offered", reply).await;
        assert_eq!(watcher.end(&turn).await, "failed");
        let pid = prompted(&script).await.pid();
        eventually("the end of the program", async || {
            (!sigo_platform::process::is_process_alive(pid)).then_some(())
        })
        .await;
        withdrawn.push(part("withdrawn", "Plum: offered."));
        assert_eq!(said(&chat, &bot).await, withdrawn);

        // No model reads it again, neither as what was said nor as something that it finds.
        let search = json!({ "query": "Plum" });
        let reply = Reply::when("What did you say?").call("bot_read_conversations", search);
        let reply = reply.say("Nothing.");
        let (script, turn) = ask(&chat, &bot, "What did you say?", reply).await;
        let found = script.event("called").await;
        assert_eq!(watcher.end(&turn).await, "done");
        assert!(found["reply"]["result"].is_object(), "{found}");
        assert!(!found["reply"].to_string().contains("Plum:"), "{found}");
        let prompt = Turn(script.event("prompted").await);
        assert!(prompt.is_rebuilt() && prompt.prompt().contains("offered"));
        assert!(!prompt.prompt().contains("Plum"), "{}", prompt.prompt());
        chat.close().await;
    });
}

/// A new session would write another answer under the one that the owner reads.
async fn a_process_that_is_lost_while_it_writes_ends_the_turn(agent: Agent, bench: TestBench) {
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    chat.say(&bot, "First").await;
    let mut watcher = Watcher::of(&chat);
    let dies = Reply::when("Second").write("Half of it").die();
    chat.bench.brain_replies(&dies);
    // A second try would take this one.
    chat.bench
        .brain_replies(&Reply::when("Second").say("Another answer."));
    let (_, turn) = chat.send(message(&bot, "Second", Vec::new())).await;
    assert_eq!(watcher.end(&turn).await, "failed");
    assert_eq!(
        said(&chat, &bot).await,
        [part("text", "Re: First"), part("text", "Half of it")]
    );
    chat.close().await;
}
on_both!(a_process_that_is_lost_while_it_writes_ends_the_turn);

async fn a_stop_keeps_what_was_shown(agent: Agent, bench: TestBench) {
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    let mut watcher = Watcher::of(&chat);
    let reply = Reply::when("Tell me a story").write("Once upon").hang();
    let (_, turn) = ask(&chat, &bot, "Tell me a story", reply).await;
    watcher.reads("Once upon").await;
    let request = StopBotTurnRequest {
        bot_id: bot.clone(),
        turn_id: turn.clone(),
        conversation_id: bot.clone(),
    };
    let stop = chat.bots.stop_bot_turn(&request, RpcCallOptions::default());
    stop.await.unwrap();
    assert_eq!(watcher.end(&turn).await, "stopped");
    assert_eq!(said(&chat, &bot).await, [part("text", "Once upon")]);
    chat.close().await;
}
on_both!(a_stop_keeps_what_was_shown);

async fn a_turn_that_waits_for_the_owner_keeps_its_text(agent: Agent, bench: TestBench) {
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    let mut watcher = Watcher::of(&chat);
    let post = json!({ "url": "http://127.0.0.1:9/", "payload": { "text": "Shipped" } });
    let reply = Reply::when("Post it")
        .write("I will post it.")
        .call("bot_external_send", post)
        .write("Please allow it.");
    let (_, turn) = ask(&chat, &bot, "Post it", reply).await;
    assert_eq!(watcher.end(&turn).await, "stopped");
    let before = part("text", "I will post it.\n\nPlease allow it.");
    assert_eq!(said(&chat, &bot).await, std::slice::from_ref(&before));

    let request = GetBotRequest {
        bot_id: bot.clone(),
        protocol_version: sigo_bots::BOT_CONVERSATION_PROTOCOL_VERSION,
    };
    let cards = chat.state.get_bot(&request).await.unwrap();
    let card: Value = serde_json::from_str(&cards.decision_cards_json[0]).unwrap();
    let script = chat
        .bench
        .brain_replies(&Reply::when("").write("Then I leave it."));
    let answer = AnswerDecisionCardRequest {
        bot_id: bot.clone(),
        card_id: card["id"].as_str().unwrap().to_owned(),
        expected_version: u32::try_from(card["version"].as_u64().unwrap()).unwrap(),
        answer_json: json!({ "kind": "guardrail", "decision": "reject" }).to_string(),
        ..Default::default()
    };
    let answered = chat
        .bots
        .answer_decision_card(&answer, RpcCallOptions::default());
    answered.await.unwrap();
    assert_eq!(watcher.end(&turn).await, "done");
    // What it said before is no reason to start the session again.
    assert!(!prompted(&script).await.is_rebuilt());
    let after = part("text", "Then I leave it.");
    assert_eq!(said(&chat, &bot).await, [before, after]);
    chat.close().await;
}
on_both!(a_turn_that_waits_for_the_owner_keeps_its_text);

/// The turn gives way as soon as its card is there, and its program can still write then.
async fn a_message_to_a_turn_that_asks_stays_below_its_last_words(agent: Agent, bench: TestBench) {
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    let mut watcher = Watcher::of(&chat);
    let post = json!({ "url": "http://127.0.0.1:9/", "payload": { "text": "Shipped" } });
    let reply = Reply::when("Post it")
        .write("I will post it.")
        .call("bot_external_send", post)
        .hang()
        .write("Please allow it.");
    let (script, turn) = ask(&chat, &bot, "Post it", reply).await;
    watcher.reads("I will post it.").await;
    while watcher.next().await["kind"] != "decision_card_updated" {}
    let soon = Reply::when("And then").write("Soon.");
    let (_, next) = ask(&chat, &bot, "And then?", soon).await;
    script.wake();
    let (mut first, mut second) = (false, false);
    while !(first && second) {
        let event = watcher.events.recv().await.unwrap();
        let event: Value = serde_json::from_str(&event.event_json).unwrap();
        if event["kind"] == "turn_finished" {
            first |= event["turnId"] == turn;
            second |= event["turnId"] == next;
        }
    }
    let read = [
        "Post it",
        "I will post it.\n\nPlease allow it.",
        "And then?",
        "Soon.",
    ];
    assert_eq!(texts(&chat, &bot).await, read);
    chat.close().await;
}
on_both!(a_message_to_a_turn_that_asks_stays_below_its_last_words);

/// What the owner says meanwhile changes nothing of what they read: it is there once, and the rest comes after it.
async fn a_message_that_comes_meanwhile_leaves_the_text_once(agent: Agent, bench: TestBench) {
    let chat = open(agent, bench).await;
    let bot = chat.bot().await;
    let mut watcher = Watcher::of(&chat);
    // It goes into the turn while a tool runs.
    let remember = json!({ "entry": "Likes tea" });
    let reply = Reply::when("I like tea")
        .write("I note ")
        .write("it.")
        .work("bot_update_memory", remember, 1, Takes::Now)
        .write("Tea, ")
        .write("in a cup.");
    let (script, turn) = ask(&chat, &bot, "I like tea", reply).await;
    watcher.reads("I note it.").await;
    script.event("works").await;
    chat.send(message(&bot, "In a cup", Vec::new())).await;
    assert_eq!(watcher.end(&turn).await, "done");
    assert_eq!(watcher.text, "Tea, in a cup.");
    let told = part("text", "I note it.");
    let tea = part("text", "Tea, in a cup.");
    assert_eq!(said(&chat, &bot).await, [told.clone(), tea.clone()]);
    let read = ["I like tea", "I note it.", "In a cup", "Tea, in a cup."];
    assert_eq!(texts(&chat, &bot).await, read);

    // It waits while the answer is written, and gets an answer of its own.
    let reply = Reply::when("A story").write("Once upon").hang();
    let (script, turn) = ask(&chat, &bot, "A story", reply.write(" a time.")).await;
    watcher.reads("Once upon").await;
    let next = Reply::when("With a cat")
        .write("There was ")
        .write("a cat.");
    let (_, next) = ask(&chat, &bot, "With a cat", next).await;
    script.wake();
    assert_eq!(watcher.end(&turn).await, "done");
    assert_eq!(watcher.text, "Once upon a time.");
    assert_eq!(watcher.end(&next).await, "done");
    let story = part("text", "Once upon a time.");
    let cat = part("text", "There was a cat.");
    assert_eq!(said(&chat, &bot).await, [told, tea, story, cat]);
    chat.close().await;
}
on_both!(a_message_that_comes_meanwhile_leaves_the_text_once);

/// Codex reports only what ran, and its restrictions are those of the server.
#[test]
fn a_tool_of_codex_that_ran_withdraws_the_answer() {
    isolated(
        a_tool_of_codex_that_ran_withdraws_the_answer,
        async |bench| {
            let chat = open(Agent::Codex, bench).await;
            let bot = chat.bot().await;
            let mut watcher = Watcher::of(&chat);
            let reply = Reply::when("Run it")
                .write("I will try.")
                .call_foreign("commandExecution", "refused")
                .write("I have no shell.");
            let (_, turn) = ask(&chat, &bot, "Run it", reply).await;
            assert_eq!(watcher.end(&turn).await, "done");
            let refused = part("text", "I will try.\n\nI have no shell.");
            assert_eq!(said(&chat, &bot).await, std::slice::from_ref(&refused));

            let reply = Reply::when("Again")
                .write("Plum.")
                .call_foreign("commandExecution", "ran")
                .hang();
            let (script, turn) = ask(&chat, &bot, "Again", reply).await;
            assert_eq!(watcher.end(&turn).await, "failed");
            let ran = part("withdrawn", "Plum.");
            assert_eq!(said(&chat, &bot).await, [refused, ran]);
            let pid = prompted(&script).await.pid();
            eventually("the end of the server", async || {
                (!sigo_platform::process::is_process_alive(pid)).then_some(())
            })
            .await;
            let next = chat.say(&bot, "Go on").await;
            assert!(next.is_rebuilt() && !next.prompt().contains("Plum"));
            chat.close().await;
        },
    );
}

/// Codex says nothing when it drops what it wrote, and begins again from the start.
#[test]
fn an_answer_that_codex_writes_again_is_not_there_twice() {
    isolated(
        an_answer_that_codex_writes_again_is_not_there_twice,
        async |bench| {
            let chat = open(Agent::Codex, bench).await;
            let bot = chat.bot().await;
            let mut watcher = Watcher::of(&chat);
            let reply = Reply::when("A story")
                .write("Once upon")
                .hang()
                .reconnect()
                .write("Once ")
                .write("upon a ")
                .write("time.");
            let (script, turn) = ask(&chat, &bot, "A story", reply).await;
            watcher.reads("Once upon").await;
            script.wake();
            assert_eq!(watcher.end(&turn).await, "done");
            assert_eq!(watcher.text, "Once upon a time.");
            let story = part("text", "Once upon a time.");
            assert_eq!(said(&chat, &bot).await, std::slice::from_ref(&story));

            // In other words it is another paragraph, because the owner has read the first one.
            let reply = Reply::when("Another")
                .write("Once upon")
                .reconnect()
                .write("Once there ")
                .write("was a cat.");
            let (_, turn) = ask(&chat, &bot, "Another", reply).await;
            assert_eq!(watcher.end(&turn).await, "done");
            let cat = "Once upon\n\nOnce there was a cat.";
            assert_eq!(watcher.text, cat);
            assert_eq!(said(&chat, &bot).await, [story, part("text", cat)]);
            chat.close().await;
        },
    );
}

/// Sigo sends it while a tool runs, and Codex can take it when it writes already.
#[test]
fn a_message_that_cuts_codex_off_leaves_what_was_shown() {
    isolated(
        a_message_that_cuts_codex_off_leaves_what_was_shown,
        async |bench| {
            let chat = open(Agent::Codex, bench).await;
            let bot = chat.bot().await;
            let mut watcher = Watcher::of(&chat);
            let remember = json!({ "entry": "Likes tea" });
            let reply = Reply::when("I like tea")
                .work("bot_update_memory", remember, 1, Takes::Later)
                .write("Tea is")
                .write("Tea in ")
                .write("a cup.");
            let (script, turn) = ask(&chat, &bot, "I like tea", reply).await;
            script.event("works").await;
            let (_, joined) = chat.send(message(&bot, "In a cup", Vec::new())).await;
            assert_eq!(watcher.end(&turn).await, "done");
            script.event("joined").await;
            assert_eq!(watcher.text, "Tea in a cup.");
            let read = ["I like tea", "Tea is", "In a cup", "Tea in a cup."];
            assert_eq!(texts(&chat, &bot).await, read);
            // It was answered there, and has no turn of its own.
            assert_ne!(joined, turn);
            let next = chat.say(&bot, "Go on").await;
            assert!(!next.is_rebuilt() && !next.prompt().contains("In a cup"));
            chat.close().await;
        },
    );
}
