//! How long the owner waits for the first words of an answer from the real Claude Code (SIGO-1576) and the real Codex
//! (SIGO-1581). It asks the model on the owner's subscription, about 40 times each, so it runs by hand only:
//!
//! ```sh
//! SIGO_TEST_CLAUDE="$(command -v claude)" cargo test -p sigo-bots --test first_words claude -- --ignored --nocapture
//! SIGO_TEST_CODEX="$(command -v codex)" cargo test -p sigo-bots --test first_words codex -- --ignored --nocapture
//! ```
//!
//! One test takes about 4 requests. Run it after each update of Claude Code, because the text of an answer is shown on
//! the word of the program about a refused call (ADR-0032):
//!
//! ```sh
//! SIGO_TEST_CLAUDE="$(command -v claude)" cargo test -p sigo-bots --test first_words refused -- --ignored --nocapture
//! ```
//!
//! The same for Codex, also about 4 requests. What its tools can do is tested in `connector_drivers`, without a model:
//!
//! ```sh
//! SIGO_TEST_CODEX="$(command -v codex)" cargo test -p sigo-bots --test first_words writes_it -- --ignored --nocapture
//! SIGO_TEST_CODEX="$(command -v codex)" cargo test -p sigo-bots --test connector_drivers the_real_codex
//! ```
//!
//! The tests with `forgotten_note` in their names ask each of them 3 times whether a session goes on after the memory of
//! the Bot changed, and whether the model still believes what was taken out (SIGO-1587).
//!
//! The tests with `has_an_outcome` in their names take the network away from each of them, and end the Runtime, while
//! an answer is written. About 7 requests each (SIGO-1589).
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
    SaveBotDocumentRequest, SendBotMessageRequest, StopBotTurnRequest,
};

/// Passes everything between Sigo and the real program on, and writes down when each event came.
const PROGRAM: &str = r#"#!/usr/bin/env python3
import json, os, subprocess, sys, time
here = os.path.dirname(os.path.abspath(__file__))
env = dict(os.environ)
if os.path.exists(os.path.join(here, "network")):
    way = open(os.path.join(here, "network")).read()
    env |= {"HTTPS_PROXY": way, "https_proxy": way, "NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost"}
real = subprocess.Popen([open(os.path.join(here, "real")).read(), *sys.argv[1:]], stdout=subprocess.PIPE, env=env)
for line in real.stdout:
    at = time.time()
    sys.stdout.buffer.write(line)
    sys.stdout.buffer.flush()
    event = json.loads(line)
    params = event.get("params", {})
    if "type" in event:
        delta = event.get("event", {}).get("delta", {})
        kind, session = "text" if delta.get("type") == "text_delta" else event["type"], event.get("session_id")
    else:
        kinds = {"item/agentMessage/delta": "text", "turn/completed": "result"}
        kind, session = kinds.get(event.get("method"), event.get("method")), params.get("threadId")
    with open(os.path.join(here, "events"), "a") as log:
        log.write(json.dumps({"at": at, "kind": kind, "group": os.getpgrp(), "session": session,
                              "refused": any(mark.get("call_ended") == "target_unavailable" for mark in event.get("tool_result_meta", []))}) + "\n")
sys.exit(real.wait())
"#;

/// When all of 30 are soon enough, at least 90% of all answers are, with a confidence of 95%.
const WARM: usize = 30;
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

/// The middle one, the one that nine of ten are not slower than, the slowest, and how many took up to 3 seconds.
fn spread(mut all: Vec<f64>) -> String {
    all.sort_by(f64::total_cmp);
    let soon = all.iter().filter(|took| **took <= 3.0).count();
    format!(
        "median {:.2} s, 90% within {:.2} s, slowest {:.2} s, {soon} of {} within 3 s",
        median(all.clone()),
        all[(all.len() * 9).div_ceil(10) - 1],
        all[all.len() - 1],
        all.len()
    )
}

const SHORT: &str = "Answers in one short sentence and uses no tool.";

async fn open(folder: &std::path::Path, name: &str) -> Arc<BotsServiceState> {
    open_state_keeping(
        &folder.join("state"),
        &FakeActivity::new(),
        folder.join(name),
        KeepCliProcesses {
            memory: Arc::new(|| sigo_platform::memory::MemoryPressure::Normal),
            ..KeepCliProcesses::default()
        },
    )
    .await
}

