//! Typed `events.subscribe` notifications and open event-type decoding.

use crate::error::CoreProtocolError;
use crate::types::{Foreground, Terminal};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub enum ForegroundChange {
    Clear,
    Set(Foreground),
    Backfill,
}

impl ForegroundChange {
    fn decode(data: &Value) -> Self {
        let payload = data.get("foreground").unwrap_or(data);
        if payload.is_null() {
            return Self::Clear;
        }
        serde_json::from_value(payload.clone()).map_or(Self::Backfill, Self::Set)
    }
}

/// A core event and the payload meaningful to its consumers.
#[derive(Clone, Debug, PartialEq)]
pub enum CoreEventType {
    Foreground(ForegroundChange),
    Created {
        terminal: Option<Box<Terminal>>,
        has_labels: bool,
    },
    Lost,
    Restarted,
    Keep,
    Finished {
        successful_finish_ms: Option<u64>,
    },
    Removed,
    Status,
    Turn,
    Title(Option<String>),
    Labels,
    Size,
    Doc {
        name: String,
        version: Option<u64>,
        machine: Option<String>,
    },
    Exited,
    Supplement,
    Unknown {
        name: String,
        data: Value,
    },
}

impl CoreEventType {
    fn decode(name: &str, data: Value) -> Self {
        match name {
            "foreground" => Self::Foreground(ForegroundChange::decode(&data)),
            "created" => Self::Created {
                has_labels: data.get("labels").is_some(),
                terminal: serde_json::from_value(data).ok().map(Box::new),
            },
            "lost" => Self::Lost,
            "restarted" => Self::Restarted,
            "keep" => Self::Keep,
            "finished" => Self::Finished {
                successful_finish_ms: successful_finish_ms(&data),
            },
            "removed" => Self::Removed,
            "status" => Self::Status,
            "turn" => Self::Turn,
            "title" => Self::Title(data.get("title").and_then(Value::as_str).map(str::to_owned)),
            "labels" => Self::Labels,
            "size" => Self::Size,
            "doc" => Self::Doc {
                name: data
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(crate::layout::HERDR_APP_DOC_NAME)
                    .to_owned(),
                version: data.get("version").and_then(Value::as_u64),
                machine: data
                    .get("on")
                    .or_else(|| data.get("machine"))
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            },
            "exited" => Self::Exited,
            "supplement" => Self::Supplement,
            other => Self::Unknown {
                name: other.to_owned(),
                data,
            },
        }
    }
}

fn successful_finish_ms(data: &Value) -> Option<u64> {
    if data.get("reason").and_then(Value::as_str) == Some("exited")
        && data.get("exit_code").and_then(Value::as_i64) == Some(0)
        && data.get("signal").is_some_and(Value::is_null)
    {
        data.get("finished_ms").and_then(Value::as_u64)
    } else {
        None
    }
}

/// Decoded notification delivered on an `events.subscribe` stream.
#[derive(Clone, Debug, PartialEq)]
pub enum CoreEventNotification {
    Event {
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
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
                        .with_source(err)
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
                event_type: CoreEventType::decode(raw_type, data),
                terminal,
            })
        }
        other => Ok(CoreEventNotification::Unknown {
            method: other.to_owned(),
            params,
        }),
    }
}
