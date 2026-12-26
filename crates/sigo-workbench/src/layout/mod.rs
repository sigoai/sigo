//! Shared `herdr-app` layout service (`ReadLayout`, `EditLayout`, `WatchLayout`) for `sigo-daemon`
//! (ADR-0008, ADR-0017, ADR-0072 / SIGO-841).
//!
//! Uses `herdr_client::layout`'s `serde_json` (`preserve_order`) in-place editing so every unknown
//! field, unknown node type (`webview`, `stack`, `floating`, `mod`), and existing key order in
//! `herdr-app` survives every intent edit untouched.
//!
//! Layout watch shares `AgentProjectionManager`'s single per-core `events.subscribe` stream via
//! `DocInvalidatedEvent` broadcasts (zero dedicated document connections per core).

use sigo_types::id::{CoreId, LayoutIntentId, TerminalId};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::layout::{
    CreateTerminalPlacement, HERDR_APP_DOC_NAME, LayoutEditOutcome, LayoutIntent, MovePaneTarget,
    MovePaneZone, RestoreClosed, RestoreOutcome, SplitChildSize, SplitDirection, StartedTerminal,
    TerminalPosition, already_placed, closing_terminals, collect_node_terminals,
    created_terminal_position, edit_layout_document, find_block_by_id, layout_ids,
    layout_shows_terminal, resolve_placement_target, restore_closed, space_places,
    validate_layout_document,
};
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    CoreErrorKind, DocGetParams, DocGetResult, DocSetParams, DocSetResult, METHOD_DOC_GET,
    METHOD_DOC_SET, MachineState, MachineView, TerminalListParams, TerminalRunParams,
    TerminalState,
};
use serde_json::Value;
use sigo_protocol::layout::v1::{
    AgentPreset as ProtoAgentPreset, CloseDisposition, EditLayoutRequest, EditLayoutResponse,
    LayoutCaughtUp, LayoutEditConflict, LayoutEditRejected, LayoutEditSettled, LayoutPatch,
    LayoutReleaseFailure, LayoutRestored, LayoutService, LayoutTerminalCreated, LayoutTopicCursor,
    MovePaneZone as ProtoMovePaneZone, ReadLayoutRequest, ReadLayoutResponse, RestoreClosedIntent,
    SplitDirection as ProtoSplitDirection, VersionedLayoutDocument, WatchLayoutRequest,
    WatchLayoutResponse, edit_layout_request, edit_layout_response, terminal_launch,
    terminal_placement,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, RpcContext, StatusCode, Trailer, WorkbenchCall};
use sigo_terminal_streams::TerminalStreams;
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;
use tokio::sync::{broadcast, mpsc, watch};
use uuid::Uuid;

use crate::config::{Config, DocInvalidationReason};

const HERDR_SPACE_LABEL: &str = "herdr.space";
const HERDR_TAB_LABEL: &str = "herdr.tab";
const HERDR_SEEN_LABEL: &str = "herdr.seen";
const TERMINAL_NAME_LABEL: &str = "sigo.name";
const SCRATCH_LABEL: &str = "sigo.scratch";

const MAX_ID_LEN: usize = 256;
const MAX_NAME_LEN: usize = 100;
const MAX_PATH_LEN: usize = 4096;
const MAX_COMMAND_LEN: usize = 1000;
/// Characters of an agent's first message, which travels on its command line.
const MAX_PROMPT_LEN: usize = 8000;
const MAX_SPLIT_WEIGHT: f64 = 1_000_000.0;
const MAX_SPLIT_SIZES: usize = 64;
const MAX_REORDER_SPACES: usize = 1024;
const MAX_WATCH_CORES: usize = 64;
const MAX_TOPIC_REPLAY_KEYS: usize = 32;
const MAX_TOPIC_CHECKPOINTS: usize = 64;
const MAX_PATCH_DEPTH: usize = 12;
const MAX_PATCH_OPS: usize = 64;

const PLACE_ATTEMPTS: usize = 3;
const RECLAIM_TIMEOUT: Duration = Duration::from_secs(10);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(10);
/// A shell that looks busy is checked again for about a second before the user is asked.
const IDLE_CHECKS: u32 = 10;
const IDLE_CHECK_INTERVAL: Duration = Duration::from_millis(100);
const MAX_CLOSED_SPACE_LEN: usize = 256 * 1024;
const WATCH_MACHINE_REFRESH: Duration = Duration::from_secs(1);
const WATCH_RETRY_MIN: Duration = Duration::from_millis(250);
const WATCH_RETRY_MAX: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq)]
pub struct VersionedSnapshot {
    pub version: u64,
    pub value: Option<Value>,
}

