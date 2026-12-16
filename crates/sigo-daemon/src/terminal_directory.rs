//! Terminal directory, finished-terminal rerun, finished screen snapshot,
//! live read-only terminal previews, and owner-only Desktop screenshot staging
//! (`sigo.terminals.v1.TerminalDirectoryService`, ADR-0072 / SIGO-842).

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use herdr_client::error::CoreError;
use herdr_client::layout::{HERDR_APP_DOC_NAME, layout_shows_terminal, validate_layout_document};
use herdr_client::session::{CoreRpcCallOptions, CoreSession, CoreSessionOptions};
use herdr_client::types::herdr_app::{
    BUILT_IN_INTERPRETERS, BUILT_IN_PROGRAMS, BUILT_IN_SHELLS, BuiltInProgramSpec,
};
use herdr_client::types::{
    CoreErrorKind, DocGetParams, DocGetResult, DocSetParams, DocSetResult, METHOD_DOC_GET,
    METHOD_DOC_SET, MachineState, MachineView, Terminal as CoreTerminal, TerminalAttachParams,
    TerminalListParams, TerminalReadParams, TerminalRunParams, TerminalState,
};
use prost::Message as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_channel::rpc::{
    RpcContext, RpcRequestReader, RpcResponseWriter, RpcServer, StatusCode, Trailer,
};
use sigo_protocol::environment::v1::{
    DirectoryFreshness, EnvironmentDirectory, LocalCoreConnectionState, LocalCoreStatus,
    ProjectedCoreDirectory, ProjectedMachine, ProjectedTerminal, ProjectedTerminalProgram,
    ProjectedTerminalScratch,
};
use sigo_protocol::terminals::v1::{
    DirectoryTerminalRef, ListDirectoryRequest, ListDirectoryResponse, PreviewTopicCursor,
    ReadFinishedScreenRequest, ReadFinishedScreenResponse, ReadTerminalPreviewsRequest,
    ReadTerminalPreviewsResponse, RerunTerminalRequest, RerunTerminalResponse,
    StageScreenshotRequest, StageScreenshotResponse, StreamTerminalPreviewsRequest,
    StreamTerminalPreviewsResponse, TerminalPreviewCaughtUp, TerminalPreviewDelta,
    stream_terminal_previews_response,
};
use sigo_protocol::{
    DOMAIN_CODE_CONTROL_DENIED, DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_INVALID_REQUEST,
    DOMAIN_CODE_OUTCOME_UNKNOWN, DOMAIN_CODE_PREVIEW_UNAVAILABLE, DOMAIN_CODE_SESSION_REQUIRED,
    DOMAIN_CODE_TERMINAL_UNAVAILABLE, METHOD_TERMINAL_DIRECTORY_LIST,
    METHOD_TERMINAL_DIRECTORY_READ_FINISHED_SCREEN, METHOD_TERMINAL_DIRECTORY_READ_PREVIEWS,
    METHOD_TERMINAL_DIRECTORY_RERUN, METHOD_TERMINAL_DIRECTORY_STAGE_SCREENSHOT,
    METHOD_TERMINAL_DIRECTORY_STREAM_PREVIEWS,
};
use tokio::sync::{Mutex, Notify, watch};
use uuid::Uuid;

use crate::access::SessionCaller;
use crate::layout::{LayoutManager, VersionedSnapshot};
use crate::peer::PeerCredentials;
use crate::rpc_server::DaemonRpcState;
use crate::streams::TerminalStreamManager;

const HERDR_SEEN_LABEL: &str = "herdr.seen";
const SCRATCH_LABEL: &str = "sigo.scratch";
const CODEX_CHAT_LABEL: &str = "sigo.codex-chat";
const CHAT_BRIDGE_LABEL: &str = "sigo.chat-bridge";

const MAX_REF_PART_LEN: usize = 256;
const MAX_PREVIEW_BATCH: usize = 16;
const DEFAULT_PREVIEW_LINES: usize = 24;
const MAX_PREVIEW_LINES: usize = 40;
const MAX_PREVIEW_CHARS: usize = 4096;
const PREVIEW_REFRESH_DELAY: Duration = Duration::from_millis(120);
const MAX_PREVIEW_REPLAY_KEYS: usize = 32;
const MAX_PREVIEW_CHECKPOINTS: usize = 64;

const RERUN_TIMEOUT: Duration = Duration::from_secs(15);
const CLEANUP_TIMEOUT: Duration = Duration::from_secs(10);
const REPLACE_ATTEMPTS: usize = 3;

const PROGRAM_TEXT_MAX: usize = 256;

/// Maximum terminal image/screenshot payload accepted for staging (8 MiB, ADR-0027).
pub const MAX_TERMINAL_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const FILE_SLICE_BYTES: usize = 64 * 1024;
const MAX_IMAGE_SIDE: u32 = 8192;
const MAX_IMAGE_PIXELS: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TerminalImageType {
    Png,
    Jpeg,
    Gif,
    Webp,
}

#[derive(Clone, Debug)]
struct RerunError {
    status: StatusCode,
    domain_code: &'static str,
    message: String,
}

impl RerunError {
    fn into_trailer(self) -> Trailer {
        Trailer::error(self.status, self.domain_code, self.message)
    }
}

type RerunSlot = watch::Receiver<Option<Result<String, RerunError>>>;

struct PreviewCheckpoint {
    seq: u64,
    previews: HashMap<String, String>,
}

struct PreviewTopicReplay {
    generation: String,
    seq: u64,
    history: VecDeque<PreviewCheckpoint>,
}

impl PreviewTopicReplay {
    fn new() -> Self {
        Self {
            generation: Uuid::new_v4().to_string(),
            seq: 0,
            history: VecDeque::with_capacity(MAX_PREVIEW_CHECKPOINTS),
        }
    }

    fn find(&self, cursor: &PreviewTopicCursor) -> Option<HashMap<String, String>> {
        if cursor.generation != self.generation || cursor.seq == 0 {
            return None;
        }
        self.history
            .iter()
            .find(|c| c.seq == cursor.seq)
            .map(|c| c.previews.clone())
    }

    fn checkpoint(&mut self, previews: &HashMap<String, String>) -> PreviewTopicCursor {
        if let Some(last) = self.history.back()
            && last.seq == self.seq
            && last.previews == *previews
        {
            return PreviewTopicCursor {
                generation: self.generation.clone(),
                seq: last.seq,
            };
        }
        self.seq = self.seq.saturating_add(1);
        let cursor = PreviewTopicCursor {
            generation: self.generation.clone(),
            seq: self.seq,
        };
        self.history.push_back(PreviewCheckpoint {
            seq: self.seq,
            previews: previews.clone(),
        });
        while self.history.len() > MAX_PREVIEW_CHECKPOINTS {
            self.history.pop_front();
        }
        cursor
    }
}

fn preview_replay_key(
    targets: &[DirectoryTerminalRef],
    environment_id: &str,
    max_lines: usize,
) -> String {
    let mut pairs: Vec<(&str, &str)> = targets
        .iter()
        .filter(|r| r.environment_id == environment_id)
        .map(|r| (r.core_id.as_str(), r.address.as_str()))
        .collect();
    pairs.sort_unstable();
    pairs.dedup();
    format!("{max_lines}:{pairs:?}")
}

/// Shared manager for terminal directory, rerun coalescing, finished screen reads,
/// live previews, and Desktop screenshot staging.
#[derive(Clone)]
pub struct TerminalDirectoryManager {
    streams: TerminalStreamManager,
    layout: LayoutManager,
    pending_reruns: Arc<Mutex<HashMap<String, RerunSlot>>>,
    preview_replays: Arc<StdMutex<HashMap<String, PreviewTopicReplay>>>,
}

