//! How long the owner waits for the first words of an answer from the real Claude Code (SIGO-1576). It asks the
//! model on the owner's subscription, about 20 times, so it runs by hand only:
//!
//! ```sh
//! SIGO_TEST_CLAUDE="$(command -v claude)" cargo test -p sigo-bots --test first_words -- --ignored --nocapture
//! ```
//!
//! Start it from a shell that no agent opened, or unset its `CLAUDE*` variables. The time runs from the message of the
//! owner to the first text that the CLI writes, so it has all that Sigo does before. Note how busy the computer was.

#![cfg(unix)]

mod common;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use common::{FakeActivity, open_state_keeping};
use serde_json::Value;
use sigo_bots::{BotsServiceState, KeepCliProcesses};
use sigo_platform::process::{Signal, signal_process_group};
use sigo_protocol::bots::v1::{
    BotAvatar, CreateBotRequest, DeleteBotRequest, GetBotConversationRequest, GetBotRequest,
    SendBotMessageRequest, StopBotTurnRequest,
};

/// Passes everything between Sigo and the real program on, and writes down when each event came.
const PROGRAM: &str = r#"#!/usr/bin/env python3
import json, os, subprocess, sys, time
here = os.path.dirname(os.path.abspath(__file__))
real = subprocess.Popen([open(os.path.join(here, "real")).read(), *sys.argv[1:]], stdout=subprocess.PIPE)
for line in real.stdout:
    at = time.time()
    sys.stdout.buffer.write(line)
    sys.stdout.buffer.flush()
    event = json.loads(line)
    delta = event.get("event", {}).get("delta", {})
    kind = "text" if delta.get("type") == "text_delta" else event["type"]
    with open(os.path.join(here, "events"), "a") as log:
        log.write(json.dumps({"at": at, "kind": kind, "group": os.getpgrp(), "session": event.get("session_id")}) + "\n")
sys.exit(real.wait())
"#;

const WARM: usize = 12;
const COLD: usize = 4;

struct Talk {
    folder: PathBuf,
    state: Arc<BotsServiceState>,
    bot: String,
    sent: usize,
}

fn now() -> f64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    since.as_secs_f64()
}

impl Talk {
    async fn open(responsibility: &str) -> Self {
        let real = std::env::var("SIGO_TEST_CLAUDE").expect("SIGO_TEST_CLAUDE names the program");
        let folder =
            std::env::temp_dir().join(format!("sigo-first-words-{}", uuid::Uuid::new_v4()));
        sigo_store::ensure_private_dir(&folder.join("state")).unwrap();
        std::fs::write(folder.join("real"), real).unwrap();
        let program = folder.join("claude");
        std::fs::write(&program, PROGRAM).unwrap();
        std::fs::set_permissions(
            &program,
            std::os::unix::fs::PermissionsExt::from_mode(0o700),
        )
        .unwrap();
        std::fs::write(program.with_extension("model"), "default").unwrap();
        let state = open_state_keeping(
            &folder.join("state"),
            &FakeActivity::new(),
            program,
            KeepCliProcesses {
                memory: Arc::new(|| sigo_platform::memory::MemoryPressure::Normal),
                ..KeepCliProcesses::default()
            },
        )
        .await;
        let created = state.create_bot(CreateBotRequest {
            name: "Juniper".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            responsibility: responsibility.to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            imports: None,
        });
        let bot = created.await.unwrap().bot.unwrap().id;
        Talk {
            folder,
            state,
            bot,
            sent: 0,
        }
    }

    /// With the Bot, Sigo deletes the files of its sessions.
    async fn close(self) {
        let request = DeleteBotRequest { bot_id: self.bot };
        self.state.delete_bot(request).await.unwrap();
        self.state.shutdown();
        self.state.close().await;
        let _ = std::fs::remove_dir_all(&self.folder);
    }

