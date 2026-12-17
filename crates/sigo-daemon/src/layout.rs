//! Shared `herdr-app` layout service (`ReadLayout`, `EditLayout`, `WatchLayout`) for `sigo-daemon`
//! (ADR-0008, ADR-0017, ADR-0072 / SIGO-841).
//!
//! Uses `herdr_client::layout`'s `serde_json` (`preserve_order`) in-place editing so every unknown
//! field, unknown node type (`webview`, `stack`, `floating`, `mod`), and existing key order in
//! `herdr-app` survives every intent edit untouched.
//!
//! Layout watch shares `AgentProjectionManager`'s single per-core `events.subscribe` stream via
//! `DocInvalidatedEvent` broadcasts (zero dedicated document connections per core).

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::layout::{
    CreateTerminalPlacement, HERDR_APP_DOC_NAME, LayoutEditOutcome, LayoutIntent, MovePaneTarget,
    MovePaneZone, RestoreClosed, RestoreOutcome, SplitChildSize, SplitDirection, StartedTerminal,
    already_placed, closing_terminals, collect_node_terminals, edit_layout_document,
    find_block_by_id, find_placed_terminal_ids, layout_ids, layout_shows_terminal,
    resolve_placement_target, restore_closed, space_places, validate_layout_document,
};
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    DocGetParams, DocGetResult, DocSetParams, DocSetResult, METHOD_DOC_GET, METHOD_DOC_SET,
    MachineState, MachineView, TerminalRunParams, TerminalState,
};
use prost::Message as _;
use serde_json::Value;
use sigo_channel::rpc::{
    RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, StatusCode, Trailer,
};
use sigo_protocol::layout::v1::{
    AgentPreset as ProtoAgentPreset, CloseDisposition, EditLayoutRequest, EditLayoutResponse,
    LayoutCaughtUp, LayoutEditConflict, LayoutEditRejected, LayoutEditSettled, LayoutPatch,
    LayoutReleaseFailure, LayoutRestored, LayoutTopicCursor, MovePaneZone as ProtoMovePaneZone,
    ReadLayoutRequest, ReadLayoutResponse, RestoreClosedIntent,
    SplitDirection as ProtoSplitDirection, VersionedLayoutDocument, WatchLayoutRequest,
    WatchLayoutResponse, edit_layout_request, edit_layout_response, terminal_launch,
    terminal_placement,
};
use sigo_protocol::{
    DOMAIN_CODE_CONTROL_DENIED, DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_INVALID_REQUEST,
    DOMAIN_CODE_LAYOUT_UNAVAILABLE, DOMAIN_CODE_OUTCOME_UNKNOWN, DOMAIN_CODE_UNSUPPORTED_INTENT,
    METHOD_LAYOUT_EDIT, METHOD_LAYOUT_READ, METHOD_LAYOUT_WATCH,
};
use tokio::sync::{Mutex, broadcast, mpsc, watch};
use uuid::Uuid;

use crate::access::SessionCaller;
use crate::agents::projection::{AgentProjectionManager, DocInvalidationReason};
use crate::peer::PeerCredentials;
use crate::rpc_server::DaemonRpcState;
use crate::streams::TerminalStreamManager;
use crate::terminal_directory::resolve_program;

const HERDR_SPACE_LABEL: &str = "herdr.space";
const HERDR_TAB_LABEL: &str = "herdr.tab";
const HERDR_SEEN_LABEL: &str = "herdr.seen";
const TERMINAL_NAME_LABEL: &str = "sigo.name";
const SCRATCH_LABEL: &str = "sigo.scratch";

