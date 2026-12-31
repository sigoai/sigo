use sigo_types::id::{ChatRowId, ChatSendId, CliSessionId, IdError};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use serde::Serialize;
use sigo_protocol::chat::v1 as pb;
use sigo_protocol::chat::v1::chat_service_watch_response::Update;

/// A difference this small between two readings of the computer's clock is the network's.
const CLOCK_JITTER_MS: i64 = 1_000;

/// One row of a Chat: `json` is its `sigo.chat.v1.ChatRow`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatRow {
    pub id: ChatRowId,
    /// Stays while the row says the same, and is higher than that of every row before it when it
    /// says something else: a view that knows the rows up to a revision only needs the later ones.
    pub revision: i64,
    pub json: Arc<str>,
    /// The Send a `you` row came from; empty on every other row.
    pub(crate) send_id: Option<ChatSendId>,
}

impl TryFrom<pb::ChatRow> for ChatRow {
    type Error = IdError;

    fn try_from(row: pb::ChatRow) -> Result<Self, Self::Error> {
        static LAST_REVISION: AtomicI64 = AtomicI64::new(0);
        let json = json(&row).into();
        let send_id = match row.kind {
            Some(pb::chat_row::Kind::You(you)) if !you.send_id.is_empty() => {
                Some(you.send_id.parse()?)
            }
            _ => None,
        };
        Ok(Self {
            id: row.id.parse()?,
            revision: LAST_REVISION.fetch_add(1, Ordering::Relaxed) + 1,
            json,
            send_id,
        })
    }
}

/// `value` as JSON in the shape protobuf-es gives it.
pub(crate) fn json<T: Serialize>(value: &T) -> String {
    // Structs with string keys and no floats always serialize.
    serde_json::to_string(value).unwrap_or_default()
}

/// What a terminal's Chat view draws, as the Host daemon computed it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatState {
    pub(crate) agent: String,
    pub(crate) agent_name: String,
    #[serde(serialize_with = "serialize_conversation")]
    pub(crate) conversation: Option<CliSessionId>,
    /// Handed on beside the rest, so that a status change does not redraw them.
    #[serde(skip)]
    pub(crate) rows: Arc<[ChatRow]>,
    /// There are rows before the first one.
    pub(crate) older: bool,
    pub(crate) status: pb::ChatStatus,
    /// This device may type into the terminal.
    pub(crate) may_type: bool,
    /// The computer's clock minus this device's, in ms, to count time from the computer's times.
    pub(crate) clock: i64,
}

#[expect(clippy::ref_option, reason = "Serde passes the field by reference")]
fn serialize_conversation<S: serde::Serializer>(
    conversation: &Option<CliSessionId>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(conversation.as_ref().map_or("", CliSessionId::as_str))
}

fn parse_rows(rows: Vec<pb::ChatRow>) -> Result<Vec<ChatRow>, IdError> {
    rows.into_iter().map(ChatRow::try_from).collect()
}

/// `new`, or `old` with its revision when both say the same.
fn kept(old: &ChatRow, new: ChatRow) -> ChatRow {
    if old.json == new.json {
        old.clone()
    } else {
        new
    }
}

/// One update applied, exactly as `applyChatUpdate` in `contexts/conversations` does it: `changed`
/// adds rows at the end and replaces rows by id, `full` starts over. The same recorded updates
/// test both.
pub(crate) fn apply(
    state: &mut Option<ChatState>,
    response: pb::ChatServiceWatchResponse,
    received_at: i64,
) -> Result<(), IdError> {
    let read = response.now.saturating_sub(received_at);
    let clock = state
        .as_ref()
        .map(|state| state.clock)
        .filter(|clock| clock.abs_diff(read) < CLOCK_JITTER_MS.unsigned_abs())
        .unwrap_or(read);
    match response.update {
        Some(Update::Changed(changed)) => {
            let Some(state) = state else { return Ok(()) };
            if !changed.added.is_empty() || !changed.replaced.is_empty() {
                let mut replaced: HashMap<ChatRowId, ChatRow> = parse_rows(changed.replaced)?
                    .into_iter()
                    .map(|row| (row.id.clone(), row))
                    .collect();
                state.rows = state
                    .rows
                    .iter()
                    .map(|row| match replaced.remove(&row.id) {
                        Some(new) => kept(row, new),
                        None => row.clone(),
                    })
                    .chain(parse_rows(changed.added)?)
                    .collect();
            }
            if let Some(status) = changed.status {
                state.status = status;
            }
            state.clock = clock;
        }
        Some(Update::Full(pb::ChatFull {
            agent,
            agent_name,
            conversation,
            rows,
            older,
            status: Some(status),
            may_type,
        })) => {
            let conversation = if conversation.is_empty() {
                None
            } else {
                Some(conversation.parse()?)
            };
            let shown = state.as_ref().map(|state| Arc::clone(&state.rows));
            let shown: HashMap<&ChatRowId, &ChatRow> = shown
                .iter()
                .flat_map(|rows| rows.iter())
                .map(|row| (&row.id, row))
                .collect();
            let rows = parse_rows(rows)?
                .into_iter()
                .map(|row| match shown.get(&row.id) {
                    Some(old) => kept(old, row),
                    None => row,
                });
            // Older rows this device loaded stay when the new rows go on from them, so a reconnect
            // keeps the reader's place. A watch for the status only brings no rows and says that
            // there are older ones: all the rows here stay.
            let mut rows = rows.peekable();
            let before = state
                .take()
                .filter(|state| state.conversation == conversation)
                .and_then(|state| {
                    let at = match rows.peek() {
                        Some(first) => state.rows.iter().position(|row| row.id == first.id)?,
                        None if older => state.rows.len(),
                        None => 0,
                    };
                    (at > 0).then_some((state, at))
                });
            let (rows, older) = match before {
                Some((state, at)) => (
                    state.rows.iter().take(at).cloned().chain(rows).collect(),
                    state.older,
                ),
                None => (rows.collect(), older),
            };
            *state = Some(ChatState {
                agent,
                agent_name,
                conversation,
                rows,
                older,
                status,
                may_type,
                clock,
            });
        }
        _ => {}
    }
    Ok(())
}