impl TerminalDirectoryManager {
    pub fn new(streams: TerminalStreamManager, layout: LayoutManager) -> Self {
        Self {
            streams,
            layout,
            pending_reruns: Arc::new(Mutex::new(HashMap::new())),
            preview_replays: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    fn checkpoint_previews(
        &self,
        key: &str,
        previews: &HashMap<String, String>,
        resume: Option<&PreviewTopicCursor>,
    ) -> (PreviewTopicCursor, Option<HashMap<String, String>>) {
        let mut guard = self.preview_replays.lock().expect("preview replays lock");
        if !guard.contains_key(key)
            && guard.len() >= MAX_PREVIEW_REPLAY_KEYS
            && let Some(evict) = guard.keys().next().cloned()
        {
            guard.remove(&evict);
        }
        let replay = guard
            .entry(key.to_owned())
            .or_insert_with(PreviewTopicReplay::new);
        let resumed = resume.and_then(|c| replay.find(c));
        let cursor = replay.checkpoint(previews);
        (cursor, resumed)
    }

    /// Lists all local cores, Remote machines, and their live/finished terminals.
    pub async fn list_directory(&self, refresh: bool) -> Result<ListDirectoryResponse, Trailer> {
        let env_info = self.streams.account_linker().local_environment();
        if !refresh
            && let Some(cached) = self
                .streams
                .environment_projection()
                .current_directory(&env_info.id, &env_info.name)
        {
            return Ok(cached);
        }

        let cores = self.streams.live_core_sessions().await;
        if cores.is_empty() {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        }

        let synced_at_ms = now_unix_ms();
        let generation = self.streams.core_manager().selection_generation().max(1);
        let mut projected_cores = Vec::with_capacity(cores.len());

        for (core_id, socket_path, session) in cores {
            let list = match session
                .terminal_list(TerminalListParams {
                    all: Some(true),
                    labels: None,
                })
                .await
            {
                Ok(list) => list,
                Err(_) => continue,
            };

            let core_name = session
                .core_name()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    socket_path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_owned()
                });

            let mut local_terms = Vec::new();
            let mut machine_terms: HashMap<String, Vec<CoreTerminal>> = HashMap::new();
            for term in &list.terminals {
                if let Some((machine_name, stripped_addr)) = term.address.split_once('/') {
                    if !machine_name.is_empty() && !stripped_addr.is_empty() {
                        let mut cloned = term.clone();
                        cloned.address = stripped_addr.to_owned();
                        machine_terms
                            .entry(machine_name.to_owned())
                            .or_default()
                            .push(cloned);
                    }
                } else {
                    local_terms.push(term.clone());
                }
            }

            let machines_list = session
                .machine_list()
                .await
                .map(|r| r.machines)
                .unwrap_or_default();

            if refresh {
                self.streams.environment_projection().apply_manual_refresh(
                    &self.streams,
                    &core_id,
                    &core_name,
                    &session,
                    &list.terminals,
                    &machines_list,
                    &env_info.id,
                );
            }

            projected_cores.push(ProjectedCoreDirectory {
                core_id,
                name: core_name,
                machine: None,
                freshness: DirectoryFreshness::Fresh as i32,
                terminals: local_terms.iter().map(project_terminal).collect(),
            });

            let mut seen_machine_ids: HashSet<String> = HashSet::new();
            for machine in &machines_list {
                if machine.id.is_empty() || machine.name.is_empty() {
                    continue;
                }
                if !seen_machine_ids.insert(machine.id.clone()) {
                    continue;
                }
                let chosen = crate::layout::select_machine_by_id(&machines_list, &machine.id)
                    .unwrap_or(machine);
                let raw = machine_terms.remove(&chosen.name).unwrap_or_default();
                let freshness = if chosen.state == MachineState::Connected {
                    DirectoryFreshness::Fresh as i32
                } else {
                    DirectoryFreshness::Stale as i32
                };
                projected_cores.push(ProjectedCoreDirectory {
                    core_id: chosen.id.clone(),
                    name: chosen.name.clone(),
                    machine: Some(project_machine(chosen)),
                    freshness,
                    terminals: raw.iter().map(project_terminal).collect(),
                });
            }
        }

        if projected_cores.is_empty() {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        }

        let core_status = LocalCoreStatus {
            state: LocalCoreConnectionState::Connected as i32,
            generation,
            freshness: DirectoryFreshness::Fresh as i32,
            last_synced_at_ms: Some(synced_at_ms),
            last_error_stage: None,
            last_error_code: None,
            attempt: Some(0),
            next_retry_at_ms: None,
            suspended: Some(self.streams.core_manager().is_suspended()),
            last_recovered_at_ms: None,
        };

        Ok(ListDirectoryResponse {
            directory: Some(EnvironmentDirectory {
                environment_id: env_info.id,
                name: env_info.name,
                freshness: DirectoryFreshness::Fresh as i32,
                core_status: Some(core_status),
                cores: projected_cores,
            }),
        })
    }