    fn events(&self, after: f64) -> Vec<Value> {
        let log = std::fs::read_to_string(self.folder.join("events")).unwrap_or_default();
        let events = log
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok());
        events
            .filter(|event: &Value| event["at"].as_f64().unwrap() > after)
            .collect()
    }

    async fn first_text(&self, after: f64) -> Value {
        for _ in 0..6_000 {
            let events = self.events(after);
            if let Some(text) = events.iter().find(|event| event["kind"] == "text") {
                return text.clone();
            }
            if events.iter().any(|event| event["kind"] == "result") {
                tokio::time::sleep(Duration::from_secs(1)).await;
                panic!("no answer: {}", self.failures().await.join("\n"));
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("no text within a minute");
    }

    async fn failures(&self) -> Vec<String> {
        let request = GetBotRequest {
            bot_id: self.bot.clone(),
            protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
        };
        self.state
            .get_bot(&request)
            .await
            .unwrap()
            .decision_cards_json
    }

    async fn send(&mut self, text: &str) -> String {
        self.sent += 1;
        let request = SendBotMessageRequest {
            conversation_id: self.bot.clone(),
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: format!("op_{}", self.sent),
            ..Default::default()
        };
        let sent = self.state.turns.send_message(request).await.unwrap();
        sent.turn_id
    }

    /// The seconds until the first words, the answer, and the process group that gave it.
    async fn ask(&mut self, text: &str) -> (f64, String, u32) {
        let mut finished = self.state.turns.owner_messages().subscribe();
        let at = now();
        self.send(text).await;
        let first = self.first_text(at).await;
        let answer = tokio::time::timeout(Duration::from_secs(60), finished.recv()).await;
        let group = u32::try_from(first["group"].as_u64().unwrap()).unwrap();
        (
            first["at"].as_f64().unwrap() - at,
            answer.unwrap().unwrap().reply,
            group,
        )
    }

    async fn reads(&self) -> String {
        let request = GetBotConversationRequest {
            bot_id: self.bot.clone(),
            conversation_id: self.bot.clone(),
        };
        let read = self.state.get_bot_conversation(&request).await.unwrap();
        let items = read.items.into_iter().map(|item| item.payload_json);
        items.collect::<Vec<_>>().join("\n")
    }
}

fn median(mut all: Vec<f64>) -> f64 {
    all.sort_by(f64::total_cmp);
    let middle = all.len() / 2;
    f64::midpoint(all[middle], all[all.len() - 1 - middle])
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn first_words_come_soon_while_a_conversation_goes_on() {
    let mut talk = Talk::open("Answers in one short sentence and uses no tool.").await;

    let question = |n: usize| {
        let of = [
            "train ride",
            "grey cat",
            "garden",
            "cold evening",
            "bike ride",
            "desk",
            "picnic",
        ];
        format!(
            "Name one good thing for a {} (number {n}). One short sentence.",
            of[n % of.len()]
        )
    };
    let (first, _, mut group) = talk.ask(&question(0)).await;
    println!("new session: {first:.2} s");
    let mut warm = Vec::new();
    for n in 1..=WARM {
        let (took, answer, by) = talk.ask(&question(n)).await;
        assert_eq!(by, group, "the process was not kept");
        println!("kept process: {took:.2} s  {answer}");
        warm.push(took);
    }

    // A stop keeps the session, and the model knows what it wrote.
    let (at, mut finished) = (now(), talk.state.subscribe_events());
    let turn_id = talk
        .send("Write 20 long sentences about rivers, numbered.")
        .await;
    talk.first_text(at).await;
    tokio::time::sleep(Duration::from_millis(700)).await;
    let stop = talk.state.turns.stop_turn(StopBotTurnRequest {
        bot_id: talk.bot.clone(),
        turn_id,
        conversation_id: talk.bot.clone(),
    });
    stop.await.unwrap();
    while finished.recv().await.unwrap().kind != "turn_finished" {}
    let (took, answer, by) = talk
        .ask("How many of those sentences did you finish before I stopped you? Only the number.")
        .await;
    assert_eq!(by, group, "the stop ended the process");
    println!(
        "after a stop: {took:.2} s  {answer}\n{}",
        talk.reads().await
    );

    let mut cold = Vec::new();
    for n in 1..=COLD {
        signal_process_group(group, Signal::Kill).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let (took, _, by) = talk.ask(&question(n)).await;
        assert_ne!(by, group);
        group = by;
        println!("new process, same session: {took:.2} s");
        cold.push(took);
    }
    println!(
        "median: kept {:.2} s, new process {:.2} s",
        median(warm.clone()),
        median(cold)
    );
    let sessions: std::collections::BTreeSet<_> = talk
        .events(0.0)
        .iter()
        .filter_map(|event| event["session"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(sessions.len(), 1, "{sessions:?}");

    talk.close().await;
    assert!(median(warm) <= 1.5);
}

/// What the owner says while Claude Code works (SIGO-1580). About 6 requests.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn messages_reach_a_turn_that_runs_and_no_answer_is_written_twice() {
    let mut talk = Talk::open("Answers briefly.").await;
    let mut finished = talk.state.turns.owner_messages().subscribe();
    let mut events = talk.state.subscribe_events();
    let mut answer = async || {
        let turn = tokio::time::timeout(Duration::from_secs(90), finished.recv()).await;
        turn.unwrap().unwrap()
    };
    let first = talk
        .send("Save with bot_update_memory that I like green tea. Then confirm in one sentence.")
        .await;
    talk.send("End your confirmation with the word PINEAPPLE.")
        .await;
    let told = answer().await;
    println!("joined: {}", told.reply);
    assert_eq!(told.turn_id.as_str(), first);
    assert!(told.reply.contains("PINEAPPLE"));
    let mut seen = 0;
    while let Ok(event) = events.try_recv() {
        seen += usize::from(event.event_json.contains(r#""kind":"seen""#));
    }
    assert_eq!(seen, 1);

    let at = now();
    talk.send("Write 12 short sentences about rivers, numbered.")
        .await;
    let group = talk.first_text(at).await["group"].clone();
    talk.send("Also add the word MANGO at the end of your answer.")
        .await;
    let rivers = answer().await.reply;
    println!("written: {rivers}");
    assert!(rivers.contains("12.") && !rivers.contains("MANGO"));
    let at = now();
    let next = answer().await.reply;
    println!("next: {next}");
    assert!(next.contains("MANGO") && !next.contains("12."));
    assert!(talk.events(at).iter().all(|event| event["group"] == group));
    println!("{}", talk.reads().await);
    talk.close().await;
}
