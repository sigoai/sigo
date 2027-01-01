//! What stands above a conversation. A session of a CLI keeps the memory that it began with, so that a
//! change made elsewhere does not make it cold, and hears of later changes with its next message.

use std::fmt;

use sigo_types::id::ConversationId;

use super::provider::BrainMessage;
use crate::memory::{HeldMemory, MemoryNow, MemoryUpdate};

/// The role of the message that tells a session what changed in the memory. It is part of no record.
pub(super) const MEMORY_UPDATE: &str = "memory_update";

pub(crate) struct SystemPrompt {
    above: Vec<String>,
    memory: MemoryNow,
    below: Vec<String>,
}

/// With what a session goes on.
pub(super) struct GoingOn {
    pub prompt: String,
    pub update: Option<BrainMessage>,
    /// What it knows once it read `update`.
    pub memory: HeldMemory,
}

impl SystemPrompt {
    pub(super) fn new(above: Vec<String>, memory: MemoryNow, below: Vec<String>) -> Self {
        Self {
            above,
            memory,
            below,
        }
    }

    pub(super) fn push(&mut self, section: &str) {
        self.below.push(section.to_owned());
    }

    /// The prompt of a session that began with this `MEMORY.md`.
    pub(super) fn with_memory(&self, memory: &str) -> String {
        let memory = memory.trim();
        let section = (!memory.is_empty()).then(|| format!("<memory>\n{memory}\n</memory>"));
        let sections = self.above.iter().chain(&section).chain(&self.below);
        sections
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join("\n\n")
    }

    /// What a session knows that begins now.
    pub(super) fn memory(&self) -> HeldMemory {
        self.memory.held()
    }

    /// `None` when only a new session can know the memory as it is now.
    pub(super) fn going_on(
        &self,
        held: &HeldMemory,
        conversation: &ConversationId,
    ) -> Option<GoingOn> {
        let update = match self.memory.since(held, conversation) {
            MemoryUpdate::Nothing => None,
            MemoryUpdate::Tell(text) => Some(BrainMessage::new(MEMORY_UPDATE, text)),
            MemoryUpdate::Rebuild => return None,
        };
        Some(GoingOn {
            prompt: self.with_memory(&held.begun_with),
            update,
            memory: HeldMemory {
                begun_with: held.begun_with.clone(),
                told_through: self.memory.told_through(),
            },
        })
    }
}

/// With the memory as it is now.
impl fmt::Display for SystemPrompt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.with_memory(self.memory.text()))
    }
}