    /// Reruns an exited terminal, replacing it in the shared layout and coalescing concurrent calls.
    pub async fn rerun_terminal(
        &self,
        req: RerunTerminalRequest,
        environment_id: &str,
        may_control: bool,
    ) -> Result<RerunTerminalResponse, Trailer> {
        let reference = validate_terminal_ref(req.reference.as_ref())?;
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_CONTROL_DENIED,
                "Control permission is required to rerun a terminal.",
            ));
        }
        if reference.environment_id != environment_id {
            return Err(terminal_unavailable_trailer());
        }

        let key = format!(
            "{}\0{}\0{}",
            reference.environment_id, reference.core_id, reference.address
        );

        let mut rx = {
            let mut map = self.pending_reruns.lock().await;
            if let Some(existing) = map.get(&key) {
                existing.clone()
            } else {
                let (tx, rx) = watch::channel(None);
                map.insert(key.clone(), rx.clone());
                let mgr = self.clone();
                let key_owned = key.clone();
                let target_ref = reference.clone();
                // Run independently of any single caller's cancellation to avoid orphaned terminals.
                tokio::spawn(async move {
                    let result = mgr.execute_rerun(&target_ref).await;
                    let _ = tx.send(Some(result));
                    let mut guard = mgr.pending_reruns.lock().await;
                    guard.remove(&key_owned);
                });
                rx
            }
        };

        loop {
            if let Some(result) = rx.borrow().clone() {
                return match result {
                    Ok(address) => Ok(RerunTerminalResponse { address }),
                    Err(err) => Err(err.into_trailer()),
                };
            }
            if rx.changed().await.is_err() {
                return Err(core_unavailable_trailer());
            }
        }
    }

    async fn execute_rerun(&self, reference: &DirectoryTerminalRef) -> Result<String, RerunError> {
        let Some(target) = self.resolve_core_target(&reference.core_id).await else {
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: DOMAIN_CODE_TERMINAL_UNAVAILABLE,
                message: "The selected Terminal is unavailable.".to_owned(),
            });
        };

        let routed_old = target.route_address(&reference.address);
        let facts =
            match tokio::time::timeout(RERUN_TIMEOUT, target.session.terminal_get(&routed_old))
                .await
            {
                Ok(Ok(term)) => term,
                Ok(Err(CoreError::Rpc(rpc))) if rpc.kind == CoreErrorKind::NotFound => {
                    return Err(RerunError {
                        status: StatusCode::NotFound,
                        domain_code: DOMAIN_CODE_TERMINAL_UNAVAILABLE,
                        message: "The selected Terminal is unavailable.".to_owned(),
                    });
                }
                Ok(Err(err)) => {
                    return Err(RerunError {
                        status: StatusCode::Unavailable,
                        domain_code: DOMAIN_CODE_CORE_UNAVAILABLE,
                        message: err.to_string(),
                    });
                }
                Err(_) => {
                    return Err(RerunError {
                        status: StatusCode::Unavailable,
                        domain_code: DOMAIN_CODE_CORE_UNAVAILABLE,
                        message: "Timed out reading terminal state.".to_owned(),
                    });
                }
            };

        if facts.state != TerminalState::Finished || facts.argv.is_empty() {
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: DOMAIN_CODE_TERMINAL_UNAVAILABLE,
                message: "Only finished terminals with a reusable command can be rerun.".to_owned(),
            });
        }

        // Verify the old terminal is still placed in the shared layout before spawning a replacement.
        let initial_doc = match tokio::time::timeout(
            RERUN_TIMEOUT,
            read_layout_doc_for_target(&target.session, target.machine_name.as_deref()),
        )
        .await
        {
            Ok(Ok(doc)) => doc,
            Ok(Err(err)) => {
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: DOMAIN_CODE_CORE_UNAVAILABLE,
                    message: err.to_string(),
                });
            }
            Err(_) => {
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: DOMAIN_CODE_CORE_UNAVAILABLE,
                    message: "Timed out reading layout document.".to_owned(),
                });
            }
        };
        let in_layout = initial_doc
            .value
            .as_ref()
            .is_some_and(|doc| layout_shows_terminal(doc, &reference.address));
        if !in_layout {
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: DOMAIN_CODE_TERMINAL_UNAVAILABLE,
                message: "The finished terminal is no longer in the layout.".to_owned(),
            });
        }

        let mut labels: BTreeMap<String, String> = facts.labels.into_iter().collect();
        labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());

        let run_params = TerminalRunParams {
            argv: Some(facts.argv),
            cwd: (!facts.cwd.is_empty()).then_some(facts.cwd),
            name: facts.name.filter(|s| !s.is_empty()),
            labels: Some(labels),
            keep: Some(facts.keep),
            on: target.machine_name.clone(),
            ..Default::default()
        };

        let spawned_raw = match tokio::time::timeout(
            RERUN_TIMEOUT,
            target.session.terminal_run(run_params),
        )
        .await
        {
            Ok(Ok(res)) => res.address,
            Ok(Err(err)) if err.is_write_outcome_unknown() => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: DOMAIN_CODE_OUTCOME_UNKNOWN,
                    message: "Terminal rerun outcome is unknown.".to_owned(),
                });
            }
            Ok(Err(err)) => {
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: DOMAIN_CODE_CORE_UNAVAILABLE,
                    message: err.to_string(),
                });
            }
            Err(_) => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: DOMAIN_CODE_OUTCOME_UNKNOWN,
                    message: "Terminal rerun outcome is unknown.".to_owned(),
                });
            }
        };

        let new_address = target.strip_address(&spawned_raw);
        let routed_new = target.route_address(&new_address);

        let replaced = match tokio::time::timeout(
            RERUN_TIMEOUT,
            replace_terminal_in_layout(
                &target.session,
                target.machine_name.as_deref(),
                &reference.address,
                &new_address,
            ),
        )
        .await
        {
            Ok(Ok(Some(snapshot))) => {
                self.layout.notify(&reference.core_id, snapshot).await;
                true
            }
            Ok(Ok(None)) => false,
            Ok(Err(err)) if err.is_write_outcome_unknown() => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: DOMAIN_CODE_OUTCOME_UNKNOWN,
                    message: "Layout replacement outcome is unknown.".to_owned(),
                });
            }
            Ok(Err(err)) => {
                best_effort_remove_terminal(&target.session, &routed_new).await;
                return Err(RerunError {
                    status: StatusCode::Unavailable,
                    domain_code: DOMAIN_CODE_CORE_UNAVAILABLE,
                    message: err.to_string(),
                });
            }
            Err(_) => {
                return Err(RerunError {
                    status: StatusCode::DeadlineExceeded,
                    domain_code: DOMAIN_CODE_OUTCOME_UNKNOWN,
                    message: "Layout replacement outcome is unknown.".to_owned(),
                });
            }
        };

        if !replaced {
            best_effort_remove_terminal(&target.session, &routed_new).await;
            return Err(RerunError {
                status: StatusCode::NotFound,
                domain_code: DOMAIN_CODE_TERMINAL_UNAVAILABLE,
                message: "The finished terminal was removed from the layout before swap."
                    .to_owned(),
            });
        }

        // Remove the old exited record so repeated reruns do not accumulate stale entries.
        best_effort_remove_terminal(&target.session, &routed_old).await;
        Ok(new_address)
    }

    /// Reads the retained plain-text final screen of a finished terminal (never attached or viewed).
    pub async fn read_finished_screen(
        &self,
        req: ReadFinishedScreenRequest,
        environment_id: &str,
        mut revocation_rx: Option<watch::Receiver<bool>>,
    ) -> Result<ReadFinishedScreenResponse, Trailer> {
        let reference = validate_terminal_ref(req.reference.as_ref())?;
        if reference.environment_id != environment_id {
            return Err(terminal_unavailable_trailer());
        }

        let fut = async {
            let Some(target) = self.resolve_core_target(&reference.core_id).await else {
                return Err(terminal_unavailable_trailer());
            };
            let routed = target.route_address(&reference.address);
            let facts = match target.session.terminal_get(&routed).await {
                Ok(term) => term,
                Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                    return Err(terminal_unavailable_trailer());
                }
                Err(_) => return Err(core_unavailable_trailer()),
            };
            if facts.state != TerminalState::Finished {
                return Err(terminal_unavailable_trailer());
            }
            let screen = target
                .session
                .terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: routed,
                })
                .await;
            match screen {
                Ok(res) => Ok(ReadFinishedScreenResponse { text: res.text }),
                Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                    Err(terminal_unavailable_trailer())
                }
                Err(_) => Err(core_unavailable_trailer()),
            }
        };

        if let Some(ref mut rx) = revocation_rx {
            if *rx.borrow() {
                return Err(session_required_trailer());
            }
            let out = tokio::select! {
                res = fut => res,
                _ = rx.wait_for(|&revoked| revoked) => return Err(session_required_trailer()),
            };
            if *rx.borrow() {
                Err(session_required_trailer())
            } else {
                out
            }
        } else {
            fut.await
        }
    }

    /// Reads a batch of trimmed read-only screen previews without taking control.
    pub async fn read_terminal_previews(
        &self,
        req: ReadTerminalPreviewsRequest,
        environment_id: &str,
    ) -> Result<ReadTerminalPreviewsResponse, Trailer> {
        let (targets, max_lines) = validate_preview_request(&req.references, req.lines)?;
        let previews = self
            .fetch_preview_map(&targets, environment_id, max_lines)
            .await;
        Ok(ReadTerminalPreviewsResponse { previews })
    }

    /// Streams an initial preview snapshot followed by debounced deltas on terminal output.
    pub async fn stream_terminal_previews(
        &self,
        req: RpcRequestReader,
        resp: RpcResponseWriter,
        ctx: RpcContext,
        state: Arc<DaemonRpcState>,
        caller: SessionCaller,
    ) -> Result<(), Trailer> {
        caller.require_workbench_access(&state.access)?;
        let mut revocation_rx = caller
            .relay_context()
            .and_then(|relay| relay.revocation_receiver());

        let Some(first) = req
            .recv_bytes()
            .await
            .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))?
        else {
            return Err(invalid_request_trailer(
                "Missing StreamTerminalPreviewsRequest.",
            ));
        };
        let parsed = StreamTerminalPreviewsRequest::decode(first.as_slice())
            .map_err(|err| invalid_request_trailer(format!("Invalid preview request: {err}")))?;
        let (targets, max_lines) = validate_preview_request(&parsed.references, parsed.lines)?;

        let environment_id = state.environment_id();
        let mut current = self
            .fetch_preview_map(&targets, &environment_id, max_lines)
            .await;
        if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Err(session_required_trailer());
        }

        let topic_mode = parsed.resume_cursor.is_some();
        let replay_key = preview_replay_key(&targets, &environment_id, max_lines);
        let (initial_cursor, resumed_previews) =
            self.checkpoint_previews(&replay_key, &current, parsed.resume_cursor.as_ref());

        let mut revision: u64 = initial_cursor.seq.max(1);
        if topic_mode {
            if let Some(before) = resumed_previews {
                if let Some(delta) = diff_preview_maps(&before, &current) {
                    let delta_msg = StreamTerminalPreviewsResponse {
                        revision,
                        cursor: Some(initial_cursor.clone()),
                        event: Some(stream_terminal_previews_response::Event::Delta(delta)),
                    };
                    if resp.send_bytes(&delta_msg.encode_to_vec()).await.is_err() {
                        return Ok(());
                    }
                }
            } else {
                let initial = StreamTerminalPreviewsResponse {
                    revision,
                    cursor: Some(initial_cursor.clone()),
                    event: Some(stream_terminal_previews_response::Event::Snapshot(
                        ReadTerminalPreviewsResponse {
                            previews: current.clone(),
                        },
                    )),
                };
                if resp.send_bytes(&initial.encode_to_vec()).await.is_err() {
                    return Ok(());
                }
            }
            let caught_up = StreamTerminalPreviewsResponse {
                revision,
                cursor: Some(initial_cursor.clone()),
                event: Some(stream_terminal_previews_response::Event::CaughtUp(
                    TerminalPreviewCaughtUp {
                        cursor: Some(initial_cursor),
                    },
                )),
            };
            if resp.send_bytes(&caught_up.encode_to_vec()).await.is_err() {
                return Ok(());
            }
        } else {
            let initial = StreamTerminalPreviewsResponse {
                revision,
                cursor: Some(initial_cursor),
                event: Some(stream_terminal_previews_response::Event::Snapshot(
                    ReadTerminalPreviewsResponse {
                        previews: current.clone(),
                    },
                )),
            };
            if resp.send_bytes(&initial.encode_to_vec()).await.is_err() {
                return Ok(());
            }
        }

        // Spawn passive observe-only invalidation watchers for each targeted terminal in this environment.
        // They never request a viewer lease or send input, and drop immediately when the stream ends.
        let invalidation = Arc::new(Notify::new());
        let (stop_tx, stop_rx) = watch::channel(false);
        let mut watcher_tasks = Vec::new();
        for target_ref in targets
            .iter()
            .filter(|r| r.environment_id == environment_id)
        {
            let mgr = self.clone();
            let ref_clone = target_ref.clone();
            let notify = Arc::clone(&invalidation);
            let mut stop = stop_rx.clone();
            watcher_tasks.push(tokio::spawn(async move {
                let Some(core_target) = mgr.resolve_core_target(&ref_clone.core_id).await else {
                    return;
                };
                if !core_target.session.is_framed() {
                    return;
                }
                let routed = core_target.route_address(&ref_clone.address);
                let params = TerminalAttachParams {
                    caller: None,
                    cols: 80,
                    display: None,
                    history: Some(0),
                    observe: Some(true),
                    resize_notifications: Some(false),
                    resumed: None,
                    rows: 24,
                    terminal: routed,
                    size_control: None,
                };
                let Ok(mut channel) = core_target
                    .session
                    .attach_terminal(params, Some(Duration::from_secs(5)))
                    .await
                else {
                    return;
                };
                loop {
                    tokio::select! {
                        _ = stop.wait_for(|&v| v) => break,
                        frame = channel.next_frame() => {
                            notify.notify_one();
                            if frame.is_none() {
                                break;
                            }
                        }
                    }
                }
            }));
        }

        let stream_result = loop {
            if ctx.is_cancelled() {
                break Ok(());
            }
            if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
                break Err(session_required_trailer());
            }

            let wait_revoked = async {
                if let Some(ref mut rx) = revocation_rx {
                    let _ = rx.wait_for(|&revoked| revoked).await;
                } else {
                    std::future::pending::<()>().await;
                }
            };

            tokio::select! {
                _ = ctx.cancelled() => break Ok(()),
                _ = wait_revoked => break Err(session_required_trailer()),
                _ = invalidation.notified() => {
                    // Coalesce bursty PTY output before re-reading plain screen text.
                    tokio::select! {
                        _ = ctx.cancelled() => break Ok(()),
                        _ = tokio::time::sleep(PREVIEW_REFRESH_DELAY) => {}
                    }
                    if revocation_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
                        break Err(session_required_trailer());
                    }
                    let next = self
                        .fetch_preview_map(&targets, &environment_id, max_lines)
                        .await;
                    if let Some(delta) = diff_preview_maps(&current, &next) {
                        current = next;
                        let (next_cursor, _) = self.checkpoint_previews(&replay_key, &current, None);
                        revision = next_cursor.seq.max(revision.saturating_add(1));
                        let msg = StreamTerminalPreviewsResponse {
                            revision,
                            cursor: Some(next_cursor),
                            event: Some(stream_terminal_previews_response::Event::Delta(delta)),
                        };
                        if resp.send_bytes(&msg.encode_to_vec()).await.is_err() {
                            break Ok(());
                        }
                    }
                }
            }
        };

        let _ = stop_tx.send(true);
        for task in watcher_tasks {
            task.abort();
        }
        stream_result
    }

    /// Owner-only Desktop screenshot staging into a local core terminal's files directory.
    pub async fn stage_screenshot(
        &self,
        req: StageScreenshotRequest,
        environment_id: &str,
    ) -> Result<StageScreenshotResponse, Trailer> {
        let target = validate_terminal_ref(req.target.as_ref())?;
        if target.environment_id != environment_id || target.address.contains('/') {
            return Err(invalid_request_trailer("Invalid screenshot target."));
        }
        if !is_valid_upload_name(&req.name) {
            return Err(invalid_request_trailer("Invalid screenshot file name."));
        }
        let Some(image_type) = image_type_for_name(&req.name) else {
            return Err(invalid_request_trailer("Unsupported screenshot file type."));
        };
        if req.data.is_empty()
            || req.data.len() > MAX_TERMINAL_IMAGE_BYTES
            || !valid_terminal_image(&req.data, image_type)
        {
            return Err(invalid_request_trailer(
                "Invalid or oversized screenshot image.",
            ));
        }

        let Some((socket_path, session)) = self.streams.find_core_session(&target.core_id).await
        else {
            return Err(terminal_unavailable_trailer());
        };

        let facts = match session.terminal_get(&target.address).await {
            Ok(term) => term,
            Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                return Err(terminal_unavailable_trailer());
            }
            Err(_) => return Err(terminal_unavailable_trailer()),
        };

        let (Some(pid), created_ms) = (facts.pid, facts.created_ms) else {
            return Err(terminal_unavailable_trailer());
        };
        if facts.state != TerminalState::Live || pid == 0 {
            return Err(terminal_unavailable_trailer());
        }

        let path = upload_local_core_file(
            &socket_path,
            &target.core_id,
            &target.address,
            &req.name,
            &req.data,
            pid,
            created_ms,
        )
        .await
        .map_err(|_| terminal_unavailable_trailer())?;

        Ok(StageScreenshotResponse { path })
    }

    async fn fetch_preview_map(
        &self,
        targets: &[DirectoryTerminalRef],
        environment_id: &str,
        max_lines: usize,
    ) -> HashMap<String, String> {
        let mut previews = HashMap::new();
        for target_ref in targets {
            if target_ref.environment_id != environment_id {
                continue;
            }
            let Some(core_target) = self.resolve_core_target(&target_ref.core_id).await else {
                continue;
            };
            let routed = core_target.route_address(&target_ref.address);
            let Ok(res) = core_target
                .session
                .terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: routed,
                })
                .await
            else {
                continue;
            };
            let key = format!("{}:{}", target_ref.core_id, target_ref.address);
            previews.insert(key, trim_preview_screen(&res.text, max_lines));
        }
        previews
    }

    async fn resolve_core_target(&self, core_id: &str) -> Option<ResolvedCoreTarget> {
        let cores = self.streams.live_core_sessions().await;
        if let Some((_, socket_path, session)) = cores.iter().find(|(id, _, _)| id == core_id) {
            return Some(ResolvedCoreTarget {
                _socket_path: socket_path.clone(),
                session: session.clone(),
                machine_name: None,
            });
        }
        for (_, socket_path, session) in &cores {
            let Ok(machines) = session.machine_list().await else {
                continue;
            };
            if let Some(machine) = crate::layout::select_machine_by_id(&machines.machines, core_id)
                && machine.state == MachineState::Connected
            {
                return Some(ResolvedCoreTarget {
                    _socket_path: socket_path.clone(),
                    session: session.clone(),
                    machine_name: Some(machine.name.clone()),
                });
            }
        }
        None
    }
}

