//! What an agent works on and where, for a list of agents such as the Pane overview (design decision 0261). It is read
//! each time and not kept: from the end of the transcript, or from the screen of an agent whose transcript cannot
//! be told, as with Codex in its daemon mode.

use std::fs;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use crate::ChatTerminal;
use crate::adapter::{Found, adapter};
use crate::constants::truncate_chars;
use crate::log::{Log, Source};
use crate::look::Field;
use crate::model::Entry;
use crate::session::Host;
use futures_util::StreamExt as _;
use futures_util::stream;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

/// Transcripts read at the same time.
const AT_ONCE: usize = 4;
/// How far back a message is looked for: an agent can work for long after one.
const FARTHEST: u64 = 16 * 1024 * 1024;
const MOST_CHARS: usize = 240;
/// The same for a screen, in lines that scrolled off its top.
const FARTHEST_LINES: u32 = 2000;

/// The lines that say the folder are many, so the last one is near the end.
const FOLDER_WITHIN: u64 = 1024 * 1024;

#[derive(Debug, Default)]
pub(crate) struct AgentWork {
    pub asked: Option<String>,
    /// Or the name of the checkout, when it is on no branch.
    pub branch: Option<String>,
}

impl Host {
    /// One for each terminal, in the same order.
    pub(crate) async fn agent_work(
        self: &Arc<Self>,
        terminals: Vec<ChatTerminal>,
    ) -> Vec<AgentWork> {
        stream::iter(terminals)
            .map(|terminal| async move { self.agent_work_of(&terminal).await.unwrap_or_default() })
            .buffered(AT_ONCE)
            .collect()
            .await
    }

    async fn agent_work_of(self: &Arc<Self>, terminal: &ChatTerminal) -> Option<AgentWork> {
        let facts = self.port.facts(terminal).await?;
        if facts.remote_machine {
            return None;
        }
        let adapter = facts.app.as_deref().and_then(adapter)?;
        let host = Arc::clone(self);
        let reading = self.readers.read(move |stops| {
            Some(match (adapter.find)(&facts, &host.paths, stops) {
                Found::Open(found) => AgentWork {
                    branch: adapter.folder.and_then(|folder| {
                        checked_out_in(Path::new(&last_folder(&found.source.path, folder)?))
                    }),
                    asked: in_transcript(found.source, stops),
                },
                Found::NotStarted => AgentWork::default(),
                Found::Unreadable(_) => return None,
            })
        });
        if let Some(work) = reading.await? {
            return Some(work);
        }
        let mark = match adapter.screen.field {
            Field::Marked => *adapter.screen.marks.first()?,
            _ => return None,
        };
        let text = self.port.text(terminal, FARTHEST_LINES).await?;
        Some(AgentWork {
            asked: in_screen(&text, mark),
            branch: None,
        })
    }
}

fn last_folder(transcript: &Path, folder: fn(&Value) -> Option<&str>) -> Option<String> {
    let mut file = fs::File::open(transcript).ok()?;
    let start = file.metadata().ok()?.len().saturating_sub(FOLDER_WITHIN);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut end = Vec::new();
    file.take(FOLDER_WITHIN).read_to_end(&mut end).ok()?;
    String::from_utf8_lossy(&end)
        .lines()
        .rev()
        .filter(|line| line.contains("\"cwd\""))
        .find_map(|line| folder(&serde_json::from_str(line).ok()?).map(str::to_owned))
}

/// The branch of the checkout around `folder`, or the name of that checkout when it is on none. It is read from the files,
/// so a list of agents starts no `git`.
fn checked_out_in(folder: &Path) -> Option<String> {
    // A worktree that is gone stood in a checkout that the agent does not work in.
    if !folder.is_dir() {
        return None;
    }
    let (root, marker) = folder
        .ancestors()
        .map(|dir| (dir, dir.join(".git")))
        .find(|(_, marker)| marker.exists())?;
    // In a linked worktree it is a file that points to its Git directory.
    let git = match fs::read_to_string(&marker) {
        Ok(text) => root.join(text.strip_prefix("gitdir:")?.trim()),
        Err(_) => marker,
    };
    let head = fs::read_to_string(git.join("HEAD")).ok()?;
    match head.trim().strip_prefix("ref: refs/heads/") {
        Some(branch) => Some(branch.to_owned()),
        None => Some(root.file_name()?.to_str()?.to_owned()),
    }
}

fn in_transcript(source: Source, stops: &CancellationToken) -> Option<String> {
    let mut log = Log::open(source).ok()?;
    loop {
        let newest = log.entries().iter().rev();
        if let Some(asked) = newest.filter_map(Entry::asked).find_map(on_one_line) {
            return Some(asked);
        }
        if stops.is_cancelled() || log.span() >= FARTHEST || !log.grow().ok()? {
            return None;
        }
    }
}

/// A message stands behind the mark of the agent, from the first column, and goes on in rows that are set in. The last
/// mark is the field that the person types in.
fn in_screen(text: &str, mark: char) -> Option<String> {
    let rows: Vec<&str> = text.lines().collect();
    let (at, first) = rows
        .iter()
        .enumerate()
        .rev()
        .filter_map(|(at, row)| Some((at, row.strip_prefix(mark)?)))
        .nth(1)?;
    let more = rows
        .iter()
        .skip(at + 1)
        .take_while(|row| row.starts_with("  ") && !row.trim().is_empty());
    let message: Vec<&str> = std::iter::once(first).chain(more.copied()).collect();
    on_one_line(&message.join(" "))
}

/// None when there are no words.
fn on_one_line(text: &str) -> Option<String> {
    // Enough words to fill it, so a pasted file is not gone through.
    let line = text
        .split_whitespace()
        .take(MOST_CHARS)
        .collect::<Vec<_>>()
        .join(" ");
    (!line.is_empty()).then(|| truncate_chars(&line, MOST_CHARS))
}
