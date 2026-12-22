//! Incremental JSONL transcript tailer with partial-line buffering, truncation handling,
//! Claude branch-rewind handling, deduplication, and fail-safe unreadable detection
//! (ADR-0012, mirrors `contexts/conversations/src/server/transcript-tail.ts`).
//!
//! Zero idle wakeups: a tail task is spawned ONLY while a client holds an open subscription and
//! stops immediately when closed or cancelled.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::time::Duration;

use sigo_protocol::conversations::v1::{ConversationEntry, conversation_entry};
use tokio::sync::watch;

/// Consecutive malformed lines before a transcript is treated as unreadable (ADR-0012 fail-safe).
pub(crate) const UNREADABLE_LINE_RUN: usize = 5;

/// Active tail poll interval while a client is watching a conversation.
const ACTIVE_TAIL_POLL_INTERVAL: Duration = Duration::from_millis(250);

/// Result of parsing a single JSONL transcript line.
#[derive(Debug, Clone)]
pub(crate) enum TranscriptLineResult {
    Entries {
        entries: Vec<ConversationEntry>,
        /// On a Claude user message: the `parentUuid` it follows. A later message sharing the same
        /// `parentUuid` within a read drops the earlier branch (decision 0119 §8).
        branch: Option<String>,
    },
    Ignored,
    Unknown,
    Malformed,
}

/// Extracts the stable entry ID used for deduplication.
pub(crate) fn entry_id(entry: &ConversationEntry) -> &str {
    match entry.kind.as_ref() {
        Some(conversation_entry::Kind::Message(m)) => &m.id,
        Some(conversation_entry::Kind::Thinking(t)) => &t.id,
        Some(conversation_entry::Kind::ToolCall(c)) => &c.id,
        Some(conversation_entry::Kind::ToolResult(r)) => &r.id,
        Some(conversation_entry::Kind::Notice(n)) => &n.id,
        Some(conversation_entry::Kind::Command(c)) => &c.id,
        Some(conversation_entry::Kind::CommandOutput(o)) => &o.id,
        Some(conversation_entry::Kind::Permission(p)) => &p.id,
        Some(conversation_entry::Kind::Plan(p)) => &p.id,
        None => "",
    }
}

/// Extracts the optional ISO timestamp of an entry.
pub(crate) fn entry_at(entry: &ConversationEntry) -> Option<&str> {
    match entry.kind.as_ref() {
        Some(conversation_entry::Kind::Message(m)) => m.at.as_deref(),
        Some(conversation_entry::Kind::Thinking(t)) => t.at.as_deref(),
        Some(conversation_entry::Kind::ToolCall(c)) => c.at.as_deref(),
        Some(conversation_entry::Kind::ToolResult(r)) => r.at.as_deref(),
        Some(conversation_entry::Kind::Notice(n)) => n.at.as_deref(),
        Some(conversation_entry::Kind::Command(c)) => c.at.as_deref(),
        Some(conversation_entry::Kind::CommandOutput(o)) => o.at.as_deref(),
        Some(conversation_entry::Kind::Permission(p)) => p.at.as_deref(),
        Some(conversation_entry::Kind::Plan(p)) => p.at.as_deref(),
        None => None,
    }
}

/// Stateful incremental byte-offset reader for a single JSONL file.
pub(crate) struct TranscriptReader {
    path: PathBuf,
    offset: u64,
    seen: HashSet<String>,
    bad_run: usize,
    unreadable: bool,
    parse: Box<dyn FnMut(&str) -> TranscriptLineResult + Send>,
}

/// Result of reading new complete lines since the last byte offset.
pub(crate) struct ReadDelta {
    pub entries: Vec<ConversationEntry>,
    pub became_unreadable: bool,
}

impl TranscriptReader {
    pub(crate) fn new(
        path: PathBuf,
        parse: Box<dyn FnMut(&str) -> TranscriptLineResult + Send>,
    ) -> Self {
        Self {
            path,
            offset: 0,
            seen: HashSet::new(),
            bad_run: 0,
            unreadable: false,
            parse,
        }
    }

    pub(crate) fn is_unreadable(&self) -> bool {
        self.unreadable
    }