struct ResolvedCoreTarget {
    _socket_path: PathBuf,
    session: CoreSession,
    machine_name: Option<String>,
}

impl ResolvedCoreTarget {
    fn route_address(&self, address: &str) -> String {
        match &self.machine_name {
            Some(machine) => format!("{machine}/{address}"),
            None => address.to_owned(),
        }
    }

    fn strip_address(&self, address: &str) -> String {
        if let Some(machine) = &self.machine_name
            && let Some(rest) = address.strip_prefix(&format!("{machine}/"))
            && !rest.is_empty()
        {
            return rest.to_owned();
        }
        address.to_owned()
    }
}

/// Registers `sigo.terminals.v1.TerminalDirectoryService` handlers on `server` for a Local owner peer.
pub fn register_terminal_directory_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_terminal_directory_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `sigo.terminals.v1.TerminalDirectoryService` handlers for either a Local owner
/// or a Relay Noise NK device caller.
pub fn register_terminal_directory_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_TERMINAL_DIRECTORY_LIST, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = ListDirectoryRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request_trailer(format!("Invalid ListDirectoryRequest: {err}"))
                })?;
                let resp = state.terminal_directory.list_directory(req.refresh).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_TERMINAL_DIRECTORY_RERUN, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = RerunTerminalRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_request_trailer(format!("Invalid RerunTerminalRequest: {err}"))
                })?;
                let may_control = caller.is_local_owner() || state.allow_remote_writes;
                let env_id = state.environment_id();
                let resp = state
                    .terminal_directory
                    .rerun_terminal(req, &env_id, may_control)
                    .await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_TERMINAL_DIRECTORY_READ_FINISHED_SCREEN,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_workbench_access(&state.access)?;
                    let req =
                        ReadFinishedScreenRequest::decode(body.as_slice()).map_err(|err| {
                            invalid_request_trailer(format!(
                                "Invalid ReadFinishedScreenRequest: {err}"
                            ))
                        })?;
                    let revocation_rx = caller
                        .relay_context()
                        .and_then(|relay| relay.revocation_receiver());
                    let env_id = state.environment_id();
                    let resp = state
                        .terminal_directory
                        .read_finished_screen(req, &env_id, revocation_rx)
                        .await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(
            METHOD_TERMINAL_DIRECTORY_READ_PREVIEWS,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_workbench_access(&state.access)?;
                    let req =
                        ReadTerminalPreviewsRequest::decode(body.as_slice()).map_err(|err| {
                            invalid_request_trailer(format!(
                                "Invalid ReadTerminalPreviewsRequest: {err}"
                            ))
                        })?;
                    let env_id = state.environment_id();
                    let resp = state
                        .terminal_directory
                        .read_terminal_previews(req, &env_id)
                        .await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle(
            METHOD_TERMINAL_DIRECTORY_STREAM_PREVIEWS,
            Arc::new(move |req, resp, ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                Box::pin(async move {
                    state
                        .terminal_directory
                        .stream_terminal_previews(req, resp, ctx, Arc::clone(&state), caller)
                        .await
                })
            }),
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes(
            METHOD_TERMINAL_DIRECTORY_STAGE_SCREENSHOT,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_owner_access()?;
                    let req = StageScreenshotRequest::decode(body.as_slice()).map_err(|err| {
                        invalid_request_trailer(format!("Invalid StageScreenshotRequest: {err}"))
                    })?;
                    let env_id = state.environment_id();
                    let resp = state
                        .terminal_directory
                        .stage_screenshot(req, &env_id)
                        .await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
}

/// Converts a `ListDirectoryResponse` into the JSON wire shape of `POST /api/terminals`.
pub fn directory_response_to_json(resp: &ListDirectoryResponse) -> Option<Value> {
    let dir = resp.directory.as_ref()?;
    let cores: Vec<Value> = dir
        .cores
        .iter()
        .map(|core| {
            let terminals: Vec<Value> = core
                .terminals
                .iter()
                .map(|t| {
                    let mut map = serde_json::Map::new();
                    map.insert("address".to_owned(), Value::String(t.address.clone()));
                    map.insert(
                        "name".to_owned(),
                        t.name.clone().map_or(Value::Null, Value::String),
                    );
                    map.insert("title".to_owned(), Value::String(t.title.clone()));
                    let is_finished = t.state == "finished" || t.state == "exited";
                    map.insert(
                        "state".to_owned(),
                        Value::String(if is_finished { "finished" } else { "live" }.to_owned()),
                    );
                    if let Some(ref cwd) = t.cwd {
                        map.insert("cwd".to_owned(), Value::String(cwd.clone()));
                    }
                    if is_finished {
                        map.insert(
                            "exitCode".to_owned(),
                            t.exit_code.map_or(Value::Null, Value::from),
                        );
                        if let Some(finished_at) = t.finished_at_ms {
                            map.insert("finishedAt".to_owned(), Value::from(finished_at));
                        }
                    }
                    if let Some(ref prog) = t.program {
                        map.insert(
                            "program".to_owned(),
                            serde_json::json!({
                                "key": prog.key,
                                "name": prog.name,
                                "agent": prog.agent,
                            }),
                        );
                    }
                    if t.chat_hook {
                        map.insert("chatHook".to_owned(), Value::Bool(true));
                    }
                    if let Some(ref scratch) = t.scratch {
                        let mut sm = serde_json::Map::new();
                        sm.insert("root".to_owned(), Value::String(scratch.root.clone()));
                        if let Some(busy) = scratch.foreground_busy {
                            sm.insert("foregroundBusy".to_owned(), Value::Bool(busy));
                        }
                        map.insert("scratch".to_owned(), Value::Object(sm));
                    }
                    Value::Object(map)
                })
                .collect();

            let mut core_map = serde_json::Map::new();
            core_map.insert("coreId".to_owned(), Value::String(core.core_id.clone()));
            core_map.insert("name".to_owned(), Value::String(core.name.clone()));
            if let Some(ref m) = core.machine {
                let mut mm = serde_json::Map::new();
                mm.insert("id".to_owned(), Value::String(m.id.clone()));
                mm.insert("name".to_owned(), Value::String(m.name.clone()));
                mm.insert("state".to_owned(), Value::String(m.state.clone()));
                if let Some(ref rs) = m.raw_state {
                    mm.insert("rawState".to_owned(), Value::String(rs.clone()));
                }
                mm.insert(
                    "since".to_owned(),
                    m.since_ms.map_or(Value::Null, Value::from),
                );
                mm.insert(
                    "why".to_owned(),
                    m.why.clone().map_or(Value::Null, Value::String),
                );
                mm.insert(
                    "host".to_owned(),
                    m.host.clone().map_or(Value::Null, Value::String),
                );
                mm.insert(
                    "version".to_owned(),
                    m.version.clone().map_or(Value::Null, Value::String),
                );
                core_map.insert("machine".to_owned(), Value::Object(mm));
            }
            if let Some(freshness) = freshness_str(core.freshness) {
                core_map.insert("freshness".to_owned(), Value::String(freshness.to_owned()));
            }
            core_map.insert("terminals".to_owned(), Value::Array(terminals));
            Value::Object(core_map)
        })
        .collect();

    let mut out = serde_json::Map::new();
    out.insert(
        "environmentId".to_owned(),
        Value::String(dir.environment_id.clone()),
    );
    out.insert("name".to_owned(), Value::String(dir.name.clone()));
    if let Some(freshness) = freshness_str(dir.freshness) {
        out.insert("freshness".to_owned(), Value::String(freshness.to_owned()));
    }
    if let Some(ref status) = dir.core_status {
        out.insert(
            "coreStatus".to_owned(),
            serde_json::json!({
                "state": local_core_state_str(status.state),
                "generation": status.generation,
                "freshness": freshness_str(status.freshness).unwrap_or("fresh"),
                "lastSyncedAt": status.last_synced_at_ms,
                "attempt": status.attempt.unwrap_or(0),
                "suspended": status.suspended.unwrap_or(false),
            }),
        );
    }
    out.insert("cores".to_owned(), Value::Array(cores));
    Some(Value::Object(out))
}

fn freshness_str(raw: i32) -> Option<&'static str> {
    match DirectoryFreshness::try_from(raw) {
        Ok(DirectoryFreshness::Fresh) => Some("fresh"),
        Ok(DirectoryFreshness::Stale) => Some("stale"),
        Ok(DirectoryFreshness::Syncing) => Some("syncing"),
        _ => None,
    }
}