const MAX_ID_LEN: usize = 256;
const MAX_NAME_LEN: usize = 100;
const MAX_PATH_LEN: usize = 4096;
const MAX_COMMAND_LEN: usize = 1000;
const MAX_SPLIT_WEIGHT: f64 = 1_000_000.0;
const MAX_SPLIT_SIZES: usize = 64;
const MAX_REORDER_SPACES: usize = 1024;
const MAX_CLOSED_SPACE_LEN: usize = 256 * 1024;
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
                    DOMAIN_CODE_LAYOUT_UNAVAILABLE,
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
    views: BTreeMap<String, Value>,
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

    fn find(&self, cursor: &LayoutTopicCursor) -> Option<BTreeMap<String, Value>> {
        if cursor.generation != self.generation || cursor.seq == 0 {
            return None;
        }
        self.history
            .iter()
            .find(|entry| entry.seq == cursor.seq)
            .map(|entry| entry.views.clone())
    }

    fn checkpoint(&mut self, views: &BTreeMap<String, Value>) -> LayoutTopicCursor {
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
                    match old_obj.get(key) {
                        Some(old_val) => {
                            if !visit(old_val, next_val, path, ops) {
                                return false;
                            }
                        }
                        None => {
                            if ops.len() >= MAX_PATCH_OPS {
                                return false;
                            }
                            ops.push(serde_json::json!({
                                "op": "set",
                                "path": path.clone(),
                                "value": next_val,
                            }));
                        }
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

pub(crate) fn select_machine_by_id<'a>(
    machines: &'a [MachineView],
    core_id: &str,
) -> Option<&'a MachineView> {
    let mut first: Option<&MachineView> = None;
    for machine in machines {
        if machine.id == core_id && !machine.name.is_empty() {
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

/// Shared layout service & per-core watch hub owned by `sigo-daemon`.
#[derive(Clone)]
pub struct LayoutManager {
    streams: TerminalStreamManager,
    agents: AgentProjectionManager,
    feeds: Arc<Mutex<HashMap<String, Arc<CoreLayoutFeed>>>>,
    topic_replays: Arc<StdMutex<HashMap<Vec<String>, LayoutTopicReplay>>>,
}

struct CoreLayoutFeed {
    core_id: String,
    latest: watch::Sender<VersionedSnapshot>,
    subscribers: AtomicUsize,
    stop_tx: watch::Sender<bool>,
}

struct FeedSubscription {
    manager: LayoutManager,
    feed: Arc<CoreLayoutFeed>,
    rx: watch::Receiver<VersionedSnapshot>,
}

impl Drop for FeedSubscription {
    fn drop(&mut self) {
        if self.feed.subscribers.fetch_sub(1, Ordering::AcqRel) == 1 {
            let _ = self.feed.stop_tx.send(true);
            let feeds = Arc::clone(&self.manager.feeds);
            let core_id = self.feed.core_id.clone();
            let feed_ptr = Arc::clone(&self.feed);
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn(async move {
                    let mut map = feeds.lock().await;
                    if let Some(current) = map.get(&core_id)
                        && Arc::ptr_eq(current, &feed_ptr)
                        && current.subscribers.load(Ordering::Acquire) == 0
                    {
                        map.remove(&core_id);
                    }
                });
            }
        }
    }
}

impl LayoutManager {
    pub fn new(streams: TerminalStreamManager, agents: AgentProjectionManager) -> Self {
        Self {
            streams,
            agents,
            feeds: Arc::new(Mutex::new(HashMap::new())),
            topic_replays: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    fn checkpoint_topic(
        &self,
        key: &[String],
        views: &BTreeMap<String, Value>,
        resume: Option<&LayoutTopicCursor>,
    ) -> (LayoutTopicCursor, Option<BTreeMap<String, Value>>) {
        let mut guard = self
            .topic_replays
            .lock()
            .expect("layout topic replays lock");
        if !guard.contains_key(key)
            && guard.len() >= MAX_TOPIC_REPLAY_KEYS
            && let Some(evict_key) = guard.keys().next().cloned()
        {
            guard.remove(&evict_key);
        }
        let replay = guard
            .entry(key.to_vec())
            .or_insert_with(LayoutTopicReplay::new);
        let resumed = resume.and_then(|c| replay.find(c));
        let cursor = replay.checkpoint(views);
        (cursor, resumed)
    }

    /// Push a freshly committed snapshot into any active watch feed for `core_id`.
    pub async fn notify(&self, core_id: &str, snapshot: VersionedSnapshot) {
        let feed = {
            let map = self.feeds.lock().await;
            map.get(core_id).cloned()
        };
        if let Some(feed) = feed {
            let current_ver = feed.latest.borrow().version;
            if snapshot.version > current_ver {
                feed.latest.send_replace(snapshot);
            }
        }
    }

    async fn subscribe_core(&self, core_id: &str, fresh: VersionedSnapshot) -> FeedSubscription {
        let mut map = self.feeds.lock().await;
        if let Some(existing) = map.get(core_id)
            && !*existing.stop_tx.borrow()
        {
            existing.subscribers.fetch_add(1, Ordering::AcqRel);
            if fresh.version != existing.latest.borrow().version {
                existing.latest.send_replace(fresh);
            }
            let rx = existing.latest.subscribe();
            return FeedSubscription {
                manager: self.clone(),
                feed: Arc::clone(existing),
                rx,
            };
        }

        let (latest_tx, rx) = watch::channel(fresh);
        let (stop_tx, stop_rx) = watch::channel(false);
        let feed = Arc::new(CoreLayoutFeed {
            core_id: core_id.to_owned(),
            latest: latest_tx,
            subscribers: AtomicUsize::new(1),
            stop_tx,
        });
        map.insert(core_id.to_owned(), Arc::clone(&feed));
        drop(map);

        let mgr = self.clone();
        let feed_task = Arc::clone(&feed);
        tokio::spawn(async move {
            mgr.run_core_watch_feed(feed_task, stop_rx).await;
        });

        FeedSubscription {
            manager: self.clone(),
            feed,
            rx,
        }
    }

    async fn run_core_watch_feed(
        &self,
        feed: Arc<CoreLayoutFeed>,
        mut stop_rx: watch::Receiver<bool>,
    ) {
        let mut invalidations = self.agents.subscribe_doc_invalidations();
        let mut retry_delay = WATCH_RETRY_MIN;

        loop {
            let need_read = tokio::select! {
                _ = stop_rx.wait_for(|&v| v) => return,
                ev = invalidations.recv() => match ev {
                    Ok(ev) => {
                        ev.core_id == feed.core_id
                            && ev.doc_name == HERDR_APP_DOC_NAME
                            && !(ev.reason == DocInvalidationReason::Event
                                && ev.version.is_some_and(|v| v <= feed.latest.borrow().version))
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => true,
                    Err(broadcast::error::RecvError::Closed) => return,
                },
            };

            if !need_read {
                continue;
            }

            loop {
                if *stop_rx.borrow() {
                    return;
                }
                match self.read_core_layout_snapshot(&feed.core_id).await {
                    Ok(snapshot) => {
                        retry_delay = WATCH_RETRY_MIN;
                        if snapshot.version != feed.latest.borrow().version {
                            feed.latest.send_replace(snapshot);
                        }
                        break;
                    }
                    Err(_) => {
                        let wait = retry_delay;
                        retry_delay = (retry_delay * 2).min(WATCH_RETRY_MAX);
                        tokio::select! {
                            _ = stop_rx.wait_for(|&v| v) => return,
                            _ = tokio::time::sleep(wait) => {}
                        }
                    }
                }
            }
        }
    }

    async fn resolve_layout_target(&self, core_id: &str) -> Option<(CoreSession, Option<String>)> {
        if let Some((_, session)) = self.streams.find_core_session(core_id).await {
            return Some((session, None));
        }
        for (host_core_id, _, session) in self.streams.list_core_sessions().await {
            if let Ok(machines) = session.machine_list().await
                && let Some(machine) = select_machine_by_id(&machines.machines, core_id)
            {
                if machine.state == MachineState::Connected
                    && !self
                        .streams
                        .is_machine_blocked(&host_core_id, &machine.name)
                {
                    return Some((session, Some(machine.name.clone())));
                }
                return None;
            }
        }
        None
    }

    async fn read_core_layout_snapshot(
        &self,
        core_id: &str,
    ) -> Result<VersionedSnapshot, CoreError> {
        let Some((session, on)) = self.resolve_layout_target(core_id).await else {
            return Err(CoreError::Protocol(
                herdr_client::error::CoreProtocolError::new("core unavailable"),
            ));
        };
        read_layout_doc(&session, on.as_deref()).await
    }

    /// Handles `LayoutService/ReadLayout`.
    pub async fn read_layout(&self, req: ReadLayoutRequest) -> Result<ReadLayoutResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        let Some((session, on)) = self.resolve_layout_target(&req.core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        let snapshot = read_layout_doc(&session, on.as_deref())
            .await
            .map_err(map_layout_core_error)?;
        let cwds = self.agents.terminal_cwds(&req.core_id);
        let places = space_places(snapshot.value.as_ref(), &cwds);
        let (repositories_json, pending_repositories) = if on.is_some() {
            (HashMap::new(), Vec::new())
        } else {
            crate::worktree::project_space_repositories(snapshot.value.as_ref(), &cwds).await
        };

        Ok(ReadLayoutResponse {
            snapshot: Some(snapshot.to_proto()?),
            places,
            home: home_dir(),
            pending_repositories,
            repositories_json,
        })
    }

    /// Handles `LayoutService/EditLayout`.
    pub async fn edit_layout(
        &self,
        req: EditLayoutRequest,
        may_control: bool,
        state_dir: Option<&std::path::Path>,
    ) -> Result<EditLayoutResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        let parsed = parse_proto_intent(req.intent)?;

        let Some((session, on)) = self.resolve_layout_target(&req.core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        match parsed {
            ParsedIntent::CreateTerminal(create) => {
                if !may_control {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_CONTROL_DENIED,
                        "Control permission is required to create a terminal.",
                    ));
                }
                self.handle_create_terminal(
                    &req.core_id,
                    &session,
                    on.as_deref(),
                    req.version,
                    create,
                    state_dir,
                )
                .await
            }
            ParsedIntent::RestoreClosed(restore) => {
                self.handle_restore_closed(
                    &req.core_id,
                    &session,
                    on.as_deref(),
                    req.version,
                    restore,
                )
                .await
            }
            ParsedIntent::EndIfIdle(intent) => {
                if !may_control {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_CONTROL_DENIED,
                        "Control permission is required to end terminals.",
                    ));
                }
                self.handle_end_if_idle(&req.core_id, &session, on.as_deref(), req.version, intent)
                    .await
            }
            ParsedIntent::Standard { intent, closing } => {
                if closing == Some(CloseMode::End) && !may_control {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_CONTROL_DENIED,
                        "Control permission is required to end terminals.",
                    ));
                }
                self.handle_standard_edit(
                    &req.core_id,
                    &session,
                    on.as_deref(),
                    req.version,
                    intent,
                    closing,
                )
                .await
            }
        }
    }

    /// Ends an idle shell right away; anything else is left alone for the user to confirm. Checked when
    /// the user asks, because core does not announce what a terminal starts to run.
    async fn handle_end_if_idle(
        &self,
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        intent: LayoutIntent,
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
        if before.version != expected_version {
            return conflict_response(&before);
        }
        for address in before
            .value
            .as_ref()
            .map(|doc| closing_terminals(doc, &intent))
            .unwrap_or_default()
        {
            // Background jobs on a remote machine cannot be seen from here, so it always asks.
            let idle =
                on.is_none() && !address.contains('/') && nothing_runs_in(session, &address).await;
            if !idle {
                return Ok(EditLayoutResponse {
                    result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                        snapshot: Some(before.to_proto()?),
                        needs_confirmation: true,
                        ..Default::default()
                    })),
                });
            }
        }
        self.handle_standard_edit(
            core_id,
            session,
            on,
            expected_version,
            intent,
            Some(CloseMode::End),
        )
        .await
    }

    /// Puts a closed pane or tab back without starting a program. A terminal only counts as exited
    /// when core says so; if core cannot answer, nothing is written and the client may try again.
    async fn handle_restore_closed(
        &self,
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        restore: ParsedRestoreClosed,
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
        if before.version != expected_version {
            return conflict_response(&before);
        }

        let mut exited = HashSet::new();
        for address in &restore.terminals {
            let live = match session
                .terminal_get(route_terminal_address(on, address))
                .await
            {
                Ok(terminal) => terminal.state == TerminalState::Live,
                Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => false,
                Err(err) => return Err(map_layout_core_error(err)),
            };
            if !live {
                exited.insert(address.clone());
            }
        }

        let outcome = restore_closed(
            before.value.as_ref(),
            &RestoreClosed {
                id: &restore.id,
                closed_space: &restore.closed_space,
                pane_id: restore.pane_id.as_deref(),
                space_index: restore.space_index,
                tab_index: restore.tab_index,
                shared_terminals: &restore.shared_terminals,
                exited: &exited,
            },
        )
        .ok_or_else(|| invalid_req("Invalid restore_closed.closed_space_json."))?;

        let settled = |snapshot: &VersionedSnapshot, obsolete, restored| {
            Ok(EditLayoutResponse {
                result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                    snapshot: Some(snapshot.to_proto()?),
                    obsolete,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: None,
                    release_failures: Vec::new(),
                    restored,
                    needs_confirmation: false,
                })),
            })
        };
        let (document, place, moved, exited, terminals) = match outcome {
            RestoreOutcome::Gone { .. } => return settled(&before, true, None),
            RestoreOutcome::AlreadyOpen { place, exited } => {
                return settled(
                    &before,
                    false,
                    Some(LayoutRestored {
                        space_id: place.space_id,
                        tab_id: place.tab_id,
                        pane_id: place.pane_id,
                        moved: false,
                        already_open: true,
                        exited: exited as u32,
                    }),
                );
            }
            RestoreOutcome::Restored {
                document,
                place,
                moved,
                exited,
                terminals,
            } => (document, place, moved, exited, terminals),
        };

        let version = match write_layout_doc(session, on, expected_version, document.clone()).await
        {
            Ok(written) => written.version,
            Err(err) if err.is_conflict() => {
                let latest = read_layout_doc(session, on)
                    .await
                    .map_err(map_layout_core_error)?;
                return conflict_response(&latest);
            }
            Err(err) => return Err(map_layout_core_error(err)),
        };
        let snapshot = VersionedSnapshot {
            version,
            value: Some(document),
        };
        for address in &terminals {
            let labels = BTreeMap::from([
                (HERDR_SPACE_LABEL.to_owned(), place.space_id.clone()),
                (HERDR_TAB_LABEL.to_owned(), place.tab_id.clone()),
            ]);
            // Labels only help other clients place the terminal; the layout is already correct.
            let _ = tokio::time::timeout(
                CLOSE_TIMEOUT,
                session.terminal_label(route_terminal_address(on, address), labels),
            )
            .await;
        }
        self.notify(core_id, snapshot.clone()).await;
        settled(
            &snapshot,
            false,
            Some(LayoutRestored {
                space_id: place.space_id,
                tab_id: place.tab_id,
                pane_id: place.pane_id,
                moved,
                already_open: false,
                exited: exited as u32,
            }),
        )
    }

    async fn handle_standard_edit(
        &self,
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        intent: LayoutIntent,
        closing: Option<CloseMode>,
    ) -> Result<EditLayoutResponse, Trailer> {
        let before = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
        if before.version != expected_version {
            return conflict_response(&before);
        }

        let closed_terminals = if closing.is_some() {
            before
                .value
                .as_ref()
                .map(|doc| closing_terminals(doc, &intent))
                .unwrap_or_default()
        } else {
            Vec::new()
        };

        let edited = edit_layout_document(
            before.version,
            before.value.as_ref(),
            expected_version,
            &intent,
            None,
        );

        let (obsolete, created_tab_id, created_pane_id, focused_pane_id) = match edited.outcome {
            LayoutEditOutcome::Conflict => return conflict_response(&before),
            LayoutEditOutcome::Settled {
                obsolete,
                created_tab_id,
                created_pane_id,
                focused_pane_id,
            } => (obsolete, created_tab_id, created_pane_id, focused_pane_id),
        };

        let Some(after_doc) = edited.after else {
            return Ok(EditLayoutResponse {
                result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                    snapshot: Some(before.to_proto()?),
                    obsolete,
                    created_tab_id,
                    created_pane_id,
                    focused_pane_id,
                    release_failures: Vec::new(),
                    restored: None,
                    needs_confirmation: false,
                })),
            });
        };

        let committed_version =
            match write_layout_doc(session, on, expected_version, after_doc.clone()).await {
                Ok(res) => res.version,
                Err(err) if err.is_conflict() => {
                    let latest = read_layout_doc(session, on)
                        .await
                        .map_err(map_layout_core_error)?;
                    return conflict_response(&latest);
                }
                Err(err) => return Err(map_layout_core_error(err)),
            };

        let snapshot = VersionedSnapshot {
            version: committed_version,
            value: Some(after_doc),
        };

        let release_failures = if let Some(mode) = closing
            && !closed_terminals.is_empty()
            && !obsolete
            && snapshot.version > expected_version
        {
            release_closed_terminals(session, on, &closed_terminals, mode, &snapshot).await
        } else {
            Vec::new()
        };

        if let LayoutIntent::SplitPane { ref terminal, .. } = intent
            && !obsolete
            && snapshot.version > expected_version
        {
            let mut clear = BTreeMap::new();
            clear.insert(SCRATCH_LABEL.to_owned(), String::new());
            let target_addr = route_terminal_address(on, terminal);
            let _ =
                tokio::time::timeout(CLOSE_TIMEOUT, session.terminal_label(&target_addr, clear))
                    .await;
        }

        if !obsolete {
            self.notify(core_id, snapshot.clone()).await;
        }

        Ok(EditLayoutResponse {
            result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
                snapshot: Some(snapshot.to_proto()?),
                obsolete,
                created_tab_id,
                created_pane_id,
                focused_pane_id,
                release_failures,
                restored: None,
                needs_confirmation: false,
            })),
        })
    }

    async fn handle_create_terminal(
        &self,
        core_id: &str,
        session: &CoreSession,
        on: Option<&str>,
        expected_version: u64,
        req: ParsedCreateTerminal,
        state_dir: Option<&std::path::Path>,
    ) -> Result<EditLayoutResponse, Trailer> {
        let initial = read_layout_doc(session, on)
            .await
            .map_err(map_layout_core_error)?;
        if initial.version != expected_version {
            return conflict_response(&initial);
        }

        let initial_doc = initial
            .value
            .clone()
            .unwrap_or_else(|| serde_json::json!({ "spaces": [] }));
        if already_placed(&initial_doc, &req.id) {
            return settled_response(&initial, false, None, None, None);
        }

        let Some(target) = resolve_placement_target(&initial_doc, &req.placement) else {
            return settled_response(&initial, true, None, None, None);
        };

        let inherit = matches!(
            req.placement,
            CreateTerminalPlacement::TabCurrentDirectory { .. }
                | CreateTerminalPlacement::SplitCurrentDirectory { .. }
        );
        if (inherit || on.is_some()) && (req.worktree.is_some() || req.new_worktree.is_some()) {
            return Ok(rejected_response("invalid_worktree"));
        }

        let (mut cwd, fallback_cwd) = if let Some(machine_name) = on {
            if inherit {
                let source_cwd = match target.source_terminal.as_deref() {
                    Some(addr) => read_remote_terminal_cwd(session, machine_name, addr).await,
                    None => None,
                };
                let space_cwd = if source_cwd.is_none()
                    && matches!(
                        req.placement,
                        CreateTerminalPlacement::TabCurrentDirectory { .. }
                    )
                    && let Some(folder) = target.space_folder.as_deref()
                    && remote_is_existing_dir(session, machine_name, folder).await
                {
                    Some(folder.to_owned())
                } else {
                    None
                };
                (source_cwd.or(space_cwd), None)
            } else {
                let requested_folder = match &req.placement {
                    CreateTerminalPlacement::Space {
                        folder: Some(folder),
                        ..
                    } if !folder.trim().is_empty()
                        && remote_is_existing_dir(session, machine_name, folder).await =>
                    {
                        Some(folder.clone())
                    }
                    _ => None,
                };
                (requested_folder, None)
            }
        } else {
            let home = home_dir().unwrap_or_else(|| "/".to_owned());
            let has_worktree = req.worktree.is_some() || req.new_worktree.is_some();
            if inherit {
                let source_cwd = match target.source_terminal.as_deref() {
                    Some(addr) => read_terminal_cwd(session, addr).await,
                    None => None,
                };
                let space_cwd = if source_cwd.is_none()
                    && matches!(
                        req.placement,
                        CreateTerminalPlacement::TabCurrentDirectory { .. }
                    ) {
                    target
                        .space_folder
                        .as_deref()
                        .filter(|p| is_existing_dir(p))
                        .map(ToOwned::to_owned)
                } else {
                    None
                };
                let resolved = source_cwd.or(space_cwd).unwrap_or_else(|| home.clone());
                let fallback = (!matches!(req.run, ParsedTerminalLaunch::AgentPreset(_))
                    && resolved != home)
                    .then_some(home.clone());
                (Some(resolved), fallback)
            } else {
                let requested_folder = match &req.placement {
                    CreateTerminalPlacement::Space {
                        folder: Some(folder),
                        ..
                    } if is_existing_dir(folder) => Some(folder.clone()),
                    _ => None,
                };
                let resolved = if let Some(folder) = requested_folder {
                    folder
                } else if let Some(ref worktree) = req.worktree {
                    if !is_existing_dir(worktree) {
                        return Ok(rejected_response("invalid_worktree"));
                    }
                    worktree.clone()
                } else {
                    home.clone()
                };
                let fallback = (!has_worktree
                    && !matches!(req.run, ParsedTerminalLaunch::AgentPreset(_))
                    && resolved != home)
                    .then_some(home.clone());
                (Some(resolved), fallback)
            }
        };

        if let Some(ref new_wt) = req.new_worktree {
            if req.worktree.is_none() {
                return Ok(rejected_response("invalid_worktree"));
            }
            let base_cwd = cwd.as_deref().unwrap_or("/");
            match crate::worktree::add_new_worktree(base_cwd, &new_wt.name, &new_wt.branch).await {
                Ok(new_cwd) => cwd = Some(new_cwd),
                Err(code) => return Ok(rejected_response(code)),
            }
        }

        let ids = layout_ids(&req.id);
        let target_space_id = match &req.placement {
            CreateTerminalPlacement::Space { .. } => ids.space_id.clone(),
            CreateTerminalPlacement::Tab { space_id }
            | CreateTerminalPlacement::TabCurrentDirectory { space_id, .. }
            | CreateTerminalPlacement::Split { space_id, .. }
            | CreateTerminalPlacement::SplitCurrentDirectory { space_id, .. } => space_id.clone(),
        };
        let target_tab_id = match &req.placement {
            CreateTerminalPlacement::Space { .. }
            | CreateTerminalPlacement::Tab { .. }
            | CreateTerminalPlacement::TabCurrentDirectory { .. } => ids.tab_id.clone(),
            CreateTerminalPlacement::Split { tab_id, .. }
            | CreateTerminalPlacement::SplitCurrentDirectory { tab_id, .. } => tab_id.clone(),
        };

        let mut labels = BTreeMap::new();
        labels.insert(HERDR_SPACE_LABEL.to_owned(), target_space_id);
        labels.insert(HERDR_TAB_LABEL.to_owned(), target_tab_id);
        labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());
        if let Some(ref name) = req.name
            && !name.is_empty()
        {
            labels.insert(TERMINAL_NAME_LABEL.to_owned(), name.clone());
        }

        let (agent_extra_args, agent_label) = prepare_agent_launch_args(&req.run, on, state_dir);
        if let Some((key, value)) = agent_label {
            labels.insert(key.to_owned(), value);
        }

        let argv = if on.is_some() && matches!(req.run, ParsedTerminalLaunch::Shell) {
            Some(Vec::new())
        } else {
            let shell = login_shell();
            Some(terminal_argv(&shell, &req.run, &agent_extra_args))
        };

        let raw_address =
            run_session_terminal(session, on, argv, cwd.clone(), fallback_cwd, labels)
                .await
                .map_err(map_layout_core_error)?;
        let address = strip_machine_address(on, &raw_address);
        let routed_address = route_terminal_address(on, &address);

        let actual_cwd = match session.terminal_get(&routed_address).await {
            Ok(term) if !term.cwd.trim().is_empty() => Some(term.cwd),
            _ => cwd,
        };

        let started = StartedTerminal {
            address: address.clone(),
            cwd: actual_cwd,
        };
        let intent = LayoutIntent::CreateTerminal {
            id: req.id.clone(),
            placement: req.placement.clone(),
            name: req.name.clone(),
        };

        let mut current = initial;
        for attempt in 1..=PLACE_ATTEMPTS {
            let edited = edit_layout_document(
                current.version,
                current.value.as_ref(),
                current.version,
                &intent,
                Some(&started),
            );
            let Some(after_doc) = edited.after else {
                reclaim_terminal(session, &routed_address).await;
                let obsolete = matches!(
                    edited.outcome,
                    LayoutEditOutcome::Settled { obsolete: true, .. }
                );
                return settled_response(&current, obsolete, None, None, None);
            };

            match write_layout_doc(session, on, current.version, after_doc.clone()).await {
                Ok(res) => {
                    let snapshot = VersionedSnapshot {
                        version: res.version,
                        value: Some(after_doc),
                    };
                    self.notify(core_id, snapshot.clone()).await;
                    return settled_response(&snapshot, false, None, None, None);
                }
                Err(err) if err.is_conflict() => {
                    let latest = match read_layout_doc(session, on).await {
                        Ok(snap) => snap,
                        Err(read_err) => {
                            reclaim_terminal(session, &routed_address).await;
                            return Err(map_layout_core_error(read_err));
                        }
                    };
                    if let Some(ref latest_doc) = latest.value {
                        if layout_shows_terminal(latest_doc, &address) {
                            let (created_tab_id, created_pane_id) =
                                find_placed_terminal_ids(latest_doc, &req.placement, &address);
                            self.notify(core_id, latest.clone()).await;
                            return settled_response(
                                &latest,
                                false,
                                created_tab_id,
                                created_pane_id,
                                None,
                            );
                        }
                        if already_placed(latest_doc, &req.id) {
                            reclaim_terminal(session, &routed_address).await;
                            return settled_response(&latest, false, None, None, None);
                        }
                    }
                    if attempt >= PLACE_ATTEMPTS {
                        reclaim_terminal(session, &routed_address).await;
                        return conflict_response(&latest);
                    }
                    current = latest;
                }
                Err(err) => {
                    if !err.is_write_outcome_unknown() {
                        reclaim_terminal(session, &routed_address).await;
                    }
                    return Err(map_layout_core_error(err));
                }
            }
        }

        reclaim_terminal(session, &routed_address).await;
        conflict_response(&current)
    }

    /// Handles `LayoutService/WatchLayout` (server-streaming RPC).
    pub async fn watch_layout(
        &self,
        req: WatchLayoutRequest,
        resp: &RpcResponseWriter,
        ctx: &RpcContext,
        mut revocation_rx: Option<watch::Receiver<bool>>,
    ) -> Result<(), Trailer> {
        if req.core_ids.is_empty() || req.core_ids.len() > MAX_WATCH_CORES {
            return Err(Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                "WatchLayout requires between 1 and 64 core IDs.",
            ));
        }

        let mut unique_ids = Vec::with_capacity(req.core_ids.len());
        let mut seen = HashSet::new();
        for id in req.core_ids {
            validate_id(&id, "core_id")?;
            if seen.insert(id.clone()) {
                unique_ids.push(id);
            }
        }

        let topic_mode = req.resume_cursor.is_some();
        let mut topic_key = unique_ids.clone();
        topic_key.sort();

        let mut subs = Vec::new();
        let mut last_sent = HashMap::<String, u64>::new();
        let mut last_snapshots = HashMap::<String, VersionedSnapshot>::new();
        let mut last_repo_fingerprints = HashMap::new();
        let mut local_core_ids = HashSet::<String>::new();
        let mut current_views = BTreeMap::<String, Value>::new();
        let mut initial_entries = Vec::new();
        let home = home_dir();

        for core_id in &unique_ids {
            let Some((session, on)) = self.resolve_layout_target(core_id).await else {
                continue;
            };
            let fresh = match read_layout_doc(&session, on.as_deref()).await {
                Ok(snap) => snap,
                Err(_) => continue,
            };
            let sub = self.subscribe_core(core_id, fresh.clone()).await;
            let cwds = self.agents.terminal_cwds(core_id);
            let places = space_places(fresh.value.as_ref(), &cwds);
            let (repositories_json, pending_repositories) = if on.is_some() {
                (HashMap::new(), Vec::new())
            } else {
                local_core_ids.insert(core_id.clone());
                last_repo_fingerprints.insert(
                    core_id.clone(),
                    crate::worktree::space_repositories_fingerprint(fresh.value.as_ref(), &cwds),
                );
                crate::worktree::project_space_repositories(fresh.value.as_ref(), &cwds).await
            };
            let view_val = build_layout_view_value(
                &fresh,
                &places,
                home.as_deref(),
                &repositories_json,
                &pending_repositories,
            );
            current_views.insert(core_id.clone(), view_val);
            last_sent.insert(core_id.clone(), fresh.version);
            last_snapshots.insert(core_id.clone(), fresh.clone());
            initial_entries.push((
                core_id.clone(),
                fresh,
                places,
                repositories_json,
                pending_repositories,
            ));
            subs.push((core_id.clone(), sub));
        }

        if subs.is_empty() {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "None of the requested cores are available.",
            ));
        }

        let (initial_cursor, resumed_views) =
            self.checkpoint_topic(&topic_key, &current_views, req.resume_cursor.as_ref());

        if topic_mode {
            if let Some(before_views) = resumed_views {
                if before_views != current_views {
                    for (core_id, fresh, places, repositories_json, pending_repositories) in
                        &initial_entries
                    {
                        let after_view = current_views.get(core_id);
                        let before_view = before_views.get(core_id);
                        if let (Some(b), Some(a)) = (before_view, after_view) {
                            if b == a {
                                continue;
                            }
                            if let Some(ops) = diff_topic_value(b, a)
                                && let Ok(patch_json) = serde_json::to_string(&ops)
                            {
                                let patch_frame = WatchLayoutResponse {
                                    core_id: core_id.clone(),
                                    snapshot: None,
                                    places: HashMap::new(),
                                    home: None,
                                    cursor: Some(initial_cursor.clone()),
                                    caught_up: None,
                                    patch: Some(LayoutPatch {
                                        core_id: core_id.clone(),
                                        patch_json,
                                    }),
                                    repositories_json: HashMap::new(),
                                    pending_repositories: Vec::new(),
                                };
                                if resp.send(&patch_frame).await.is_err() {
                                    return Ok(());
                                }
                                continue;
                            }
                        }
                        let full_frame = WatchLayoutResponse {
                            core_id: core_id.clone(),
                            snapshot: Some(fresh.to_proto()?),
                            places: places.clone(),
                            home: home.clone(),
                            cursor: Some(initial_cursor.clone()),
                            caught_up: None,
                            patch: None,
                            repositories_json: repositories_json.clone(),
                            pending_repositories: pending_repositories.clone(),
                        };
                        if resp.send(&full_frame).await.is_err() {
                            return Ok(());
                        }
                    }
                }
            } else {
                for (core_id, fresh, places, repositories_json, pending_repositories) in
                    &initial_entries
                {
                    let initial_frame = WatchLayoutResponse {
                        core_id: core_id.clone(),
                        snapshot: Some(fresh.to_proto()?),
                        places: places.clone(),
                        home: home.clone(),
                        cursor: Some(initial_cursor.clone()),
                        caught_up: None,
                        patch: None,
                        repositories_json: repositories_json.clone(),
                        pending_repositories: pending_repositories.clone(),
                    };
                    if resp.send(&initial_frame).await.is_err() {
                        return Ok(());
                    }
                }
            }
            let caught_up_frame = WatchLayoutResponse {
                core_id: String::new(),
                snapshot: None,
                places: HashMap::new(),
                home: None,
                cursor: Some(initial_cursor.clone()),
                caught_up: Some(LayoutCaughtUp {
                    cursor: Some(initial_cursor),
                }),
                patch: None,
                repositories_json: HashMap::new(),
                pending_repositories: Vec::new(),
            };
            if resp.send(&caught_up_frame).await.is_err() {
                return Ok(());
            }
        } else {
            for (core_id, fresh, places, repositories_json, pending_repositories) in
                &initial_entries
            {
                let initial_frame = WatchLayoutResponse {
                    core_id: core_id.clone(),
                    snapshot: Some(fresh.to_proto()?),
                    places: places.clone(),
                    home: home.clone(),
                    cursor: Some(initial_cursor.clone()),
                    caught_up: None,
                    patch: None,
                    repositories_json: repositories_json.clone(),
                    pending_repositories: pending_repositories.clone(),
                };
                if resp.send(&initial_frame).await.is_err() {
                    return Ok(());
                }
            }
        }

        let (tx, mut rx) = mpsc::channel::<(String, VersionedSnapshot)>(32);
        let mut forwarders = Vec::with_capacity(subs.len());
        for (core_id, mut sub) in subs {
            let tx = tx.clone();
            forwarders.push(tokio::spawn(async move {
                // Keep `sub` alive for the full watch lifetime so Drop decrements subscribers.
                while sub.rx.changed().await.is_ok() {
                    let snap = sub.rx.borrow_and_update().clone();
                    if tx.send((core_id.clone(), snap)).await.is_err() {
                        break;
                    }
                }
                drop(sub);
            }));
        }
        drop(tx);

        let mut repo_tick = tokio::time::interval(Duration::from_secs(1));
        repo_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        repo_tick.tick().await;

        loop {
            tokio::select! {
                _ = ctx.cancelled() => break,
                _ = async {
                    if let Some(ref mut rx) = revocation_rx {
                        let _ = rx.wait_for(|&revoked| revoked).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                }, if revocation_rx.is_some() => break,
                _ = repo_tick.tick(), if !local_core_ids.is_empty() => {
                    let mut send_failed = false;
                    for core_id in &local_core_ids {
                        let Some(snap) = last_snapshots.get(core_id).cloned() else {
                            continue;
                        };
                        let cwds = self.agents.terminal_cwds(core_id);
                        let fp = crate::worktree::space_repositories_fingerprint(
                            snap.value.as_ref(),
                            &cwds,
                        );
                        if last_repo_fingerprints.get(core_id) == Some(&fp) {
                            continue;
                        }
                        last_repo_fingerprints.insert(core_id.clone(), fp);
                        let (repositories_json, pending_repositories) =
                            crate::worktree::project_space_repositories(snap.value.as_ref(), &cwds)
                                .await;
                        let places = space_places(snap.value.as_ref(), &cwds);
                        let next_view = build_layout_view_value(
                            &snap,
                            &places,
                            home.as_deref(),
                            &repositories_json,
                            &pending_repositories,
                        );
                        current_views.insert(core_id.clone(), next_view);
                        let (next_cursor, _) = self.checkpoint_topic(&topic_key, &current_views, None);
                        let frame = WatchLayoutResponse {
                            core_id: core_id.clone(),
                            snapshot: Some(snap.to_proto()?),
                            places,
                            home: home.clone(),
                            cursor: Some(next_cursor),
                            caught_up: None,
                            patch: None,
                            repositories_json,
                            pending_repositories,
                        };
                        if resp.send(&frame).await.is_err() {
                            send_failed = true;
                            break;
                        }
                    }
                    if send_failed {
                        break;
                    }
                }
                maybe_update = rx.recv() => {
                    let Some((core_id, snap)) = maybe_update else {
                        break;
                    };
                    if last_sent.get(&core_id).copied() == Some(snap.version) {
                        continue;
                    }
                    let cwds = self.agents.terminal_cwds(&core_id);
                    let places = space_places(snap.value.as_ref(), &cwds);
                    let (repositories_json, pending_repositories) =
                        if local_core_ids.contains(&core_id) {
                            last_repo_fingerprints.insert(
                                core_id.clone(),
                                crate::worktree::space_repositories_fingerprint(
                                    snap.value.as_ref(),
                                    &cwds,
                                ),
                            );
                            crate::worktree::project_space_repositories(snap.value.as_ref(), &cwds)
                                .await
                        } else {
                            (HashMap::new(), Vec::new())
                        };
                    let next_view = build_layout_view_value(
                        &snap,
                        &places,
                        home.as_deref(),
                        &repositories_json,
                        &pending_repositories,
                    );
                    let prev_view = current_views.insert(core_id.clone(), next_view.clone());
                    last_snapshots.insert(core_id.clone(), snap.clone());
                    let (next_cursor, _) = self.checkpoint_topic(&topic_key, &current_views, None);
                    let frame = if topic_mode
                        && let Some(ref before) = prev_view
                        && let Some(ops) = diff_topic_value(before, &next_view)
                        && let Ok(patch_json) = serde_json::to_string(&ops)
                    {
                        WatchLayoutResponse {
                            core_id: core_id.clone(),
                            snapshot: None,
                            places: HashMap::new(),
                            home: None,
                            cursor: Some(next_cursor),
                            caught_up: None,
                            patch: Some(LayoutPatch {
                                core_id: core_id.clone(),
                                patch_json,
                            }),
                            repositories_json: HashMap::new(),
                            pending_repositories: Vec::new(),
                        }
                    } else {
                        WatchLayoutResponse {
                            core_id: core_id.clone(),
                            snapshot: Some(snap.to_proto()?),
                            places,
                            home: home.clone(),
                            cursor: Some(next_cursor),
                            caught_up: None,
                            patch: None,
                            repositories_json,
                            pending_repositories,
                        }
                    };
                    if resp.send(&frame).await.is_err() {
                        break;
                    }
                    last_sent.insert(core_id, snap.version);
                }
            }
        }

        for task in forwarders {
            task.abort();
        }
        Ok(())
    }
}

