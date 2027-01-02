//! Durable SQLite WAL state-machine store for Bot turns, write-ahead tool idempotency,
//! CAS-versioned Decision cards, compaction checkpoints, CLI session cursors, and startup
//! crash recovery (see `docs/bot-durable-turn-state-machine.md`).

mod cards;
mod cli_cursors;
mod connections;
mod helpers;
mod joining;
mod machine;
mod old_messages;
mod outside;
mod reading;
mod recovery;
mod routine;
mod searching;
mod shown_text;
mod side;
mod side_changes;
mod slots;
mod task_conversations;
mod tools;
mod turns;
mod types;
mod unread_replies;
mod waits;

pub(in crate::turns) use shown_text::said_before_joined;

pub(crate) use connections::ConnectionWaitStarted;
pub(crate) use helpers::*;
pub(super) use outside::{open_outside_tx, outside_reply};
pub(crate) use reading::ConversationPart;
pub(crate) use searching::{FoundPlace, FoundText, SearchWords, Speaker};
pub(crate) use side::TITLE_CHARS;
pub(crate) use side::list_conn as owner_conversations_conn;
pub use side_changes::{DeletedSide, NotSide, OwnerChange};
pub(crate) use task_conversations::{
    asked_in_tx, of_task as task_conversation, open_missing_tx, open_task_tx, task_of,
};
pub use turns::context_tainted_conn;
pub(super) use turns::insert_quiet_turn_tx;
pub(crate) use turns::{UnansweredMessage, wake_turn};
pub use types::*;
pub use unread_replies::UnreadReply;
pub(crate) use waits::CANCELED_MESSAGE;
pub(super) use waits::{NextLook, PreparedPrompt, WaitingChange};

use crate::records::{BotConversationItem, BotSummary};
use serde_json::Value;
use sigo_store::{SqliteStore, StoreError};
use sigo_types::id::ModelId;

use crate::presets::truncate_preview;
use crate::store::{map_item_row, query_bot_by_id};
use crate::turns::compaction::CompactionMirrorRecord;
use crate::turns::provider::{BrainMessage, BrainToolSpec};
use crate::turns::taint::{ToolEffect, compute_intent_hash, sha256_hex};

/// Thread-safe durable turn state-machine store sharing `BotStore`'s `SqliteStore`.
#[derive(Clone)]
pub struct TurnStore {
    pub(super) sqlite: SqliteStore,
}

impl TurnStore {
    pub fn new(sqlite: SqliteStore) -> Self {
        Self { sqlite }
    }

    pub fn sqlite(&self) -> &SqliteStore {
        &self.sqlite
    }
}

/// What a session of a CLI was begun with. With any other value the next turn needs a new session.
#[derive(Clone, Copy)]
pub(crate) struct CliSessionBasis<'a> {
    pub adapter: &'a str,
    pub model_id: &'a ModelId,
    pub system_prompt: &'a str,
    pub tools: &'a [BrainToolSpec],
}

pub(crate) fn compute_cli_cursor_prefix_hash(
    basis: CliSessionBasis<'_>,
    messages: &[BrainMessage],
) -> String {
    use sha2::{Digest, Sha256};
    let CliSessionBasis {
        adapter,
        model_id,
        system_prompt,
        tools,
    } = basis;
    let mut hasher = Sha256::new();
    // Sessions started with the owner's configuration may already contain private
    // instructions and tool results, and those of Claude Code before SIGO-1513 files that a
    // message named. Those of Codex before SIGO-1496 may hold the text of a skill. Re-seed them
    // under the restricted launch policy. Before SIGO-1576 the tools were not part of it. Before
    // SIGO-1581 those of Codex had the system prompt in their first message and not above it.
    hasher.update(b"sigo-cli-cursor-v6\0");
    hasher.update(adapter.as_bytes());
    hasher.update(b"\0");
    hasher.update(model_id.as_str().trim().as_bytes());
    hasher.update(b"\0");
    hasher.update(sha256_hex(system_prompt.as_bytes()).as_bytes());
    hasher.update(b"\0");
    for tool in tools {
        let spec = serde_json::json!([tool.name, tool.description, tool.parameters]).to_string();
        hasher.update(spec.as_bytes());
        hasher.update(b"\0");
    }
    for msg in messages {
        hasher.update(msg.role.as_bytes());
        hasher.update(b"|");
        if let Some(ref call_id) = msg.tool_call_id {
            hasher.update(call_id.as_str().as_bytes());
        }
        hasher.update(b"|");
        if let Some(ref tool_name) = msg.tool_name {
            hasher.update(tool_name.as_bytes());
        }
        hasher.update(b"|");
        // With the id of each Attachment and whether its picture went along, so that a session goes
        // on only when it has seen the same ones.
        hasher.update(msg.announced_text().as_bytes());
        hasher.update(b"\n");
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[cfg(test)]
mod side_tests;
#[cfg(test)]
mod slots_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod waits_tests;