impl VersionedSnapshot {
    fn to_proto(&self) -> Result<VersionedLayoutDocument, Trailer> {
        let value_json = match &self.value {
            Some(v) => Some(serde_json::to_string(v).map_err(|err| {
                Trailer::error(
                    StatusCode::Internal,
                    codes::LAYOUT_UNAVAILABLE,
                    format!("Failed to serialize layout document: {err}"),
                )
            })?),
            None => None,
        };
        Ok(VersionedLayoutDocument {
            version: self.version,
            value_json,
        })
    }
}

struct LayoutTopicCheckpoint {
    seq: u64,
    views: BTreeMap<CoreId, Value>,
}

struct LayoutTopicReplay {
    generation: String,
    seq: u64,
    history: VecDeque<LayoutTopicCheckpoint>,
}

impl LayoutTopicReplay {
    fn new() -> Self {
        Self {
            generation: Uuid::new_v4().to_string(),
            seq: 0,
            history: VecDeque::with_capacity(MAX_TOPIC_CHECKPOINTS),
        }
    }

    fn find(&self, cursor: &LayoutTopicCursor) -> Option<BTreeMap<CoreId, Value>> {
        if cursor.generation != self.generation || cursor.seq == 0 {
            return None;
        }
        self.history
            .iter()
            .find(|entry| entry.seq == cursor.seq)
            .map(|entry| entry.views.clone())
    }

    fn checkpoint(&mut self, views: &BTreeMap<CoreId, Value>) -> LayoutTopicCursor {
        if let Some(last) = self.history.back()
            && last.seq == self.seq
            && last.views == *views
        {
            return LayoutTopicCursor {
                generation: self.generation.clone(),
                seq: last.seq,
            };
        }
        self.seq = self.seq.saturating_add(1);
        let cursor = LayoutTopicCursor {
            generation: self.generation.clone(),
            seq: self.seq,
        };
        self.history.push_back(LayoutTopicCheckpoint {
            seq: self.seq,
            views: views.clone(),
        });
        while self.history.len() > MAX_TOPIC_CHECKPOINTS {
            self.history.pop_front();
        }
        cursor
    }
}

/// Computes a bounded topic JSON patch matching `contexts/relay/src/topic-patch.ts:diffTopicValue`.
fn diff_topic_value(before: &Value, after: &Value) -> Option<Vec<Value>> {
    fn visit(old: &Value, next: &Value, path: &mut Vec<Value>, ops: &mut Vec<Value>) -> bool {
        if old == next {
            return true;
        }
        if ops.len() >= MAX_PATCH_OPS {
            return false;
        }
        if path.len() < MAX_PATCH_DEPTH {
            if let (Value::Array(old_arr), Value::Array(next_arr)) = (old, next)
                && old_arr.len() == next_arr.len()
            {
                for (index, (o, n)) in old_arr.iter().zip(next_arr.iter()).enumerate() {
                    path.push(Value::from(index));
                    if !visit(o, n, path, ops) {
                        return false;
                    }
                    path.pop();
                }
                return true;
            }
            if let (Value::Object(old_obj), Value::Object(next_obj)) = (old, next) {
                for key in old_obj.keys() {
                    if !next_obj.contains_key(key) {
                        if ops.len() >= MAX_PATCH_OPS {
                            return false;
                        }
                        let mut p = path.clone();
                        p.push(Value::String(key.clone()));
                        ops.push(serde_json::json!({ "op": "remove", "path": p }));
                    }
                }
                for (key, next_val) in next_obj {
                    path.push(Value::String(key.clone()));
                    if let Some(old_val) = old_obj.get(key) {
                        if !visit(old_val, next_val, path, ops) {
                            return false;
                        }
                    } else {
                        if ops.len() >= MAX_PATCH_OPS {
                            return false;
                        }
                        ops.push(serde_json::json!({
                            "op": "set",
                            "path": path.clone(),
                            "value": next_val,
                        }));
                    }
                    path.pop();
                }
                return true;
            }
        }
        if ops.len() >= MAX_PATCH_OPS {
            return false;
        }
        ops.push(serde_json::json!({
            "op": "set",
            "path": path.clone(),
            "value": next,
        }));
        true
    }

    let mut ops = Vec::new();
    let mut path = Vec::new();
    if visit(before, after, &mut path, &mut ops) {
        Some(ops)
    } else {
        None
    }
}