/// Registers `LayoutService` handlers (`ReadLayout`, `EditLayout`, `WatchLayout`) on an `RpcServer`
/// for a Local owner peer.
pub fn register_layout_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_layout_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `LayoutService` handlers (`ReadLayout`, `EditLayout`, `WatchLayout`) on an `RpcServer`
/// for either a Local owner or a Trusted Relay device caller.
pub fn register_layout_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle(
            METHOD_LAYOUT_READ,
            Arc::new(move |req, resp, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                Box::pin(async move {
                    let Some(body) = req
                        .recv_bytes()
                        .await
                        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
                    else {
                        return Err(Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            "Missing ReadLayoutRequest message.",
                        ));
                    };
                    if body.len() > 4096 {
                        resp.reset();
                        return Ok(());
                    }
                    caller.require_workbench_access(&state.access)?;
                    let parsed = ReadLayoutRequest::decode(body.as_slice()).map_err(|err| {
                        Trailer::error(
                            StatusCode::InvalidArgument,
                            DOMAIN_CODE_INVALID_REQUEST,
                            format!("Invalid ReadLayoutRequest: {err}"),
                        )
                    })?;
                    let reply = state.layout.read_layout(parsed).await?;
                    if !ctx.is_cancelled() {
                        resp.send(&reply).await.map_err(|err| {
                            Trailer::error(StatusCode::Internal, "", err.to_string())
                        })?;
                    }
                    Ok(())
                })
            }),
        );
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_LAYOUT_EDIT, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = EditLayoutRequest::decode(body.as_slice()).map_err(|err| {
                    Trailer::error(
                        StatusCode::InvalidArgument,
                        DOMAIN_CODE_INVALID_REQUEST,
                        format!("Invalid EditLayoutRequest: {err}"),
                    )
                })?;
                let may_control = caller.is_local_owner() || state.allow_remote_writes;
                let resp = state
                    .layout
                    .edit_layout(req, may_control, Some(&state.state_dir))
                    .await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        server.handle(
            METHOD_LAYOUT_WATCH,
            Arc::new(move |req, resp, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                Box::pin(
                    async move { handle_watch_layout_rpc(req, resp, ctx, state, caller).await },
                )
            }),
        );
    }
}