fn local_core_state_str(raw: i32) -> &'static str {
    match LocalCoreConnectionState::try_from(raw) {
        Ok(LocalCoreConnectionState::Connecting) => "connecting",
        Ok(LocalCoreConnectionState::Connected) => "connected",
        Ok(LocalCoreConnectionState::Reconnecting) => "reconnecting",
        _ => "unreachable",
    }
}

// --- Core layout replacement helpers (for RerunTerminal) ---

async fn read_layout_doc_for_target(
    session: &CoreSession,
    machine_name: Option<&str>,
) -> Result<VersionedSnapshot, CoreError> {
    let params = DocGetParams {
        name: HERDR_APP_DOC_NAME.to_owned(),
        on: machine_name.map(ToOwned::to_owned),
    };
    let res: Result<DocGetResult, CoreError> = session
        .call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
        .await;
    match res {
        Ok(doc) => {
            let value = if doc.value.is_null() {
                None
            } else {
                validate_layout_document(&doc.value)
                    .map_err(|err| CoreError::Codec(err.to_string()))?;
                Some(doc.value)
            };
            Ok(VersionedSnapshot {
                version: doc.version,
                value,
            })
        }
        Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => Ok(VersionedSnapshot {
            version: 0,
            value: None,
        }),
        Err(err) => Err(err),
    }
}

async fn write_layout_doc_for_target(
    session: &CoreSession,
    machine_name: Option<&str>,
    version: u64,
    value: Value,
) -> Result<Option<u64>, CoreError> {
    let params = DocSetParams {
        name: HERDR_APP_DOC_NAME.to_owned(),
        version,
        value,
        on: machine_name.map(ToOwned::to_owned),
    };
    let res: Result<DocSetResult, CoreError> = session
        .call_typed(
            METHOD_DOC_SET,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await;
    match res {
        Ok(set) => Ok(Some(set.version)),
        Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::Conflict => Ok(None),
        Err(err) => Err(err),
    }
}

/// Replaces all pane blocks pointing at `from` with `to` in-place while preserving all unknown
/// fields and existing key order (`serde_json` `preserve_order`). Returns `true` if modified.
pub fn replace_terminal_in_document(doc: &mut Value, from: &str, to: &str) -> bool {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut changed = false;
    for space in spaces {
        let Some(tabs) = space.get_mut("tabs").and_then(Value::as_array_mut) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get_mut("root")
                && swap_terminal_in_node(root, from, to)
            {
                changed = true;
            }
        }
    }
    changed
}

fn swap_terminal_in_node(node: &mut Value, from: &str, to: &str) -> bool {
    let node_type = node
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if node_type == "row" || node_type == "column" {
        let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) else {
            return false;
        };
        let mut changed = false;
        for child in children {
            if swap_terminal_in_node(child, from, to) {
                changed = true;
            }
        }
        return changed;
    }
    if node_type != "block" {
        return false;
    }
    let Some(content) = node.get_mut("content").and_then(Value::as_object_mut) else {
        return false;
    };
    if content.get("terminal").and_then(Value::as_str) != Some(from) {
        return false;
    }
    content.insert("terminal".to_owned(), Value::String(to.to_owned()));
    true
}

async fn replace_terminal_in_layout(
    session: &CoreSession,
    machine_name: Option<&str>,
    from: &str,
    to: &str,
) -> Result<Option<VersionedSnapshot>, CoreError> {
    for attempt in 0..REPLACE_ATTEMPTS {
        let snapshot = read_layout_doc_for_target(session, machine_name).await?;
        let Some(mut doc) = snapshot.value else {
            return Ok(None);
        };
        if !replace_terminal_in_document(&mut doc, from, to) {
            return Ok(None);
        }
        if let Some(new_version) =
            write_layout_doc_for_target(session, machine_name, snapshot.version, doc.clone())
                .await?
        {
            return Ok(Some(VersionedSnapshot {
                version: new_version,
                value: Some(doc),
            }));
        }
        if attempt + 1 >= REPLACE_ATTEMPTS {
            return Err(CoreError::Protocol(
                herdr_client::error::CoreProtocolError::new("Layout kept changing."),
            ));
        }
    }
    Ok(None)
}

async fn best_effort_remove_terminal(session: &CoreSession, routed_address: &str) {
    let _ = tokio::time::timeout(CLEANUP_TIMEOUT, session.terminal_kill(routed_address)).await;
    let _ = tokio::time::timeout(CLEANUP_TIMEOUT, session.terminal_rm(routed_address)).await;
}

// --- Local core chunked file transfer (for StageScreenshot) ---

#[derive(Serialize)]
struct PutBeginParams<'a> {
    terminal: &'a str,
    name: &'a str,
    bytes: usize,
    transfer: &'a str,
}

#[derive(Deserialize)]
struct PutBeginReply {
    transfer: String,
}

