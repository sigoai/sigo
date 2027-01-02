//! All conversations with Codex share one server, and each has a thread of its own (SIGO-1581, ADR-0032).

#![cfg(unix)]

mod common;
mod test_bench;

use std::sync::Arc;
use std::time::Duration;

use common::{FakeActivity, TWO_STEPS, open_state_keeping, said_steps};
use serde_json::{Value, json};
use sigo_bots::{BotsServiceState, KeepCliProcesses};
use sigo_platform::memory::MemoryPressure;
use sigo_platform::process::{Signal, is_process_alive, signal_process};
use sigo_protocol::bots::v1::{
    BotAvatar, CreateBotRequest, GetBotConversationRequest, SendBotMessageRequest,
    StartCleanBotContextRequest, StopBotTurnRequest,
};
use test_bench::{Reply, Script, Takes, TestBench, eventually, isolated};

struct Chat {
    bench: TestBench,
    state: Arc<BotsServiceState>,
}

impl Chat {
    async fn open(bench: TestBench) -> Self {
        let keep = KeepCliProcesses {
            memory: Arc::new(|| MemoryPressure::Normal),
            ..KeepCliProcesses::default()
        };
        let program = bench.brain_program();
        let activity = FakeActivity::new();
        let state = open_state_keeping(&bench.state_dir(), &activity, program, keep).await;
        Self { bench, state }
    }

    async fn bot(&self) -> String {
        let request = CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            responsibility: String::new(),
            runtime: "local".to_owned(),
            agent_driver: "codex".to_owned(),
            imports: None,
        };
        self.state
            .create_bot(request)
            .await
            .unwrap()
            .bot
            .unwrap()
            .id
    }

    async fn send(&self, bot: &str, text: &str) -> String {
        let request = SendBotMessageRequest {
            conversation_id: bot.to_owned(),
            bot_id: bot.to_owned(),
            text: text.to_owned(),
            operation_id: text.chars().take(64).collect(),
            ..Default::default()
        };
        self.state
            .turns
            .send_message(request)
            .await
            .unwrap()
            .turn_id
    }

    /// What Codex was prompted with in a turn that ends with an answer.
    async fn say(&self, bot: &str, text: &str) -> Value {
        let script = self
            .bench
            .brain_replies(&Reply::when(text).say(&format!("Re: {text}")));
        let mut finished = self.state.turns.owner_messages().subscribe();
        self.send(bot, text).await;
        self.answered(&mut finished).await;
        script.event("prompted").await
    }

    async fn answered<T: Clone>(&self, finished: &mut tokio::sync::broadcast::Receiver<T>) {
        let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv());
        turn.await.unwrap().unwrap();
    }

    /// The owner opens the Main conversation.
    async fn reads(&self, bot: &str) -> String {
        let request = GetBotConversationRequest {
            bot_id: bot.to_owned(),
            conversation_id: bot.to_owned(),
        };
        let read = self.state.get_bot_conversation(&request).await.unwrap();
        let items = read.items.into_iter().map(|item| item.payload_json);
        items.collect::<Vec<_>>().join("\n")
    }

    /// The threads that were opened, in order, with how.
    fn threads(&self) -> Vec<(String, String)> {
        let opened = std::fs::read_to_string(self.bench.root().join("codex-threads"));
        let opened = opened.unwrap_or_default();
        let lines = opened.lines().map(|line| line.split_once(' ').unwrap());
        lines
            .map(|(how, id)| (how.to_owned(), id.to_owned()))
            .collect()
    }

    async fn close(self) {
        self.state.shutdown();
        self.state.close().await;
    }
}

fn is_rebuilt(turn: &Value) -> bool {
    turn["resumes"].is_null() && turn["prompt"].as_str().unwrap().contains("<system>")
}

fn pid(turn: &Value) -> u32 {
    u32::try_from(turn["pid"].as_u64().unwrap()).unwrap()
}

async fn working(script: &Script) -> Value {
    script.event("prompted").await
}

#[test]
fn a_conversation_that_is_opened_has_its_thread_before_the_first_message() {
    isolated(
        a_conversation_that_is_opened_has_its_thread_before_the_first_message,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            chat.reads(&bot).await;
            let [(how, thread)] =
                eventually("a thread", async || chat.threads().try_into().ok()).await;
            assert_eq!(how, "new");
            // Again and again changes nothing, and no model was asked: no script was needed.
            for _ in 0..3 {
                chat.reads(&bot).await;
            }
            let first = chat.say(&bot, "First").await;
            assert!(is_rebuilt(&first) && first["thread"] == thread.as_str());
            chat.reads(&bot).await;
            let second = chat.say(&bot, "Second").await;
            assert_eq!(second["thread"], first["thread"]);
            assert!(!second["prompt"].as_str().unwrap().contains("First"));
            assert_eq!(chat.threads().len(), 1);
            chat.close().await;
        },
    );
}