async fn handle_watch_layout_rpc(
    req: RpcRequestReader,
    resp: RpcResponseWriter,
    ctx: RpcContext,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) -> Result<(), Trailer> {
    caller.require_workbench_access(&state.access)?;
    let revocation_rx = caller
        .relay_context()
        .and_then(|relay| relay.revocation_receiver());
    let Some(first) = req
        .recv_bytes()
        .await
        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
    else {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_INVALID_REQUEST,
            "Missing WatchLayoutRequest message.",
        ));
    };
    let parsed = WatchLayoutRequest::decode(first.as_slice()).map_err(|err| {
        Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_INVALID_REQUEST,
            format!("Invalid WatchLayoutRequest: {err}"),
        )
    })?;
    state
        .layout
        .watch_layout(parsed, &resp, &ctx, revocation_rx)
        .await
}

async fn read_layout_doc(
    session: &CoreSession,
    on: Option<&str>,
) -> Result<VersionedSnapshot, CoreError> {
    let reply = if let Some(machine_name) = on {
        let params = DocGetParams {
            name: HERDR_APP_DOC_NAME.to_owned(),
            on: Some(machine_name.to_owned()),
        };
        session
            .call_typed::<_, DocGetResult>(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
            .await?
    } else {
        session.doc_get(HERDR_APP_DOC_NAME).await?
    };
    let value = if reply.value.is_null() {
        None
    } else {
        validate_layout_document(&reply.value).map_err(|err| {
            CoreError::Protocol(herdr_client::error::CoreProtocolError::new(err.to_string()))
        })?;
        Some(reply.value)
    };
    Ok(VersionedSnapshot {
        version: reply.version,
        value,
    })
}

fn map_layout_core_error(err: CoreError) -> Trailer {
    if err.is_write_outcome_unknown() {
        return Trailer::error(
            StatusCode::DeadlineExceeded,
            DOMAIN_CODE_OUTCOME_UNKNOWN,
            "Layout write outcome is unknown.",
        );
    }
    Trailer::error(
        StatusCode::Unavailable,
        DOMAIN_CODE_LAYOUT_UNAVAILABLE,
        err.to_string(),
    )
}

fn conflict_response(snapshot: &VersionedSnapshot) -> Result<EditLayoutResponse, Trailer> {
    Ok(EditLayoutResponse {
        result: Some(edit_layout_response::Result::Conflict(LayoutEditConflict {
            snapshot: Some(snapshot.to_proto()?),
        })),
    })
}

fn settled_response(
    snapshot: &VersionedSnapshot,
    obsolete: bool,
    created_tab_id: Option<String>,
    created_pane_id: Option<String>,
    focused_pane_id: Option<String>,
) -> Result<EditLayoutResponse, Trailer> {
    Ok(EditLayoutResponse {
        result: Some(edit_layout_response::Result::Settled(LayoutEditSettled {
            snapshot: Some(snapshot.to_proto()?),
            obsolete,
            created_tab_id,
            created_pane_id,
            focused_pane_id,
            release_failures: Vec::new(),
            restored: None,
            needs_confirmation: false,
        })),
    })
}

fn rejected_response(code: &str) -> EditLayoutResponse {
    EditLayoutResponse {
        result: Some(edit_layout_response::Result::Rejected(LayoutEditRejected {
            code: code.to_owned(),
        })),
    }
}

async fn write_layout_doc(
    session: &CoreSession,
    on: Option<&str>,
    version: u64,
    value: Value,
) -> Result<DocSetResult, CoreError> {
    if let Some(machine_name) = on {
        let params = DocSetParams {
            name: HERDR_APP_DOC_NAME.to_owned(),
            version,
            value,
            on: Some(machine_name.to_owned()),
        };
        session
            .call_typed::<_, DocSetResult>(
                METHOD_DOC_SET,
                &params,
                CoreRpcCallOptions {
                    write: true,
                    timeout: None,
                },
            )
            .await
    } else {
        session.doc_set(HERDR_APP_DOC_NAME, version, value).await
    }
}

fn route_terminal_address(on: Option<&str>, address: &str) -> String {
    match on {
        Some(machine) if !address.starts_with(&format!("{machine}/")) => {
            format!("{machine}/{address}")
        }
        _ => address.to_owned(),
    }
}

fn strip_machine_address(on: Option<&str>, address: &str) -> String {
    if let Some(machine) = on
        && let Some(rest) = address.strip_prefix(&format!("{machine}/"))
        && !rest.is_empty()
    {
        return rest.to_owned();
    }
    address.to_owned()
}

async fn remote_is_existing_dir(session: &CoreSession, machine_name: &str, path: &str) -> bool {
    let argv = vec!["test".to_owned(), "-d".to_owned(), path.to_owned()];
    match session
        .machine_exec(
            &argv,
            None,
            Some(machine_name),
            Some(5),
            Some(Duration::from_secs(5)),
        )
        .await
    {
        Ok(res) => !res.timed_out && res.code == Some(0),
        Err(_) => false,
    }
}

async fn read_remote_terminal_cwd(
    session: &CoreSession,
    machine_name: &str,
    address: &str,
) -> Option<String> {
    let routed = route_terminal_address(Some(machine_name), address);
    let term = session.terminal_get(&routed).await.ok()?;
    let candidate = term
        .foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|c| !c.trim().is_empty())
        .or_else(|| (!term.cwd.trim().is_empty()).then_some(term.cwd.as_str()))?;
    remote_is_existing_dir(session, machine_name, candidate)
        .await
        .then(|| candidate.to_owned())
}