#[derive(Serialize)]
struct PutChunkParams<'a> {
    transfer: &'a str,
    offset: usize,
    data: String,
}

#[derive(Deserialize)]
struct PutChunkReply {
    bytes: usize,
}

#[derive(Serialize)]
struct PutFinishParams<'a> {
    transfer: &'a str,
}

#[derive(Deserialize)]
struct PutFinishReply {
    bytes: usize,
    path: String,
}

#[derive(Serialize)]
struct PutAbortParams<'a> {
    transfer: &'a str,
}

async fn verify_live_instance(
    session: &CoreSession,
    address: &str,
    expected_pid: u32,
    expected_created_ms: u64,
) -> Result<(), ()> {
    let term = session.terminal_get(address).await.map_err(|_| ())?;
    if term.state == TerminalState::Live
        && term.pid == Some(expected_pid)
        && term.created_ms == expected_created_ms
    {
        Ok(())
    } else {
        Err(())
    }
}

async fn upload_local_core_file(
    socket_path: &Path,
    expected_core_id: &str,
    address: &str,
    name: &str,
    bytes: &[u8],
    expected_pid: u32,
    expected_created_ms: u64,
) -> Result<String, ()> {
    let session = CoreSession::connect(socket_path, CoreSessionOptions::default())
        .await
        .map_err(|_| ())?;
    if session.core_id() != expected_core_id {
        session.close("core identity mismatch");
        return Err(());
    }
    if verify_live_instance(&session, address, expected_pid, expected_created_ms)
        .await
        .is_err()
    {
        session.close("terminal instance changed");
        return Err(());
    }

    let transfer = Uuid::new_v4().simple().to_string();
    let begin: Result<PutBeginReply, CoreError> = session
        .call_typed(
            "terminal.put_begin",
            &PutBeginParams {
                terminal: address,
                name,
                bytes: bytes.len(),
                transfer: &transfer,
            },
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await;
    if begin.map(|r| r.transfer != transfer).unwrap_or(true) {
        session.close("put_begin failed");
        return Err(());
    }

    let mut upload_err = false;
    let mut offset = 0usize;
    while offset < bytes.len() {
        let end = (offset + FILE_SLICE_BYTES).min(bytes.len());
        let chunk_b64 = BASE64_STANDARD.encode(&bytes[offset..end]);
        let reply: Result<PutChunkReply, CoreError> = session
            .call_typed(
                "terminal.put_chunk",
                &PutChunkParams {
                    transfer: &transfer,
                    offset,
                    data: chunk_b64,
                },
                CoreRpcCallOptions {
                    write: true,
                    ..Default::default()
                },
            )
            .await;
        if reply.map(|r| r.bytes != end).unwrap_or(true) {
            upload_err = true;
            break;
        }
        offset = end;
    }

    if upload_err
        || verify_live_instance(&session, address, expected_pid, expected_created_ms)
            .await
            .is_err()
    {
        let _: Result<Value, CoreError> = session
            .call_typed(
                "terminal.put_abort",
                &PutAbortParams {
                    transfer: &transfer,
                },
                CoreRpcCallOptions {
                    write: true,
                    timeout: Some(Duration::from_secs(3)),
                },
            )
            .await;
        session.close("put_abort");
        return Err(());
    }

    let finish: Result<PutFinishReply, CoreError> = session
        .call_typed(
            "terminal.put_finish",
            &PutFinishParams {
                transfer: &transfer,
            },
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await;
    session.close("put_finish complete");
    match finish {
        Ok(reply) if reply.bytes == bytes.len() && !reply.path.is_empty() => Ok(reply.path),
        _ => Err(()),
    }
}

// --- Terminal projection helpers (program resolution, title spinner stripping, preview trim) ---

fn project_machine(m: &MachineView) -> ProjectedMachine {
    ProjectedMachine {
        id: m.id.clone(),
        name: m.name.clone(),
        state: m.state.as_str().to_owned(),
        raw_state: None,
        since_ms: m.since_ms.map(|v| v as i64),
        why: m.why.clone(),
        host: (!m.host.is_empty()).then(|| m.host.clone()),
        version: (!m.version.is_empty()).then(|| m.version.clone()),
        generation: None,
        last_synced_at_ms: None,
        expected_id: None,
        actual_id: None,
    }
}

pub(crate) fn project_terminal(term: &CoreTerminal) -> ProjectedTerminal {
    let is_finished = term.state != TerminalState::Live;
    let state = if is_finished { "finished" } else { "live" };
    let name = term
        .name
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let fg_cwd = term
        .foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|s| !s.is_empty());
    let cwd = fg_cwd
        .or_else(|| (!term.cwd.is_empty()).then_some(term.cwd.as_str()))
        .map(str::to_owned);

    let running_argv: &[String] = term
        .foreground
        .as_ref()
        .map(|fg| fg.argv.as_slice())
        .filter(|a| !a.is_empty())
        .unwrap_or(&term.argv);
    let app = term
        .status
        .as_ref()
        .and_then(|s| s.app.as_deref())
        .filter(|s| !s.is_empty());
    let program = resolve_program(app, running_argv);

    let scratch = term
        .labels
        .get(SCRATCH_LABEL)
        .filter(|root| !root.is_empty() && root.len() <= 4096)
        .map(|root| {
            let foreground_busy = if is_finished {
                Some(false)
            } else {
                term.foreground.as_ref().map(|fg| {
                    let fg_pid = u32::try_from(fg.pid).ok();
                    fg_pid.is_some_and(|p| term.pid.is_some_and(|root_pid| p != root_pid))
                        && program.key != "shell"
                })
            };
            ProjectedTerminalScratch {
                root: root.clone(),
                foreground_busy,
            }
        });

    let chat_hook = term
        .labels
        .get(CODEX_CHAT_LABEL)
        .is_some_and(|v| !v.is_empty())
        || term
            .labels
            .get(CHAT_BRIDGE_LABEL)
            .is_some_and(|v| !v.is_empty());

    ProjectedTerminal {
        address: term.address.clone(),
        name,
        title: shown_title(&term.title),
        state: state.to_owned(),
        cwd,
        exit_code: if is_finished { term.exit_code } else { None },
        finished_at_ms: if is_finished {
            term.finished_ms.map(|v| v as i64)
        } else {
            None
        },
        program: Some(program),
        chat_hook,
        scratch,
    }
}

fn is_spinner_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{2800}'..='\u{28ff}' | '·' | '✢' | '✳' | '✶' | '✻' | '✽' | '\u{25d0}'..='\u{25d3}'
    )
}

fn strip_leading_or_prefixed_spinner(title: &str) -> String {
    let rest = title.trim_start_matches(|ch: char| ch.is_whitespace() || is_spinner_char(ch));
    let led = &title[..title.len() - rest.len()];
    if !rest.is_empty()
        && led.chars().any(is_spinner_char)
        && led.chars().last().is_some_and(char::is_whitespace)
    {
        return rest.to_owned();
    }
    let mut parts = title.split(' ');
    if let (Some(prefix), Some(frame)) = (parts.next(), parts.next())
        && !prefix.is_empty()
        && prefix.chars().count() <= 3
        && !prefix.chars().all(is_spinner_char)
        && !frame.is_empty()
        && frame.chars().all(is_spinner_char)
    {
        let tail_joined = parts.collect::<Vec<_>>().join(" ");
        let tail = tail_joined.trim_start();
        return if tail.is_empty() {
            prefix.to_owned()
        } else {
            format!("{prefix} {tail}")
        };
    }
    title.to_owned()
}

/// Strips leading, prefixed, and trailing agent spinner frames while preserving bare spinner-only titles
/// (matches `contexts/environment/src/shown-title.ts`).
pub fn shown_title(title: &str) -> String {
    let after_leading = strip_leading_or_prefixed_spinner(title);
    let trimmed =
        after_leading.trim_end_matches(|ch: char| ch.is_whitespace() || is_spinner_char(ch));
    let trailed = &after_leading[trimmed.len()..];
    if !trimmed.is_empty()
        && trailed.chars().any(is_spinner_char)
        && trailed.chars().next().is_some_and(char::is_whitespace)
    {
        return trimmed.to_owned();
    }
    after_leading
}

fn executable_name(word: &str) -> String {
    let last = word.rsplit(['/', '\\']).next().unwrap_or(word);
    let stripped = last.trim_start_matches('-');
    if stripped.to_ascii_lowercase().ends_with(".exe") {
        stripped[..stripped.len() - 4].to_owned()
    } else {
        stripped.to_owned()
    }
}

fn find_program_spec(name: &str) -> Option<&'static BuiltInProgramSpec> {
    let lower = name.to_ascii_lowercase();
    let by_key = BUILT_IN_PROGRAMS
        .iter()
        .find(|spec| spec.key == name || spec.key.to_ascii_lowercase() == lower);
    let by_match = BUILT_IN_PROGRAMS.iter().find(|spec| {
        spec.aliases
            .iter()
            .any(|alias| *alias == name || alias.to_ascii_lowercase() == lower)
    });
    if let (Some(k), Some(m)) = (by_key, by_match)
        && k.key == "agent"
    {
        return Some(m);
    }
    by_key.or(by_match)
}