    /// Reads newly appended complete lines (`\n`-terminated) from disk.
    /// Incomplete trailing lines (including split UTF-8 sequences) stay buffered on disk until
    /// their terminating `\n` arrives. Truncation/rotation resets offset to 0 cleanly.
    pub(crate) fn read_delta(&mut self) -> std::io::Result<ReadDelta> {
        let mut file = File::open(&self.path)?;
        let file_len = file.metadata()?.len();
        if file_len < self.offset {
            // File was truncated or rotated: resume from the start without losing deduplication.
            self.offset = 0;
        }
        if file_len == self.offset {
            return Ok(ReadDelta {
                entries: Vec::new(),
                became_unreadable: false,
            });
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let to_read = usize::try_from(file_len - self.offset).map_err(|_| {
            std::io::Error::other("transcript tail does not fit in memory on this platform")
        })?;
        let mut buf = vec![0u8; to_read];
        let mut total_read = 0usize;
        while let Some(unread) = buf.get_mut(total_read..).filter(|rest| !rest.is_empty()) {
            let n = file.read(unread)?;
            if n == 0 {
                break;
            }
            total_read += n;
        }
        buf.truncate(total_read);

        let Some(last_nl) = buf.iter().rposition(|&b| b == b'\n') else {
            // Half-written trailing line: wait for newline.
            return Ok(ReadDelta {
                entries: Vec::new(),
                became_unreadable: false,
            });
        };

        self.offset = self.offset.saturating_add((last_nl + 1) as u64);
        let text = String::from_utf8_lossy(buf.get(..last_nl).unwrap_or_default());
        let was_unreadable = self.unreadable;
        let mut fresh: Vec<ConversationEntry> = Vec::new();
        let mut branches: HashMap<String, usize> = HashMap::new();

        for raw_line in text.split('\n') {
            let trimmed = raw_line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let result = (self.parse)(trimmed);
            match result {
                TranscriptLineResult::Malformed => {
                    self.bad_run += 1;
                    if self.bad_run >= UNREADABLE_LINE_RUN {
                        self.unreadable = true;
                    }
                }
                TranscriptLineResult::Ignored | TranscriptLineResult::Unknown => {
                    self.bad_run = 0;
                }
                TranscriptLineResult::Entries { entries, branch } => {
                    self.bad_run = 0;
                    if let Some(branch_key) = branch {
                        if let Some(&from) = branches.get(&branch_key) {
                            fresh.truncate(from);
                            branches.retain(|_, &mut start| start <= from);
                        }
                        branches.insert(branch_key, fresh.len());
                    }
                    for entry in entries {
                        let id = entry_id(&entry);
                        if id.is_empty() || !self.seen.insert(id.to_owned()) {
                            continue;
                        }
                        fresh.push(entry);
                    }
                }
            }
        }

        Ok(ReadDelta {
            entries: fresh,
            became_unreadable: !was_unreadable && self.unreadable,
        })
    }
}

/// Active transcript tail handle: owns the background polling task and aborts it on stop/drop.
pub(crate) struct ActiveTail {
    stop_tx: watch::Sender<bool>,
    tasks: tokio::task::JoinSet<()>,
}

impl ActiveTail {
    /// Reads the initial transcript snapshot synchronously (in a blocking task) and, if readable,
    /// spawns a live incremental tail task that stops cleanly on `stop()` or drop.
    pub(crate) async fn start(
        path: PathBuf,
        parse: Box<dyn FnMut(&str) -> TranscriptLineResult + Send>,
        on_entries: Box<dyn Fn(Vec<ConversationEntry>) + Send + Sync>,
        on_unreadable: Box<dyn Fn() + Send + Sync>,
    ) -> std::io::Result<(Vec<ConversationEntry>, bool, Self)> {
        let mut reader = TranscriptReader::new(path, parse);
        let initial_delta = tokio::task::spawn_blocking(move || {
            let delta = reader.read_delta();
            (reader, delta)
        })
        .await
        .map_err(std::io::Error::other)?;
        let (mut reader, delta_res) = initial_delta;
        let delta = delta_res?;
        let unreadable = reader.is_unreadable();
        let (stop_tx, mut stop_rx) = watch::channel(false);

        let mut tasks = tokio::task::JoinSet::new();
        if !unreadable {
            tasks.spawn(async move {
                let mut ticker = tokio::time::interval(ACTIVE_TAIL_POLL_INTERVAL);
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                // First tick fires immediately; skip it because we just read the initial snapshot.
                ticker.tick().await;
                loop {
                    tokio::select! {
                        () = async { let _ = stop_rx.wait_for(|&v| v).await; } => break,
                        _ = ticker.tick() => {
                            let step = tokio::task::spawn_blocking(move || {
                                let res = reader.read_delta();
                                (reader, res)
                            })
                            .await;
                            let Ok((next_reader, res)) = step else {
                                break;
                            };
                            reader = next_reader;
                            let Ok(delta) = res else {
                                // File disappeared mid-read; stop tailing cleanly.
                                continue;
                            };
                            if delta.became_unreadable {
                                on_unreadable();
                                break;
                            }
                            if !delta.entries.is_empty() {
                                on_entries(delta.entries);
                            }
                        }
                    }
                }
            });
        }

        Ok((delta.entries, unreadable, Self { stop_tx, tasks }))
    }

