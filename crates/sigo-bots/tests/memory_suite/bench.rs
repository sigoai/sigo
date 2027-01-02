//! A Bot that talks through the Bots service, with a program in the place of its CLI that says what
//! the scenario wants, fails, or hands over to the real one.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_bots::{BotsServiceState, BotsStore, Config};
use sigo_protocol::bots::v1::{
    BotAvatar, CompactBotContextRequest, CreateBotRequest, GetBotConversationRequest,
    SendBotMessageRequest,
};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use crate::common::{CliModelAccess, FakeActivity, PicturesHere, SavedSocket};
use crate::scenario::Scenario;

/// What the program tells Sigo about its model. Sigo compacts at half of it and then leaves an eighth
/// of it as it is, so this makes a small copy of a long conversation.
const CONTEXT_WINDOW: u32 = 8_000;

/// A real answer to fifty questions takes a while.
const ANSWER_WITHIN: Duration = Duration::from_secs(300);

/// Plays `claude`. The file `mode` says how: `says`, `fails`, or the path of the real program.
/// A real one leaves no session behind, and its output stays in `output`.
///
/// Like the real one, a process takes one turn after another. Its session is gone with it. It starts no
/// program for a turn of its own: on a busy computer each took a tenth of a second and more.
const PROGRAM: &str = r#"#!/bin/bash
here="${0%/*}"
session="bench-$$-$RANDOM"
case " $* " in *" --resume "*) echo "No conversation found with session ID" >&2; exit 1 ;; esac
while IFS= read -r line; do
  printf '%s\n' "$line" > "$here/prompt"
  IFS= read -r mode < "$here/mode"
  case "$mode" in
    says)
      IFS= read -r -d '' reply < "$here/reply"
      printf '%s' "$reply" > "$here/output"
      printf '{"type":"system","subtype":"init","session_id":"%s"}\n%s' "$session" "$reply"
      ;;
    fails) : > "$here/output"; exit 1 ;;
    *)
      echo call >> "$here/calls"
      set -o pipefail
      "$mode" "$@" --no-session-persistence < "$here/prompt" | tee "$here/output"
      exit
      ;;
  esac
done
"#;

/// Who is behind the CLI for the next step.
pub(crate) enum Brain {
    Says(String),
    Fails,
    Real(PathBuf),
}

/// Where the words of a checkpoint come from. It is told by what the model wrote, not by how any
/// stand-in looks, so it holds when Sigo changes what it does without a summary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Source {
    /// The model wrote them.
    Model,
    /// Nothing was replaced: the checkpoint before is still there.
    Kept,
    /// Somebody else did, such as the recap of the last lines before SIGO-1572.
    Fallback,
}

pub(crate) struct Compacted {
    pub(crate) source: Source,
    pub(crate) summary: String,
    pub(crate) through: u32,
    pub(crate) took: Duration,
}

/// What the Bot finds when it searches the messages that the summary took the place of.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum History {
    Searchable,
    /// Nothing, so an answer shows what the summary kept.
    Gone,
}

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("sigo-bots-memory-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&root.join("state")).unwrap();
        Self(root)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) struct Bench {
    state: Arc<BotsServiceState>,
    bot_id: String,
    checkpoint: (u32, String),
    folder: Folder,
}

