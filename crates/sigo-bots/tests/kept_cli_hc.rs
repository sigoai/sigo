//! A conversation with Claude Code keeps its process between two turns (SIGO-1576, ADR-0032). The process is a cache:
//! whenever it goes, the owner gets the same answers.

#![cfg(unix)]

mod common;
#[path = "kept_cli_hc/joining.rs"]
mod joining;
mod test_bench;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use common::{FakeActivity, TWO_STEPS, open_state_keeping, said_steps, start_rpc};
use serde_json::{Value, json};
use sigo_bots::{BotsServiceState, KeepCliProcesses};
use sigo_platform::memory::MemoryPressure;
use sigo_platform::process::{Signal, is_process_alive, signal_process};
use sigo_protocol::bots::v1::{
    BotAvatar, BotsServiceClient, CreateBotRequest, DeleteBotConversationRequest, DeleteBotRequest,
    GetBotConversationRequest, NewBotAttachment, PutBotAttachmentRequest, SaveBotDocumentRequest,
    SendBotMessageRequest, StopBotTurnRequest, put_bot_attachment_request::Target,
};
use sigo_rpc::RpcCallOptions;
use test_bench::{Reply, Script, TestBench, eventually, isolated};

struct Chat {
    bench: TestBench,
    state: Arc<BotsServiceState>,
    bots: BotsServiceClient,
    activity: FakeActivity,
    _rpc: Box<dyn std::any::Any>,
}

/// What the program was prompted with in a turn.
struct Turn(Value);

impl Turn {
    fn pid(&self) -> u32 {
        u32::try_from(self.0["pid"].as_u64().unwrap()).unwrap()
    }

    /// Its place among the turns of its process.
    fn number(&self) -> u64 {
        self.0["turn"].as_u64().unwrap()
    }

    fn prompt(&self) -> &str {
        self.0["prompt"].as_str().unwrap()
    }

    fn resumes(&self) -> Option<&str> {
        self.0["resumes"].as_str()
    }

    fn is_rebuilt(&self) -> bool {
        self.resumes().is_none() && self.prompt().contains("<system>")
    }
}

impl Chat {
    async fn open(bench: TestBench) -> Self {
        Self::open_with(bench, KeepCliProcesses::default()).await
    }

    async fn open_with(bench: TestBench, keep: KeepCliProcesses) -> Self {
        let activity = FakeActivity::new();
        let program = bench.claude_brain_program();
        let state = open_state_keeping(&bench.state_dir(), &activity, program, keep).await;
        let (bots, tasks, session, revocation, dispatch) = start_rpc(&state);
        Self {
            bench,
            state,
            bots,
            activity,
            _rpc: Box::new((tasks, session, revocation, dispatch)),
        }
    }

    async fn bot(&self) -> String {
        let request = CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            responsibility: String::new(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            imports: None,
        };
        let created = self.bots.create_bot(&request, RpcCallOptions::default());
        created.await.unwrap().bot.unwrap().id
    }

    /// Sends a message and returns its conversation and turn.
    async fn send(&self, request: SendBotMessageRequest) -> (String, String) {
        let sent = self
            .bots
            .send_bot_message(&request, RpcCallOptions::default());
        let sent = sent.await.unwrap();
        (sent.conversation_id, sent.turn_id)
    }

    /// One turn of the Main conversation that ends with an answer.
    async fn say(&self, bot: &str, text: &str) -> Turn {
        self.turn(bot, text, Reply::when(text), Vec::new()).await
    }

    async fn turn(&self, bot: &str, text: &str, reply: Reply, attachments: Vec<String>) -> Turn {
        let answer = format!("Re: {text}");
        let script = self.bench.brain_replies(&reply.say(&answer));
        let mut finished = self.state.turns.owner_messages().subscribe();
        self.send(message(bot, text, attachments)).await;
        let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
        assert_eq!(turn.unwrap().unwrap().reply, answer);
        prompted(&script).await
    }

    /// The items of the Main conversation as the owner reads them.
    async fn transcript(&self, bot: &str) -> String {
        let request = GetBotConversationRequest {
            bot_id: bot.to_owned(),
            conversation_id: bot.to_owned(),
        };
        let read = self
            .bots
            .get_bot_conversation(&request, RpcCallOptions::default());
        let read = read.await.unwrap();
        let items = read.items.into_iter().map(|item| item.payload_json);
        items.collect::<Vec<_>>().join("\n")
    }

    async fn close(self) {
        self.state.shutdown();
        self.state.close().await;
    }
}

