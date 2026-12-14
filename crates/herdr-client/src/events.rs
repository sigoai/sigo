//! Typed `events.subscribe` notifications and open event-type decoding.

use crate::error::CoreProtocolError;
use crate::types::Terminal;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

/// Open enum for `herdr-core` event types, preserving unrecognized future event types.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum CoreEventType {
    Created,
    Lost,
    Restarted,
    Keep,
    Finished,
    Removed,
    Status,
    Turn,
    Title,
    Labels,
    Size,
    Doc,
    Unknown(String),
}

impl CoreEventType {
    pub fn as_str(&self) -> &str {
        match self {
            Self::Created => "created",
            Self::Lost => "lost",
            Self::Restarted => "restarted",
            Self::Keep => "keep",
            Self::Finished => "finished",
            Self::Removed => "removed",
            Self::Status => "status",
            Self::Turn => "turn",
            Self::Title => "title",
            Self::Labels => "labels",
            Self::Size => "size",
            Self::Doc => "doc",
            Self::Unknown(value) => value.as_str(),
        }
    }
}

impl From<&str> for CoreEventType {
    fn from(value: &str) -> Self {
        match value {
            "created" => Self::Created,
            "lost" => Self::Lost,
            "restarted" => Self::Restarted,
            "keep" => Self::Keep,
            "finished" => Self::Finished,
            "removed" => Self::Removed,
            "status" => Self::Status,
            "turn" => Self::Turn,
            "title" => Self::Title,
            "labels" => Self::Labels,
            "size" => Self::Size,
            "doc" => Self::Doc,
            other => Self::Unknown(other.to_owned()),
        }
    }
}

impl From<String> for CoreEventType {
    fn from(value: String) -> Self {
        Self::from(value.as_str())
    }
}

impl Serialize for CoreEventType {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for CoreEventType {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Self::from(String::deserialize(deserializer)?))
    }
}

/// Decoded notification delivered on an `events.subscribe` stream.
#[derive(Clone, Debug, PartialEq)]
pub enum CoreEventNotification {
    Event {
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
        data: Value,
    },
    Missed {
        seq: u64,
        terminals: Vec<Terminal>,
    },
    Heartbeat,
    /// Future notification method added by a newer `herdr-core`.
    Unknown {
        method: String,
        params: Value,
    },
}

/// Initial snapshot returned by `events.subscribe`.
#[derive(Clone, Debug, PartialEq)]
pub struct EventSnapshot {
    pub seq: u64,
    pub terminals: Vec<Terminal>,
}

/// Parse one JSON-RPC notification arriving on an event stream.
pub fn parse_event_notification(
    method: &str,
    params: Value,
) -> Result<CoreEventNotification, CoreProtocolError> {
    match method {
        "heartbeat" => Ok(CoreEventNotification::Heartbeat),
        "missed" => {
            let obj = params
                .as_object()
                .ok_or_else(|| CoreProtocolError::new("Invalid core missed snapshot."))?;
            let seq = obj
                .get("seq")
                .and_then(Value::as_u64)
                .ok_or_else(|| CoreProtocolError::new("Missing core event sequence."))?;
            let terminals_val = obj
                .get("terminals")
                .ok_or_else(|| CoreProtocolError::new("Invalid core missed snapshot."))?;
            let terminals: Vec<Terminal> =
                serde_json::from_value(terminals_val.clone()).map_err(|err| {
                    CoreProtocolError::new(format!("Invalid missed terminals: {err}"))
                })?;
            Ok(CoreEventNotification::Missed { seq, terminals })
        }
        "event" => {
            let obj = params
                .as_object()
                .ok_or_else(|| CoreProtocolError::new("Invalid core event notification."))?;
            let seq = obj
                .get("seq")
                .and_then(Value::as_u64)
                .ok_or_else(|| CoreProtocolError::new("Missing core event sequence."))?;
            let raw_type = obj
                .get("type")
                .and_then(Value::as_str)
                .ok_or_else(|| CoreProtocolError::new("Invalid core event notification."))?;
            let terminal = obj
                .get("terminal")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let data = obj.get("data").cloned().unwrap_or(Value::Null);
            Ok(CoreEventNotification::Event {
                seq,
                event_type: CoreEventType::from(raw_type),
                terminal,
                data,
            })
        }
        other => Ok(CoreEventNotification::Unknown {
            method: other.to_owned(),
            params,
        }),
    }
}
