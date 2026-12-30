//! Public Bot push alert DTOs produced by a [`BotPushSnapshotPort`](crate::BotPushSnapshotPort).

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use sigo_types::id::{
    BotId, ConversationId, DecisionCardId, EnvironmentId, IdError, RoutineId, TaskId,
};
use sigo_types::time::UnixMs;

use crate::crypto::{BotPushCategory, BotPushOption};
use crate::ids::AlertKey;

/// Runtime identifies a Routine output by its turn when available, otherwise by its output ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutineAlertToken(String);

/// The mobile push contract uses one card field for both sources.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum BotCardId {
    Decision(DecisionCardId),
    Routine {
        routine: RoutineId,
        token: RoutineAlertToken,
    },
}

impl FromStr for BotCardId {
    type Err = IdError;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        if let Some((routine, token)) = raw.strip_prefix("routine:").and_then(|s| s.split_once(':'))
        {
            if token.is_empty() {
                return Err(IdError::Empty {
                    id_type: "RoutineAlertToken",
                });
            }
            return Ok(Self::Routine {
                routine: routine.parse()?,
                token: RoutineAlertToken(token.to_owned()),
            });
        }
        Ok(Self::Decision(raw.parse()?))
    }
}

impl TryFrom<String> for BotCardId {
    type Error = IdError;

    fn try_from(raw: String) -> Result<Self, Self::Error> {
        raw.parse()
    }
}

impl fmt::Display for BotCardId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Decision(card) => card.fmt(f),
            Self::Routine { routine, token } => write!(f, "routine:{routine}:{}", token.0),
        }
    }
}

impl From<BotCardId> for String {
    fn from(card: BotCardId) -> String {
        card.to_string()
    }
}

/// A Decision card or Routine output alert candidate from the Bot runtime.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotPushAlert {
    pub key: AlertKey,
    pub category: BotPushCategory,
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub bot_name: String,
    /// The Side conversation that the card is in. Without one `card_id` leads to its conversation.
    pub conversation_id: Option<ConversationId>,
    pub card_id: BotCardId,
    pub card_version: u64,
    pub task_id: Option<TaskId>,
    pub task_number: Option<u64>,
    pub title: String,
    pub message: String,
    pub tail: Vec<String>,
    pub options: Vec<BotPushOption>,
    pub created_at: UnixMs,
    pub resolved: bool,
}