fn build_layout_view_value(
    snapshot: &VersionedSnapshot,
    places: &HashMap<String, String>,
    home: Option<&str>,
    repositories_json: &HashMap<String, String>,
    pending_repositories: &[String],
) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("version".to_owned(), Value::from(snapshot.version));
    obj.insert(
        "value".to_owned(),
        snapshot.value.clone().unwrap_or(Value::Null),
    );
    if !places.is_empty() {
        let mut places_obj = serde_json::Map::new();
        for (k, v) in places {
            places_obj.insert(k.clone(), Value::String(v.clone()));
        }
        obj.insert("places".to_owned(), Value::Object(places_obj));
    }
    if let Some(h) = home {
        obj.insert("home".to_owned(), Value::String(h.to_owned()));
    }
    if !repositories_json.is_empty() {
        let mut repos_obj = serde_json::Map::new();
        for (k, raw) in repositories_json {
            if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                repos_obj.insert(k.clone(), parsed);
            }
        }
        if !repos_obj.is_empty() {
            obj.insert("repositories".to_owned(), Value::Object(repos_obj));
        }
    }
    if !pending_repositories.is_empty() {
        obj.insert(
            "pendingRepositories".to_owned(),
            Value::Array(
                pending_repositories
                    .iter()
                    .map(|id| Value::String(id.clone()))
                    .collect(),
            ),
        );
    }
    Value::Object(obj)
}

pub fn select_machine_by_id<'a>(
    machines: &'a [MachineView],
    core_id: &CoreId,
) -> Option<&'a MachineView> {
    let mut first: Option<&MachineView> = None;
    for machine in machines {
        if machine.id == core_id.as_str() && !machine.name.is_empty() {
            if machine.state == MachineState::Connected {
                return Some(machine);
            }
            if first.is_none() {
                first = Some(machine);
            }
        }
    }
    first
}

/// Shared layout service & per-core watch hub owned by `sigo-workbench`.
#[derive(Clone)]
pub struct LayoutManager {
    config: Config,
    streams: TerminalStreams,
    feeds: Arc<StdMutex<HashMap<CoreId, Arc<CoreLayoutFeed>>>>,
    topic_replays: Arc<StdMutex<HashMap<Vec<CoreId>, LayoutTopicReplay>>>,
    creates: Arc<StdMutex<HashMap<(CoreId, LayoutIntentId), CreateProgress>>>,
}

#[derive(Clone)]
enum CreateProgress {
    InFlight,
    LaunchUnknown(String),
    Launched(CreateBinding),
}

#[derive(Clone)]
struct CreateBinding {
    address: TerminalId,
    created_ms: u64,
}

struct CoreLayoutFeed {
    core_id: CoreId,
    latest: watch::Sender<VersionedSnapshot>,
    subscribers: AtomicUsize,
    stop_tx: watch::Sender<bool>,
}

impl CoreLayoutFeed {
    fn publish(&self, snapshot: VersionedSnapshot) {
        self.latest.send_if_modified(|current| {
            if snapshot.version <= current.version {
                return false;
            }
            *current = snapshot;
            true
        });
    }
}

struct FeedSubscription {
    manager: LayoutManager,
    feed: Arc<CoreLayoutFeed>,
    rx: watch::Receiver<VersionedSnapshot>,
}

impl Drop for FeedSubscription {
    fn drop(&mut self) {
        let mut map = self.manager.feeds.lock_unpoisoned();
        if self.feed.subscribers.fetch_sub(1, Ordering::AcqRel) == 1 {
            let _ = self.feed.stop_tx.send_replace(true);
            let core_id = &self.feed.core_id;
            if map
                .get(core_id)
                .is_some_and(|current| Arc::ptr_eq(current, &self.feed))
            {
                map.remove(core_id);
            }
        }
    }
}

mod edit;
mod read_rpc;
mod service;
mod watch_rpc;

pub use service::LayoutRpcService;
mod wire;

pub(crate) use wire::kill_and_rm_terminal;

use wire::{
    CloseMode, ParsedAgentPreset, ParsedCreateTerminal, ParsedIntent, ParsedRestoreClosed,
    ParsedTerminalLaunch, conflict_response, home_dir, invalid_req, is_existing_dir, login_shell,
    map_layout_core_error, nothing_runs_in, parse_proto_intent, read_layout_doc,
    read_remote_terminal_cwd, read_terminal_cwd, reclaim_terminal, rejected_response,
    release_closed_terminals, remote_is_existing_dir, route_terminal_address, run_session_terminal,
    settled_response, strip_machine_address, terminal_created_response, validate_id,
    write_layout_doc,
};
