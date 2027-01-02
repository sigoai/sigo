//! The conversations of one Bot answer at the same time, whatever its model is (SIGO-1584, ADR-0032).

#![cfg(unix)]

mod common;
mod test_bench;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use common::{FakeActivity, open_state_keeping};
use serde_json::{Value, json};
use sigo_bots::{BotsServiceState, FinishedTurn, KeepCliProcesses};
use sigo_platform::memory::MemoryPressure;
use sigo_protocol::bots::v1::{
    BotAvatar, CreateBotRequest, GetBotConversationRequest, GetBotRequest,
    ListBotConversationsRequest, SendBotMessageRequest,
};
use test_bench::{Reply, Script, TestBench, eventually, isolated};
use tokio::sync::broadcast::Receiver;

struct Chat {
    bench: TestBench,
    state: Arc<BotsServiceState>,
    bot: String,
}

#[derive(Clone, Copy)]
enum Cli {
    Claude,
    Codex,
}

impl Chat {
    async fn open(bench: TestBench, cli: Cli) -> Self {
        let keep = KeepCliProcesses {
            memory: Arc::new(|| MemoryPressure::Normal),
            ..KeepCliProcesses::default()
        };
        let (program, driver) = match cli {
            Cli::Claude => (bench.claude_brain_program(), "claude-code"),
            Cli::Codex => (bench.brain_program(), "codex"),
        };
        let activity = FakeActivity::new();
        let state = open_state_keeping(&bench.state_dir(), &activity, program, keep).await;
        let request = CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            responsibility: String::new(),
            runtime: "local".to_owned(),
            agent_driver: driver.to_owned(),
            imports: None,
        };
        let bot = state.create_bot(request).await.unwrap().bot.unwrap().id;
        Self { bench, state, bot }
    }

    fn script(&self, text: &str, steps: impl FnOnce(Reply) -> Reply) -> Script {
        self.bench.brain_replies(&steps(Reply::when(text)))
    }

    /// Sends `text` to Main, or to a Side conversation that it opens or goes on with.
    async fn send(&self, conversation: Option<&str>, text: &str) {
        let request = SendBotMessageRequest {
            conversation_id: conversation.unwrap_or(&self.bot).to_owned(),
            opens_conversation: conversation.is_some(),
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: text.to_owned(),
            ..Default::default()
        };
        self.state.turns.send_message(request).await.unwrap();
    }

    async fn reads(&self, conversation: Option<&str>) -> String {
        let request = GetBotConversationRequest {
            bot_id: self.bot.clone(),
            conversation_id: conversation.unwrap_or(&self.bot).to_owned(),
        };
        let read = self.state.get_bot_conversation(&request).await.unwrap();
        let items = read.items.into_iter().map(|item| item.payload_json);
        items.collect::<Vec<_>>().join("\n")
    }

    /// The reasons that the cards of failed turns give, each with its conversation.
    async fn failures(&self) -> Vec<(String, String)> {
        let request = GetBotRequest {
            bot_id: self.bot.clone(),
            protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
        };
        let bot = self.state.get_bot(&request).await.unwrap();
        let cards = bot.decision_cards_json.iter();
        let cards = cards.map(|card| serde_json::from_str::<Value>(card).unwrap());
        let text = |value: &Value| value.as_str().unwrap().to_owned();
        let mut failures: Vec<_> = cards
            .filter(|card| card["kind"] == "error")
            .map(|card| {
                (
                    text(&card["conversationId"]),
                    text(&card["payload"]["summary"]),
                )
            })
            .collect();
        failures.sort_unstable();
        failures
    }

    /// The conversations whose turn waits for a slot, with how many others hold one.
    async fn waits(&self) -> Vec<(String, u32)> {
        let request = ListBotConversationsRequest {
            bot_id: self.bot.clone(),
        };
        let listed = self.state.list_bot_conversations(&request).await.unwrap();
        let waits = listed.conversations.into_iter().filter_map(|one| {
            let busy = one.waiting_turn?.busy_owner_conversations;
            Some((one.id, busy))
        });
        waits.collect()
    }

    fn memory(&self) -> String {
        let file = self.bench.state_dir().join("bots").join(&self.bot);
        std::fs::read_to_string(file.join("MEMORY.md")).unwrap()
    }

    async fn close(self) {
        self.state.shutdown();
        self.state.close().await;
    }
}