fn message(bot: &str, text: &str, attachment_ids: Vec<String>) -> SendBotMessageRequest {
    SendBotMessageRequest {
        conversation_id: bot.to_owned(),
        bot_id: bot.to_owned(),
        text: text.to_owned(),
        operation_id: text.chars().take(64).collect(),
        attachment_ids,
        ..Default::default()
    }
}

async fn prompted(script: &Script) -> Turn {
    Turn(script.event("prompted").await)
}

async fn gone(pid: u32) {
    let end = async || (!is_process_alive(pid)).then_some(());
    eventually("the end of a process", end).await;
}

/// The session files of Claude Code.
fn session_files() -> Vec<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    let projects = std::fs::read_dir(home.join(".claude/projects"));
    let folders = projects.into_iter().flatten().flatten();
    folders
        .flat_map(|folder| std::fs::read_dir(folder.path()).into_iter().flatten())
        .map(|file| file.unwrap().path())
        .collect()
}

#[test]
fn consecutive_turns_go_on_in_one_process() {
    isolated(consecutive_turns_go_on_in_one_process, async |bench| {
        let chat = Chat::open(bench).await;
        let bot = chat.bot().await;
        let mut picture = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(4, 4)
            .write_to(&mut picture, image::ImageFormat::Png)
            .unwrap();
        let request = PutBotAttachmentRequest {
            bot_id: bot.clone(),
            target: Some(Target::New(NewBotAttachment {
                conversation_id: bot.clone(),
                operation_id: "up".to_owned(),
                name: String::new(),
            })),
            data: picture.into_inner(),
        };
        let put = chat
            .bots
            .put_bot_attachment(&request, RpcCallOptions::default());
        let id = put.await.unwrap().attachment.unwrap().id;
        let look = Reply::when("Look at this");
        let first = chat.turn(&bot, "Look at this", look, vec![id]).await;
        assert!(first.is_rebuilt());

        // The bridge of the process runs the tools of the second turn for the second turn.
        let remember = json!({ "entry": "Likes tea" });
        let reply = Reply::when("I like tea").call("bot_update_memory", remember);
        let second = chat.turn(&bot, "I like tea", reply, Vec::new()).await;
        let transcript = chat.transcript(&bot).await;
        assert!(transcript.contains("Likes tea"), "{transcript}");
        assert_eq!((second.pid(), second.number()), (first.pid(), 2));
        assert!(!second.prompt().contains("<system>") && !second.prompt().contains("Look at this"));
        // Claude Code leaves a copy of each picture there.
        assert_eq!(second.0["left"], json!([]));
        let directory = PathBuf::from(second.0["directory"].as_str().unwrap());
        assert!(directory.exists());

        // The process keeps the Runtime awake.
        eventually("the lease of the process alone", async || {
            (chat.activity.leases() == 1).then_some(())
        })
        .await;
        chat.state.shutdown();
        gone(first.pid()).await;
        assert!(!directory.exists());
        assert_eq!(chat.activity.leases(), 0);
        chat.close().await;
    });
}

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
            chat.turn(&bot, "I like tea", reply, Vec::new()).await;
            assert_eq!(said_steps(&mut events), TWO_STEPS);
            chat.close().await;
        },
    );
}

#[test]
fn a_stop_keeps_the_process_and_what_the_bot_wrote() {
    isolated(
        a_stop_keeps_the_process_and_what_the_bot_wrote,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let first = chat.say(&bot, "First").await;
            let story = Reply::when("Tell me a story").write("Once upon");
            // The second stop comes before anything was written.
            for (text, reply) in [
                ("Tell me a story", story),
                ("Another one", Reply::when("Another one")),
            ] {
                let script = chat.bench.brain_replies(&reply.hang().say("The end."));
                let mut events = chat.state.subscribe_events();
                let (conversation_id, turn_id) = chat.send(message(&bot, text, Vec::new())).await;
                let working = prompted(&script).await;
                assert_eq!(working.pid(), first.pid());
                if text == "Tell me a story" {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
                let request = StopBotTurnRequest {
                    bot_id: bot.clone(),
                    turn_id,
                    conversation_id,
                };
                let stop = chat.bots.stop_bot_turn(&request, RpcCallOptions::default());
                stop.await.unwrap();
                eventually("the end of the turn", async || {
                    while let Ok(event) = events.try_recv() {
                        if event.kind == "turn_finished" {
                            return Some(());
                        }
                    }
                    None
                })
                .await;
            }
            let transcript = chat.transcript(&bot).await;
            assert!(transcript.contains("Once upon"), "{transcript}");
            assert!(!transcript.contains("The end."), "{transcript}");

            let next = chat.say(&bot, "Go on").await;
            assert_eq!((next.pid(), next.number()), (first.pid(), 4));
            assert!(!next.prompt().contains("Another one"), "{}", next.prompt());
            chat.close().await;
        },
    );
}