#[test]
fn conversations_share_the_server_and_not_the_thread() {
    isolated(
        conversations_share_the_server_and_not_the_thread,
        async |bench| {
            let chat = Chat::open(bench).await;
            let (one, other) = (chat.bot().await, chat.bot().await);
            let first = chat.say(&one, "First").await;
            let beside = chat.say(&other, "Beside").await;
            assert_eq!(pid(&beside), pid(&first));
            assert_ne!(beside["thread"], first["thread"]);

            // Both work at the same time, each with its own tools.
            let scripts = ["Like tea", "Like milk"].map(|text| {
                let remember = json!({ "entry": text });
                let reply = Reply::when(text).hang().call("bot_update_memory", remember);
                chat.bench.brain_replies(&reply.say("Noted."))
            });
            let mut finished = chat.state.turns.owner_messages().subscribe();
            chat.send(&one, "Like tea").await;
            chat.send(&other, "Like milk").await;
            for script in &scripts {
                working(script).await;
            }
            for script in &scripts {
                script.wake();
            }
            chat.answered(&mut finished).await;
            chat.answered(&mut finished).await;
            let (of_one, of_other) = (chat.reads(&one).await, chat.reads(&other).await);
            assert!(of_one.contains("Like tea") && !of_one.contains("Like milk"));
            assert!(of_other.contains("Like milk") && !of_other.contains("Like tea"));
            chat.close().await;
            eventually("the end of the server", async || {
                (!is_process_alive(pid(&first))).then_some(())
            })
            .await;
        },
    );
}

/// Two turns, the second of which leaves the context more than half full. Each is too long to stay as it
/// is once it is summed up.
async fn fill(chat: &Chat, bot: &str, [one, two]: [&str; 2]) -> Value {
    let long = |text: &str| format!("{text}{}", " and".repeat(600));
    chat.say(bot, &long(one)).await;
    let fills = Reply::when(two).fill(2_500, 4_000).say("Noted.");
    let script = chat.bench.brain_replies(&fills);
    let mut finished = chat.state.turns.owner_messages().subscribe();
    chat.send(bot, &long(two)).await;
    chat.answered(&mut finished).await;
    working(&script).await
}

/// It has a thread of its own, which is closed without the server when nothing comes of it.
#[test]
fn a_summary_holds_up_no_conversation_on_the_server() {
    isolated(
        a_summary_holds_up_no_conversation_on_the_server,
        async |bench| {
            let chat = Chat::open(bench).await;
            let (one, other) = (chat.bot().await, chat.bot().await);
            let words = json!({ "summary": "They said First.", "constraints": [] });
            let hangs = Reply::when("Summarize conversation history").hang();
            let summary = chat.bench.brain_replies(&hangs.say(&words.to_string()));
            let second = fill(&chat, &one, ["First", "Second"]).await;
            let making = working(&summary).await;
            assert_eq!(pid(&making), pid(&second));
            assert_ne!(making["thread"], second["thread"]);

            let third = chat.say(&one, "Third").await;
            assert_eq!(third["thread"], second["thread"]);
            let beside = chat.say(&other, "Beside").await;
            assert_eq!(pid(&beside), pid(&second));

            // The next session has its thread before the next message.
            let opened = chat.threads().len();
            summary.wake();
            let ahead = eventually("the thread of the next session", async || {
                chat.threads().get(opened).cloned()
            })
            .await;
            let fourth = chat.say(&one, "Fourth").await;
            assert_eq!(
                ("new".to_owned(), fourth["thread"].as_str().unwrap()),
                (ahead.0, &*ahead.1)
            );
            let prompt = fourth["prompt"].as_str().unwrap();
            assert!(is_rebuilt(&fourth) && prompt.contains("They said First."));
            assert!(prompt.contains("Third") && !prompt.contains("First and"));

            // The model hangs, and the owner starts fresh.
            let hanging = chat
                .bench
                .brain_replies(&Reply::when("Summarize conversation history").hang());
            fill(&chat, &other, ["Fifth", "Sixth"]).await;
            working(&hanging).await;
            let request = StartCleanBotContextRequest {
                bot_id: other.clone(),
                conversation_id: other.clone(),
            };
            chat.state.turns.start_clean_context(request).await.unwrap();
            for bot in [&one, &other] {
                let next = chat.say(bot, &format!("Seventh of {bot}")).await;
                assert_eq!(pid(&next), pid(&second));
            }
            chat.close().await;
        },
    );
}