impl Bench {
    pub(crate) async fn create() -> Self {
        let folder = Folder::new();
        let program = folder.0.join("claude");
        fs::write(&program, PROGRAM).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        // The model that the owner chose in the CLI.
        fs::write(program.with_extension("model"), "default").unwrap();
        let state = open(&folder.0).await;
        let request = CreateBotRequest {
            name: "Juniper".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 3, tone: 2 }),
            responsibility: "Help with small jobs.".to_owned(),
            runtime: "local".to_owned(),
            agent_driver: "claude-code".to_owned(),
            imports: None,
        };
        let bot_id = state.create_bot(request).await.unwrap().bot.unwrap().id;
        Self {
            state,
            bot_id,
            checkpoint: (0, String::new()),
            folder,
        }
    }

    /// The same Bot with nothing running and its store closed and opened again, so that a copy of it
    /// is whole.
    pub(crate) async fn at_rest(self) -> Self {
        self.close().await;
        let state = open(&self.folder.0).await;
        Self { state, ..self }
    }

    async fn close(&self) {
        self.state.wait_for_active_turns().await;
        self.state.shutdown();
    }

    /// Asks a copy of the Bot. What it is asked and answers never reaches this conversation.
    pub(crate) async fn ask_a_copy(
        &self,
        brain: &Brain,
        history: History,
        question: &str,
    ) -> Asked {
        let folder = Folder::new();
        copy(&self.folder.0, &folder.0);
        if history == History::Gone {
            forget_what_was_summed_up(&folder.0);
        }
        let _ = fs::remove_file(folder.0.join("calls"));
        let copied = Self {
            state: open(&folder.0).await,
            bot_id: self.bot_id.clone(),
            checkpoint: self.checkpoint.clone(),
            folder,
        };
        copied.brain(brain);
        let text = copied.send(question).await;
        copied.close().await;
        Asked {
            text,
            prompt: copied.prompt(),
            model: copied.model(),
            calls: copied.calls(),
            looked_up: copied.tool_calls(),
        }
    }

    pub(crate) fn brain(&self, brain: &Brain) {
        let mode = match brain {
            Brain::Says(text) => {
                let said = json!({"type":"assistant","message":{"id":"msg_1","content":[{"type":"text","text":text}]}});
                let ended = json!({
                    "type":"result", "subtype":"success", "is_error":false, "result":text,
                    "usage":{"input_tokens":1,"output_tokens":1,"context_window":CONTEXT_WINDOW},
                });
                self.write("reply", &format!("{said}\n{ended}\n"));
                "says"
            }
            Brain::Fails => "fails",
            Brain::Real(program) => program.to_str().unwrap(),
        };
        self.write("mode", &format!("{mode}\n"));
    }

    /// Sends a message of the owner and waits for the answer.
    pub(crate) async fn send(&self, text: &str) -> String {
        let mut finished = self.state.turns.owner_messages().subscribe();
        let request = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: self.bot_id.clone(),
            bot_id: self.bot_id.clone(),
            text: text.to_owned(),
            operation_id: Uuid::new_v4().to_string(),
            attachment_ids: Vec::new(),
            untrusted_source: String::new(),
            opens_conversation: false,
        };
        self.state.turns.send_message(request).await.unwrap();
        let finished = tokio::time::timeout(ANSWER_WITHIN, finished.recv()).await;
        let Ok(finished) = finished else {
            panic!("no answer, the CLI said: {}", self.output());
        };
        finished.unwrap().reply
    }

    pub(crate) async fn compact(&mut self) -> Compacted {
        let started = Instant::now();
        let request = CompactBotContextRequest {
            bot_id: self.bot_id.clone(),
            conversation_id: self.bot_id.clone(),
            instructions: String::new(),
        };
        let checkpoint = self.state.turns.compact_context(request).await;
        let took = started.elapsed();
        let output = self.output();
        let (epoch, summary, through) = match checkpoint {
            Ok(new) => (new.compaction_epoch, new.summary, new.compacted_through_seq),
            // No number is worth going on once the owner's subscription is used up.
            Err(error) if output.to_lowercase().contains("limit") => {
                panic!("{error:?}, the CLI said: {output}")
            }
            // A failure that the caller is told of leaves the checkpoint as it was.
            Err(error) => {
                eprintln!("The compaction failed: {error:?}");
                (self.checkpoint.0, self.checkpoint.1.clone(), 0)
            }
        };
        let source = if epoch == self.checkpoint.0 || summary == self.checkpoint.1 {
            Source::Kept
        } else if wrote(&output, &summary) {
            Source::Model
        } else {
            Source::Fallback
        };
        self.checkpoint = (epoch, summary.clone());
        Compacted {
            source,
            summary,
            through,
            took,
        }
    }

    pub(crate) fn has_summary(&self) -> bool {
        self.checkpoint.0 > 0
    }

    /// Where the last planted message of a window is in the conversation.
    pub(crate) async fn seq_of(&self, scenario: &Scenario, window: usize) -> u32 {
        let request = GetBotConversationRequest {
            bot_id: self.bot_id.clone(),
            conversation_id: self.bot_id.clone(),
        };
        let conversation = self.state.get_bot_conversation(&request).await.unwrap();
        let text = scenario.last_planted(window);
        let mut items = conversation.items.iter();
        items.find(|item| item.text == text).unwrap().seq
    }

    /// The prompt that Sigo made for the last step.
    fn prompt(&self) -> String {
        let prompt: Value = serde_json::from_str(&self.read("prompt")).unwrap();
        prompt["message"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    /// What the real CLI said that its model is.
    pub(crate) fn model(&self) -> Option<String> {
        let output = self.output();
        let mut events = events(&output);
        events.find_map(|event| {
            (event["type"] == "system").then(|| event["model"].as_str().map(ToOwned::to_owned))?
        })
    }

    fn tool_calls(&self) -> usize {
        let output = self.output();
        let blocks = events(&output)
            .filter(|event| event["type"] == "assistant")
            .flat_map(|event| {
                let content = event["message"]["content"].as_array().cloned();
                content.unwrap_or_default()
            });
        blocks.filter(|block| block["type"] == "tool_use").count()
    }

    /// How often this Bot used a real model.
    pub(crate) fn calls(&self) -> usize {
        self.read("calls").lines().count()
    }

    fn output(&self) -> String {
        self.read("output")
    }

    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.folder.0.join(name)).unwrap_or_default()
    }

    fn write(&self, name: &str, text: &str) {
        fs::write(self.folder.0.join(name), text).unwrap();
    }
}