#[test]
fn a_lost_process_is_not_noticed() {
    isolated(a_lost_process_is_not_noticed, async |bench| {
        let chat = Chat::open(bench).await;
        let bot = chat.bot().await;
        let first = chat.say(&bot, "First").await;
        let kill = async |pid: u32| {
            signal_process(pid, Signal::Kill).unwrap();
            // It stays a zombie until Sigo looks.
            tokio::time::sleep(Duration::from_millis(100)).await;
        };

        // Lost between two turns: another process resumes the session.
        kill(first.pid()).await;
        let second = chat.say(&bot, "Second").await;
        assert_ne!(second.pid(), first.pid());
        assert!(second.resumes().is_some() && !second.prompt().contains("First"));

        // The session is lost too: a new one gets the conversation from the record.
        kill(second.pid()).await;
        for file in session_files() {
            std::fs::remove_file(file).unwrap();
        }
        let third = chat.say(&bot, "Third").await;
        assert!(third.is_rebuilt() && third.prompt().contains("Re: Second"));

        // Lost with the message in it, when nobody can tell whether it is in the session.
        let dies = chat.bench.brain_replies(&Reply::when("Fourth").die());
        let fourth = chat.say(&bot, "Fourth").await;
        assert_eq!(prompted(&dies).await.pid(), third.pid());
        assert!(fourth.is_rebuilt() && fourth.prompt().contains("Re: Third"));
        assert_eq!(fourth.prompt().matches("Fourth").count(), 1);
        chat.close().await;
    });
}

/// A tool that ran must not run again, so the owner decides.
#[test]
fn a_process_that_is_lost_after_a_tool_ends_the_turn() {
    isolated(
        a_process_that_is_lost_after_a_tool_ends_the_turn,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            chat.say(&bot, "First").await;
            let remember = json!({ "entry": "Likes tea" });
            let reply = Reply::when("I like tea").call("bot_update_memory", remember);
            let script = chat.bench.brain_replies(&reply.die());
            let mut events = chat.state.subscribe_events();
            chat.send(message(&bot, "I like tea", Vec::new())).await;
            script.event("called").await;
            eventually("the failure", async || {
                while let Ok(event) = events.try_recv() {
                    if event.event_json.contains("Claude Code exited with code 1") {
                        return Some(());
                    }
                }
                None
            })
            .await;
            chat.close().await;
        },
    );
}

/// A message long enough that it does not stay as it is once it is summed up.
fn long(text: &str) -> String {
    format!("{text}{}", " and".repeat(600))
}

fn summary(words: &str) -> Reply {
    let json = json!({ "summary": words, "constraints": [] });
    Reply::when("Summarize conversation history").say(&json.to_string())
}

impl Chat {
    /// Two turns, the second of which leaves the context more than half full.
    async fn fill(&self, bot: &str) -> Turn {
        let first = long("First");
        self.turn(bot, &first, Reply::when("First"), Vec::new())
            .await;
        let second = long("Second");
        let fills = Reply::when("Second").fill(2_500, 4_000);
        self.turn(bot, &second, fills, Vec::new()).await
    }

    async fn compacted_through(&self, bot: &str) -> u32 {
        let request = GetBotConversationRequest {
            bot_id: bot.to_owned(),
            conversation_id: bot.to_owned(),
        };
        let read = self
            .bots
            .get_bot_conversation(&request, RpcCallOptions::default());
        read.await.unwrap().compacted_through_seq
    }

    async fn compacted(&self, bot: &str) {
        eventually("the checkpoint", async || {
            (self.compacted_through(bot).await > 0).then_some(())
        })
        .await;
    }
}

/// The memory of the computer that runs the test is not what it is about.
fn with_memory() -> KeepCliProcesses {
    KeepCliProcesses {
        memory: Arc::new(|| MemoryPressure::Normal),
        ..KeepCliProcesses::default()
    }
}