/// Codex forgets what it wrote of an answer that was stopped.
#[test]
fn after_a_stop_the_next_turn_knows_what_the_bot_wrote() {
    isolated(
        after_a_stop_the_next_turn_knows_what_the_bot_wrote,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let first = chat.say(&bot, "First").await;
            let story = Reply::when("Tell me a story").write("Once upon");
            let script = chat.bench.brain_replies(&story.hang().say("The end."));
            let mut events = chat.state.subscribe_events();
            let turn_id = chat.send(&bot, "Tell me a story").await;
            working(&script).await;
            tokio::time::sleep(Duration::from_millis(300)).await;
            let stop = StopBotTurnRequest {
                bot_id: bot.clone(),
                turn_id,
                conversation_id: bot.clone(),
            };
            chat.state.turns.stop_turn(stop).await.unwrap();
            while events.recv().await.unwrap().kind != "turn_finished" {}
            let read = chat.reads(&bot).await;
            assert!(
                read.contains("Once upon") && !read.contains("The end."),
                "{read}"
            );

            let next = chat.say(&bot, "Go on").await;
            assert_eq!(pid(&next), pid(&first));
            assert!(is_rebuilt(&next));
            assert!(next["prompt"].as_str().unwrap().contains("Once upon"));
            chat.close().await;
        },
    );
}

/// The same as with Claude Code.
#[test]
fn the_owner_reads_what_the_bot_does_until_it_is_over() {
    isolated(
        the_owner_reads_what_the_bot_does_until_it_is_over,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let mut events = chat.state.subscribe_events();
            let reply = Reply::when("I like tea")
                .call("bot_update_memory", json!({ "entry": "Likes tea" }))
                .call("bot_read_tasks", json!({}));
            chat.bench.brain_replies(&reply.say("Noted."));
            let mut finished = chat.state.turns.owner_messages().subscribe();
            chat.send(&bot, "I like tea").await;
            chat.answered(&mut finished).await;
            assert_eq!(said_steps(&mut events), TWO_STEPS);
            chat.close().await;
        },
    );
}

#[test]
fn a_lost_server_is_not_noticed() {
    isolated(a_lost_server_is_not_noticed, async |bench| {
        let chat = Chat::open(bench).await;
        let bot = chat.bot().await;
        let first = chat.say(&bot, "First").await;
        signal_process(pid(&first), Signal::Kill).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let second = chat.say(&bot, "Second").await;
        assert_ne!(pid(&second), pid(&first));
        assert_eq!(second["resumes"], first["thread"]);

        // Lost with the message in it.
        let dies = chat.bench.brain_replies(&Reply::when("Third").die());
        let third = chat.say(&bot, "Third").await;
        assert_eq!(pid(&working(&dies).await), pid(&second));
        assert!(is_rebuilt(&third) && third["prompt"].as_str().unwrap().contains("Re: Second"));
        chat.close().await;
    });
}

/// What the owner says while Codex works (SIGO-1580).
#[test]
fn messages_reach_codex_while_a_tool_runs_and_wait_while_it_writes() {
    isolated(
        messages_reach_codex_while_a_tool_runs_and_wait_while_it_writes,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let first = chat.say(&bot, "First").await;
            let remember = json!({ "entry": "Likes tea" });
            let works = Reply::when("I like tea")
                .hang()
                .work("bot_update_memory", remember, 2, Takes::Now)
                .say("Tea, in a green cup.");
            let script = chat.bench.brain_replies(&works);
            let mut finished = chat.state.turns.owner_messages().subscribe();
            let mut answer = async || {
                let turn = tokio::time::timeout(Duration::from_secs(30), finished.recv());
                turn.await.unwrap().unwrap()
            };
            let turn = chat.send(&bot, "I like tea").await;
            // One comes before the tool and one while it runs.
            working(&script).await;
            chat.send(&bot, "In a cup").await;
            script.wake();
            script.event("works").await;
            chat.send(&bot, "A green one").await;
            let answered = answer().await;
            assert_eq!(answered.turn_id.as_str(), turn);
            assert_eq!(answered.reply, "Tea, in a green cup.");
            for (number, text) in [(1, "In a cup"), (2, "A green one")] {
                let joined = script.nth_event("joined", number).await;
                let words = joined["text"].as_str().unwrap();
                assert!(words.contains(text), "{words}");
            }

            // The thread knows them. What comes while it writes is answered next.
            let story = Reply::when("Tell me a story").write("Once upon").hang();
            let script = chat.bench.brain_replies(&story.say("Once upon a time."));
            let next = chat
                .bench
                .brain_replies(&Reply::when("Shorter").say("Once."));
            chat.send(&bot, "Tell me a story").await;
            let told = working(&script).await;
            assert_eq!(told["thread"], first["thread"]);
            assert!(!told["prompt"].as_str().unwrap().contains("In a cup"));
            chat.send(&bot, "Shorter").await;
            script.wake();
            assert_eq!(answer().await.reply, "Once upon a time.");
            assert_eq!(answer().await.reply, "Once.");
            let next = working(&next).await;
            assert_eq!(next["thread"], first["thread"]);
            let prompt = next["prompt"].as_str().unwrap();
            assert!(prompt.contains("Shorter") && !prompt.contains("story"));
            chat.close().await;
        },
    );
}
