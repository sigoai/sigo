//! SQLite WAL persistence for Bot Tasks, Runs, DelegatedAnswers, Bot Policy,
//! and Bot Inbox projection (parity with `contexts/bots/src/infrastructure/bot-task-store*.ts`).

mod helpers;
mod runs;
mod tasks;
mod types;

pub(crate) use helpers::*;
pub(crate) use types::*;
pub use types::{BotDelegatedAnswer, BotTask, BotTaskCriterion, BotTerminalRef};

use std::collections::HashMap;

pub(crate) use rusqlite::{Connection, OptionalExtension, Row, params};
pub(crate) use serde::{Deserialize, Serialize};
pub(crate) use serde_json::Value;
pub(crate) use sigo_protocol::bots::v1::{BotConversationItem, BotGuardrailRule, BotSummary};
pub(crate) use sigo_store::{SqliteStore, StoreError};
pub(crate) use uuid::Uuid;

pub(crate) use crate::presets::truncate_preview;
pub(crate) use crate::store::{map_item_row, query_bot_by_id};
pub(crate) use crate::turns::store::{DecisionCardView, format_worked_duration};
pub(crate) use crate::turns::taint::compute_intent_hash;

/// Thread-safe Tasks/Runs SQLite WAL store sharing `bots.sqlite` with `BotStore`.
#[derive(Clone)]
pub struct TaskStore {
    pub(super) sqlite: SqliteStore,
    pub(super) environment_id: String,
}

impl TaskStore {
    pub fn new(sqlite: SqliteStore, environment_id: String) -> Self {
        Self {
            sqlite,
            environment_id,
        }
    }
}

#[cfg(test)]
mod tests;
