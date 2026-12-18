//! Public Bot push alert DTOs produced by a [`BotPushSnapshotPort`](crate::BotPushSnapshotPort).

use sigo_types::time::UnixMs;

use crate::crypto::{BotPushCategory, BotPushOption};

/// Single Bot DecisionCard alert candidate produced by the Bot runtime (`SIGO-867` hook).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotPushAlert {
    pub key: String,
    pub category: BotPushCategory,
    pub environment_id: String,
    pub bot_id: String,
    pub bot_name: String,
    pub card_id: String,
    pub card_version: u64,
    pub task_id: Option<String>,
    pub task_number: Option<u64>,
    pub title: String,
    pub message: String,
    pub tail: Vec<String>,
    pub options: Vec<BotPushOption>,
    pub created_at: UnixMs,
    pub resolved: bool,
}