/// Rows read with `ReadOlder`, put before the ones shown.
pub(crate) fn prepend_older(
    state: &mut ChatState,
    older: pb::ChatServiceReadOlderResponse,
) -> Result<(), IdError> {
    let loaded: HashSet<&ChatRowId> = state.rows.iter().map(|row| &row.id).collect();
    let rows = parse_rows(older.rows)?
        .into_iter()
        .filter(|row| !loaded.contains(&row.id))
        .chain(state.rows.iter().cloned())
        .collect();
    state.rows = rows;
    state.older = older.older;
    Ok(())
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use prost::Message as _;
    use serde_json::{Value, json as value};

    use super::*;

    /// The recorded updates that also test the TypeScript client.
    #[test]
    fn applies_the_recorded_updates_like_the_typescript_client() {
        let steps: Vec<Value> = serde_json::from_str(include_str!(
            "../../../contexts/conversations/test/fixtures/chat-updates.json"
        ))
        .unwrap();
        assert_ne!(steps, Vec::<Value>::new());
        let mut state = None;
        for step in steps {
            let message = base64::engine::general_purpose::STANDARD
                .decode(step["message"].as_str().unwrap())
                .unwrap();
            let update = pb::ChatServiceWatchResponse::decode(message.as_slice()).unwrap();
            apply(&mut state, update, 0).unwrap();
            let rows: Vec<String> = state
                .iter()
                .flat_map(|state| state.rows.iter())
                .map(|row| {
                    let value: Value = serde_json::from_str(&row.json).unwrap();
                    assert_eq!(value["kind"]["case"], "reply");
                    format!(
                        "{}:{}",
                        row.id,
                        value["kind"]["value"]["text"].as_str().unwrap()
                    )
                })
                .collect();
            let shown: Value = state.as_ref().map_or(Value::Null, |state| {
                serde_json::from_str(&json(state)).unwrap()
            });
            let what = &step["what"];
            assert_eq!(value!(rows), step["rows"], "{what}");
            assert_eq!(
                shown["older"].as_bool().unwrap_or(false),
                step["older"].as_bool().unwrap(),
                "{what}"
            );
            assert_eq!(
                shown["status"]["phase"]["case"].as_str().unwrap_or(""),
                step["phase"].as_str().unwrap(),
                "{what}"
            );
        }
    }

    #[test]
    fn older_rows_go_first_and_only_once() {
        let row = |id: &str| pb::ChatRow {
            id: id.to_owned(),
            ..pb::ChatRow::default()
        };
        let mut state = None;
        apply(
            &mut state,
            pb::ChatServiceWatchResponse {
                now: 5_000,
                update: Some(Update::Full(pb::ChatFull {
                    rows: vec![row("c")],
                    older: true,
                    status: Some(pb::ChatStatus::default()),
                    ..pb::ChatFull::default()
                })),
            },
            2_000,
        )
        .unwrap();
        let mut state = state.unwrap();
        assert_eq!(state.clock, 3_000);
        prepend_older(
            &mut state,
            pb::ChatServiceReadOlderResponse {
                rows: vec![row("a"), row("b"), row("c")],
                older: false,
            },
        )
        .unwrap();
        let ids: Vec<&str> = state.rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
        assert!(!state.older);
    }

    /// A view asks for the rows after the last revision it knows, so nothing it lacks may be older.
    #[test]
    fn a_row_gets_another_revision_only_when_it_says_something_else() {
        let row = |id: &str, text: &str| pb::ChatRow {
            id: id.to_owned(),
            kind: Some(pb::chat_row::Kind::Reply(pb::ChatReply {
                text: text.to_owned(),
            })),
            ..pb::ChatRow::default()
        };
        let full = |rows| pb::ChatServiceWatchResponse {
            now: 0,
            update: Some(Update::Full(pb::ChatFull {
                rows,
                older: true,
                status: Some(pb::ChatStatus::default()),
                ..pb::ChatFull::default()
            })),
        };
        let revisions = |state: &Option<ChatState>| -> Vec<i64> {
            let rows = state.iter().flat_map(|state| state.rows.iter());
            rows.map(|row| row.revision).collect()
        };
        let mut state = None;
        apply(&mut state, full(vec![row("a", "A"), row("b", "B")]), 0).unwrap();
        let first = revisions(&state);
        let last = |of: &[i64]| of.iter().copied().max().unwrap();

        // The stream started again, and only `b` went on meanwhile.
        apply(&mut state, full(vec![row("a", "A"), row("b", "B2")]), 0).unwrap();
        let again = revisions(&state);
        assert_eq!(again[0], first[0]);
        assert!(again[1] > last(&first));

        let changed = pb::ChatChanged {
            replaced: vec![row("a", "A"), row("b", "B3")],
            added: vec![row("c", "C")],
            ..pb::ChatChanged::default()
        };
        let changed = pb::ChatServiceWatchResponse {
            now: 0,
            update: Some(Update::Changed(changed)),
        };
        apply(&mut state, changed, 0).unwrap();
        let grown = revisions(&state);
        assert_eq!(grown[0], first[0]);
        assert!(grown[1] > last(&again) && grown[2] > last(&again));

        let older = pb::ChatServiceReadOlderResponse {
            rows: vec![row("z", "Z"), row("a", "A")],
            older: false,
        };
        prepend_older(state.as_mut().unwrap(), older).unwrap();
        let all = revisions(&state);
        assert!(all[0] > last(&grown));
        assert_eq!(all[1..], grown);
    }

    #[test]
    fn a_bad_row_rejects_the_whole_update() {
        let row = |id: &str| pb::ChatRow {
            id: id.to_owned(),
            ..pb::ChatRow::default()
        };
        let update = pb::ChatServiceWatchResponse {
            now: 0,
            update: Some(Update::Full(pb::ChatFull {
                rows: vec![row("good"), row("")],
                status: Some(pb::ChatStatus::default()),
                ..pb::ChatFull::default()
            })),
        };
        let mut state = None;
        assert!(apply(&mut state, update, 0).is_err());
        assert!(state.is_none());
    }

    /// The views read this JSON as protobuf-es types, so a change of prost or serde must not move
    /// it unseen.
    #[test]
    fn the_json_of_a_row_and_a_status_has_the_shape_of_protobuf_es() {
        let row = pb::ChatRow {
            id: "r1".to_owned(),
            at: 1_700_000_000_123,
            kind: Some(pb::chat_row::Kind::Steps(pb::ChatSteps {
                line: "Read 2 files".to_owned(),
                running: true,
                ..pb::ChatSteps::default()
            })),
            end: Some(pb::ChatTurnEnd {
                at: 7,
                duration_ms: 9,
                files: Vec::new(),
            }),
            opens: true,
        };
        assert_eq!(
            serde_json::from_str::<Value>(&json(&row)).unwrap(),
            value!({
                "id": "r1",
                "at": 1_700_000_000_123_i64,
                "kind": {
                    "case": "steps",
                    "value": {
                        "line": "Read 2 files",
                        "problem": "",
                        "running": true,
                        "step": null,
                    },
                },
                "end": { "at": 7, "durationMs": 9, "files": [] },
                "opens": true,
            })
        );
        let status = pb::ChatStatus {
            phase: Some(pb::chat_status::Phase::NotStarted(
                pb::ChatNotStarted::default(),
            )),
            tasks: Some(pb::ChatTasks {
                tasks: vec![pb::ChatTask {
                    id: "1".to_owned(),
                    state: pb::ChatWorkState::Failed as i32,
                    ..pb::ChatTask::default()
                }],
                ..pb::ChatTasks::default()
            }),
            limits: Some(pb::ChatLimits {
                used_percent: Some(28),
                ..pb::ChatLimits::default()
            }),
            ..pb::ChatStatus::default()
        };
        assert_eq!(
            serde_json::from_str::<Value>(&json(&status)).unwrap(),
            value!({
                "phase": { "case": "notStarted", "value": { "example": "" } },
                "tasks": {
                    "line": "",
                    "now": "",
                    "tasks": [{ "id": "1", "text": "", "state": 3, "since": 0 }],
                },
                "background": null,
                "queued": [],
                "settings": [],
                "limits": {
                    "groups": [],
                    "reportedAt": 0,
                    "fromAnother": false,
                    "line": "",
                    "usedPercent": 28,
                    "usedUp": false,
                    "own": false,
                },
                "answered": null,
            })
        );
    }
}