async fn prompted(script: &Script) -> Value {
    script.event("prompted").await
}

async fn answer(finished: &mut Receiver<FinishedTurn>) -> String {
    let turn = tokio::time::timeout(Duration::from_secs(30), finished.recv());
    turn.await.unwrap().unwrap().reply
}

/// Three Side conversations work, Main answers, and a fourth Side conversation waits for a slot.
async fn main_answers_while_three_others_work(bench: TestBench, cli: Cli) {
    let chat = Chat::open(bench, cli).await;
    let mut finished = chat.state.turns.owner_messages().subscribe();
    let topics = ["Like tea", "Like milk", "Like rain"];
    let mut working = Vec::new();
    for (at, topic) in topics.into_iter().enumerate() {
        let note = json!({ "entry": topic });
        let script = chat.script(topic, |reply| {
            let reply = reply.hang().call("bot_update_memory", note);
            reply.say(&format!("Re: {topic}"))
        });
        chat.send(Some(&format!("side_{at}")), topic).await;
        prompted(&script).await;
        working.push(script);
    }
    chat.script("Main question", |reply| reply.say("Main answer"));
    chat.send(None, "Main question").await;
    assert_eq!(answer(&mut finished).await, "Main answer");

    let last = chat.script("Fourth", |reply| reply.say("Re: Fourth"));
    chat.send(Some("side_3"), "Fourth").await;
    assert_eq!(chat.waits().await, [("side_3".to_owned(), 3)]);
    assert_eq!(last.events(), Vec::<Value>::new());

    // All three change the memory at once, and no change is lost.
    for script in &working {
        script.wake();
    }
    let mut answers = Vec::new();
    for _ in 0..4 {
        answers.push(answer(&mut finished).await);
    }
    answers.sort_unstable();
    assert_eq!(
        answers,
        [
            "Re: Fourth",
            "Re: Like milk",
            "Re: Like rain",
            "Re: Like tea"
        ]
    );
    let memory = chat.memory();
    for (at, topic) in topics.into_iter().enumerate() {
        assert!(memory.contains(topic), "{memory}");
        let read = chat.reads(Some(&format!("side_{at}"))).await;
        assert!(read.contains(topic), "{read}");
        let others = topics.into_iter().filter(|other| *other != topic);
        assert!(others.into_iter().all(|other| !read.contains(other)));
    }
    assert_eq!(chat.waits().await, []);
    chat.close().await;
}

#[test]
fn main_answers_while_three_others_work_with_claude_code() {
    isolated(
        main_answers_while_three_others_work_with_claude_code,
        async |bench| main_answers_while_three_others_work(bench, Cli::Claude).await,
    );
}

#[test]
fn main_answers_while_three_others_work_with_codex() {
    isolated(
        main_answers_while_three_others_work_with_codex,
        async |bench| main_answers_while_three_others_work(bench, Cli::Codex).await,
    );
}

/// What the streams say of each conversation while both are answered: the text as it is written, and every
/// other step of its turn.
#[derive(Default)]
struct Told {
    text: HashMap<String, String>,
    steps: HashMap<String, String>,
}

impl Told {
    fn take(&mut self, event: &Value) {
        let Some(conversation) = event["conversationId"].as_str() else {
            return;
        };
        let conversation = conversation.to_owned();
        if event["kind"] == "part_delta" {
            let text = self.text.entry(conversation).or_default();
            // Each delta says where it goes, and a client drops one that does not fit.
            let at = usize::try_from(event["offset"].as_u64().unwrap()).unwrap();
            assert_eq!(at, text.encode_utf16().count(), "{event}");
            text.push_str(event["delta"].as_str().unwrap());
        } else if event["kind"] == "part_completed" {
            let steps = self.steps.entry(conversation).or_default();
            steps.push_str(&event["part"].to_string());
        }
    }
}