    pub(crate) fn stop(&mut self) {
        let _ = self.stop_tx.send(true);
        self.tasks.abort_all();
    }
}

impl Drop for ActiveTail {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use sigo_protocol::conversations::v1::{MessageEntry, MessageKind};

    use super::*;

    fn test_parser(line: &str) -> TranscriptLineResult {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(id) = v.get("id").and_then(|x| x.as_str()) else {
            return TranscriptLineResult::Malformed;
        };
        let text = v.get("text").and_then(|x| x.as_str()).unwrap_or("");
        let branch = v
            .get("branch")
            .and_then(|x| x.as_str())
            .map(ToOwned::to_owned);
        TranscriptLineResult::Entries {
            entries: vec![ConversationEntry {
                kind: Some(conversation_entry::Kind::Message(MessageEntry {
                    id: id.to_owned(),
                    kind: MessageKind::Assistant as i32,
                    text: text.to_owned(),
                    at: None,
                    usage: None,
                    continues: false,
                    ask: None,
                })),
            }],
            branch,
        }
    }

    #[test]
    fn partial_line_and_utf8_waits_for_newline() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-tail-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");

        // Write a complete line followed by half of a multi-byte UTF-8 JSON line without newline.
        let mut f = File::create(&path).unwrap();
        writeln!(f, r#"{{"id":"1","text":"hello"}}"#).unwrap();
        let partial = r#"{"id":"2","text":"你好世界"}"#;
        let bytes = partial.as_bytes();
        // Split right in the middle of a 3-byte UTF-8 character.
        let split_at = bytes.len() - 7;
        f.write_all(&bytes[..split_at]).unwrap();
        f.flush().unwrap();

        let mut reader = TranscriptReader::new(path, Box::new(test_parser));
        let d1 = reader.read_delta().unwrap();
        assert_eq!(d1.entries.len(), 1);
        assert_eq!(entry_id(&d1.entries[0]), "1");

        // Second read before newline yields nothing.
        let d2 = reader.read_delta().unwrap();
        assert_eq!(d2.entries, Vec::<ConversationEntry>::new());

        // Complete the UTF-8 line and append newline.
        f.write_all(&bytes[split_at..]).unwrap();
        f.write_all(b"\n").unwrap();
        f.flush().unwrap();

        let d3 = reader.read_delta().unwrap();
        assert_eq!(d3.entries.len(), 1);
        assert_eq!(entry_id(&d3.entries[0]), "2");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn five_consecutive_malformed_lines_marks_transcript_unreadable() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-tail-bad-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bad.jsonl");
        std::fs::write(&path, "bad1\nbad2\nbad3\nbad4\nbad5\n").unwrap();

        let mut reader = TranscriptReader::new(path, Box::new(test_parser));
        let delta = reader.read_delta().unwrap();
        assert!(delta.became_unreadable);
        assert!(reader.is_unreadable());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