#[test]
fn a_summary_is_made_beside_the_answers() {
    isolated(a_summary_is_made_beside_the_answers, async |bench| {
        let chat = Chat::open_with(bench, with_memory()).await;
        let bot = chat.bot().await;
        let hangs = Reply::when("Summarize conversation history").hang();
        let json = json!({ "summary": "They said First.", "constraints": [] });
        let hanging = chat.bench.brain_replies(&hangs.say(&json.to_string()));
        let second = chat.fill(&bot).await;
        prompted(&hanging).await;

        // Neither this conversation nor another one of the Bot waits for it.
        let third = chat.say(&bot, "Third").await;
        assert_eq!((third.pid(), third.number()), (second.pid(), 3));
        let script = chat
            .bench
            .brain_replies(&Reply::when("Beside").say("Re: Beside"));
        let mut finished = chat.state.turns.owner_messages().subscribe();
        let side = SendBotMessageRequest {
            conversation_id: "side_1".to_owned(),
            opens_conversation: true,
            ..message(&bot, "Beside", Vec::new())
        };
        chat.send(side).await;
        prompted(&script).await;
        let answered = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
        assert_eq!(answered.unwrap().unwrap().reply, "Re: Beside");

        // The summary comes in the middle of an answer, which ends in the session it began in.
        let writes = Reply::when("Fourth").hang().say("Re: Fourth");
        let writing = chat.bench.brain_replies(&writes);
        let mut finished = chat.state.turns.owner_messages().subscribe();
        chat.send(message(&bot, "Fourth", Vec::new())).await;
        assert_eq!(prompted(&writing).await.pid(), second.pid());
        hanging.wake();
        hanging.event("replied").await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(chat.compacted_through(&bot).await, 0);
        assert!(is_process_alive(second.pid()));
        writing.wake();
        assert_eq!(finished.recv().await.unwrap().reply, "Re: Fourth");

        // Then the conversation goes on from the summary, in a process that is there already.
        chat.compacted(&bot).await;
        gone(second.pid()).await;
        // Those of both conversations, of the summary, and this one.
        let ahead = eventually("a process before its turn", async || {
            let started = chat.bench.started_brains();
            (started.len() == 4).then(|| started[3])
        })
        .await;
        let fifth = chat.say(&bot, "Fifth").await;
        assert_eq!((fifth.pid(), fifth.number()), (ahead, 1));
        assert!(fifth.is_rebuilt() && fifth.prompt().contains("They said First."));
        assert!(!fifth.prompt().contains("First and"));
        for kept in ["Second and", "Third", "Re: Fourth"] {
            assert!(fifth.prompt().contains(kept), "{kept}");
        }
        let sixth = chat.say(&bot, "Sixth").await;
        assert_eq!((sixth.pid(), sixth.number()), (fifth.pid(), 2));
        chat.close().await;
    });
}

#[test]
fn a_process_that_was_started_ahead_goes_with_its_bot() {
    isolated(
        a_process_that_was_started_ahead_goes_with_its_bot,
        async |bench| {
            let chat = Chat::open_with(bench, with_memory()).await;
            let bot = chat.bot().await;
            chat.bench.brain_replies(&summary("They said First."));
            chat.fill(&bot).await;
            // The one of the conversation, of the summary, and this one.
            let ahead = eventually("a process before its turn", async || {
                let started = chat.bench.started_brains();
                (started.len() == 3).then(|| started[2])
            })
            .await;
            let request = DeleteBotRequest { bot_id: bot };
            let deleted = chat.bots.delete_bot(&request, RpcCallOptions::default());
            deleted.await.unwrap();
            gone(ahead).await;
            chat.close().await;
        },
    );
}

/// Claude Code reports all requests of a turn together, and each of them repeats the whole context.
#[test]
fn many_requests_in_a_turn_do_not_make_a_context_full() {
    isolated(
        many_requests_in_a_turn_do_not_make_a_context_full,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            chat.say(&bot, &long("First")).await;
            let fills = Reply::when("Second").fill(1_500, 4_000);
            chat.turn(&bot, &long("Second"), fills, Vec::new()).await;
            // The bench refuses a request for a summary, because none is scripted.
            tokio::time::sleep(Duration::from_millis(500)).await;
            chat.say(&bot, "Third").await;
            assert_eq!(chat.compacted_through(&bot).await, 0);
            chat.close().await;
        },
    );
}

#[test]
fn a_process_that_was_started_ahead_and_is_lost_is_not_noticed() {
    isolated(
        a_process_that_was_started_ahead_and_is_lost_is_not_noticed,
        async |bench| {
            let chat = Chat::open_with(bench, with_memory()).await;
            let bot = chat.bot().await;
            chat.bench.brain_replies(&summary("They said First."));
            chat.fill(&bot).await;
            chat.compacted(&bot).await;
            let dies = chat.bench.brain_replies(&Reply::when("Third").die());
            let third = chat.say(&bot, "Third").await;
            assert_ne!(prompted(&dies).await.pid(), third.pid());
            assert!(third.is_rebuilt() && third.prompt().contains("They said First."));
            chat.close().await;
        },
    );
}