#[test]
fn what_is_written_and_done_is_told_in_its_own_conversation() {
    isolated(
        what_is_written_and_done_is_told_in_its_own_conversation,
        async |bench| {
            let chat = Chat::open(bench, Cli::Claude).await;
            let mut events = chat.state.subscribe_events();
            let mut finished = chat.state.turns.owner_messages().subscribe();
            let rivers = chat.script("About rivers", |reply| {
                reply.write("Rivers run").hang().say("They end in the sea.")
            });
            let tea = chat.script("About tea", |reply| {
                let note = json!({ "entry": "Likes tea" });
                let reply = reply.hang().call("bot_update_memory", note).write("Tea is");
                reply.hang().say("It is hot.")
            });
            chat.send(None, "About rivers").await;
            chat.send(Some("side_1"), "About tea").await;
            prompted(&rivers).await;
            prompted(&tea).await;
            tea.wake();

            // Both stand half written.
            let mut told = Told::default();
            let half = [
                (chat.bot.clone(), "Rivers run".to_owned()),
                ("side_1".to_owned(), "Tea is".to_owned()),
            ];
            while told.text != HashMap::from(half.clone()) {
                let event = tokio::time::timeout(Duration::from_secs(30), events.recv()).await;
                let event = event.unwrap_or_else(|_| panic!("{:?}", told.text)).unwrap();
                told.take(&serde_json::from_str(&event.event_json).unwrap());
            }
            let (main, side) = (&told.steps[&chat.bot], &told.steps["side_1"]);
            assert!(side.contains("Updating its memory"), "{side}");
            assert!(!main.contains("its memory"), "{main}");

            // So does a device that opens one of them now.
            for (conversation, text) in &half {
                let request = GetBotConversationRequest {
                    bot_id: chat.bot.clone(),
                    conversation_id: conversation.clone(),
                };
                let read = chat.state.get_bot_conversation(&request).await.unwrap();
                let turn: Value = serde_json::from_str(&read.active_turn_json).unwrap();
                assert_eq!(turn["conversationId"], conversation.as_str());
                let parts = turn["parts"].as_array().unwrap();
                let written = parts.iter().find(|part| part["kind"] == "text").unwrap();
                assert_eq!(written["text"], text.as_str());
            }

            // The one that ends first takes nothing of the other with it.
            tea.wake();
            assert_eq!(answer(&mut finished).await, "Tea is\n\nIt is hot.");
            rivers.wake();
            assert_eq!(
                answer(&mut finished).await,
                "Rivers run\n\nThey end in the sea."
            );
            assert!(!chat.reads(None).await.contains("Tea"));
            assert!(!chat.reads(Some("side_1")).await.contains("Rivers"));
            chat.close().await;
        },
    );
}

/// A Side conversation remembers something while Main works. Main learns it with its next message, once, and
/// its session goes on (SIGO-1587).
async fn main_learns_once_what_another_remembered_meanwhile(bench: TestBench, cli: Cli) {
    let chat = Chat::open(bench, cli).await;
    let mut finished = chat.state.turns.owner_messages().subscribe();
    let says =
        async |heard: &mut Receiver<FinishedTurn>, conversation: Option<&str>, text: &str| {
            let script = chat.script(text, |reply| reply.say("Yes."));
            chat.send(conversation, text).await;
            assert_eq!(answer(heard).await, "Yes.");
            prompted(&script).await
        };
    let first = says(&mut finished, None, "First").await;

    let works = chat.script("Second", |reply| reply.hang().say("Main is done."));
    chat.send(None, "Second").await;
    let second = prompted(&works).await;
    chat.script("I like tea", |reply| {
        let note = json!({ "entry": "Likes tea" });
        reply.call("bot_update_memory", note).say("Noted.")
    });
    chat.send(Some("side_1"), "I like tea").await;
    assert_eq!(answer(&mut finished).await, "Noted.");
    works.wake();
    assert_eq!(answer(&mut finished).await, "Main is done.");

    let third = says(&mut finished, None, "Third").await;
    let fourth = says(&mut finished, None, "Fourth").await;
    let side = says(&mut finished, Some("side_1"), "Fifth").await;
    for (turn, number) in [(&first, 1), (&second, 2), (&third, 3), (&fourth, 4)] {
        assert_eq!(turn["turn"], number);
        assert_eq!(turn["pid"], first["pid"]);
        assert_eq!(turn["thread"], first["thread"]);
    }
    let is_told = |turn: &Value| {
        let prompt = turn["prompt"].as_str().unwrap();
        prompt.contains("memory_update") && prompt.contains("Likes tea")
    };
    assert!(is_told(&third), "{third}");
    for turn in [&second, &fourth] {
        assert!(!is_told(turn), "{turn}");
    }
    assert_eq!(side["turn"], 2);
    chat.close().await;
}