async fn run_session_terminal(
    session: &CoreSession,
    on: Option<&str>,
    argv: Option<Vec<String>>,
    cwd: Option<String>,
    fallback_cwd: Option<String>,
    labels: BTreeMap<String, String>,
) -> Result<String, CoreError> {
    let params = TerminalRunParams {
        argv,
        cwd,
        labels: Some(labels),
        on: on.map(ToOwned::to_owned),
        keep: Some(false),
        no_parent: Some(true),
        no_notify: Some(true),
        ..Default::default()
    };
    match session.terminal_run(params.clone()).await {
        Ok(res) => Ok(res.address),
        Err(CoreError::Rpc(ref rpc_err))
            if rpc_err.kind.as_str() == "spawn_failed" && fallback_cwd.is_some() =>
        {
            let mut retry_params = params;
            retry_params.cwd = fallback_cwd;
            let res = session.terminal_run(retry_params).await?;
            Ok(res.address)
        }
        Err(err) => Err(err),
    }
}

async fn kill_and_rm_terminal(session: &CoreSession, address: &str) -> Result<(), CoreError> {
    match session.terminal_kill(address).await {
        Ok(_) => {}
        Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => return Ok(()),
        Err(err) => return Err(err),
    }
    match session.terminal_rm(address).await {
        Ok(_) => Ok(()),
        Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => Ok(()),
        Err(err) => Err(err),
    }
}