#[test]
fn another_model_or_prompt_gets_another_session() {
    isolated(
        another_model_or_prompt_gets_another_session,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let first = chat.say(&bot, "First").await;
            let model = chat.bench.claude_brain_program().with_extension("model");
            std::fs::write(model, "claude-opus-4-5").unwrap();
            let second = chat.say(&bot, "Second").await;
            assert!(second.is_rebuilt() && !is_process_alive(first.pid()));

            let request = SaveBotDocumentRequest {
                bot_id: bot.clone(),
                kind: "soul".to_owned(),
                content: "Answer in verse.".to_owned(),
            };
            let saved = chat
                .bots
                .save_bot_document(&request, RpcCallOptions::default());
            saved.await.unwrap();
            let third = chat.say(&bot, "Third").await;
            assert!(third.is_rebuilt() && third.prompt().contains("Answer in verse."));
            assert!(!is_process_alive(second.pid()));
            assert_eq!(chat.say(&bot, "Fourth").await.pid(), third.pid());
            chat.close().await;
        },
    );
}

#[test]
fn a_process_that_waited_too_long_ends_and_its_session_goes_on() {
    isolated(
        a_process_that_waited_too_long_ends_and_its_session_goes_on,
        async |bench| {
            assert_eq!(KeepCliProcesses::default().idle, Duration::from_mins(10));
            let keep = KeepCliProcesses {
                idle: Duration::from_millis(400),
                memory: Arc::new(|| MemoryPressure::Normal),
            };
            let chat = Chat::open_with(bench, keep).await;
            let bot = chat.bot().await;
            let first = chat.say(&bot, "First").await;
            gone(first.pid()).await;
            eventually("no lease", async || {
                (chat.activity.leases() == 0).then_some(())
            })
            .await;
            let second = chat.say(&bot, "Second").await;
            assert!(second.resumes().is_some() && !second.prompt().contains("First"));
            chat.close().await;
        },
    );
}

#[test]
fn short_memory_ends_the_process_that_waited_longest() {
    isolated(
        short_memory_ends_the_process_that_waited_longest,
        async |bench| {
            static LEVEL: AtomicU8 = AtomicU8::new(0);
            let keep = KeepCliProcesses {
                idle: Duration::from_secs(60),
                memory: Arc::new(|| match LEVEL.load(Ordering::SeqCst) {
                    0 => MemoryPressure::Normal,
                    1 => MemoryPressure::Short,
                    _ => MemoryPressure::Critical,
                }),
            };
            let chat = Chat::open_with(bench, keep).await;
            let mut pids = Vec::new();
            for name in ["One", "Two", "Three"] {
                let bot = chat.bot().await;
                pids.push(chat.say(&bot, name).await.pid());
            }
            LEVEL.store(1, Ordering::SeqCst);
            gone(pids[0]).await;
            assert!(is_process_alive(pids[1]) && is_process_alive(pids[2]));
            gone(pids[1]).await;
            LEVEL.store(2, Ordering::SeqCst);
            assert!(is_process_alive(pids[2]), "a person goes on with the last");
            gone(pids[2]).await;
            chat.close().await;
        },
    );
}

#[test]
fn a_deleted_conversation_leaves_neither_a_process_nor_a_file() {
    isolated(
        a_deleted_conversation_leaves_neither_a_process_nor_a_file,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let main = chat.say(&bot, "First").await;

            // Also how the conversations of a moved Bot and of a Routine go.
            let script = chat
                .bench
                .brain_replies(&Reply::when("Beside").say("Re: Beside"));
            let mut finished = chat.state.turns.owner_messages().subscribe();
            let request = SendBotMessageRequest {
                conversation_id: "side_1".to_owned(),
                opens_conversation: true,
                ..message(&bot, "Beside", Vec::new())
            };
            let (conversation_id, _) = chat.send(request).await;
            let side = prompted(&script).await;
            finished.recv().await.unwrap();
            assert_ne!(side.pid(), main.pid());
            assert_eq!(session_files().len(), 2);
            let request = DeleteBotConversationRequest {
                bot_id: bot.clone(),
                conversation_id,
            };
            let deleted = chat
                .bots
                .delete_bot_conversation(&request, RpcCallOptions::default());
            deleted.await.unwrap();
            assert!(!is_process_alive(side.pid()) && is_process_alive(main.pid()));
            assert_eq!(session_files().len(), 1);

            let request = DeleteBotRequest { bot_id: bot };
            let deleted = chat.bots.delete_bot(&request, RpcCallOptions::default());
            deleted.await.unwrap();
            assert!(!is_process_alive(main.pid()));
            assert_eq!(session_files(), Vec::<PathBuf>::new());
            chat.close().await;
        },
    );
}