#[test]
fn main_learns_once_what_another_remembered_meanwhile_with_claude_code() {
    isolated(
        main_learns_once_what_another_remembered_meanwhile_with_claude_code,
        async |bench| {
            main_learns_once_what_another_remembered_meanwhile(bench, Cli::Claude).await;
        },
    );
}

#[test]
fn main_learns_once_what_another_remembered_meanwhile_with_codex() {
    isolated(
        main_learns_once_what_another_remembered_meanwhile_with_codex,
        async |bench| {
            main_learns_once_what_another_remembered_meanwhile(bench, Cli::Codex).await;
        },
    );
}

#[test]
fn another_model_is_for_the_next_turn_and_leaves_the_one_that_runs() {
    isolated(
        another_model_is_for_the_next_turn_and_leaves_the_one_that_runs,
        async |bench| {
            let chat = Chat::open(bench, Cli::Claude).await;
            let mut finished = chat.state.turns.owner_messages().subscribe();
            let first = chat.script("First", |reply| reply.hang().say("Re: First"));
            chat.send(None, "First").await;
            let before = prompted(&first).await;

            let chosen = chat.bench.claude_brain_program().with_extension("model");
            std::fs::write(chosen, "claude-opus-4-5").unwrap();
            let beside = chat.script("Beside", |reply| reply.say("Re: Beside"));
            chat.send(Some("side_1"), "Beside").await;
            assert_eq!(answer(&mut finished).await, "Re: Beside");
            first.wake();
            assert_eq!(answer(&mut finished).await, "Re: First");

            let next = chat.script("Second", |reply| reply.say("Re: Second"));
            chat.send(None, "Second").await;
            assert_eq!(answer(&mut finished).await, "Re: Second");
            let model = |turn: &Value| turn["model"].as_str().unwrap().to_owned();
            assert_eq!(model(&before), "claude-sonnet-4-5");
            for script in [&beside, &next] {
                assert_eq!(model(&prompted(script).await), "claude-opus-4-5");
            }
            chat.close().await;
        },
    );
}

/// All threads of Codex are in one server, and Sigo ends it when one does what no Bot may.
#[test]
fn a_turn_whose_server_ended_because_of_another_starts_again_or_says_why_it_cannot() {
    isolated(
        a_turn_whose_server_ended_because_of_another_starts_again_or_says_why_it_cannot,
        async |bench| {
            let chat = Chat::open(bench, Cli::Codex).await;
            let mut finished = chat.state.turns.owner_messages().subscribe();
            // One that did nothing yet, in a thread that is new.
            let waits = chat.script("Main question", |reply| reply.hang().say("Never said"));
            chat.send(None, "Main question").await;
            let before = prompted(&waits).await;
            // One whose tool ran.
            let note = json!({ "entry": "Likes tea" });
            let acted = chat.script("I like tea", |reply| {
                reply
                    .call("bot_update_memory", note)
                    .hang()
                    .say("Never said")
            });
            chat.send(Some("side_1"), "I like tea").await;
            acted.event("called").await;

            let again = chat.script("Main question", |reply| reply.say("Main answer"));
            // It would be taken if the turn ran again.
            let twice = chat.script("I like tea", |reply| reply.say("Twice"));
            chat.script("Look around", |reply| reply.run_command().hang());
            chat.send(Some("side_2"), "Look around").await;

            assert_eq!(answer(&mut finished).await, "Main answer");
            let after = prompted(&again).await;
            assert_ne!(after["pid"], before["pid"]);
            assert!(after["prompt"].as_str().unwrap().contains("<system>"));

            let failures = eventually("both failures", async || {
                let failures = chat.failures().await;
                (failures.len() == 2).then_some(failures)
            })
            .await;
            let [(side, why), (rogue, what)] = failures.try_into().unwrap();
            assert_eq!((side.as_str(), rogue.as_str()), ("side_1", "side_2"));
            assert_eq!(
                why,
                "Codex was stopped because of a problem in another conversation. Look at what was done \
                 here before you try again."
            );
            assert!(what.contains("used a tool outside this turn"), "{what}");
            assert!(chat.reads(Some("side_1")).await.contains("Likes tea"));
            assert_eq!(twice.events(), Vec::<Value>::new());
            chat.close().await;
        },
    );
}