fn named_spec(key: &str) -> Option<&'static BuiltInProgramSpec> {
    BUILT_IN_PROGRAMS.iter().find(|spec| spec.key == key)
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn program_shown(
    key: &str,
    spec: Option<&BuiltInProgramSpec>,
    agent: bool,
    override_name: Option<&str>,
) -> ProjectedTerminalProgram {
    let shown = override_name
        .or_else(|| spec.and_then(|s| s.name))
        .unwrap_or(key);
    ProjectedTerminalProgram {
        key: truncate_chars(key, PROGRAM_TEXT_MAX),
        name: truncate_chars(shown, PROGRAM_TEXT_MAX),
        agent,
    }
}

const SCRIPT_SUFFIXES: &[&str] = &[".js", ".mjs", ".cjs", ".ts", ".py", ".rb"];

/// Identifies a terminal's UI program from agent-reported `app` or running `argv`
/// (matches `contexts/terminals/src/programs.ts`).
pub fn resolve_program(app: Option<&str>, argv: &[String]) -> ProjectedTerminalProgram {
    if let Some(app_name) = app.filter(|s| !s.is_empty()) {
        return match find_program_spec(app_name) {
            Some(spec) => program_shown(spec.key, Some(spec), true, None),
            None => program_shown("agent", named_spec("agent"), true, Some(app_name)),
        };
    }

    if argv.len() > 4 {
        let first = executable_name(&argv[0]);
        let flag = &argv[1];
        let script = &argv[2];
        if BUILT_IN_SHELLS.contains(&first.as_str())
            && flag.starts_with('-')
            && flag.ends_with('c')
            && (script.contains("\"$@\"")
                || script == "command $argv[2..]; exec $argv[1] -i"
                || script == "command $argv[2..]; exec $argv[1] -li")
        {
            return resolve_program(None, &argv[4..]);
        }
    }

    if argv.is_empty() {
        return program_shown("shell", named_spec("shell"), false, None);
    }

    let program = executable_name(&argv[0]);
    if BUILT_IN_INTERPRETERS.contains(&program.as_str()) {
        for arg in &argv[1..] {
            if arg.starts_with('-') {
                continue;
            }
            let name = executable_name(arg);
            let stem = SCRIPT_SUFFIXES
                .iter()
                .find_map(|suffix| name.strip_suffix(suffix))
                .unwrap_or(&name);
            if let Some(spec) = find_program_spec(stem)
                && !BUILT_IN_INTERPRETERS.contains(&spec.key)
            {
                return program_shown(spec.key, Some(spec), false, None);
            }
        }
    }

    if let Some(spec) = find_program_spec(&program) {
        return program_shown(spec.key, Some(spec), false, None);
    }
    if BUILT_IN_SHELLS.contains(&program.as_str()) {
        return program_shown("shell", named_spec("shell"), false, Some(&program));
    }
    program_shown("program", named_spec("program"), false, Some(&program))
}

/// Trims leading/trailing empty lines and caps line count and UTF-8 character budget for previews
/// (matches `contexts/terminals/src/infrastructure/core-directory.ts:trimPreviewScreen`).
pub fn trim_preview_screen(text: &str, max_lines: usize) -> String {
    let mut lines: Vec<&str> = text.split('\n').map(str::trim_end).collect();
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    let start_non_empty = lines
        .iter()
        .position(|l| !l.is_empty())
        .unwrap_or(lines.len());
    let trimmed = &lines[start_non_empty..];
    let slice_start = trimmed.len().saturating_sub(max_lines);
    let joined = trimmed[slice_start..].join("\n");
    let char_count = joined.chars().count();
    if char_count <= MAX_PREVIEW_CHARS {
        joined
    } else {
        joined
            .chars()
            .skip(char_count - MAX_PREVIEW_CHARS)
            .collect()
    }
}

fn diff_preview_maps(
    before: &HashMap<String, String>,
    after: &HashMap<String, String>,
) -> Option<TerminalPreviewDelta> {
    let mut upserts = HashMap::new();
    let mut removes = Vec::new();
    for (k, v) in after {
        if before.get(k) != Some(v) {
            upserts.insert(k.clone(), v.clone());
        }
    }
    for k in before.keys() {
        if !after.contains_key(k) {
            removes.push(k.clone());
        }
    }
    if upserts.is_empty() && removes.is_empty() {
        None
    } else {
        removes.sort();
        Some(TerminalPreviewDelta { upserts, removes })
    }
}

// --- Validation helpers ---

fn is_valid_ref_part(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= MAX_REF_PART_LEN
        && !part.chars().any(|ch| ch.is_control() || ch.is_whitespace())
}

fn validate_terminal_ref(
    reference: Option<&DirectoryTerminalRef>,
) -> Result<DirectoryTerminalRef, Trailer> {
    let Some(r) = reference else {
        return Err(invalid_request_trailer("Missing terminal reference."));
    };
    if !is_valid_ref_part(&r.environment_id)
        || !is_valid_ref_part(&r.core_id)
        || !is_valid_ref_part(&r.address)
    {
        return Err(invalid_request_trailer("Invalid terminal reference."));
    }
    Ok(r.clone())
}

fn validate_preview_request(
    references: &[DirectoryTerminalRef],
    lines: Option<u32>,
) -> Result<(Vec<DirectoryTerminalRef>, usize), Trailer> {
    if references.is_empty() || references.len() > MAX_PREVIEW_BATCH {
        return Err(invalid_request_trailer(
            "Preview batch must contain 1..=16 references.",
        ));
    }
    let max_lines = match lines {
        None => DEFAULT_PREVIEW_LINES,
        Some(n) if (1..=MAX_PREVIEW_LINES as u32).contains(&n) => n as usize,
        Some(_) => {
            return Err(invalid_request_trailer(
                "Preview lines must be between 1 and 40.",
            ));
        }
    };
    let mut seen = HashSet::with_capacity(references.len());
    let mut unique = Vec::with_capacity(references.len());
    for raw in references {
        let valid = validate_terminal_ref(Some(raw))?;
        let key = format!(
            "{}\0{}\0{}",
            valid.environment_id, valid.core_id, valid.address
        );
        if seen.insert(key) {
            unique.push(valid);
        }
    }
    Ok((unique, max_lines))
}

/// Validates a staged upload file name (`contexts/terminals/src/file-upload-contract.ts`).
pub fn is_valid_upload_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && name.len() <= 255
        && !name
            .chars()
            .any(|ch| ch.is_control() || ch == '/' || ch == '\\')
}

pub fn image_type_for_name(name: &str) -> Option<TerminalImageType> {
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())?
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some(TerminalImageType::Png),
        "jpg" | "jpeg" => Some(TerminalImageType::Jpeg),
        "gif" => Some(TerminalImageType::Gif),
        "webp" => Some(TerminalImageType::Webp),
        _ => None,
    }
}

// --- Structural image validation (ADR-0027, matches apps/host-daemon/src/terminal-image-format.ts) ---

fn image_size_ok(width: u32, height: u32) -> bool {
    width > 0
        && height > 0
        && width <= MAX_IMAGE_SIDE
        && height <= MAX_IMAGE_SIDE
        && u64::from(width) * u64::from(height) <= MAX_IMAGE_PIXELS
}

fn crc32_ieee(bytes: &[u8]) -> u32 {
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (i, slot) in t.iter_mut().enumerate() {
            let mut c = i as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 {
                    0xedb8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
            *slot = c;
        }
        t
    });
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc = table[((crc ^ u32::from(b)) & 0xff) as usize] ^ (crc >> 8);
    }
    !crc
}

fn read_be_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn read_be_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

fn read_le_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

fn read_le_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

fn valid_png(bytes: &[u8]) -> bool {
    if bytes.len() < 8 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return false;
    }
    let mut offset = 8usize;
    let mut index = 0usize;
    let mut has_data = false;
    while offset + 12 <= bytes.len() {
        let Some(length) = read_be_u32(bytes, offset).map(|v| v as usize) else {
            return false;
        };
        let Some(end) = offset.checked_add(12).and_then(|v| v.checked_add(length)) else {
            return false;
        };
        if end > bytes.len() {
            return false;
        }
        let chunk_type = &bytes[offset + 4..offset + 8];
        let Some(expected_crc) = read_be_u32(bytes, end - 4) else {
            return false;
        };
        if crc32_ieee(&bytes[offset + 4..offset + 8 + length]) != expected_crc {
            return false;
        }
        if index == 0 {
            if chunk_type != b"IHDR" || length != 13 {
                return false;
            }
            let (Some(w), Some(h)) = (
                read_be_u32(bytes, offset + 8),
                read_be_u32(bytes, offset + 12),
            ) else {
                return false;
            };
            if !image_size_ok(w, h) {
                return false;
            }
        }
        if chunk_type == b"IDAT" && length > 0 {
            has_data = true;
        }
        if chunk_type == b"IEND" {
            return length == 0 && end == bytes.len() && has_data;
        }
        offset = end;
        index += 1;
    }
    false
}