async fn reclaim_terminal(session: &CoreSession, address: &str) {
    let _ = tokio::time::timeout(RECLAIM_TIMEOUT, kill_and_rm_terminal(session, address)).await;
}

async fn read_terminal_cwd(session: &CoreSession, address: &str) -> Option<String> {
    let term = session.terminal_get(address).await.ok()?;
    let candidate = term
        .foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|c| !c.trim().is_empty())
        .or_else(|| (!term.cwd.trim().is_empty()).then_some(term.cwd.as_str()))?;
    is_existing_dir(candidate).then(|| candidate.to_owned())
}

async fn release_closed_terminals(
    session: &CoreSession,
    on: Option<&str>,
    terminals: &[String],
    mode: CloseMode,
    committed: &VersionedSnapshot,
) -> Vec<LayoutReleaseFailure> {
    let latest = read_layout_doc(session, on).await.ok();
    let operation = match mode {
        CloseMode::End => "end",
        CloseMode::Keep => "label",
    };
    let mut failures = Vec::new();

    for address in terminals {
        if latest.is_none() && mode == CloseMode::End {
            failures.push(LayoutReleaseFailure {
                address: address.clone(),
                operation: operation.to_owned(),
                reason: "unconfirmed".to_owned(),
            });
            continue;
        }
        let active_doc = latest
            .as_ref()
            .and_then(|s| s.value.as_ref())
            .or(committed.value.as_ref());
        if active_doc.is_some_and(|doc| layout_shows_terminal(doc, address)) {
            if mode == CloseMode::End {
                failures.push(LayoutReleaseFailure {
                    address: address.clone(),
                    operation: operation.to_owned(),
                    reason: "still_in_layout".to_owned(),
                });
            }
            continue;
        }

        let target_addr = route_terminal_address(on, address);
        let res = match mode {
            CloseMode::End => {
                tokio::time::timeout(CLOSE_TIMEOUT, kill_and_rm_terminal(session, &target_addr))
                    .await
            }
            CloseMode::Keep => {
                let mut clear = BTreeMap::new();
                clear.insert(HERDR_SPACE_LABEL.to_owned(), String::new());
                clear.insert(HERDR_TAB_LABEL.to_owned(), String::new());
                tokio::time::timeout(CLOSE_TIMEOUT, session.terminal_label(&target_addr, clear))
                    .await
                    .map(|inner| inner.map(|_| ()))
            }
        };
        if !matches!(res, Ok(Ok(()))) {
            failures.push(LayoutReleaseFailure {
                address: address.clone(),
                operation: operation.to_owned(),
                reason: "unconfirmed".to_owned(),
            });
        }
    }
    failures
}

fn is_existing_dir(path: &str) -> bool {
    Path::new(path).is_dir()
}

fn home_dir() -> Option<String> {
    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return Some(home);
    }
    #[cfg(unix)]
    {
        // SAFETY: `getuid` and `getpwuid` return a process-owned static passwd entry pointer.
        unsafe {
            let pw = libc::getpwuid(libc::getuid());
            if !pw.is_null()
                && !(*pw).pw_dir.is_null()
                && let Ok(s) = std::ffi::CStr::from_ptr((*pw).pw_dir).to_str()
                && !s.is_empty()
            {
                return Some(s.to_owned());
            }
        }
    }
    None
}

/// Whether ending the terminal loses nothing: it has exited, or its own shell waits at the prompt. A shell that
/// just started has no foreground process yet or still runs its startup commands, so it gets a moment to settle.
async fn nothing_runs_in(session: &CoreSession, address: &str) -> bool {
    for attempt in 0..IDLE_CHECKS {
        if attempt > 0 {
            tokio::time::sleep(IDLE_CHECK_INTERVAL).await;
        }
        let Ok(terminal) = session.terminal_get(address).await else {
            return false;
        };
        if terminal.state != TerminalState::Live {
            return true;
        }
        let (Some(shell), Some(foreground)) = (terminal.pid, terminal.foreground.as_ref()) else {
            continue;
        };
        if u32::try_from(foreground.pid) != Ok(shell)
            || resolve_program(None, &foreground.argv).key != "shell"
            || !is_interactive_shell_argv(&foreground.argv)
        {
            return false;
        }
        match has_child_process(shell).await {
            Some(false) => return true,
            Some(true) => {}
            None => return false,
        }
    }
    false
}