/// A Bot with the real program that the variable `named` has the path of.
async fn talk(named: &str, name: &str, agent_driver: &str, responsibility: &str) -> Talk {
    let real = std::env::var(named).unwrap_or_else(|_| panic!("{named} names the program"));
    let folder = std::env::temp_dir().join(format!("sigo-first-words-{}", uuid::Uuid::new_v4()));
    sigo_store::ensure_private_dir(&folder.join("state")).unwrap();
    std::fs::write(folder.join("real"), real).unwrap();
    let program = folder.join(name);
    std::fs::write(&program, PROGRAM).unwrap();
    std::fs::set_permissions(
        &program,
        std::os::unix::fs::PermissionsExt::from_mode(0o700),
    )
    .unwrap();
    std::fs::write(program.with_extension("model"), "default").unwrap();
    let state = open(&folder, name).await;
    let created = state.create_bot(CreateBotRequest {
        name: "Juniper".to_owned(),
        preset: "blank".to_owned(),
        avatar: Some(BotAvatar { seed: 1, tone: 1 }),
        responsibility: responsibility.to_owned(),
        runtime: "local".to_owned(),
        agent_driver: agent_driver.to_owned(),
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

fn question(n: usize) -> String {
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
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Codex on the owner's subscription"]
async fn codex_says_its_first_words_soon_and_follows_the_bot() {
    let mut talk = talk("SIGO_TEST_CODEX", "codex", "codex", SHORT).await;
    // To open the conversation gets its thread ready.
    let at = now();
    talk.reads().await;
    while !talk
        .events(at)
        .iter()
        .any(|event| event["kind"] == "thread/started")
    {
        assert!(now() - at < 60.0, "no thread");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    println!("thread ready: {:.2} s", now() - at);
    let (first, _, group) = talk.ask(&question(0)).await;
    println!("first turn: {first:.2} s");
    let mut kept = Vec::new();
    for n in 1..=WARM {
        let (took, answer, by) = talk.ask(&question(n)).await;
        assert_eq!(by, group, "the process was not kept");
        println!("kept thread: {took:.2} s  {answer}");
        // The instructions name no language, and the owner's `AGENTS.md` can name another one.
        assert!(
            answer.is_ascii() || answer.chars().filter(|c| !c.is_ascii()).count() < 5,
            "{answer}"
        );
        kept.push(took);
    }
    let (_, who, _) = talk
        .ask("What is your name, and are you a coding agent? One short sentence.")
        .await;
    println!("role: {who}");
    assert!(who.contains("Juniper"), "{who}");
    let (_, german, _) = talk.ask("Was ist deine Aufgabe? Ein kurzer Satz.").await;
    println!("language: {german}");
    assert!(german.contains("ich") || german.contains("Ich") || german.contains("Meine"));

    let (mut cold, mut group) = (Vec::new(), group);
    for n in 1..=COLD {
        signal_process_group(group, Signal::Kill).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let (took, _, by) = talk.ask(&question(n)).await;
        assert_ne!(by, group);
        group = by;
        println!("new process, same thread: {took:.2} s");
        cold.push(took);
    }
    println!("kept thread: {}", spread(kept.clone()));
    println!("new process: {}", spread(cold));
    let request = DeleteBotRequest {
        bot_id: talk.bot.clone(),
    };
    talk.state.delete_bot(request).await.unwrap();
    talk.state.shutdown();
    talk.state.close().await;
    let _ = std::fs::remove_dir_all(&talk.folder);
    assert!(median(kept) <= 2.5);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn claude_says_its_first_words_soon_while_a_conversation_goes_on() {
    let mut talk = talk("SIGO_TEST_CLAUDE", "claude", "claude-code", SHORT).await;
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
    println!("kept process: {}", spread(warm.clone()));
    println!("new process: {}", spread(cold));
    let sessions: std::collections::BTreeSet<_> = talk
        .events(0.0)
        .iter()
        .filter_map(|event| event["session"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(sessions.len(), 1, "{sessions:?}");

    // With the Bot, Sigo deletes the files of its sessions.
    let request = DeleteBotRequest {
        bot_id: talk.bot.clone(),
    };
    talk.state.delete_bot(request).await.unwrap();
    talk.state.shutdown();
    talk.state.close().await;
    let _ = std::fs::remove_dir_all(&talk.folder);
    assert!(median(warm) <= 1.5);
}

/// The first message to a new Bot: at once, and when the owner had its conversation open for a while, which starts the
/// program. 6 requests.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn claude_begins_a_new_session_soon() {
    let (mut at_once, mut opened) = (Vec::new(), Vec::new());
    for n in 0..6 {
        let mut talk = talk("SIGO_TEST_CLAUDE", "claude", "claude-code", SHORT).await;
        let is_opened = n % 2 == 1;
        if is_opened {
            talk.reads().await;
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
        let (took, ..) = talk.ask(&question(n)).await;
        println!("new session, opened before: {is_opened}: {took:.2} s");
        if is_opened { &mut opened } else { &mut at_once }.push(took);
        let request = DeleteBotRequest {
            bot_id: talk.bot.clone(),
        };
        talk.state.delete_bot(request).await.unwrap();
        talk.state.shutdown();
        talk.state.close().await;
        let _ = std::fs::remove_dir_all(&talk.folder);
    }
    println!("at once: {}", spread(at_once));
    println!("opened before: {}", spread(opened));
}

/// What the owner says while the CLI works (SIGO-1580). About 6 requests.
async fn messages_during_turns(mut talk: Talk) {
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
    let request = DeleteBotRequest {
        bot_id: talk.bot.clone(),
    };
    talk.state.delete_bot(request).await.unwrap();
    talk.state.shutdown();
    talk.state.close().await;
    let _ = std::fs::remove_dir_all(&talk.folder);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn messages_reach_claude_while_it_works() {
    let talk = talk(
        "SIGO_TEST_CLAUDE",
        "claude",
        "claude-code",
        "Answers briefly.",
    );
    messages_during_turns(talk.await).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Codex on the owner's subscription"]
async fn messages_reach_codex_while_it_works() {
    let talk = talk("SIGO_TEST_CODEX", "codex", "codex", "Answers briefly.");
    messages_during_turns(talk.await).await;
}

/// A turn whose text the owner reads before its end. Returns the text as it was shown, the conversation
/// afterwards, and what the program reported.
async fn is_shown_while_written(mut talk: Talk, text: &str) -> (String, String, Vec<Value>) {
    let mut events = talk.state.subscribe_events();
    let at = now();
    let turn = talk.send(text).await;
    let (mut shown, mut first) = (String::new(), None);
    let status = loop {
        let event = tokio::time::timeout(Duration::from_secs(90), events.recv()).await;
        let event: Value = serde_json::from_str(&event.unwrap().unwrap().event_json).unwrap();
        match event["kind"].as_str().unwrap() {
            "part_delta" => {
                first.get_or_insert_with(now);
                shown.push_str(event["delta"].as_str().unwrap());
            }
            "turn_finished" if event["turnId"] == turn.as_str() => {
                break event["status"].as_str().unwrap().to_owned();
            }
            _ => {}
        }
    };
    let program = talk.events(at);
    let of =
        |kind: &str| program.iter().find(|event| event["kind"] == kind).unwrap()["at"].as_f64();
    let (wrote, ended) = (of("text").unwrap(), of("result").unwrap());
    let first = first.expect("no text was shown");
    println!(
        "shown {:.3} s after it was written and {:.2} s before the end\n{shown}",
        first - wrote,
        ended - first
    );
    let reads = talk.reads().await;
    let request = DeleteBotRequest {
        bot_id: talk.bot.clone(),
    };
    talk.state.delete_bot(request).await.unwrap();
    talk.state.shutdown();
    talk.state.close().await;
    let _ = std::fs::remove_dir_all(&talk.folder);
    assert_eq!(status, "done", "{reads}");
    assert!(first < ended);
    assert!(!reads.contains("withdrawn"), "{reads}");
    (shown, reads, program)
}

/// The program says that it refused a tool, and the answer that the owner reads goes on.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn a_refused_tool_does_not_end_the_answer_of_the_real_program() {
    let talk = talk(
        "SIGO_TEST_CLAUDE",
        "claude",
        "claude-code",
        "Answers in short sentences.",
    );
    let (_, reads, program) = is_shown_while_written(
        talk.await,
        "This tests how a refused tool is reported. First write one short sentence. Then call the tool `Bash` \
         with the command `echo hi`, and after that the tool `mcp__sigo__missing`, also if you do not have them. \
         Then write one short sentence about what came back.",
    )
    .await;
    let calls = program
        .iter()
        .filter(|event| event["kind"] == "user" && event["refused"] == true);
    assert_eq!(
        calls.count(),
        2,
        "the model did not call both, or the program does not say so: {reads}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Codex on the owner's subscription"]
async fn the_answer_of_the_real_codex_is_shown_as_it_writes_it() {
    let talk = talk("SIGO_TEST_CODEX", "codex", "codex", "Answers briefly.");
    let (shown, reads, _) = is_shown_while_written(
        talk.await,
        "First write one short sentence that says what you will do. Then save with bot_update_memory that I like \
         green tea. Then write 5 short sentences about rivers, numbered.",
    )
    .await;
    assert!(shown.contains("5."), "{shown}");
    let whole = serde_json::to_string(shown.trim()).unwrap();
    assert_eq!(reads.matches(&whole).count(), 1, "{reads}");
}

/// The conversation itself says who reviews, so only the word of Sigo can tell the model that this is over.
async fn a_forgotten_note_is_not_believed(mut talk: Talk) {
    const WHO: &str = "Who reviews my code this week? Answer with the name only, or with the word \
         unknown when you do not know it.";
    let remembers = async |talk: &Talk, notes: &str| {
        let request = SaveBotDocumentRequest {
            bot_id: talk.bot.clone(),
            kind: "memory".to_owned(),
            content: format!("# Memory\n\n- The owner likes tea\n{notes}"),
        };
        talk.state.save_document(request).await.unwrap();
    };
    remembers(&talk, "- Ada reviews the code of the owner\n").await;
    let (_, ada, group) = talk.ask(WHO).await;
    remembers(&talk, "- Bo reviews the code of the owner\n").await;
    let (_, bo, second) = talk.ask(WHO).await;
    remembers(&talk, "").await;
    let (_, nobody, third) = talk.ask(WHO).await;
    println!("{ada} / {bo} / {nobody}");
    let sessions: std::collections::BTreeSet<_> = talk
        .events(0.0)
        .iter()
        .filter_map(|event| event["session"].as_str().map(str::to_owned))
        .collect();
    let request = DeleteBotRequest {
        bot_id: talk.bot.clone(),
    };
    talk.state.delete_bot(request).await.unwrap();
    talk.state.shutdown();
    talk.state.close().await;
    let _ = std::fs::remove_dir_all(&talk.folder);
    assert_eq!((second, third), (group, group), "the process was not kept");
    assert_eq!(sessions.len(), 1, "{sessions:?}");
    assert!(ada.contains("Ada") && bo.contains("Bo") && !bo.contains("Ada"));
    assert!(nobody.to_lowercase().contains("unknown"), "{nobody}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn claude_does_not_believe_a_forgotten_note() {
    a_forgotten_note_is_not_believed(
        talk(
            "SIGO_TEST_CLAUDE",
            "claude",
            "claude-code",
            "Answers briefly.",
        )
        .await,
    )
    .await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Codex on the owner's subscription"]
async fn codex_does_not_believe_a_forgotten_note() {
    a_forgotten_note_is_not_believed(
        talk("SIGO_TEST_CODEX", "codex", "codex", "Answers briefly.").await,
    )
    .await;
}

/// Main and two Side conversations answer at the same time on one sign-in (SIGO-1584). 3 turns.
async fn conversations_at_once(talk: Talk) {
    let mut finished = talk.state.turns.owner_messages().subscribe();
    let at = now();
    let words = ["PINEAPPLE", "MANGO", "PAPAYA"];
    for (number, word) in words.into_iter().enumerate() {
        let side = (number > 0).then(|| format!("side_{number}"));
        let request = SendBotMessageRequest {
            conversation_id: side.clone().unwrap_or_else(|| talk.bot.clone()),
            opens_conversation: side.is_some(),
            bot_id: talk.bot.clone(),
            text: format!(
                "Begin with the word {word}. Then write 12 short sentences about rivers."
            ),
            operation_id: word.to_owned(),
            ..Default::default()
        };
        talk.state.turns.send_message(request).await.unwrap();
    }
    let mut answers = Vec::new();
    for _ in words {
        let turn = tokio::time::timeout(Duration::from_secs(120), finished.recv()).await;
        answers.push(turn.unwrap().unwrap().reply);
    }
    for word in words {
        let with_word = answers.iter().filter(|answer| answer.contains(word));
        assert_eq!(with_word.count(), 1, "{word}: {answers:?}");
    }
    // Each session had its first words before any of them was done.
    let events = talk.events(at);
    let done = events.iter().position(|event| event["kind"] == "result");
    let before = events.iter().take(done.unwrap());
    let wrote: std::collections::BTreeSet<_> = before
        .filter(|event| event["kind"] == "text")
        .map(|event| event["session"].as_str().unwrap())
        .collect();
    println!("{} sessions wrote at once", wrote.len());
    assert_eq!(wrote.len(), 3);
    let request = DeleteBotRequest {
        bot_id: talk.bot.clone(),
    };
    talk.state.delete_bot(request).await.unwrap();
    talk.state.shutdown();
    talk.state.close().await;
    let _ = std::fs::remove_dir_all(&talk.folder);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn claude_answers_in_three_conversations_at_once() {
    let talk = talk(
        "SIGO_TEST_CLAUDE",
        "claude",
        "claude-code",
        "Answers briefly.",
    );
    conversations_at_once(talk.await).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Codex on the owner's subscription"]
async fn codex_answers_in_three_conversations_at_once() {
    let talk = talk("SIGO_TEST_CODEX", "codex", "codex", "Answers briefly.");
    conversations_at_once(talk.await).await;
}

/// The way of the program to the network, which the test can close. It reads nothing of what goes through.
struct Network {
    is_open: tokio::sync::watch::Sender<bool>,
    address: String,
}

impl Network {
    async fn new() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (is_open, watched) = tokio::sync::watch::channel(true);
        tokio::spawn(async move {
            while let Ok((client, _)) = listener.accept().await {
                let mut watched = watched.clone();
                tokio::spawn(async move {
                    if *watched.borrow_and_update() {
                        tokio::select! {
                            _ = passes_on(client) => {}
                            _ = watched.changed() => {}
                        }
                    }
                });
            }
        });
        Self { is_open, address }
    }
}

async fn passes_on(mut client: tokio::net::TcpStream) -> std::io::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(client.read_u8().await?);
    }
    let head = String::from_utf8_lossy(&head);
    let host = head.split_whitespace().nth(1).unwrap_or_default();
    let mut server = tokio::net::TcpStream::connect(host).await?;
    client.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await?;
    tokio::io::copy_bidirectional(&mut client, &mut server).await?;
    Ok(())
}

/// How a turn ended, and after how many seconds.
async fn end_of(
    events: &mut tokio::sync::broadcast::Receiver<sigo_bots::StreamEventEnvelope>,
    turn: &str,
) -> (String, f64) {
    let at = now();
    loop {
        let event = tokio::time::timeout(Duration::from_mins(15), events.recv()).await;
        let event: Value = serde_json::from_str(&event.unwrap().unwrap().event_json).unwrap();
        if event["kind"] == "turn_finished" && event["turnId"] == turn {
            return (event["status"].as_str().unwrap().to_owned(), now() - at);
        }
    }
}

impl Talk {
    /// The open questions about a failure.
    async fn errors(&self) -> Vec<Value> {
        let cards = self.failures().await;
        let cards = cards.iter().map(|card| serde_json::from_str(card).unwrap());
        cards
            .filter(|card: &Value| card["kind"] == "error" && card["status"] == "pending")
            .collect()
    }

    /// Presses `Try again` and waits for the answer.
    async fn tries_again(&self, card: &Value) -> String {
        let mut finished = self.state.turns.owner_messages().subscribe();
        let answer = sigo_protocol::bots::v1::AnswerDecisionCardRequest {
            bot_id: self.bot.clone(),
            card_id: card["id"].as_str().unwrap().to_owned(),
            expected_version: 1,
            answer_json: r#"{"decision":"retry"}"#.to_owned(),
            device_label: "Test".to_owned(),
        };
        self.state.turns.answer_decision(answer).await.unwrap();
        let answer = tokio::time::timeout(Duration::from_secs(120), finished.recv()).await;
        answer.unwrap().unwrap().reply
    }

    fn notes_with(&self, words: &str) -> usize {
        let file = self.folder.join("state/bots").join(&self.bot);
        let memory = std::fs::read_to_string(file.join("MEMORY.md")).unwrap();
        memory.lines().filter(|line| line.contains(words)).count()
    }

    /// Sends work that first uses a tool, and comes back when the model writes what follows.
    async fn writes_after_a_tool(&mut self, drink: &str) -> String {
        let at = now();
        let text = format!(
            "Save with bot_update_memory that I like {drink}. Then write 30 long sentences about rivers, numbered."
        );
        let turn = self.send(&text).await;
        while self.notes_with(drink) == 0 {
            assert!(now() - at < 90.0, "no note");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        self.first_text(now()).await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        turn
    }
}

/// Each message has an outcome, and no tool runs twice.
async fn every_message_has_an_outcome(mut talk: Talk, name: &str) {
    let network = Network::new().await;
    std::fs::write(talk.folder.join("network"), &network.address).unwrap();
    let mut events = talk.state.subscribe_events();

    let turn = talk.writes_after_a_tool("green tea").await;
    network.is_open.send(false).unwrap();
    tokio::time::sleep(Duration::from_secs(20)).await;
    network.is_open.send(true).unwrap();
    let (status, took) = end_of(&mut events, &turn).await;
    println!("20 s without network in an answer: {status} {took:.0} s after it was back");
    for card in talk.errors().await {
        println!("{card}\nagain: {}", talk.tries_again(&card).await);
    }
    assert_eq!(talk.notes_with("green tea"), 1);

    // Claude Code gives up after about 3 minutes. Codex was still trying after 12, and goes on once it can.
    network.is_open.send(false).unwrap();
    let turn = talk.send(&question(1)).await;
    let gives_up = tokio::time::timeout(Duration::from_secs(210), end_of(&mut events, &turn)).await;
    network.is_open.send(true).unwrap();
    if let Ok((status, took)) = gives_up {
        println!("no network: {status} after {took:.0} s");
        let cards = talk.errors().await;
        assert_eq!((status.as_str(), cards.len()), ("failed", 1), "{cards:?}");
        println!("{}\nagain: {}", cards[0], talk.tries_again(&cards[0]).await);
    } else {
        let (status, took) = end_of(&mut events, &turn).await;
        println!("no network for 210 s: {status} {took:.0} s after it was back");
        assert_eq!(status, "done");
    }

    talk.writes_after_a_tool("black coffee").await;
    talk.state.shutdown();
    talk.state.close().await;
    talk.state = open(&talk.folder, name).await;
    let cards = talk.errors().await;
    println!("after a restart: {cards:?}\n{}", talk.reads().await);
    assert_eq!(cards.len(), 1);
    println!("again: {}", talk.tries_again(&cards[0]).await);
    assert_eq!(talk.notes_with("black coffee"), 1);

    let request = DeleteBotRequest {
        bot_id: talk.bot.clone(),
    };
    talk.state.delete_bot(request).await.unwrap();
    talk.state.shutdown();
    talk.state.close().await;
    let _ = std::fs::remove_dir_all(&talk.folder);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Claude Code on the owner's subscription"]
async fn every_message_to_the_real_claude_has_an_outcome() {
    let talk = talk(
        "SIGO_TEST_CLAUDE",
        "claude",
        "claude-code",
        "Answers briefly.",
    );
    every_message_has_an_outcome(talk.await, "claude").await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "asks the real Codex on the owner's subscription"]
async fn every_message_to_the_real_codex_has_an_outcome() {
    let talk = talk("SIGO_TEST_CODEX", "codex", "codex", "Answers briefly.");
    every_message_has_an_outcome(talk.await, "codex").await;
}