fn valid_gif(bytes: &[u8]) -> bool {
    if bytes.len() < 14 || (&bytes[0..6] != b"GIF87a" && &bytes[0..6] != b"GIF89a") {
        return false;
    }
    let (Some(w), Some(h)) = (read_le_u16(bytes, 6), read_le_u16(bytes, 8)) else {
        return false;
    };
    if !image_size_ok(u32::from(w), u32::from(h)) {
        return false;
    }
    if bytes.last() != Some(&0x3b) {
        return false;
    }
    bytes[13..].contains(&0x2c)
}

fn valid_jpeg(bytes: &[u8]) -> bool {
    if bytes.len() < 4
        || bytes[0] != 0xff
        || bytes[1] != 0xd8
        || bytes[bytes.len() - 2] != 0xff
        || bytes[bytes.len() - 1] != 0xd9
    {
        return false;
    }
    let mut offset = 2usize;
    let mut has_frame = false;
    while offset + 4 <= bytes.len() {
        if bytes[offset] != 0xff {
            return false;
        }
        let marker = bytes[offset + 1];
        if marker == 0xff {
            offset += 1;
            continue;
        }
        let Some(length) = read_be_u16(bytes, offset + 2).map(usize::from) else {
            return false;
        };
        if length < 2 || offset + 2 + length > bytes.len() {
            return false;
        }
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            if length < 8 {
                return false;
            }
            let (Some(h), Some(w)) = (
                read_be_u16(bytes, offset + 5),
                read_be_u16(bytes, offset + 7),
            ) else {
                return false;
            };
            if !image_size_ok(u32::from(w), u32::from(h)) {
                return false;
            }
            has_frame = true;
        }
        if marker == 0xda {
            return has_frame;
        }
        offset += 2 + length;
    }
    false
}

fn valid_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 30 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return false;
    }
    let Some(riff_len) = read_le_u32(bytes, 4).map(|v| v as usize) else {
        return false;
    };
    if riff_len != bytes.len() - 8 {
        return false;
    }
    let chunk = &bytes[12..16];
    let Some(length) = read_le_u32(bytes, 16).map(|v| v as usize) else {
        return false;
    };
    if 20usize
        .checked_add(length)
        .is_none_or(|end| end > bytes.len())
    {
        return false;
    }
    match chunk {
        b"VP8 " => {
            if length < 10 || bytes[23] != 0x9d || bytes[24] != 0x01 || bytes[25] != 0x2a {
                return false;
            }
            let (Some(w), Some(h)) = (read_le_u16(bytes, 26), read_le_u16(bytes, 28)) else {
                return false;
            };
            image_size_ok(u32::from(w & 0x3fff), u32::from(h & 0x3fff))
        }
        b"VP8L" => {
            if length < 5 || bytes[20] != 0x2f {
                return false;
            }
            let Some(bits) = read_le_u32(bytes, 21) else {
                return false;
            };
            image_size_ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
        }
        b"VP8X" => {
            if length < 10 {
                return false;
            }
            let w =
                u32::from(bytes[24]) | (u32::from(bytes[25]) << 8) | (u32::from(bytes[26]) << 16);
            let h =
                u32::from(bytes[27]) | (u32::from(bytes[28]) << 8) | (u32::from(bytes[29]) << 16);
            image_size_ok(w + 1, h + 1)
        }
        _ => false,
    }
}

/// Validates structural image integrity against the declared `TerminalImageType` (ADR-0027).
pub fn valid_terminal_image(bytes: &[u8], image_type: TerminalImageType) -> bool {
    match image_type {
        TerminalImageType::Png => valid_png(bytes),
        TerminalImageType::Gif => valid_gif(bytes),
        TerminalImageType::Jpeg => valid_jpeg(bytes),
        TerminalImageType::Webp => valid_webp(bytes),
    }
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn invalid_request_trailer(message: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        message,
    )
}

fn terminal_unavailable_trailer() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        DOMAIN_CODE_TERMINAL_UNAVAILABLE,
        "The selected Terminal is unavailable.",
    )
}

fn core_unavailable_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        DOMAIN_CODE_CORE_UNAVAILABLE,
        "No reachable herdr-core instance.",
    )
}

fn session_required_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unauthenticated,
        DOMAIN_CODE_SESSION_REQUIRED,
        "Trusted device session required.",
    )
}

#[allow(dead_code)]
fn preview_unavailable_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        DOMAIN_CODE_PREVIEW_UNAVAILABLE,
        "Terminal preview stream is unavailable.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Minimal valid 1x1 PNG matching `tooling/tests/clipboard-image-fixture.ts`.
    const SAMPLE_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==";

    #[test]
    fn valid_png_accepts_sample_and_rejects_corrupt_crc_or_non_png() {
        let png = BASE64_STANDARD.decode(SAMPLE_PNG_B64).unwrap();
        assert!(valid_terminal_image(&png, TerminalImageType::Png));
        assert!(!valid_terminal_image(&png, TerminalImageType::Jpeg));
        assert!(!valid_terminal_image(
            b"This is not a PNG.",
            TerminalImageType::Png
        ));

        let mut bad_crc = png;
        bad_crc[29] ^= 0xff;
        assert!(!valid_terminal_image(&bad_crc, TerminalImageType::Png));
    }

    #[test]
    fn upload_name_and_extension_validation_matches_contract() {
        assert!(is_valid_upload_name("Screenshot.png"));
        assert!(!is_valid_upload_name(""));
        assert!(!is_valid_upload_name("."));
        assert!(!is_valid_upload_name(".."));
        assert!(!is_valid_upload_name("a/b.png"));
        assert!(!is_valid_upload_name("a\\b.png"));
        assert!(!is_valid_upload_name("bad\n.png"));
        assert_eq!(
            image_type_for_name("SHOT.PNG"),
            Some(TerminalImageType::Png)
        );
        assert_eq!(
            image_type_for_name("photo.jpeg"),
            Some(TerminalImageType::Jpeg)
        );
        assert_eq!(image_type_for_name("notes.txt"), None);
    }

    #[test]
    fn shown_title_strips_leading_prefixed_and_trailing_spinners() {
        assert_eq!(shown_title("⠋ Claude Code"), "Claude Code");
        assert_eq!(shown_title("✳ Working"), "Working");
        assert_eq!(shown_title("CC ⠋ Running"), "CC Running");
        assert_eq!(shown_title("Build ✻"), "Build");
        assert_eq!(shown_title("⠋"), "⠋");
    }

    #[test]
    fn trim_preview_screen_removes_edge_blanks_and_caps_lines_and_chars() {
        assert_eq!(
            trim_preview_screen("\n\n  hello   \n\n  world  \n\n", 10),
            "  hello\n\n  world"
        );
        assert_eq!(trim_preview_screen("a\nb\nc\nd\ne", 2), "d\ne");
        let long = "x".repeat(5000);
        let trimmed = trim_preview_screen(&long, 24);
        assert_eq!(trimmed.len(), MAX_PREVIEW_CHARS);
    }

    #[test]
    fn replace_terminal_in_document_swaps_matching_blocks_and_preserves_unknown_fields() {
        let mut doc = json!({
            "spaces": [{
                "id": "sp-1",
                "x_unknown": 42,
                "tabs": [{
                    "id": "tab-1",
                    "root": {
                        "id": "row-1",
                        "type": "row",
                        "children": [
                            {
                                "id": "pane-1",
                                "type": "block",
                                "title": "Keep Title",
                                "content": { "terminal": "t8", "extra": true }
                            },
                            {
                                "id": "pane-2",
                                "type": "webview",
                                "url": "https://example.com"
                            }
                        ]
                    }
                }]
            }]
        });
        assert!(replace_terminal_in_document(&mut doc, "t8", "t9"));
        assert!(!replace_terminal_in_document(&mut doc, "t8", "t10"));
        assert_eq!(
            doc["spaces"][0]["tabs"][0]["root"]["children"][0]["content"]["terminal"],
            json!("t9")
        );
        assert_eq!(
            doc["spaces"][0]["tabs"][0]["root"]["children"][0]["content"]["extra"],
            json!(true)
        );
        assert_eq!(doc["spaces"][0]["x_unknown"], json!(42));
        assert_eq!(
            doc["spaces"][0]["tabs"][0]["root"]["children"][1]["type"],
            json!("webview")
        );
    }

    #[test]
    fn resolve_program_matches_agent_and_shell_wrapper_rules() {
        let agent = resolve_program(Some("claude"), &["zsh".to_owned()]);
        assert!(agent.agent);
        assert_eq!(agent.key, "claude");

        let wrapped = resolve_program(
            None,
            &[
                "/bin/zsh".to_owned(),
                "-ic".to_owned(),
                "\"$@\"; exec \"$0\" -i".to_owned(),
                "zsh".to_owned(),
                "node".to_owned(),
                "scripts/vite.js".to_owned(),
            ],
        );
        assert!(!wrapped.agent);
        assert_eq!(wrapped.key, "vite");

        let shell = resolve_program(None, &["-zsh".to_owned()]);
        assert_eq!(shell.key, "shell");
        assert_eq!(shell.name, "zsh");
    }
}
