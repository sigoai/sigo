//! What the person last asked an agent, for a list of agents such as the Pane overview (design decision 0261). It is
//! read from the end of the transcript each time and not kept.

use std::sync::Arc;

use crate::ChatTerminal;
use crate::adapter::{Found, adapter};
use crate::constants::truncate_chars;
use crate::log::Log;
use crate::model::{Entry, MessageKind};
use crate::session::Host;
use futures_util::StreamExt as _;
use futures_util::stream;

/// Transcripts read at the same time.
const AT_ONCE: usize = 4;
/// How far back a message is looked for: an agent can work for long after one.
const FARTHEST: u64 = 16 * 1024 * 1024;
const MOST_CHARS: usize = 240;

impl Host {
    /// One for each terminal, in the same order.
    pub(crate) async fn last_asked(
        self: &Arc<Self>,
        terminals: Vec<ChatTerminal>,
    ) -> Vec<Option<String>> {
        stream::iter(terminals)
            .map(|terminal| async move { self.last_asked_of(&terminal).await })
            .buffered(AT_ONCE)
            .collect()
            .await
    }

    async fn last_asked_of(self: &Arc<Self>, terminal: &ChatTerminal) -> Option<String> {
        let facts = self.port.facts(terminal).await?;
        if facts.remote_machine {
            return None;
        }
        let adapter = facts.app.as_deref().and_then(adapter)?;
        let host = Arc::clone(self);
        let reading = self.readers.read(move |stops| {
            let Found::Open(found) = (adapter.find)(&facts, &host.paths, stops) else {
                return None;
            };
            let mut log = Log::open(found.source).ok()?;
            loop {
                if let Some(asked) = newest_message(log.entries()) {
                    return Some(asked);
                }
                if stops.is_cancelled() || log.span() >= FARTHEST || !log.grow().ok()? {
                    return None;
                }
            }
        });
        reading.await.flatten()
    }
}

fn newest_message(entries: &[Entry]) -> Option<String> {
    entries.iter().rev().find_map(|entry| match entry {
        Entry::Message(message) if message.kind == MessageKind::User => {
            // Enough words to fill it, so a pasted file is not gone through.
            let line = message
                .text
                .split_whitespace()
                .take(MOST_CHARS)
                .collect::<Vec<_>>()
                .join(" ");
            (!line.is_empty()).then(|| truncate_chars(&line, MOST_CHARS))
        }
        _ => None,
    })
}
