//! All conversations with Codex share one server, and each has a thread of its own (SIGO-1581, ADR-0032).

#![cfg(unix)]

mod common;
mod test_bench;

use std::sync::Arc;
use std::time::Duration;

use common::{FakeActivity, open_state_keeping};
use serde_json::{Value, json};
use sigo_bots::{BotsServiceState, KeepCliProcesses};
use sigo_platform::memory::MemoryPressure;
use sigo_platform::process::{Signal, is_process_alive, signal_process};
use sigo_protocol::bots::v1::{
    BotAvatar, CreateBotRequest, GetBotConversationRequest, SaveBotDocumentRequest,
    SendBotMessageRequest, StopBotTurnRequest,
};
use test_bench::{Reply, Script, TestBench, eventually, isolated};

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
            operation_id: text.to_owned(),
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

#[test]
fn a_memory_that_changes_elsewhere_reaches_the_thread_that_waits() {
    isolated(
        a_memory_that_changes_elsewhere_reaches_the_thread_that_waits,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let remembers = async |memory: &str| {
                let request = SaveBotDocumentRequest {
                    bot_id: bot.clone(),
                    kind: "memory".to_owned(),
                    content: memory.to_owned(),
                };
                chat.state.save_document(request).await.unwrap();
            };
            remembers("# Memory\n\n- Ken is away\n").await;
            let first = chat.say(&bot, "First").await;
            assert!(is_rebuilt(&first));
            remembers("# Memory\n\n- Ada reviews\n").await;
            // To open the conversation gets nothing ready that the next turn cannot use.
            chat.reads(&bot).await;
            let second = chat.say(&bot, "Second").await;
            assert_eq!(second["thread"], first["thread"]);
            assert_eq!(chat.threads().len(), 1);
            let prompt = second["prompt"].as_str().unwrap();
            assert!(!prompt.contains("<system>") && !prompt.contains("First"));
            let (gone, new) = prompt.split_once("new or corrected").unwrap();
            assert!(gone.contains("no longer hold") && gone.contains("- Ken is away\n"));
            assert!(new.contains("- Ada reviews\n"), "{prompt}");
            let third = chat.say(&bot, "Third").await;
            assert_eq!(third["thread"], first["thread"]);
            assert!(!third["prompt"].as_str().unwrap().contains("memory_update"));

            // A lost server: the thread is resumed with the prompt that it began with.
            signal_process(pid(&third), Signal::Kill).unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
            remembers("# Memory\n\n- Ken is back\n").await;
            let fourth = chat.say(&bot, "Fourth").await;
            assert_eq!(fourth["resumes"], first["thread"]);
            let prompt = fourth["prompt"].as_str().unwrap();
            assert!(prompt.contains("- Ada reviews\n") && prompt.contains("- Ken is back\n"));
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