/// Whether the process has children, such as background jobs; `None` when the system cannot tell.
async fn has_child_process(pid: u32) -> Option<bool> {
    let listing = tokio::time::timeout(
        CLOSE_TIMEOUT,
        tokio::process::Command::new("ps")
            .args(["-A", "-o", "ppid="])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    listing.status.success().then(|| {
        String::from_utf8_lossy(&listing.stdout)
            .lines()
            .any(|parent| parent.trim().parse() == Ok(pid))
    })
}

/// A shell started with a command or script (`-c`, or any operand) is running that, not waiting.
fn is_interactive_shell_argv(argv: &[String]) -> bool {
    !argv.is_empty()
        && argv[1..].iter().all(|arg| match arg.strip_prefix("--") {
            Some(long) => !long.starts_with("command"),
            None => arg.len() > 1 && arg.starts_with('-') && !arg.contains('c'),
        })
}

fn login_shell() -> String {
    #[cfg(unix)]
    {
        // SAFETY: `getuid` and `getpwuid` return a process-owned static passwd entry pointer.
        unsafe {
            let pw = libc::getpwuid(libc::getuid());
            if !pw.is_null()
                && !(*pw).pw_shell.is_null()
                && let Ok(s) = std::ffi::CStr::from_ptr((*pw).pw_shell).to_str()
                && !s.is_empty()
            {
                return s.to_owned();
            }
        }
    }
    if let Ok(shell) = std::env::var("SHELL")
        && !shell.is_empty()
    {
        return shell;
    }
    "/bin/sh".to_owned()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CloseMode {
    Keep,
    End,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ParsedAgentPreset {
    Claude,
    Codex,
    OpenCode,
    Antigravity,
}

impl ParsedAgentPreset {
    fn program(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::OpenCode => "opencode",
            Self::Antigravity => "agy",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ParsedTerminalLaunch {
    Shell,
    Command(String),
    AgentPreset(ParsedAgentPreset),
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ParsedNewWorktree {
    name: String,
    branch: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ParsedCreateTerminal {
    id: String,
    placement: CreateTerminalPlacement,
    run: ParsedTerminalLaunch,
    worktree: Option<String>,
    new_worktree: Option<ParsedNewWorktree>,
    name: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct ParsedRestoreClosed {
    id: String,
    closed_space: Value,
    pane_id: Option<String>,
    space_index: usize,
    tab_index: usize,
    shared_terminals: Vec<String>,
    /// Terminals to check for liveness: the closed pane's, or every one in the closed Tab.
    terminals: Vec<String>,
}

enum ParsedIntent {
    CreateTerminal(ParsedCreateTerminal),
    RestoreClosed(ParsedRestoreClosed),
    /// `close-pane` that ends the terminal only when nothing would be lost.
    EndIfIdle(LayoutIntent),
    Standard {
        intent: LayoutIntent,
        closing: Option<CloseMode>,
    },
}

fn prepare_agent_launch_args(
    run: &ParsedTerminalLaunch,
    on: Option<&str>,
    state_dir: Option<&Path>,
) -> (Vec<String>, Option<(&'static str, String)>) {
    let ParsedTerminalLaunch::AgentPreset(preset) = run else {
        return (Vec::new(), None);
    };
    if on.is_none()
        && let Some(dir) = state_dir
    {
        let hook_agent = match preset {
            ParsedAgentPreset::Claude => Some("claude"),
            ParsedAgentPreset::Codex => Some("codex"),
            _ => None,
        };
        if let Some(agent_name) = hook_agent {
            let reports = dir.join("codex-chat");
            if let Some(hook) =
                crate::conversations::hooks::prepare_agent_chat_hook(agent_name, &reports, &[])
            {
                return (hook.args, Some((hook.label_key, hook.label_value)));
            }
        }
    }
    if matches!(preset, ParsedAgentPreset::Codex) {
        let base_args = crate::conversations::hooks::CODEX_LAUNCH_BASE_ARGS
            .iter()
            .map(|arg| (*arg).to_owned())
            .collect();
        return (base_args, None);
    }
    (Vec::new(), None)
}

fn terminal_argv(
    shell: &str,
    launch: &ParsedTerminalLaunch,
    agent_extra_args: &[String],
) -> Vec<String> {
    match launch {
        ParsedTerminalLaunch::Shell => vec![shell.to_owned(), "-l".to_owned()],
        ParsedTerminalLaunch::Command(cmd) => {
            vec![
                shell.to_owned(),
                "-l".to_owned(),
                "-c".to_owned(),
                cmd.clone(),
            ]
        }
        ParsedTerminalLaunch::AgentPreset(preset) => {
            if agent_extra_args.is_empty() {
                target_login_argv(&format!("{} <&3 >&4 2>&5 3<&- 4>&- 5>&-", preset.program()))
            } else {
                let quoted_args: Vec<String> = agent_extra_args
                    .iter()
                    .map(|arg| crate::conversations::hooks::shell_quote(arg))
                    .collect();
                target_login_argv(&format!(
                    "{} {} <&3 >&4 2>&5 3<&- 4>&- 5>&-",
                    preset.program(),
                    quoted_args.join(" ")
                ))
            }
        }
    }
}

fn target_login_argv(command: &str) -> Vec<String> {
    vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        r#"exec 3<&0 4>&1 5>&2; exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1"#
            .to_owned(),
        "sigo-agent".to_owned(),
        command.to_owned(),
    ]
}

fn invalid_req(msg: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        msg,
    )
}

fn validate_id(value: &str, field: &str) -> Result<(), Trailer> {
    if value.is_empty() || value.len() > MAX_ID_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(())
}

fn validate_uuid(value: &str, field: &str) -> Result<(), Trailer> {
    Uuid::parse_str(value).map_err(|_| invalid_req(format!("Invalid UUID in {field}.")))?;
    Ok(())
}

fn validate_optional_name(value: Option<String>, field: &str) -> Result<Option<String>, Trailer> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim().to_owned();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_NAME_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(Some(trimmed))
}

fn validate_absolute_file_path(value: &str) -> Result<(), Trailer> {
    if value.is_empty() || value.len() > MAX_PATH_LEN {
        return Err(invalid_req("Invalid file path."));
    }
    if value.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return Err(invalid_req("File path contains control characters."));
    }
    let is_posix = value.starts_with('/');
    let is_unc = value.starts_with("\\\\");
    let is_drive = value.len() >= 3
        && value.as_bytes()[0].is_ascii_alphabetic()
        && value.as_bytes()[1] == b':'
        && matches!(value.as_bytes()[2], b'\\' | b'/');
    if !is_posix && !is_unc && !is_drive {
        return Err(invalid_req("Expected an absolute file path."));
    }
    Ok(())
}

fn parse_split_direction(raw: i32) -> Result<SplitDirection, Trailer> {
    match ProtoSplitDirection::try_from(raw) {
        Ok(ProtoSplitDirection::Right) => Ok(SplitDirection::Right),
        Ok(ProtoSplitDirection::Down) => Ok(SplitDirection::Down),
        Ok(ProtoSplitDirection::Left) => Ok(SplitDirection::Left),
        Ok(ProtoSplitDirection::Up) => Ok(SplitDirection::Up),
        _ => Err(invalid_req("Invalid split direction.")),
    }
}

fn parse_close_disposition(raw: i32) -> Result<CloseMode, Trailer> {
    match CloseDisposition::try_from(raw) {
        Ok(CloseDisposition::Unspecified) | Ok(CloseDisposition::Keep) => Ok(CloseMode::Keep),
        Ok(CloseDisposition::End) => Ok(CloseMode::End),
        Ok(CloseDisposition::EndIfIdle) | Err(_) => Err(invalid_req("Invalid close disposition.")),
    }
}

fn parse_move_zone(raw: i32) -> Result<MovePaneZone, Trailer> {
    match ProtoMovePaneZone::try_from(raw) {
        Ok(ProtoMovePaneZone::Left) => Ok(MovePaneZone::Left),
        Ok(ProtoMovePaneZone::Right) => Ok(MovePaneZone::Right),
        Ok(ProtoMovePaneZone::Top) => Ok(MovePaneZone::Top),
        Ok(ProtoMovePaneZone::Bottom) => Ok(MovePaneZone::Bottom),
        Ok(ProtoMovePaneZone::Center) => Ok(MovePaneZone::Center),
        _ => Err(invalid_req("Invalid move pane zone.")),
    }
}

fn validate_worktree_name(name: &str) -> Result<(), Trailer> {
    if name.is_empty()
        || name.len() > 32
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err(invalid_req("Invalid worktree name."));
    }
    Ok(())
}

fn validate_worktree_branch(branch: &str) -> Result<(), Trailer> {
    if branch.is_empty()
        || branch.len() > 255
        || branch.starts_with('-')
        || branch.contains("@{")
        || branch.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(invalid_req("Invalid worktree branch."));
    }
    Ok(())
}

/// The closed Space is client input that ends up in the shared document, so it must be a valid
/// layout on its own: one Space holding exactly one Tab.
fn parse_restore_closed(rc: RestoreClosedIntent) -> Result<ParsedRestoreClosed, Trailer> {
    validate_uuid(&rc.id, "intent.id")?;
    if let Some(ref pane_id) = rc.pane_id {
        validate_id(pane_id, "pane_id")?;
    }
    for address in &rc.shared_terminals {
        validate_id(address, "shared_terminals[]")?;
    }
    let invalid = || invalid_req("Invalid restore_closed.closed_space_json.");
    if rc.closed_space_json.len() > MAX_CLOSED_SPACE_LEN {
        return Err(invalid());
    }
    let closed_space: Value = serde_json::from_str(&rc.closed_space_json).map_err(|_| invalid())?;
    validate_layout_document(&serde_json::json!({ "spaces": [&closed_space] }))
        .map_err(|_| invalid())?;
    let root = match closed_space["tabs"].as_array().map(Vec::as_slice) {
        Some([tab]) => &tab["root"],
        _ => return Err(invalid()),
    };
    let mut terminals = Vec::new();
    match rc.pane_id.as_deref() {
        Some(pane_id) => {
            let pane = find_block_by_id(root, pane_id).ok_or_else(invalid)?;
            collect_node_terminals(pane, &mut terminals);
        }
        None => collect_node_terminals(root, &mut terminals),
    }
    terminals.sort_unstable();
    terminals.dedup();
    Ok(ParsedRestoreClosed {
        id: rc.id,
        closed_space,
        pane_id: rc.pane_id,
        space_index: rc.space_index as usize,
        tab_index: rc.tab_index as usize,
        shared_terminals: rc.shared_terminals,
        terminals,
    })
}

fn parse_proto_intent(
    intent: Option<edit_layout_request::Intent>,
) -> Result<ParsedIntent, Trailer> {
    let Some(intent) = intent else {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            DOMAIN_CODE_UNSUPPORTED_INTENT,
            "Missing or unsupported layout intent.",
        ));
    };

    match intent {
        edit_layout_request::Intent::CreateTerminal(c) => {
            validate_uuid(&c.id, "intent.id")?;
            let placement = match c.placement.and_then(|p| p.kind) {
                Some(terminal_placement::Kind::Space(sp)) => {
                    let name = validate_optional_name(sp.name, "placement.name")?;
                    let folder = match sp.folder {
                        Some(f) => {
                            let t = f.trim().to_owned();
                            if t.is_empty() || t.len() > MAX_PATH_LEN {
                                return Err(invalid_req("Invalid placement.folder."));
                            }
                            Some(t)
                        }
                        None => None,
                    };
                    CreateTerminalPlacement::Space { name, folder }
                }
                Some(terminal_placement::Kind::Tab(tb)) => {
                    validate_id(&tb.space_id, "placement.space_id")?;
                    CreateTerminalPlacement::Tab {
                        space_id: tb.space_id,
                    }
                }
                Some(terminal_placement::Kind::TabCurrentDirectory(tb)) => {
                    validate_id(&tb.space_id, "placement.space_id")?;
                    if let Some(ref t) = tb.terminal {
                        validate_id(t, "placement.terminal")?;
                    }
                    CreateTerminalPlacement::TabCurrentDirectory {
                        space_id: tb.space_id,
                        terminal: tb.terminal,
                    }
                }
                Some(terminal_placement::Kind::Split(sp)) => {
                    validate_id(&sp.space_id, "placement.space_id")?;
                    validate_id(&sp.tab_id, "placement.tab_id")?;
                    validate_id(&sp.pane_id, "placement.pane_id")?;
                    CreateTerminalPlacement::Split {
                        space_id: sp.space_id,
                        tab_id: sp.tab_id,
                        pane_id: sp.pane_id,
                        direction: parse_split_direction(sp.direction)?,
                    }
                }
                Some(terminal_placement::Kind::SplitCurrentDirectory(sp)) => {
                    validate_id(&sp.space_id, "placement.space_id")?;
                    validate_id(&sp.tab_id, "placement.tab_id")?;
                    validate_id(&sp.pane_id, "placement.pane_id")?;
                    if let Some(ref t) = sp.terminal {
                        validate_id(t, "placement.terminal")?;
                    }
                    CreateTerminalPlacement::SplitCurrentDirectory {
                        space_id: sp.space_id,
                        tab_id: sp.tab_id,
                        pane_id: sp.pane_id,
                        direction: parse_split_direction(sp.direction)?,
                        terminal: sp.terminal,
                    }
                }
                None => return Err(invalid_req("Missing create_terminal.placement.")),
            };

            let run = match c.run.and_then(|r| r.kind) {
                Some(terminal_launch::Kind::Shell(_)) => ParsedTerminalLaunch::Shell,
                Some(terminal_launch::Kind::Command(cmd)) => {
                    let trimmed = cmd.command.trim().to_owned();
                    if trimmed.is_empty() || trimmed.chars().count() > MAX_COMMAND_LEN {
                        return Err(invalid_req("Invalid command launch."));
                    }
                    ParsedTerminalLaunch::Command(trimmed)
                }
                Some(terminal_launch::Kind::AgentPreset(ap)) => {
                    let preset = match ProtoAgentPreset::try_from(ap.preset) {
                        Ok(ProtoAgentPreset::Claude) => ParsedAgentPreset::Claude,
                        Ok(ProtoAgentPreset::Codex) => ParsedAgentPreset::Codex,
                        Ok(ProtoAgentPreset::Opencode) => ParsedAgentPreset::OpenCode,
                        Ok(ProtoAgentPreset::Antigravity) => ParsedAgentPreset::Antigravity,
                        _ => return Err(invalid_req("Invalid agent preset.")),
                    };
                    ParsedTerminalLaunch::AgentPreset(preset)
                }
                None => return Err(invalid_req("Missing create_terminal.run.")),
            };

            if let Some(ref wt) = c.worktree
                && (wt.is_empty() || wt.len() > MAX_PATH_LEN)
            {
                return Err(invalid_req("Invalid worktree path."));
            }
            let new_worktree = match c.new_worktree {
                Some(nw) => {
                    validate_worktree_name(&nw.name)?;
                    validate_worktree_branch(&nw.branch)?;
                    Some(ParsedNewWorktree {
                        name: nw.name,
                        branch: nw.branch,
                    })
                }
                None => None,
            };
            let name = validate_optional_name(c.name, "intent.name")?;

            Ok(ParsedIntent::CreateTerminal(ParsedCreateTerminal {
                id: c.id,
                placement,
                run,
                worktree: c.worktree,
                new_worktree,
                name,
            }))
        }
        edit_layout_request::Intent::SplitPane(sp) => {
            validate_uuid(&sp.id, "intent.id")?;
            validate_id(&sp.space_id, "space_id")?;
            validate_id(&sp.tab_id, "tab_id")?;
            validate_id(&sp.pane_id, "pane_id")?;
            validate_id(&sp.terminal, "terminal")?;
            let direction = parse_split_direction(sp.direction)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::SplitPane {
                    id: sp.id,
                    space_id: sp.space_id,
                    tab_id: sp.tab_id,
                    pane_id: sp.pane_id,
                    terminal: sp.terminal,
                    direction,
                    title: None,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::OpenFilePane(of) => {
            validate_uuid(&of.id, "intent.id")?;
            validate_id(&of.space_id, "space_id")?;
            validate_id(&of.tab_id, "tab_id")?;
            validate_id(&of.pane_id, "pane_id")?;
            validate_absolute_file_path(&of.path)?;
            let direction = parse_split_direction(of.direction)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::OpenFilePane {
                    id: of.id,
                    space_id: of.space_id,
                    tab_id: of.tab_id,
                    pane_id: of.pane_id,
                    path: of.path,
                    direction,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::ClosePane(cp) => {
            validate_id(&cp.space_id, "space_id")?;
            validate_id(&cp.tab_id, "tab_id")?;
            validate_id(&cp.pane_id, "pane_id")?;
            if cp.disposition == CloseDisposition::EndIfIdle as i32 {
                return Ok(ParsedIntent::EndIfIdle(LayoutIntent::ClosePane {
                    space_id: cp.space_id,
                    tab_id: cp.tab_id,
                    pane_id: cp.pane_id,
                    disposition: Some("end".to_owned()),
                }));
            }
            let mode = parse_close_disposition(cp.disposition)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::ClosePane {
                    space_id: cp.space_id,
                    tab_id: cp.tab_id,
                    pane_id: cp.pane_id,
                    disposition: Some(match mode {
                        CloseMode::Keep => "keep".to_owned(),
                        CloseMode::End => "end".to_owned(),
                    }),
                },
                closing: Some(mode),
            })
        }
        edit_layout_request::Intent::CloseTab(ct) => {
            validate_id(&ct.space_id, "space_id")?;
            validate_id(&ct.tab_id, "tab_id")?;
            let mode = parse_close_disposition(ct.disposition)?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::CloseTab {
                    space_id: ct.space_id,
                    tab_id: ct.tab_id,
                    disposition: Some(match mode {
                        CloseMode::Keep => "keep".to_owned(),
                        CloseMode::End => "end".to_owned(),
                    }),
                },
                closing: Some(mode),
            })
        }
        edit_layout_request::Intent::Rename(rn) => {
            validate_id(&rn.space_id, "space_id")?;
            if let Some(ref tid) = rn.tab_id {
                validate_id(tid, "tab_id")?;
            }
            let trimmed = rn.name.trim().to_owned();
            if trimmed.chars().count() > MAX_NAME_LEN {
                return Err(invalid_req("Rename name exceeds 100 characters."));
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::Rename {
                    space_id: rn.space_id,
                    tab_id: rn.tab_id,
                    name: trimmed,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::MoveTab(mt) => {
            validate_id(&mt.space_id, "space_id")?;
            validate_id(&mt.tab_id, "tab_id")?;
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::MoveTab {
                    space_id: mt.space_id,
                    tab_id: mt.tab_id,
                    index: mt.index as usize,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::ResizeSplit(rs) => {
            validate_id(&rs.space_id, "space_id")?;
            validate_id(&rs.tab_id, "tab_id")?;
            validate_id(&rs.split_id, "split_id")?;
            if rs.sizes.len() < 2 || rs.sizes.len() > MAX_SPLIT_SIZES {
                return Err(invalid_req("resize_split.sizes must have 2..=64 entries."));
            }
            let mut sizes = Vec::with_capacity(rs.sizes.len());
            for sz in rs.sizes {
                validate_id(&sz.id, "sizes[].id")?;
                if !sz.weight.is_finite() || sz.weight <= 0.0 || sz.weight > MAX_SPLIT_WEIGHT {
                    return Err(invalid_req("Invalid split weight."));
                }
                sizes.push(SplitChildSize {
                    id: sz.id,
                    weight: sz.weight,
                });
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::ResizeSplit {
                    space_id: rs.space_id,
                    tab_id: rs.tab_id,
                    split_id: rs.split_id,
                    sizes,
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::ReorderSpaces(ro) => {
            if ro.order.len() > MAX_REORDER_SPACES {
                return Err(invalid_req("reorder_spaces.order exceeds limit."));
            }
            for id in &ro.order {
                validate_id(id, "order[]")?;
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::ReorderSpaces { order: ro.order },
                closing: None,
            })
        }
        edit_layout_request::Intent::MovePane(mp) => {
            if let Some(ref id) = mp.id {
                validate_uuid(id, "move_pane.id")?;
            }
            validate_id(&mp.space_id, "space_id")?;
            validate_id(&mp.tab_id, "tab_id")?;
            validate_id(&mp.pane_id, "pane_id")?;
            let Some(target) = mp.target else {
                return Err(invalid_req("Missing move_pane.target."));
            };
            validate_id(&target.pane_id, "target.pane_id")?;
            let zone = parse_move_zone(target.zone)?;
            if target.pane_id == "root" && zone == MovePaneZone::Center {
                return Err(invalid_req("Root target cannot use center zone."));
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::MovePane {
                    id: mp.id,
                    space_id: mp.space_id,
                    tab_id: mp.tab_id,
                    pane_id: mp.pane_id,
                    target: MovePaneTarget {
                        pane_id: target.pane_id,
                        zone,
                    },
                },
                closing: None,
            })
        }
        edit_layout_request::Intent::RestoreClosed(rc) => {
            parse_restore_closed(rc).map(ParsedIntent::RestoreClosed)
        }
        edit_layout_request::Intent::RenamePane(rp) => {
            validate_id(&rp.space_id, "space_id")?;
            validate_id(&rp.tab_id, "tab_id")?;
            validate_id(&rp.pane_id, "pane_id")?;
            let trimmed = rp.name.trim().to_owned();
            if trimmed.chars().count() > MAX_NAME_LEN {
                return Err(invalid_req("Rename name exceeds 100 characters."));
            }
            Ok(ParsedIntent::Standard {
                intent: LayoutIntent::RenamePane {
                    space_id: rp.space_id,
                    tab_id: rp.tab_id,
                    pane_id: rp.pane_id,
                    name: trimmed,
                },
                closing: None,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conversations::CODEX_CHAT_LABEL;

    #[test]
    fn only_a_shell_without_a_command_or_script_counts_as_interactive() {
        let check = |words: &[&str]| {
            let argv: Vec<String> = words.iter().map(|word| (*word).to_owned()).collect();
            is_interactive_shell_argv(&argv)
        };
        for argv in [
            &["-zsh"][..],
            &["/bin/zsh", "-l"],
            &["bash", "--login", "-i"],
        ] {
            assert!(check(argv), "{argv:?}");
        }
        for argv in [
            &[][..],
            &["zsh", "-c", "build"],
            &["bash", "-lc", "build"],
            &["fish", "--command=build"],
            &["sh", "build.sh"],
            &["bash", "-"],
        ] {
            assert!(!check(argv), "{argv:?}");
        }
    }

    #[test]
    fn codex_create_launch_passes_no_daemon_update_disable_and_permission_hook() {
        let state_dir =
            std::env::temp_dir().join(format!("sigo-layout-codex-launch-{}", Uuid::new_v4()));
        let (args, label) = prepare_agent_launch_args(
            &ParsedTerminalLaunch::AgentPreset(ParsedAgentPreset::Codex),
            None,
            Some(&state_dir),
        );
        let (label_key, _label_val) = label.expect("codex permission hook label");
        assert_eq!(label_key, CODEX_CHAT_LABEL);
        assert_eq!(args[0], "--no-daemon");
        assert_eq!(args[1], "-c");
        assert_eq!(args[2], "check_for_update_on_startup=false");
        assert!(
            args.iter()
                .any(|a| a.starts_with("hooks.PermissionRequest="))
        );
        assert!(!args.iter().any(|a| a.contains("SessionStart")));

        let argv = terminal_argv(
            "/bin/zsh",
            &ParsedTerminalLaunch::AgentPreset(ParsedAgentPreset::Codex),
            &args,
        );
        let cmd = argv.last().expect("login shell command");
        assert!(cmd.starts_with("codex '--no-daemon' '-c' 'check_for_update_on_startup=false' "));
        let _ = std::fs::remove_dir_all(&state_dir);
    }

    #[test]
    fn codex_remote_or_stateless_launch_still_passes_no_daemon_and_update_disable() {
        let (args, label) = prepare_agent_launch_args(
            &ParsedTerminalLaunch::AgentPreset(ParsedAgentPreset::Codex),
            Some("remote-host"),
            None,
        );
        assert!(label.is_none());
        assert_eq!(
            args,
            vec!["--no-daemon", "-c", "check_for_update_on_startup=false"]
        );
    }

    #[test]
    fn antigravity_preset_launches_native_agy_without_hooks_or_add_dir() {
        let launch = ParsedTerminalLaunch::AgentPreset(ParsedAgentPreset::Antigravity);
        assert_eq!(ParsedAgentPreset::Antigravity.program(), "agy");

        let argv = terminal_argv("/bin/zsh", &launch, &[]);
        let joined = argv.join(" ");
        assert!(
            joined.contains("agy <&3 >&4 2>&5 3<&- 4>&- 5>&-"),
            "expected native agy command, got: {joined}"
        );
        assert!(
            !joined.contains("--add-dir"),
            "unexpected --add-dir in {joined}"
        );
        assert!(
            !joined.contains("--settings"),
            "unexpected --settings in {joined}"
        );
        assert!(!joined.contains("hooks"), "unexpected hooks in {joined}");
    }
}