pub(crate) struct Asked {
    pub(crate) text: String,
    pub(crate) prompt: String,
    pub(crate) model: Option<String>,
    pub(crate) calls: usize,
    /// How often the Bot called a tool.
    pub(crate) looked_up: usize,
}

fn events(output: &str) -> impl Iterator<Item = Value> {
    output
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
}

/// Whether the model wrote how `summary` begins, as its whole answer or as a text inside of it.
fn wrote(output: &str, summary: &str) -> bool {
    fn holds(value: &Value, start: &str) -> bool {
        match value {
            Value::String(text) => text.contains(start),
            Value::Array(items) => items.iter().any(|item| holds(item, start)),
            Value::Object(fields) => fields.values().any(|field| holds(field, start)),
            _ => false,
        }
    }
    let start: String = summary.trim().chars().take(60).collect();
    let answer = events(output).filter_map(|event| event["result"].as_str().map(ToOwned::to_owned));
    !start.is_empty()
        && answer.last().is_some_and(|answer| {
            answer.contains(&start)
                || serde_json::from_str(&answer).is_ok_and(|json: Value| holds(&json, &start))
        })
}

async fn open(root: &Path) -> Arc<BotsServiceState> {
    let state_dir = root.join("state");
    let config = Config::new(
        &state_dir,
        "env-memory".parse().unwrap(),
        Some("Memory Mac".to_owned()),
        BotsStore::open_in_state_dir(&state_dir).await.unwrap(),
        Arc::new(FakeActivity::new()),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(SavedSocket(None)),
    )
    .with_model_access(Arc::new(CliModelAccess {
        executable: root.join("claude"),
    }))
    .with_pictures(Arc::new(PicturesHere));
    Arc::new(BotsServiceState::open(config).await.unwrap())
}

/// The prompt of the Bot stays as it was, because it never holds these messages.
fn forget_what_was_summed_up(root: &Path) {
    let store = rusqlite::Connection::open(root.join("state/bots.sqlite")).unwrap();
    let gone = store.execute(
        "DELETE FROM bot_conversation_items WHERE seq <= (
             SELECT compacted_through_seq FROM bot_compaction_mirror AS mirror
             WHERE mirror.conversation_id = bot_conversation_items.conversation_id)",
        [],
    );
    assert!(gone.unwrap() > 0, "nothing was summed up");
}

fn copy(from: &Path, to: &Path) {
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            fs::create_dir_all(&target).unwrap();
            copy(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).unwrap();
        }
    }
}
