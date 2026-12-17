//! Worktree catalog & entry, Scratch terminal lifecycle, coding-agent availability,
//! and local Agent limits RPCs (`sigo.terminals.v1.WorktreeService`) for `sigo-daemon`
//! (ADR-0008, ADR-0009, ADR-0053, ADR-0057, ADR-0072, Decision 0113, SIGO-843).
//!
//! All procedures execute locally inside `sigo-daemon` (and via `herdr-core` RPCs) and
//! NEVER spawn or wake the on-demand `sigo-runtime` process.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use herdr_client::error::CoreError;
use herdr_client::layout::{
    CreateTerminalPlacement, HERDR_APP_DOC_NAME, LayoutEditOutcome, LayoutIntent, StartedTerminal,
    edit_layout_document, layout_ids, layout_shows_terminal, space_places,
    validate_layout_document,
};
use herdr_client::session::CoreSession;
use herdr_client::types::{
    Terminal as CoreTerminal, TerminalListParams, TerminalRunParams, TerminalState,
};
use prost::Message as _;
use rusqlite::params;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sigo_protocol::terminals::v1::{
    AgentLimitEntry, AgentLimitState, AgentLimitWindow, AgentLimitWindowKind,
    AgentPresetAvailability, EnterWorktreeRequest, EnterWorktreeResponse,
    GetAgentAvailabilityRequest, GetAgentAvailabilityResponse, GetAgentLimitsRequest,
    GetAgentLimitsResponse, GetWorktreeCatalogRequest, GetWorktreeCatalogResponse,
    RemoveScratchRequest, RemoveScratchResponse, ScratchTerminalRef, SummonScratchRequest,
    SummonScratchResponse, WorktreeBranchPlanKind, WorktreeCatalogCheckout, WorktreeCatalogKind,
    WorktreeIntent, WorktreeIntentKind, WorktreeSource, WorktreeSpaceRef, enter_worktree_request,
    summon_scratch_request,
};
use sigo_protocol::{
    DOMAIN_CODE_AGENT_AVAILABILITY_UNKNOWN, DOMAIN_CODE_CONTROL_DENIED,
    DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_INVALID_BRANCH, DOMAIN_CODE_INVALID_REQUEST,
    DOMAIN_CODE_INVALID_WORKTREE, DOMAIN_CODE_LAYOUT_UNAVAILABLE, DOMAIN_CODE_OUTCOME_UNKNOWN,
    DOMAIN_CODE_OUTSIDE_ROOT, DOMAIN_CODE_TERMINAL_UNAVAILABLE,
    DOMAIN_CODE_WORKTREE_CATALOG_UNAVAILABLE, DOMAIN_CODE_WORKTREE_EXISTS,
    DOMAIN_CODE_WORKTREE_FAILED, DOMAIN_CODE_WORKTREE_OPEN_FAILED,
    DOMAIN_CODE_WORKTREE_SOURCE_CHANGED, DOMAIN_CODE_WORKTREE_SPAWN_FAILED,
    DOMAIN_CODE_WORKTREE_STATE_CHANGED, METHOD_WORKTREE_ENTER,
    METHOD_WORKTREE_GET_AGENT_AVAILABILITY, METHOD_WORKTREE_GET_AGENT_LIMITS,
    METHOD_WORKTREE_GET_CATALOG, METHOD_WORKTREE_REMOVE_SCRATCH, METHOD_WORKTREE_SUMMON_SCRATCH,
};
use sigo_rpc::{RpcServer, StatusCode, Trailer};
use sigo_store::open_query_only_existing;
use tokio::process::Command;
use tokio::sync::{Mutex, watch};

use crate::access::SessionCaller;
use crate::agents::projection::AgentProjectionManager;
use crate::layout::{LayoutManager, VersionedSnapshot};
use crate::peer::PeerCredentials;
use crate::rpc_server::DaemonRpcState;
use crate::streams::TerminalStreamManager;

const HERDR_SPACE_LABEL: &str = "herdr.space";
const HERDR_TAB_LABEL: &str = "herdr.tab";
const HERDR_SEEN_LABEL: &str = "herdr.seen";
const SCRATCH_LABEL: &str = "sigo.scratch";

const MAX_ID_LEN: usize = 256;
const MAX_PATH_LEN: usize = 4096;
const MAX_BRANCH_LEN: usize = 255;

const GIT_READ_TIMEOUT: Duration = Duration::from_secs(5);
const GIT_ADD_TIMEOUT: Duration = Duration::from_secs(60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const SCRATCH_SUMMON_TIMEOUT: Duration = Duration::from_secs(15);
const SCRATCH_CLEANUP_TIMEOUT: Duration = Duration::from_secs(10);
const BACKGROUND_DISCOVERY_INTERVAL: Duration = Duration::from_secs(30);
const AGY_INTERVAL: Duration = Duration::from_secs(5 * 60);

const GIT_HARDENING: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "diff.external=",
    "-c",
    "core.pager=cat",
];

const PROBE_MARKER: &str = "sigo-host-runtime:";
const HOST_RUNTIME_DISCOVERY_COMMAND: &str = concat!(
    "exec /bin/sh -c '",
    "export AGY_CLI_DISABLE_AUTO_UPDATE=true\n",
    "probe() {\n",
    "  id=$1; status_args=$2; shift 2; p=\n",
    "  for b in \"$@\"; do\n",
    "    c=$(command -v \"$b\" 2>/dev/null) || continue\n",
    "    case $c in /*) p=$c; break;; esac\n",
    "  done\n",
    "  v=; s=not_found\n",
    "  if [ -n \"$p\" ]; then\n",
    "    v=$(\"$p\" --version </dev/null 2>/dev/null | head -n 1 | tr -d \"\\t\\r\")\n",
    "    if [ -z \"$status_args\" ] || \"$p\" $status_args </dev/null >/dev/null 2>&1; then s=ready; else s=sign_in_required; fi\n",
    "  fi\n",
    "  printf \"sigo-host-runtime:%s\\t%s\\t%s\\t%s\\n\" \"$id\" \"$p\" \"$s\" \"$v\" >&4\n",
    "}\n",
    "probe claude-code \"auth status\" claude\n",
    "probe codex \"login status\" codex\n",
    "probe antigravity \"login --status\" agy antigravity\n",
    "probe opencode \"\" opencode",
    "'",
);

const LIMITS_MARKER: &str = "sigo-agent-limits:";
const AGENT_LIMIT_FILES_SCRIPT: &str = concat!(
    "m=sigo-agent-limits:; d=\"$HOME/.sigo/agent-limits\"\n",
    "printf '\\n%sclaude\\n' \"$m\"; cat \"$d/claude-code.json\" 2>/dev/null\n",
    "printf '\\n%sclaude-unreported\\n' \"$m\"; cat \"$d/claude-code.unreported.json\" 2>/dev/null\n",
    "printf '\\n%scodex\\n' \"$m\"\n",
    "ls -d \"${CODEX_HOME:-$HOME/.codex}\"/sessions/*/*/* 2>/dev/null | sort -r | head -n 2 | while IFS= read -r day; do\n",
    "  ls -t \"$day\" 2>/dev/null | while IFS= read -r name; do\n",
    "    case $name in rollout-*.jsonl) ;; *) continue ;; esac\n",
    "    line=$(tail -c 2097152 \"$day/$name\" | grep -F '\"type\":\"token_count\"' | tail -n 1)\n",
    "    [ -n \"$line\" ] && { printf '%s\\n' \"$line\"; exit 3; }\n",
    "  done\n",
    "  [ $? -eq 3 ] && break\n",
    "done\n",
    "exit 0",
);

const AGY_USAGE_COMMAND: &str = concat!(
    "sh -c '",
    "v=$(agy --version 2>/dev/null); v=${v%% *}\n",
    "case $v in [0-9]*.[0-9]*.[0-9]*) ;; *) exit 0 ;; esac\n",
    "case $v in 0.*|1.0.*|1.1.[0-9]|1.1.10) exit 0 ;; esac\n",
    "AGY_CLI_DISABLE_AUTO_UPDATE=true exec agy -p /usage --output-format json --print-timeout 20s",
    "' >&4 2>/dev/null",
);

const AGENT_LIMIT_AGENTS: &[&str] = &["claude-code", "codex", "antigravity"];

#[derive(Clone, Debug, PartialEq, Eq)]
struct WorktreeLocation {
    common_dir: String,
    checkout: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct GitWorktreeEntry {
    path: String,
    branch: Option<String>,
    head: Option<String>,
}

#[derive(Clone, Debug)]
struct GitCatalog {
    source: WorktreeLocation,
    main: String,
    checkouts: Vec<GitWorktreeEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum BranchIntent {
    Invalid,
    Conflict(String),
    Open(String),
    ExistingBranch(String),
    NewBranch(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum PathKind {
    Missing,
    Directory,
    Other,
}

#[derive(Clone, Debug, PartialEq)]
struct ParsedLimitWindow {
    kind: AgentLimitWindowKind,
    label: Option<String>,
    used_percent: f64,
    resets_at_ms: Option<i64>,
}

#[derive(Clone, Debug, PartialEq)]
enum ParsedLimitReading {
    None,
    Unreported {
        reported_at_ms: i64,
    },
    Reported {
        reported_at_ms: i64,
        windows: Vec<ParsedLimitWindow>,
    },
}

#[derive(Clone, Debug)]
struct AgyCacheEntry {
    queried_at: Instant,
    reading: Option<ParsedLimitReading>,
    stopped: bool,
}

#[derive(Clone, Debug)]
struct LocalAvailabilityCache {
    availability: GetAgentAvailabilityResponse,
    last_background_refresh: Option<Instant>,
}

type ScratchInFlightOutcome = Result<SummonScratchResponse, Trailer>;
type ScratchInFlightMap =
    HashMap<(String, String), watch::Receiver<Option<ScratchInFlightOutcome>>>;

/// Shared Worktree, Scratch, Agent availability, and local Agent limits service owned by `sigo-daemon`.
#[derive(Clone)]
pub struct WorktreeManager {
    state_dir: PathBuf,
    streams: TerminalStreamManager,
    agents: AgentProjectionManager,
    layout: LayoutManager,
    enter_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    uncertain_launches: Arc<Mutex<HashSet<(String, String)>>>,
    scratch_in_flight: Arc<Mutex<ScratchInFlightMap>>,
    local_availability: Arc<Mutex<Option<LocalAvailabilityCache>>>,
    remembered_availability: Arc<Mutex<HashMap<String, GetAgentAvailabilityResponse>>>,
    agy_cache: Arc<Mutex<HashMap<String, AgyCacheEntry>>>,
}

impl WorktreeManager {
    pub fn new(
        state_dir: PathBuf,
        streams: TerminalStreamManager,
        agents: AgentProjectionManager,
        layout: LayoutManager,
    ) -> Self {
        Self {
            state_dir,
            streams,
            agents,
            layout,
            enter_locks: Arc::new(Mutex::new(HashMap::new())),
            uncertain_launches: Arc::new(Mutex::new(HashSet::new())),
            scratch_in_flight: Arc::new(Mutex::new(HashMap::new())),
            local_availability: Arc::new(Mutex::new(None)),
            remembered_availability: Arc::new(Mutex::new(HashMap::new())),
            agy_cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    async fn core_enter_lock(&self, core_id: &str) -> Arc<Mutex<()>> {
        let mut guard = self.enter_locks.lock().await;
        guard
            .entry(core_id.to_owned())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    /// Handles `WorktreeService/GetWorktreeCatalog`.
    pub async fn get_worktree_catalog(
        &self,
        req: GetWorktreeCatalogRequest,
    ) -> Result<GetWorktreeCatalogResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        validate_id(&req.space_id, "space_id")?;
        if let Some(ref src) = req.source {
            validate_path(&src.common_dir, "source.common_dir")?;
            validate_path(&src.checkout, "source.checkout")?;
        }
        if let Some(ref branch) = req.branch
            && (branch.is_empty() || branch.len() > MAX_BRANCH_LEN)
        {
            return Err(invalid_req("Invalid branch."));
        }

        let Some((_, session)) = self.streams.find_core_session(&req.core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        let snapshot = read_layout_doc(&session).await.map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_CATALOG_UNAVAILABLE,
                "Could not read layout document.",
            )
        })?;
        let cwds = self.collect_terminal_cwds(&req.core_id, &session).await;
        let places = space_places(snapshot.value.as_ref(), &cwds);
        let Some(source_cwd) = places.get(&req.space_id) else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_CATALOG_UNAVAILABLE,
                "Space checkout unavailable.",
            ));
        };

        let source = git_location(source_cwd).await.map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_CATALOG_UNAVAILABLE,
                "Could not inspect repository checkout.",
            )
        })?;

        if let Some(expected) = req.source {
            let matches = source.as_ref().is_some_and(|s| {
                s.common_dir == expected.common_dir && s.checkout == expected.checkout
            });
            if !matches {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    DOMAIN_CODE_WORKTREE_SOURCE_CHANGED,
                    "The source checkout changed.",
                ));
            }
        }

        let Some(source) = source else {
            return Ok(GetWorktreeCatalogResponse {
                kind: WorktreeCatalogKind::NotGit as i32,
                source: None,
                main: String::new(),
                checkouts: Vec::new(),
                intent: None,
            });
        };

        let catalog = read_git_catalog(&source).await.map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_CATALOG_UNAVAILABLE,
                "Could not list repository worktrees.",
            )
        })?;

        let (intent, existing_spaces) = if let Some(ref branch) = req.branch {
            let computed = compute_branch_intent(&catalog, branch).await.map_err(|_| {
                Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_WORKTREE_CATALOG_UNAVAILABLE,
                    "Could not resolve branch intent.",
                )
            })?;
            (Some(branch_intent_to_proto(&computed)), HashMap::new())
        } else {
            let paths: HashSet<String> = catalog.checkouts.iter().map(|c| c.path.clone()).collect();
            let found = find_spaces_for_checkouts(
                snapshot.value.as_ref(),
                &places,
                &source.common_dir,
                &paths,
            )
            .await;
            (None, found)
        };

        let checkouts = catalog
            .checkouts
            .into_iter()
            .map(|entry| {
                let space = existing_spaces.get(&entry.path).map(|(id, name)| {
                    let display = name
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned)
                        .unwrap_or_else(|| path_basename(&entry.path));
                    WorktreeSpaceRef {
                        id: id.clone(),
                        name: display,
                    }
                });
                WorktreeCatalogCheckout {
                    path: entry.path,
                    branch: entry.branch,
                    head: entry.head,
                    space,
                }
            })
            .collect();

        Ok(GetWorktreeCatalogResponse {
            kind: WorktreeCatalogKind::Repository as i32,
            source: Some(WorktreeSource {
                common_dir: catalog.source.common_dir,
                checkout: catalog.source.checkout,
            }),
            main: catalog.main,
            checkouts,
            intent,
        })
    }

    /// Handles `WorktreeService/EnterWorktree`.
    pub async fn enter_worktree(
        &self,
        req: EnterWorktreeRequest,
        may_control: bool,
    ) -> Result<EnterWorktreeResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        validate_id(&req.space_id, "space_id")?;
        let Some(source_proto) = req.source else {
            return Err(invalid_req("Missing source."));
        };
        validate_path(&source_proto.common_dir, "source.common_dir")?;
        validate_path(&source_proto.checkout, "source.checkout")?;
        let source = WorktreeLocation {
            common_dir: source_proto.common_dir,
            checkout: source_proto.checkout,
        };
        let Some(choice) = req.choice else {
            return Err(invalid_req("Missing choice."));
        };
        match &choice {
            enter_worktree_request::Choice::Open(open) => {
                validate_path(&open.path, "choice.open.path")?;
            }
            enter_worktree_request::Choice::Branch(br) => {
                if br.branch.is_empty() || br.branch.len() > MAX_BRANCH_LEN {
                    return Err(invalid_req("Invalid branch."));
                }
                let Some(ref expected) = br.expected else {
                    return Err(invalid_req("Missing choice.branch.expected."));
                };
                validate_path(&expected.path, "choice.branch.expected.path")?;
                let plan_kind = WorktreeBranchPlanKind::try_from(expected.kind)
                    .unwrap_or(WorktreeBranchPlanKind::Unspecified);
                if plan_kind == WorktreeBranchPlanKind::Unspecified {
                    return Err(invalid_req("Invalid choice.branch.expected.kind."));
                }
            }
        }

        let Some((_, session)) = self.streams.find_core_session(&req.core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        let lock = self.core_enter_lock(&req.core_id).await;
        let _guard = lock.lock().await;

        let initial_snapshot = read_layout_doc(&session).await.map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                "Could not read layout document.",
            )
        })?;
        let initial_cwds = self.collect_terminal_cwds(&req.core_id, &session).await;
        let initial_places = space_places(initial_snapshot.value.as_ref(), &initial_cwds);
        let Some(source_cwd) = initial_places.get(&req.space_id) else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                "Space checkout unavailable.",
            ));
        };
        let current = git_location(source_cwd).await.map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                "Could not inspect source checkout.",
            )
        })?;
        if current.as_ref() != Some(&source) {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_WORKTREE_SOURCE_CHANGED,
                "The source checkout changed.",
            ));
        }

        let catalog = read_git_catalog(&source).await.map_err(|_| {
            Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                "Could not read repository worktree catalog.",
            )
        })?;

        let target_path = match choice {
            enter_worktree_request::Choice::Open(open) => {
                if catalog.checkouts.iter().any(|c| c.path == open.path) {
                    open.path
                } else {
                    return Err(Trailer::error(
                        StatusCode::FailedPrecondition,
                        DOMAIN_CODE_INVALID_WORKTREE,
                        "This checkout is no longer available.",
                    ));
                }
            }
            enter_worktree_request::Choice::Branch(br) => {
                let expected = br.expected.unwrap();
                let expected_kind = WorktreeBranchPlanKind::try_from(expected.kind)
                    .unwrap_or(WorktreeBranchPlanKind::Unspecified);
                if expected_kind != WorktreeBranchPlanKind::Open && !may_control {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_CONTROL_DENIED,
                        "Control permission is required to create a worktree.",
                    ));
                }
                resolve_or_create_branch_checkout(
                    &catalog,
                    &br.branch,
                    expected_kind,
                    &expected.path,
                    may_control,
                )
                .await?
            }
        };

        let id = deterministic_worktree_intent_id(&req.core_id, &source.common_dir, &target_path);
        let ids = layout_ids(&id);
        let launch_key = (req.core_id.clone(), id.clone());

        for _attempt in 0..5 {
            let snapshot = read_layout_doc(&session).await.map_err(|_| {
                Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                    "Could not read layout document.",
                )
            })?;
            let cwds = self.collect_terminal_cwds(&req.core_id, &session).await;
            let places = space_places(snapshot.value.as_ref(), &cwds);
            let mut single_path = HashSet::new();
            single_path.insert(target_path.clone());
            let existing = find_spaces_for_checkouts(
                snapshot.value.as_ref(),
                &places,
                &source.common_dir,
                &single_path,
            )
            .await;

            let verified = verify_git_checkout(&source, &target_path)
                .await
                .map_err(|_| {
                    Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                        "Could not verify checkout.",
                    )
                })?;
            let Some(verified_path) = verified else {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    DOMAIN_CODE_INVALID_WORKTREE,
                    "This checkout is no longer available.",
                ));
            };

            let matched_space_id = if verified_path == source.checkout
                && layout_has_space(snapshot.value.as_ref(), &req.space_id)
            {
                Some(req.space_id.clone())
            } else {
                existing.get(&verified_path).map(|(sid, _)| sid.clone())
            };

            if let Some(existing_space_id) = matched_space_id {
                self.uncertain_launches.lock().await.remove(&launch_key);
                return build_enter_response(existing_space_id, verified_path, &snapshot);
            }

            if !may_control {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    DOMAIN_CODE_CONTROL_DENIED,
                    "Control permission is required to open a worktree Space.",
                ));
            }

            let recovered = recover_worktree_terminal(
                &session,
                snapshot.value.as_ref(),
                &ids.space_id,
                &ids.tab_id,
                &verified_path,
            )
            .await?;

            let (address, adopted) = if let Some(addr) = recovered {
                (addr, true)
            } else {
                if self.uncertain_launches.lock().await.contains(&launch_key) {
                    return Err(Trailer::error(
                        StatusCode::DeadlineExceeded,
                        DOMAIN_CODE_OUTCOME_UNKNOWN,
                        "Worktree terminal launch outcome is uncertain.",
                    ));
                }
                let mut labels = BTreeMap::new();
                labels.insert(HERDR_SPACE_LABEL.to_owned(), ids.space_id.clone());
                labels.insert(HERDR_TAB_LABEL.to_owned(), ids.tab_id.clone());
                labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());
                let params = TerminalRunParams {
                    argv: Some(vec![login_shell(), "-l".to_owned()]),
                    cwd: Some(verified_path.clone()),
                    labels: Some(labels),
                    keep: Some(false),
                    no_parent: Some(true),
                    no_notify: Some(true),
                    ..Default::default()
                };
                match session.terminal_run(params).await {
                    Ok(res) => (res.address, false),
                    Err(err) if err.is_write_outcome_unknown() => {
                        self.uncertain_launches
                            .lock()
                            .await
                            .insert(launch_key.clone());
                        return Err(Trailer::error(
                            StatusCode::DeadlineExceeded,
                            DOMAIN_CODE_OUTCOME_UNKNOWN,
                            "Worktree terminal launch outcome is unknown.",
                        ));
                    }
                    Err(CoreError::Rpc(ref rpc_err)) if rpc_err.kind.as_str() == "spawn_failed" => {
                        return Err(Trailer::error(
                            StatusCode::Unavailable,
                            DOMAIN_CODE_WORKTREE_SPAWN_FAILED,
                            "Could not start worktree shell.",
                        ));
                    }
                    Err(_) => {
                        return Err(Trailer::error(
                            StatusCode::Unavailable,
                            DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                            "Could not open worktree.",
                        ));
                    }
                }
            };

            let started = StartedTerminal {
                address: address.clone(),
                cwd: Some(verified_path.clone()),
            };
            let intent = LayoutIntent::CreateTerminal {
                id: id.clone(),
                placement: CreateTerminalPlacement::Space {
                    name: None,
                    folder: Some(verified_path.clone()),
                },
                name: None,
            };
            let edited = edit_layout_document(
                snapshot.version,
                snapshot.value.as_ref(),
                snapshot.version,
                &intent,
                Some(&started),
            );
            let Some(after_doc) = edited.after else {
                if !adopted {
                    reclaim_terminal(&session, &address).await;
                }
                if matches!(edited.outcome, LayoutEditOutcome::Conflict) {
                    continue;
                }
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    DOMAIN_CODE_INVALID_WORKTREE,
                    "Could not place worktree Space.",
                ));
            };

            match session
                .doc_set(HERDR_APP_DOC_NAME, snapshot.version, after_doc.clone())
                .await
            {
                Ok(res) => {
                    let committed = VersionedSnapshot {
                        version: res.version,
                        value: Some(after_doc),
                    };
                    self.layout.notify(&req.core_id, committed.clone()).await;
                    self.uncertain_launches.lock().await.remove(&launch_key);
                    return build_enter_response(ids.space_id, verified_path, &committed);
                }
                Err(err) if err.is_conflict() => {
                    if !adopted {
                        reclaim_terminal(&session, &address).await;
                    }
                    continue;
                }
                Err(err) if err.is_write_outcome_unknown() => {
                    return Err(Trailer::error(
                        StatusCode::DeadlineExceeded,
                        DOMAIN_CODE_OUTCOME_UNKNOWN,
                        "Worktree layout commit outcome is unknown.",
                    ));
                }
                Err(_) => {
                    if !adopted {
                        reclaim_terminal(&session, &address).await;
                    }
                    return Err(Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                        "Could not commit worktree Space.",
                    ));
                }
            }
        }

        Err(Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_LAYOUT_UNAVAILABLE,
            "Layout kept changing while opening worktree.",
        ))
    }

    /// Handles `WorktreeService/GetAgentAvailability` locally without waking `sigo-runtime`.
    pub async fn get_agent_availability(
        &self,
        req: GetAgentAvailabilityRequest,
        may_control: bool,
    ) -> Result<GetAgentAvailabilityResponse, Trailer> {
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_CONTROL_DENIED,
                "Control permission is required to check agent availability.",
            ));
        }
        validate_id(&req.core_id, "core_id")?;

        let target = if let Some((_, session)) = self.streams.find_core_session(&req.core_id).await
        {
            Some((session, None))
        } else {
            let mut found = None;
            for (host_core_id, _, session) in self.streams.list_core_sessions().await {
                if let Ok(machines) = session.machine_list().await
                    && let Some(machine) =
                        crate::layout::select_machine_by_id(&machines.machines, &req.core_id)
                {
                    if machine.state == herdr_client::types::MachineState::Connected
                        && !self
                            .streams
                            .is_machine_blocked(&host_core_id, &machine.name)
                    {
                        found = Some((session, Some(machine.name.clone())));
                    }
                    break;
                }
            }
            found
        };

        let Some((session, remote_machine)) = target else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        if let Some(machine_name) = remote_machine {
            if let Some(fresh) = probe_remote_agent_availability(&session, &machine_name).await {
                self.remembered_availability
                    .lock()
                    .await
                    .insert(req.core_id, fresh);
                return Ok(fresh);
            }
            if let Some(last_known) = self
                .remembered_availability
                .lock()
                .await
                .get(&req.core_id)
                .cloned()
            {
                return Ok(last_known);
            }
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_AGENT_AVAILABILITY_UNKNOWN,
                "Could not determine coding agent availability.",
            ));
        }

        // Fast path: return cached local discovery immediately and refresh in background (throttled 30s).
        {
            let mut guard = self.local_availability.lock().await;
            if let Some(ref mut cached) = *guard {
                let now = Instant::now();
                let should_refresh = cached.last_background_refresh.is_none_or(|at| {
                    now.saturating_duration_since(at) >= BACKGROUND_DISCOVERY_INTERVAL
                });
                if should_refresh {
                    cached.last_background_refresh = Some(now);
                    let cache = Arc::clone(&self.local_availability);
                    let remembered = Arc::clone(&self.remembered_availability);
                    let core_id = req.core_id.clone();
                    tokio::spawn(async move {
                        if let Some(fresh) = probe_local_agent_availability().await {
                            let mut g = cache.lock().await;
                            *g = Some(LocalAvailabilityCache {
                                availability: fresh,
                                last_background_refresh: Some(Instant::now()),
                            });
                            drop(g);
                            remembered.lock().await.insert(core_id, fresh);
                        }
                    });
                }
                return Ok(cached.availability);
            }
        }

        if let Some(fresh) = probe_local_agent_availability().await {
            *self.local_availability.lock().await = Some(LocalAvailabilityCache {
                availability: fresh,
                last_background_refresh: Some(Instant::now()),
            });
            self.remembered_availability
                .lock()
                .await
                .insert(req.core_id, fresh);
            return Ok(fresh);
        }

        if let Some(last_known) = self
            .remembered_availability
            .lock()
            .await
            .get(&req.core_id)
            .cloned()
        {
            return Ok(last_known);
        }

        Err(Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_AGENT_AVAILABILITY_UNKNOWN,
            "Could not determine coding agent availability.",
        ))
    }

    /// Handles `WorktreeService/GetAgentLimits` locally in `sigo-daemon` with ZERO `sigo-runtime` wakeups.
    pub async fn get_agent_limits(
        &self,
        req: GetAgentLimitsRequest,
    ) -> Result<GetAgentLimitsResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        if req.agents.len() > AGENT_LIMIT_AGENTS.len() {
            return Err(invalid_req("Too many agents requested."));
        }
        let requested_agents: Vec<&'static str> = if req.agents.is_empty() {
            AGENT_LIMIT_AGENTS.to_vec()
        } else {
            let mut out = Vec::with_capacity(req.agents.len());
            for agent in &req.agents {
                match agent.as_str() {
                    "claude-code" => out.push("claude-code"),
                    "codex" => out.push("codex"),
                    "antigravity" => out.push("antigravity"),
                    _ => {
                        return Err(invalid_req(format!(
                            "Unknown agent limit target `{agent}`."
                        )));
                    }
                }
            }
            out
        };

        let Some((_, session)) = self.streams.find_core_session(&req.core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        let want_files = requested_agents
            .iter()
            .any(|&a| a == "claude-code" || a == "codex");
        let want_agy = requested_agents.contains(&"antigravity");

        let files_fut = async {
            if !want_files {
                return None;
            }
            let stdout = exec_for_limits(
                &session,
                &[
                    "/bin/sh".to_owned(),
                    "-c".to_owned(),
                    AGENT_LIMIT_FILES_SCRIPT.to_owned(),
                ],
                10,
            )
            .await?;
            Some(read_agent_limit_files(&stdout))
        };

        let agy_fut = async {
            if !want_agy {
                return None;
            }
            self.read_agy_limits(&req.core_id, &session).await
        };

        let (files_res, agy_res) = tokio::join!(files_fut, agy_fut);
        let now_ms = now_unix_ms();

        let mut entries = Vec::new();
        for agent in requested_agents {
            let raw = match agent {
                "claude-code" => files_res.as_ref().map(|(c, _)| c.clone()),
                "codex" => files_res.as_ref().map(|(_, cx)| cx.clone()),
                "antigravity" => agy_res.clone(),
                _ => None,
            };
            let Some(reading) = raw else {
                continue;
            };
            let current = with_resets(reading, now_ms);
            let final_reading = match read_local_bot_exhaustion(&self.state_dir, agent, now_ms) {
                Some(exhaustion) => with_bot_exhaustion(current, exhaustion),
                None => current,
            };
            entries.push(limit_reading_to_proto(agent, final_reading));
        }

        Ok(GetAgentLimitsResponse { entries })
    }

    async fn read_agy_limits(
        &self,
        core_id: &str,
        session: &CoreSession,
    ) -> Option<ParsedLimitReading> {
        let earlier = {
            let guard = self.agy_cache.lock().await;
            if let Some(prev) = guard.get(core_id) {
                if prev.stopped || prev.queried_at.elapsed() < AGY_INTERVAL {
                    return prev.reading.clone();
                }
                prev.reading.clone()
            } else {
                None
            }
        };

        let argv = target_login_argv(AGY_USAGE_COMMAND);
        let stdout = exec_for_limits(session, &argv, 30).await;
        let now_ms = now_unix_ms();

        let (reading, stopped) = match stdout {
            None => (earlier, false),
            Some(text) => match read_agy_usage(&text, now_ms) {
                AgyUsageParse::ModelTurn => {
                    (Some(earlier.unwrap_or(ParsedLimitReading::None)), true)
                }
                AgyUsageParse::Reading(r) => (Some(r), false),
                AgyUsageParse::Absent => (Some(earlier.unwrap_or(ParsedLimitReading::None)), false),
            },
        };

        self.agy_cache.lock().await.insert(
            core_id.to_owned(),
            AgyCacheEntry {
                queried_at: Instant::now(),
                reading: reading.clone(),
                stopped,
            },
        );
        reading
    }

    /// Handles `WorktreeService/SummonScratch`.
    pub async fn summon_scratch(
        &self,
        req: SummonScratchRequest,
        environment_id: &str,
        may_control: bool,
    ) -> Result<SummonScratchResponse, Trailer> {
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_CONTROL_DENIED,
                "Control permission is required to summon Scratch.",
            ));
        }
        let Some(target) = req.target else {
            return Err(invalid_req("Missing Scratch summon target."));
        };

        match target {
            summon_scratch_request::Target::Terminal(term_target) => {
                let Some(reference) = term_target.reference else {
                    return Err(invalid_req("Missing terminal reference."));
                };
                validate_scratch_ref(&reference)?;
                if reference.environment_id != environment_id {
                    return Err(terminal_unavailable());
                }
                let Some((_, session)) = self.streams.find_core_session(&reference.core_id).await
                else {
                    return Err(terminal_unavailable());
                };
                let cwd = resolve_terminal_cwd(&session, &reference.address)
                    .await
                    .ok_or_else(terminal_unavailable)?;
                self.summon_for_cwd(environment_id, &reference.core_id, &session, &cwd)
                    .await
            }
            summon_scratch_request::Target::File(file_target) => {
                validate_id(&file_target.environment_id, "environment_id")?;
                validate_id(&file_target.core_id, "core_id")?;
                if !is_valid_absolute_file_path(&file_target.path) {
                    return Err(invalid_req("Invalid absolute file path."));
                }
                if file_target.environment_id != environment_id {
                    return Err(terminal_unavailable());
                }
                let Some((_, session)) = self.streams.find_core_session(&file_target.core_id).await
                else {
                    return Err(terminal_unavailable());
                };
                if !authorize_file_pane_target(&session, &file_target.path).await {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_OUTSIDE_ROOT,
                        "File path is outside authorized roots.",
                    ));
                }
                let parent_dir = parent_directory_of_file(&file_target.path);
                self.summon_for_cwd(environment_id, &file_target.core_id, &session, &parent_dir)
                    .await
            }
            summon_scratch_request::Target::Space(space_target) => {
                validate_id(&space_target.environment_id, "environment_id")?;
                validate_id(&space_target.core_id, "core_id")?;
                validate_id(&space_target.space_id, "space_id")?;
                if space_target.environment_id != environment_id {
                    return Err(terminal_unavailable());
                }
                let Some((_, session)) =
                    self.streams.find_core_session(&space_target.core_id).await
                else {
                    return Err(terminal_unavailable());
                };
                let cwd = self
                    .resolve_space_cwd(&space_target.core_id, &session, &space_target.space_id)
                    .await
                    .ok_or_else(terminal_unavailable)?;
                self.summon_for_cwd(environment_id, &space_target.core_id, &session, &cwd)
                    .await
            }
        }
    }

    async fn summon_for_cwd(
        &self,
        environment_id: &str,
        core_id: &str,
        session: &CoreSession,
        cwd: &str,
    ) -> Result<SummonScratchResponse, Trailer> {
        let (root_path, name) = resolve_local_scratch_root(cwd)
            .await
            .ok_or_else(terminal_unavailable)?;
        let key = (core_id.to_owned(), root_path.clone());

        // Coalesce concurrent summons targeting the same `(core_id, canonical_root)`.
        let existing_rx = {
            let guard = self.scratch_in_flight.lock().await;
            guard.get(&key).cloned()
        };
        if let Some(mut rx) = existing_rx {
            let _ = rx.wait_for(|v| v.is_some()).await;
            if let Some(outcome) = rx.borrow().clone() {
                return outcome;
            }
            return Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Scratch summon cancelled.",
            ));
        }

        let (tx, rx) = watch::channel::<Option<ScratchInFlightOutcome>>(None);
        {
            let mut guard = self.scratch_in_flight.lock().await;
            if let Some(mut race_rx) = guard.get(&key).cloned() {
                drop(guard);
                let _ = race_rx.wait_for(|v| v.is_some()).await;
                return race_rx.borrow().clone().unwrap_or_else(|| {
                    Err(Trailer::error(
                        StatusCode::Unavailable,
                        DOMAIN_CODE_CORE_UNAVAILABLE,
                        "Scratch summon cancelled.",
                    ))
                });
            }
            guard.insert(key.clone(), rx);
        }

        let outcome =
            summon_resolved_scratch(environment_id, core_id, session, &root_path, &name).await;
        let _ = tx.send(Some(outcome.clone()));
        self.scratch_in_flight.lock().await.remove(&key);
        outcome
    }

    /// Handles `WorktreeService/RemoveScratch`.
    pub async fn remove_scratch(
        &self,
        req: RemoveScratchRequest,
        environment_id: &str,
        may_control: bool,
    ) -> Result<RemoveScratchResponse, Trailer> {
        if !may_control {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                DOMAIN_CODE_CONTROL_DENIED,
                "Control permission is required to remove Scratch.",
            ));
        }
        let Some(reference) = req.reference else {
            return Err(invalid_req("Missing terminal reference."));
        };
        validate_scratch_ref(&reference)?;
        if reference.environment_id != environment_id {
            return Err(terminal_unavailable());
        }
        let Some((_, session)) = self.streams.find_core_session(&reference.core_id).await else {
            return Err(terminal_unavailable());
        };

        let term = match session.terminal_get(&reference.address).await {
            Ok(t) => t,
            Err(CoreError::Rpc(ref rpc_err)) if rpc_err.is_not_found() => {
                return Err(terminal_unavailable());
            }
            Err(err) if err.is_write_outcome_unknown() => {
                return Err(Trailer::error(
                    StatusCode::DeadlineExceeded,
                    DOMAIN_CODE_OUTCOME_UNKNOWN,
                    "Scratch terminal lookup outcome is unknown.",
                ));
            }
            Err(_) => {
                return Err(Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_CORE_UNAVAILABLE,
                    "Core unavailable.",
                ));
            }
        };

        let has_scratch_label = term
            .labels
            .get(SCRATCH_LABEL)
            .is_some_and(|v| !v.is_empty());
        if !has_scratch_label {
            return Err(terminal_unavailable());
        }

        match kill_and_rm_terminal(&session, &reference.address).await {
            Ok(()) => Ok(RemoveScratchResponse { removed: true }),
            Err(err) if err.is_write_outcome_unknown() => Err(Trailer::error(
                StatusCode::DeadlineExceeded,
                DOMAIN_CODE_OUTCOME_UNKNOWN,
                "Scratch terminal removal outcome is unknown.",
            )),
            Err(_) => Err(Trailer::error(
                StatusCode::Unavailable,
                DOMAIN_CODE_CORE_UNAVAILABLE,
                "Could not remove Scratch terminal.",
            )),
        }
    }

    async fn collect_terminal_cwds(
        &self,
        core_id: &str,
        session: &CoreSession,
    ) -> HashMap<String, String> {
        let mut cwds = self.agents.terminal_cwds(core_id);
        if let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
        {
            for term in list.terminals {
                if term.state != TerminalState::Live {
                    continue;
                }
                if let Some(cwd) = terminal_effective_cwd(&term) {
                    cwds.entry(term.address).or_insert(cwd);
                }
            }
        }
        cwds
    }

    async fn resolve_space_cwd(
        &self,
        core_id: &str,
        session: &CoreSession,
        space_id: &str,
    ) -> Option<String> {
        let snapshot = read_layout_doc(session).await.ok()?;
        let doc = snapshot.value.as_ref()?;
        let space = doc
            .get("spaces")?
            .as_array()?
            .iter()
            .find(|sp| sp.get("id").and_then(Value::as_str) == Some(space_id))?;

        let cwds = self.collect_terminal_cwds(core_id, session).await;
        let places = space_places(Some(doc), &cwds);
        if let Some(place) = places.get(space_id) {
            return Some(place.clone());
        }

        // Fallback: query `terminal.get` on terminals referenced in this Space.
        for addr in collect_space_terminals(space) {
            if let Some(cwd) = resolve_terminal_cwd(session, &addr).await {
                return Some(cwd);
            }
        }
        None
    }
}

/// Registers `WorktreeService` handlers on an `RpcServer` for a Local owner peer.
pub fn register_worktree_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    peer: PeerCredentials,
) {
    register_worktree_handlers_for_caller(server, state, SessionCaller::Local(peer));
}

/// Registers `WorktreeService` handlers on an `RpcServer` for either a Local owner
/// or a Trusted Relay device caller.
pub fn register_worktree_handlers_for_caller(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_WORKTREE_GET_CATALOG, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = GetWorktreeCatalogRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_req(format!("Invalid GetWorktreeCatalogRequest: {err}"))
                })?;
                let resp = state.worktree.get_worktree_catalog(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes_to_completion(METHOD_WORKTREE_ENTER, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = EnterWorktreeRequest::decode(body.as_slice())
                    .map_err(|err| invalid_req(format!("Invalid EnterWorktreeRequest: {err}")))?;
                let may_control = caller.is_local_owner() || state.allow_remote_writes;
                let resp = state.worktree.enter_worktree(req, may_control).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_WORKTREE_GET_AGENT_AVAILABILITY, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = GetAgentAvailabilityRequest::decode(body.as_slice()).map_err(|err| {
                    invalid_req(format!("Invalid GetAgentAvailabilityRequest: {err}"))
                })?;
                let may_control = caller.is_local_owner() || state.allow_remote_writes;
                let resp = state
                    .worktree
                    .get_agent_availability(req, may_control)
                    .await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes(METHOD_WORKTREE_GET_AGENT_LIMITS, move |body, _ctx| {
            let state = Arc::clone(&state);
            let caller = caller.clone();
            async move {
                caller.require_workbench_access(&state.access)?;
                let req = GetAgentLimitsRequest::decode(body.as_slice())
                    .map_err(|err| invalid_req(format!("Invalid GetAgentLimitsRequest: {err}")))?;
                let resp = state.worktree.get_agent_limits(req).await?;
                Ok(resp.encode_to_vec())
            }
        });
    }

    {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        server.handle_unary_bytes_to_completion(
            METHOD_WORKTREE_SUMMON_SCRATCH,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_workbench_access(&state.access)?;
                    let req = SummonScratchRequest::decode(body.as_slice()).map_err(|err| {
                        invalid_req(format!("Invalid SummonScratchRequest: {err}"))
                    })?;
                    let may_control = caller.is_local_owner() || state.allow_remote_writes;
                    let env_id = state.environment_id();
                    let resp = state
                        .worktree
                        .summon_scratch(req, &env_id, may_control)
                        .await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }

    {
        let state = Arc::clone(&state);
        server.handle_unary_bytes_to_completion(
            METHOD_WORKTREE_REMOVE_SCRATCH,
            move |body, _ctx| {
                let state = Arc::clone(&state);
                let caller = caller.clone();
                async move {
                    caller.require_workbench_access(&state.access)?;
                    let req = RemoveScratchRequest::decode(body.as_slice()).map_err(|err| {
                        invalid_req(format!("Invalid RemoveScratchRequest: {err}"))
                    })?;
                    let may_control = caller.is_local_owner() || state.allow_remote_writes;
                    let env_id = state.environment_id();
                    let resp = state
                        .worktree
                        .remove_scratch(req, &env_id, may_control)
                        .await?;
                    Ok(resp.encode_to_vec())
                }
            },
        );
    }
}

// ---------------------------------------------------------------------------
// Public helpers shared with `layout.rs` (hardened repo projection & worktree creation)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct ProjectedRepoWorktree {
    path: String,
    branch: Option<String>,
    head: Option<String>,
}

#[derive(Serialize)]
struct ProjectedRepoCheckout {
    path: String,
    branch: Option<String>,
    head: Option<String>,
    behind: Option<u64>,
    linked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectedRepository {
    common_dir: String,
    branch: Option<String>,
    head: Option<String>,
    behind: Option<u64>,
    worktrees: Vec<ProjectedRepoWorktree>,
    checkout: ProjectedRepoCheckout,
}

type GitMetadataToken = (String, u128, u64);

pub type SpaceRepositoryFingerprint = Vec<(String, String, Vec<GitMetadataToken>)>;

/// Computes a lightweight `.git` metadata fingerprint for all Spaces in `doc` using only
/// filesystem `stat()`/`read_to_string()` calls (zero `git` subprocesses).
///
/// Used by `LayoutService/WatchLayout` to skip redundant `git worktree list` polls when neither
/// Space places nor repository `.git` metadata changed, preventing idle subprocess churn and
/// matching the TS watcher's `.git`-triggered recomputation semantics.
pub fn space_repositories_fingerprint(
    doc: Option<&Value>,
    terminal_cwds: &HashMap<String, String>,
) -> SpaceRepositoryFingerprint {
    let Some(spaces) = doc.and_then(|d| d.get("spaces")).and_then(Value::as_array) else {
        return Vec::new();
    };
    let places = space_places(doc, terminal_cwds);
    let mut entries = Vec::with_capacity(spaces.len());
    for space in spaces {
        let Some(space_id) = space.get("id").and_then(Value::as_str) else {
            continue;
        };
        let place = places.get(space_id).cloned().unwrap_or_default();
        let meta = if place.is_empty() {
            Vec::new()
        } else {
            git_metadata_fingerprint(Path::new(&place))
        };
        entries.push((space_id.to_owned(), place, meta));
    }
    entries
}

fn stat_token(path: &Path) -> Option<(u128, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    Some((mtime, meta.len()))
}

fn resolve_git_dirs_fast(place: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut cur = Some(place);
    while let Some(dir) = cur {
        let dot_git = dir.join(".git");
        if let Ok(meta) = std::fs::metadata(&dot_git) {
            if meta.is_dir() {
                return Some((dot_git.clone(), dot_git));
            }
            if meta.is_file()
                && let Ok(content) = std::fs::read_to_string(&dot_git)
                && let Some(raw) = content
                    .lines()
                    .next()
                    .and_then(|line| line.strip_prefix("gitdir:"))
            {
                let target = raw.trim();
                let git_dir = if Path::new(target).is_absolute() {
                    PathBuf::from(target)
                } else {
                    dir.join(target)
                };
                let common_dir = std::fs::read_to_string(git_dir.join("commondir"))
                    .ok()
                    .map(|c| {
                        let trimmed = c.trim();
                        if Path::new(trimmed).is_absolute() {
                            PathBuf::from(trimmed)
                        } else {
                            git_dir.join(trimmed)
                        }
                    })
                    .unwrap_or_else(|| git_dir.clone());
                return Some((git_dir, common_dir));
            }
        }
        cur = dir.parent();
    }
    None
}

fn record_stat(out: &mut Vec<GitMetadataToken>, label: String, path: &Path) {
    if let Some((mtime, len)) = stat_token(path) {
        out.push((label, mtime, len));
    }
}

fn git_metadata_fingerprint(place: &Path) -> Vec<GitMetadataToken> {
    let Some((git_dir, common_dir)) = resolve_git_dirs_fast(place) else {
        return Vec::new();
    };
    let mut out = Vec::new();

    let head_path = git_dir.join("HEAD");
    record_stat(&mut out, "HEAD".to_owned(), &head_path);
    if let Ok(head_text) = std::fs::read_to_string(&head_path) {
        let head_line = head_text.lines().next().unwrap_or("").trim();
        out.push((format!("HEAD:val:{head_line}"), 0, 0));
        if let Some(ref_name) = head_line.strip_prefix("ref:") {
            let trimmed = ref_name.trim();
            let ref_path = common_dir.join(trimmed);
            record_stat(&mut out, format!("ref:{trimmed}"), &ref_path);
            if let Ok(ref_val) = std::fs::read_to_string(&ref_path) {
                out.push((format!("ref:val:{}", ref_val.trim()), 0, 0));
            }
        }
    }

    for rel in [
        "packed-refs",
        "FETCH_HEAD",
        "logs/HEAD",
        "refs/heads",
        "refs/remotes",
        "worktrees",
    ] {
        record_stat(&mut out, rel.to_owned(), &common_dir.join(rel));
    }

    if let Ok(read_dir) = std::fs::read_dir(common_dir.join("worktrees")) {
        let mut names: Vec<String> = read_dir
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        names.sort();
        for name in names {
            let wt_head = common_dir.join("worktrees").join(&name).join("HEAD");
            record_stat(&mut out, format!("wt:{name}"), &wt_head);
        }
    }
    out
}

/// Projects per-Space repository metadata (ADR-0009, SIGO-198) for `LayoutService/ReadLayout`.
///
/// Returns `(repositories_json, pending_repositories)` matching `projectSpaceRepositories` in TS.
pub async fn project_space_repositories(
    doc: Option<&Value>,
    terminal_cwds: &HashMap<String, String>,
) -> (HashMap<String, String>, Vec<String>) {
    let Some(spaces) = doc.and_then(|d| d.get("spaces")).and_then(Value::as_array) else {
        return (HashMap::new(), Vec::new());
    };
    let places = space_places(doc, terminal_cwds);
    let mut by_place: HashMap<String, Option<String>> = HashMap::new();
    let mut repositories_json = HashMap::new();
    let mut pending = Vec::new();

    for space in spaces {
        let Some(space_id) = space.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(place) = places.get(space_id) else {
            pending.push(space_id.to_owned());
            continue;
        };
        if !by_place.contains_key(place) {
            let computed = compute_repository_projection_json(place).await;
            by_place.insert(place.clone(), computed);
        }
        if let Some(Some(json_str)) = by_place.get(place) {
            repositories_json.insert(space_id.to_owned(), json_str.clone());
        }
    }

    (repositories_json, pending)
}

async fn compute_repository_projection_json(place: &str) -> Option<String> {
    let location = git_location(place).await.ok()??;
    let entries = git_worktree_list(&location.common_dir).await.ok()?;
    let main = entries.first()?;

    let main_behind = if main.branch.is_some() {
        git_behind_count(&location.common_dir).await
    } else {
        None
    };
    let main_head = if main.branch.is_none() {
        main.head.as_deref().map(short_sha)
    } else {
        None
    };

    let worktrees: Vec<ProjectedRepoWorktree> = entries
        .iter()
        .map(|wt| ProjectedRepoWorktree {
            path: wt.path.clone(),
            branch: wt.branch.clone(),
            head: wt.head.as_deref().map(short_sha),
        })
        .collect();

    let matching_wt = entries
        .iter()
        .find(|wt| same_root_or_canonical(&wt.path, &location.checkout));
    let (checkout_branch, checkout_head) = if let Some(wt) = matching_wt {
        let head = if wt.branch.is_some() {
            None
        } else {
            wt.head.as_deref().map(short_sha)
        };
        (wt.branch.clone(), head)
    } else {
        let branch = git_symbolic_branch(&location.checkout).await;
        let head = if branch.is_some() {
            None
        } else {
            git_short_head(&location.checkout).await
        };
        (branch, head)
    };

    let checkout_behind = if same_root_or_canonical(&main.path, &location.checkout) {
        main_behind
    } else {
        git_behind_count(&location.checkout).await
    };

    let main_dot_git = Path::new(&location.checkout).join(".git");
    let linked = Path::new(&location.common_dir) != main_dot_git;

    let projection = ProjectedRepository {
        common_dir: location.common_dir,
        branch: main.branch.clone(),
        head: main_head,
        behind: main_behind,
        worktrees,
        checkout: ProjectedRepoCheckout {
            path: location.checkout,
            branch: checkout_branch,
            head: checkout_head,
            behind: checkout_behind,
            linked,
        },
    };
    serde_json::to_string(&projection).ok()
}

/// Hardened worktree creation for `LayoutService/EditLayout` (`create-terminal` with `new_worktree`).
///
/// Mirrors `contexts/environment/src/infrastructure/worktree-add.ts`:
/// - Always resolves target next to the MAIN worktree (`worktrees[0]`), even when `base_dir` is a linked worktree.
/// - Blocks repo hooks (`core.hooksPath=/dev/null`), fsmonitor, repo-scoped filter drivers, and submodule recursion.
/// - Treats an existing worktree at `target` on the same `branch` as idempotent success.
pub async fn add_new_worktree(
    base_dir: &str,
    name: &str,
    branch: &str,
) -> Result<String, &'static str> {
    if name.is_empty()
        || name.len() > 32
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err("invalid_worktree_name");
    }

    let entries = git_worktree_list(base_dir)
        .await
        .map_err(|_| "worktree_failed")?;
    let main = entries.first().ok_or("worktree_failed")?;
    let main_canonical = canonicalize_path(&main.path).unwrap_or_else(|_| main.path.clone());
    let main_path = Path::new(&main_canonical);
    let main_name = main_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("worktree_failed")?;
    let parent = main_path.parent().ok_or("worktree_failed")?;
    let target = parent
        .join(format!("{main_name}.worktrees"))
        .join(name)
        .to_string_lossy()
        .into_owned();

    // Idempotent retry if the target directory is already a worktree of this repo on the same branch.
    for wt in &entries {
        if same_root_or_canonical(&wt.path, &target) {
            return if wt.branch.as_deref() == Some(branch) {
                Ok(canonicalize_path(&wt.path).unwrap_or_else(|_| wt.path.clone()))
            } else {
                Err("worktree_exists")
            };
        }
    }

    if !git_valid_branch(branch, base_dir)
        .await
        .map_err(|_| "worktree_failed")?
    {
        return Err("invalid_branch");
    }

    if Path::new(&target).exists() {
        return Err("worktree_exists");
    }

    if git_has_local_branch(branch, base_dir)
        .await
        .map_err(|_| "worktree_failed")?
    {
        return Err("worktree_exists");
    }

    if !checkout_worktree(base_dir, &target, branch, true).await {
        return Err("worktree_failed");
    }

    Ok(canonicalize_path(&target).unwrap_or(target))
}

// ---------------------------------------------------------------------------
// Hardened Git primitives
// ---------------------------------------------------------------------------

struct GitOutput {
    ok: bool,
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
}

async fn run_hardened_git(args: &[&str], cwd: &str, timeout: Duration) -> Result<GitOutput, ()> {
    let mut cmd = Command::new("git");
    cmd.args(GIT_HARDENING)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(key);
        }
    }
    cmd.env("LC_ALL", "C")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0");

    let output = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    Ok(GitOutput {
        ok: output.status.success(),
        exit_code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

async fn git_location(place: &str) -> Result<Option<WorktreeLocation>, ()> {
    if !Path::new(place).is_absolute() {
        return Err(());
    }
    let top = run_hardened_git(&["rev-parse", "--show-toplevel"], place, GIT_READ_TIMEOUT).await?;
    if !top.ok {
        if top.exit_code == Some(128)
            && (top.stderr.starts_with("fatal: not a git repository")
                || top
                    .stderr
                    .starts_with("fatal: this operation must be run in a work tree"))
        {
            return Ok(None);
        }
        return Err(());
    }
    let checkout_raw = top.stdout.trim_end_matches('\n');
    let common = run_hardened_git(
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        place,
        GIT_READ_TIMEOUT,
    )
    .await?;
    if !common.ok {
        return Err(());
    }
    let common_raw = common.stdout.trim_end_matches('\n');
    if !Path::new(checkout_raw).is_absolute() || !Path::new(common_raw).is_absolute() {
        return Err(());
    }
    let checkout = canonicalize_path(checkout_raw).map_err(|_| ())?;
    let common_dir = canonicalize_path(common_raw).map_err(|_| ())?;
    Ok(Some(WorktreeLocation {
        common_dir,
        checkout,
    }))
}

async fn git_worktree_list(cwd: &str) -> Result<Vec<GitWorktreeEntry>, ()> {
    let out = run_hardened_git(
        &["worktree", "list", "--porcelain", "-z"],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await?;
    if out.ok {
        return Ok(parse_worktree_list_z(&out.stdout));
    }
    if out.exit_code == Some(129) {
        let legacy =
            run_hardened_git(&["worktree", "list", "--porcelain"], cwd, GIT_READ_TIMEOUT).await?;
        if legacy.ok {
            return Ok(parse_worktree_list_lines(&legacy.stdout));
        }
    }
    Err(())
}

fn parse_worktree_list_z(output: &str) -> Vec<GitWorktreeEntry> {
    let mut worktrees = Vec::new();
    let mut current: Option<GitWorktreeEntry> = None;
    let mut prunable = false;

    for field in output.split('\0') {
        if field.is_empty() {
            if let Some(entry) = current.take()
                && !prunable
            {
                worktrees.push(entry);
            }
            prunable = false;
            continue;
        }
        apply_worktree_porcelain_field(field, &mut current, &mut prunable);
    }
    if let Some(entry) = current.take()
        && !prunable
    {
        worktrees.push(entry);
    }
    worktrees
}

fn parse_worktree_list_lines(output: &str) -> Vec<GitWorktreeEntry> {
    let mut worktrees = Vec::new();
    let mut current: Option<GitWorktreeEntry> = None;
    let mut prunable = false;

    for raw in output.split('\n') {
        let field = raw.strip_suffix('\r').unwrap_or(raw);
        if field.is_empty() {
            if let Some(entry) = current.take()
                && !prunable
            {
                worktrees.push(entry);
            }
            prunable = false;
            continue;
        }
        apply_worktree_porcelain_field(field, &mut current, &mut prunable);
    }
    if let Some(entry) = current.take()
        && !prunable
    {
        worktrees.push(entry);
    }
    worktrees
}

fn apply_worktree_porcelain_field(
    field: &str,
    current: &mut Option<GitWorktreeEntry>,
    prunable: &mut bool,
) {
    let (key, value) = match field.find(' ') {
        Some(idx) => (&field[..idx], &field[idx + 1..]),
        None => (field, ""),
    };
    if key == "worktree" {
        *current = Some(GitWorktreeEntry {
            path: value.to_owned(),
            branch: None,
            head: None,
        });
        return;
    }
    let Some(entry) = current.as_mut() else {
        return;
    };
    match key {
        "branch" => {
            let trimmed = value.strip_prefix("refs/heads/").unwrap_or(value);
            entry.branch = (!trimmed.is_empty()).then(|| trimmed.to_owned());
        }
        "HEAD" => {
            entry.head = (!value.is_empty()).then(|| value.to_owned());
        }
        "prunable" => {
            *prunable = true;
        }
        _ => {}
    }
}

async fn git_valid_branch(branch: &str, cwd: &str) -> Result<bool, ()> {
    let out = run_hardened_git(
        &["check-ref-format", "--branch", branch],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await?;
    if out.ok {
        return Ok(out.stdout.trim_end_matches('\n') == branch);
    }
    if out.exit_code == Some(128) {
        return Ok(false);
    }
    Err(())
}

async fn git_has_local_branch(branch: &str, cwd: &str) -> Result<bool, ()> {
    let ref_name = format!("refs/heads/{branch}");
    let out = run_hardened_git(
        &["show-ref", "--verify", "--quiet", &ref_name],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await?;
    if out.ok {
        return Ok(true);
    }
    if out.exit_code == Some(1) {
        return Ok(false);
    }
    Err(())
}

async fn git_behind_count(cwd: &str) -> Option<u64> {
    let out = run_hardened_git(
        &["rev-list", "--count", "HEAD..@{upstream}"],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await
    .ok()?;
    if !out.ok {
        return None;
    }
    out.stdout.trim().parse::<u64>().ok()
}

async fn git_symbolic_branch(cwd: &str) -> Option<String> {
    let out = run_hardened_git(
        &["symbolic-ref", "-q", "--short", "HEAD"],
        cwd,
        GIT_READ_TIMEOUT,
    )
    .await
    .ok()?;
    if !out.ok {
        return None;
    }
    let trimmed = out.stdout.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

async fn git_short_head(cwd: &str) -> Option<String> {
    let out = run_hardened_git(&["rev-parse", "--short=7", "HEAD"], cwd, GIT_READ_TIMEOUT)
        .await
        .ok()?;
    if !out.ok {
        return None;
    }
    let trimmed = out.stdout.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn untrusted_filter_overrides(listing: &str) -> Option<Vec<String>> {
    let mut drivers = HashSet::new();
    let fields: Vec<&str> = listing.split('\0').collect();
    let mut i = 0;
    while i + 1 < fields.len() {
        let scope = fields[i];
        let key = fields[i + 1].split('\n').next().unwrap_or("");
        i += 2;
        if matches!(scope, "system" | "global" | "command") {
            continue;
        }
        let lower = key.to_ascii_lowercase();
        if !lower.starts_with("filter.") {
            continue;
        }
        let Some(dot) = key.rfind('.') else {
            continue;
        };
        if dot <= "filter".len() {
            continue;
        }
        let driver = &key["filter.".len()..dot];
        if driver.contains('=') {
            return None;
        }
        drivers.insert(driver.to_owned());
    }
    let mut out = Vec::with_capacity(drivers.len() * 8);
    let mut sorted: Vec<String> = drivers.into_iter().collect();
    sorted.sort();
    for driver in sorted {
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.smudge="));
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.clean="));
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.process="));
        out.push("-c".to_owned());
        out.push(format!("filter.{driver}.required=false"));
    }
    Some(out)
}

async fn checkout_worktree(base: &str, target: &str, branch: &str, create_branch: bool) -> bool {
    let Ok(cfg) = run_hardened_git(
        &["config", "--show-scope", "--list", "-z"],
        base,
        GIT_READ_TIMEOUT,
    )
    .await
    else {
        return false;
    };
    if !cfg.ok {
        return false;
    }
    let Some(filter_overrides) = untrusted_filter_overrides(&cfg.stdout) else {
        return false;
    };

    let mut args: Vec<String> = filter_overrides;
    args.push("-c".to_owned());
    args.push("submodule.recurse=false".to_owned());
    args.push("-c".to_owned());
    args.push("gc.auto=0".to_owned());
    args.push("worktree".to_owned());
    args.push("add".to_owned());
    args.push("--quiet".to_owned());
    if create_branch {
        args.push("-b".to_owned());
        args.push(branch.to_owned());
    } else {
        args.push("--no-guess-remote".to_owned());
    }
    args.push("--".to_owned());
    args.push(target.to_owned());
    args.push(if create_branch {
        "HEAD".to_owned()
    } else {
        branch.to_owned()
    });

    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run_hardened_git(&refs, base, GIT_ADD_TIMEOUT)
        .await
        .is_ok_and(|out| out.ok)
}

async fn verify_git_checkout(source: &WorktreeLocation, path: &str) -> Result<Option<String>, ()> {
    if local_path_kind(path)? != PathKind::Directory {
        return Ok(None);
    }
    let found = git_location(path).await?;
    let canonical = canonicalize_path(path).map_err(|_| ())?;
    if let Some(loc) = found
        && loc.common_dir == source.common_dir
        && loc.checkout == canonical
    {
        return Ok(Some(loc.checkout));
    }
    Ok(None)
}

async fn read_git_catalog(source: &WorktreeLocation) -> Result<GitCatalog, ()> {
    let entries = git_worktree_list(&source.checkout).await?;
    let main_raw = entries.first().ok_or(())?.path.clone();
    let mut checkouts = Vec::new();
    for entry in entries {
        if let Some(verified) = verify_git_checkout(source, &entry.path).await? {
            checkouts.push(GitWorktreeEntry {
                path: verified,
                branch: entry.branch,
                head: entry.head.as_deref().map(short_sha),
            });
        }
    }
    if !checkouts.iter().any(|c| c.path == source.checkout) {
        return Err(());
    }
    let main = canonicalize_path(&main_raw).map_err(|_| ())?;
    Ok(GitCatalog {
        source: source.clone(),
        main,
        checkouts,
    })
}

async fn compute_branch_intent(catalog: &GitCatalog, branch: &str) -> Result<BranchIntent, ()> {
    let name = branch.replace('/', "+");
    if name.starts_with('-') || name.len() > 255 || name.contains('\\') {
        return Ok(BranchIntent::Invalid);
    }
    let base = &catalog.source.checkout;
    if !git_valid_branch(branch, base).await? {
        return Ok(BranchIntent::Invalid);
    }
    if let Some(existing) = catalog
        .checkouts
        .iter()
        .find(|entry| entry.branch.as_deref() == Some(branch))
    {
        return Ok(BranchIntent::Open(existing.path.clone()));
    }
    let main_path = Path::new(&catalog.main);
    let main_name = main_path.file_name().and_then(|s| s.to_str()).ok_or(())?;
    let parent = main_path
        .parent()
        .ok_or(())?
        .join(format!("{main_name}.worktrees"));
    let target = parent.join(&name);
    let parent_str = parent.to_string_lossy().into_owned();
    let target_str = target.to_string_lossy().into_owned();

    let parent_kind = local_path_kind(&parent_str)?;
    if parent_kind == PathKind::Other
        || (parent_kind == PathKind::Directory
            && local_path_kind(&target_str)? != PathKind::Missing)
    {
        return Ok(BranchIntent::Conflict(target_str));
    }
    if git_has_local_branch(branch, base).await? {
        Ok(BranchIntent::ExistingBranch(target_str))
    } else {
        Ok(BranchIntent::NewBranch(target_str))
    }
}

async fn resolve_or_create_branch_checkout(
    catalog: &GitCatalog,
    branch: &str,
    expected_kind: WorktreeBranchPlanKind,
    expected_path: &str,
    may_control: bool,
) -> Result<String, Trailer> {
    let intent = compute_branch_intent(catalog, branch).await.map_err(|_| {
        Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_WORKTREE_OPEN_FAILED,
            "Could not evaluate branch intent.",
        )
    })?;

    let (target_path, create_branch) = match intent {
        BranchIntent::Invalid => {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_INVALID_BRANCH,
                "Invalid Git branch name.",
            ));
        }
        BranchIntent::Conflict(_) => {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_WORKTREE_EXISTS,
                "The target directory already exists.",
            ));
        }
        BranchIntent::Open(path) => {
            return if path == expected_path {
                Ok(path)
            } else {
                Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    DOMAIN_CODE_WORKTREE_STATE_CHANGED,
                    "This branch changed.",
                ))
            };
        }
        BranchIntent::ExistingBranch(path) => {
            if expected_kind != WorktreeBranchPlanKind::ExistingBranch || path != expected_path {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    DOMAIN_CODE_WORKTREE_STATE_CHANGED,
                    "This branch changed.",
                ));
            }
            (path, false)
        }
        BranchIntent::NewBranch(path) => {
            if expected_kind != WorktreeBranchPlanKind::NewBranch || path != expected_path {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    DOMAIN_CODE_WORKTREE_STATE_CHANGED,
                    "This branch changed.",
                ));
            }
            (path, true)
        }
    };

    if !may_control {
        return Err(Trailer::error(
            StatusCode::PermissionDenied,
            DOMAIN_CODE_CONTROL_DENIED,
            "Control permission is required to create a worktree.",
        ));
    }

    let _ = checkout_worktree(
        &catalog.source.checkout,
        &target_path,
        branch,
        create_branch,
    )
    .await;

    // Re-read after git returns (even if timed out or another client raced to add the same branch).
    let after = read_git_catalog(&catalog.source).await.map_err(|_| {
        Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_WORKTREE_OPEN_FAILED,
            "Could not re-read worktree catalog.",
        )
    })?;
    let next = compute_branch_intent(&after, branch).await.map_err(|_| {
        Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_WORKTREE_OPEN_FAILED,
            "Could not verify created worktree.",
        )
    })?;
    match next {
        BranchIntent::Open(path) if path == target_path => Ok(path),
        BranchIntent::Open(_) => Err(Trailer::error(
            StatusCode::FailedPrecondition,
            DOMAIN_CODE_WORKTREE_STATE_CHANGED,
            "This branch changed.",
        )),
        BranchIntent::Conflict(_) => Err(Trailer::error(
            StatusCode::FailedPrecondition,
            DOMAIN_CODE_WORKTREE_EXISTS,
            "The target directory already exists.",
        )),
        _ => Err(Trailer::error(
            StatusCode::FailedPrecondition,
            DOMAIN_CODE_WORKTREE_FAILED,
            "Git could not create the checkout.",
        )),
    }
}

async fn find_spaces_for_checkouts(
    doc: Option<&Value>,
    places: &HashMap<String, String>,
    common_dir: &str,
    paths: &HashSet<String>,
) -> HashMap<String, (String, Option<String>)> {
    let mut found = HashMap::new();
    let Some(spaces) = doc.and_then(|d| d.get("spaces")).and_then(Value::as_array) else {
        return found;
    };
    for space in spaces {
        let Some(space_id) = space.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(cwd) = places.get(space_id) else {
            continue;
        };
        if let Ok(Some(loc)) = git_location(cwd).await
            && loc.common_dir == common_dir
            && paths.contains(&loc.checkout)
            && !found.contains_key(&loc.checkout)
        {
            let name = space
                .get("name")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            found.insert(loc.checkout, (space_id.to_owned(), name));
        }
    }
    found
}

fn layout_has_space(doc: Option<&Value>, space_id: &str) -> bool {
    doc.and_then(|d| d.get("spaces"))
        .and_then(Value::as_array)
        .is_some_and(|spaces| {
            spaces
                .iter()
                .any(|sp| sp.get("id").and_then(Value::as_str) == Some(space_id))
        })
}

async fn recover_worktree_terminal(
    session: &CoreSession,
    doc: Option<&Value>,
    space_id: &str,
    tab_id: &str,
    cwd: &str,
) -> Result<Option<String>, Trailer> {
    let list = session
        .terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        })
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::DeadlineExceeded,
                DOMAIN_CODE_OUTCOME_UNKNOWN,
                "Could not verify worktree terminal directory.",
            )
        })?;
    let matches: Vec<&CoreTerminal> = list
        .terminals
        .iter()
        .filter(|t| {
            t.labels.get(HERDR_SPACE_LABEL).map(String::as_str) == Some(space_id)
                && t.labels.get(HERDR_TAB_LABEL).map(String::as_str) == Some(tab_id)
        })
        .collect();
    if matches.is_empty() {
        return Ok(None);
    }
    if matches.len() != 1 {
        return Err(Trailer::error(
            StatusCode::DeadlineExceeded,
            DOMAIN_CODE_OUTCOME_UNKNOWN,
            "Ambiguous worktree terminal recovery state.",
        ));
    }
    let matched = matches[0];
    let shown = doc.is_some_and(|d| layout_shows_terminal(d, &matched.address));
    if matched.state != TerminalState::Live || matched.cwd != cwd || shown {
        return Err(Trailer::error(
            StatusCode::DeadlineExceeded,
            DOMAIN_CODE_OUTCOME_UNKNOWN,
            "Uncertain worktree terminal recovery state.",
        ));
    }
    Ok(Some(matched.address.clone()))
}

fn deterministic_worktree_intent_id(core_id: &str, common_dir: &str, path: &str) -> String {
    let payload = serde_json::to_string(&[core_id, common_dir, path]).unwrap_or_default();
    let digest = Sha256::digest(payload.as_bytes());
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    format!(
        "{}-{}-8{}-8{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[13..16],
        &hex[17..20],
        &hex[20..32]
    )
}

fn build_enter_response(
    space_id: String,
    checkout: String,
    snapshot: &VersionedSnapshot,
) -> Result<EnterWorktreeResponse, Trailer> {
    let snapshot_value_json = match &snapshot.value {
        Some(v) => Some(serde_json::to_string(v).map_err(|_| {
            Trailer::error(
                StatusCode::Internal,
                DOMAIN_CODE_WORKTREE_OPEN_FAILED,
                "Failed to serialize layout snapshot.",
            )
        })?),
        None => None,
    };
    Ok(EnterWorktreeResponse {
        space_id,
        checkout,
        snapshot_version: snapshot.version,
        snapshot_value_json,
    })
}

fn branch_intent_to_proto(intent: &BranchIntent) -> WorktreeIntent {
    match intent {
        BranchIntent::Invalid => WorktreeIntent {
            kind: WorktreeIntentKind::Invalid as i32,
            path: None,
        },
        BranchIntent::Conflict(path) => WorktreeIntent {
            kind: WorktreeIntentKind::Conflict as i32,
            path: Some(path.clone()),
        },
        BranchIntent::Open(path) => WorktreeIntent {
            kind: WorktreeIntentKind::Open as i32,
            path: Some(path.clone()),
        },
        BranchIntent::ExistingBranch(path) => WorktreeIntent {
            kind: WorktreeIntentKind::ExistingBranch as i32,
            path: Some(path.clone()),
        },
        BranchIntent::NewBranch(path) => WorktreeIntent {
            kind: WorktreeIntentKind::NewBranch as i32,
            path: Some(path.clone()),
        },
    }
}

// ---------------------------------------------------------------------------
// Agent availability (ADR-0057)
// ---------------------------------------------------------------------------

async fn probe_local_agent_availability() -> Option<GetAgentAvailabilityResponse> {
    let shell = login_shell();
    let stdout = run_login_shell_fd4(&shell, HOST_RUNTIME_DISCOVERY_COMMAND, PROBE_TIMEOUT).await?;
    Some(parse_agent_availability_output(&stdout))
}

async fn probe_remote_agent_availability(
    session: &CoreSession,
    machine_name: &str,
) -> Option<GetAgentAvailabilityResponse> {
    let argv = target_login_argv(HOST_RUNTIME_DISCOVERY_COMMAND);
    let timeout_secs = PROBE_TIMEOUT.as_secs().max(1) as u32;
    let res = session
        .machine_exec(
            &argv,
            None,
            Some(machine_name),
            Some(timeout_secs),
            Some(PROBE_TIMEOUT + Duration::from_secs(1)),
        )
        .await
        .ok()?;
    if res.timed_out || res.code != Some(0) {
        return None;
    }
    let decoded = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &res.stdout)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .unwrap_or(res.stdout);
    Some(parse_agent_availability_output(&decoded))
}

async fn run_login_shell_fd4(shell: &str, command: &str, timeout: Duration) -> Option<String> {
    let output = tokio::time::timeout(
        timeout,
        Command::new("/bin/sh")
            .args([
                "-c",
                r#"exec 4>&1; exec "$0" -l -c "$1" </dev/null >/dev/null 2>&1"#,
                shell,
                command,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn parse_agent_availability_output(output: &str) -> GetAgentAvailabilityResponse {
    let mut found: HashMap<&str, bool> = HashMap::new();
    for line in output.lines() {
        let trimmed = line.strip_suffix('\r').unwrap_or(line);
        let Some(rest) = trimmed.strip_prefix(PROBE_MARKER) else {
            continue;
        };
        let mut parts = rest.split('\t');
        let id = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("");
        let status = parts.next().unwrap_or("");
        if id.is_empty() || !path.starts_with('/') {
            continue;
        }
        if matches!(status, "ready" | "sign_in_required") {
            found.insert(id, true);
        }
    }

    let status_of = |id: &str| {
        if found.get(id).copied().unwrap_or(false) {
            AgentPresetAvailability::Available as i32
        } else {
            AgentPresetAvailability::Missing as i32
        }
    };

    GetAgentAvailabilityResponse {
        claude: status_of("claude-code"),
        codex: status_of("codex"),
        opencode: status_of("opencode"),
        antigravity: status_of("antigravity"),
    }
}

// ---------------------------------------------------------------------------
// Local Agent limits (ADR-0053, zero Runtime wakeups)
// ---------------------------------------------------------------------------

fn target_login_argv(command: &str) -> Vec<String> {
    vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        r#"exec 4>&1; exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1"#.to_owned(),
        "sigo-agent".to_owned(),
        command.to_owned(),
    ]
}

async fn exec_for_limits(
    session: &CoreSession,
    argv: &[String],
    timeout_secs: u32,
) -> Option<String> {
    match session
        .machine_exec(
            argv,
            None,
            None,
            Some(timeout_secs),
            Some(Duration::from_secs(u64::from(timeout_secs) + 5)),
        )
        .await
    {
        Ok(res) if res.code == Some(0) && !res.timed_out && !res.truncated => {
            let decoded = BASE64_STANDARD
                .decode(res.stdout.trim())
                .ok()
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
            decoded.or(Some(res.stdout))
        }
        Ok(_) => None,
        Err(CoreError::Rpc(_)) => {
            // Protocol fixture cores may not implement `machine.exec`; fall back to direct local execution.
            let (program, args) = argv.split_first()?;
            let out = tokio::time::timeout(
                Duration::from_secs(u64::from(timeout_secs)),
                Command::new(program)
                    .args(args)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .output(),
            )
            .await
            .ok()?
            .ok()?;
            out.status
                .success()
                .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
        }
        Err(_) => None,
    }
}

fn read_agent_limit_files(stdout: &str) -> (ParsedLimitReading, ParsedLimitReading) {
    let sections = split_limit_sections(stdout);
    let mut claude_candidates: Vec<ParsedLimitReading> = Vec::new();
    for key in ["claude", "claude-unreported"] {
        if let Some(text) = sections.get(key)
            && !text.is_empty()
            && let Some(parsed) = read_claude_limit_file(text)
        {
            claude_candidates.push(parsed);
        }
    }
    claude_candidates.sort_by_key(|a| std::cmp::Reverse(reading_reported_at(a)));
    let claude = claude_candidates
        .into_iter()
        .next()
        .unwrap_or(ParsedLimitReading::None);

    let codex = sections
        .get("codex")
        .and_then(|text| text.lines().find(|l| !l.trim().is_empty()))
        .map(read_codex_limit_line)
        .unwrap_or(ParsedLimitReading::None);

    (claude, codex)
}

fn split_limit_sections(stdout: &str) -> HashMap<String, String> {
    let mut found = HashMap::new();
    let delimiter = format!("\n{LIMITS_MARKER}");
    for part in stdout.split(&delimiter).skip(1) {
        if let Some(nl) = part.find('\n') {
            found.insert(part[..nl].to_owned(), part[nl + 1..].to_owned());
        } else {
            found.insert(part.to_owned(), String::new());
        }
    }
    found
}

fn read_claude_limit_file(text: &str) -> Option<ParsedLimitReading> {
    let nl = text.find('\n')?;
    let seconds: i64 = text[..nl].trim().parse().ok()?;
    if seconds <= 0 {
        return None;
    }
    let json: Value = serde_json::from_str(&text[nl + 1..]).ok()?;
    let obj = json.as_object()?;
    let reported_at_ms = seconds.saturating_mul(1000);

    let Some(limits) = obj.get("rate_limits").and_then(Value::as_object) else {
        let duration = obj
            .get("cost")
            .and_then(Value::as_object)
            .and_then(|c| c.get("total_api_duration_ms"))
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        return if duration > 0.0 {
            Some(ParsedLimitReading::Unreported { reported_at_ms })
        } else {
            None
        };
    };

    let mut windows = Vec::new();
    for (kind, key) in [
        (AgentLimitWindowKind::Session, "five_hour"),
        (AgentLimitWindowKind::Weekly, "seven_day"),
    ] {
        if let Some(win) = limits.get(key).and_then(Value::as_object)
            && let Some(used) = win
                .get("used_percentage")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
        {
            let resets_at_ms = win
                .get("resets_at")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| (v * 1000.0).round() as i64);
            windows.push(ParsedLimitWindow {
                kind,
                label: None,
                used_percent: clamp_percent(used),
                resets_at_ms,
            });
        }
    }
    Some(ParsedLimitReading::Reported {
        reported_at_ms,
        windows,
    })
}

fn read_codex_limit_line(line: &str) -> ParsedLimitReading {
    let Ok(json) = serde_json::from_str::<Value>(line) else {
        return ParsedLimitReading::None;
    };
    let Some(obj) = json.as_object() else {
        return ParsedLimitReading::None;
    };
    if obj.get("type").and_then(Value::as_str) != Some("event_msg") {
        return ParsedLimitReading::None;
    }
    let Some(ts_str) = obj.get("timestamp").and_then(Value::as_str) else {
        return ParsedLimitReading::None;
    };
    let Some(reported_at_ms) = parse_rfc3339_ms(ts_str) else {
        return ParsedLimitReading::None;
    };
    let Some(payload) = obj.get("payload").and_then(Value::as_object) else {
        return ParsedLimitReading::None;
    };
    if payload.get("type").and_then(Value::as_str) != Some("token_count") {
        return ParsedLimitReading::None;
    }
    let Some(limits) = payload.get("rate_limits").and_then(Value::as_object) else {
        return ParsedLimitReading::Unreported { reported_at_ms };
    };

    let mut windows = Vec::new();
    for key in ["primary", "secondary"] {
        if let Some(win) = limits.get(key).and_then(Value::as_object)
            && let Some(used) = win
                .get("used_percent")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
        {
            let minutes = win
                .get("window_minutes")
                .and_then(Value::as_i64)
                .filter(|&m| m > 0);
            let kind = match minutes {
                Some(300) => AgentLimitWindowKind::Session,
                Some(10_080) => AgentLimitWindowKind::Weekly,
                _ => AgentLimitWindowKind::Other,
            };
            let resets_at_ms = win
                .get("resets_at")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| (v * 1000.0).round() as i64);
            windows.push(ParsedLimitWindow {
                kind,
                label: None,
                used_percent: clamp_percent(used),
                resets_at_ms,
            });
        }
    }
    ParsedLimitReading::Reported {
        reported_at_ms,
        windows,
    }
}

#[derive(Debug, PartialEq)]
enum AgyUsageParse {
    ModelTurn,
    Reading(ParsedLimitReading),
    Absent,
}

fn read_agy_usage(stdout: &str, now_ms: i64) -> AgyUsageParse {
    for line in stdout.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(json) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(obj) = json.as_object() else {
            continue;
        };
        if obj.get("status").and_then(Value::as_str) != Some("SUCCESS") {
            continue;
        }
        let Some(cmd) = obj.get("command").and_then(Value::as_object) else {
            continue;
        };
        if cmd.get("name").and_then(Value::as_str) != Some("usage") {
            continue;
        }
        let Some(groups) = cmd
            .get("data")
            .and_then(Value::as_object)
            .and_then(|d| d.get("groups"))
            .and_then(Value::as_array)
        else {
            continue;
        };

        let num_turns = obj.get("num_turns").and_then(Value::as_f64).unwrap_or(0.0);
        let has_conv_id = obj
            .get("conversation_id")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
        if num_turns > 0.0 || has_conv_id {
            return AgyUsageParse::ModelTurn;
        }

        let mut windows = Vec::new();
        for group in groups {
            let Some(g_obj) = group.as_object() else {
                continue;
            };
            let Some(name) = g_obj.get("name").and_then(Value::as_str) else {
                continue;
            };
            let label = name.chars().take(200).collect::<String>();
            let Some(buckets) = g_obj.get("buckets").and_then(Value::as_array) else {
                continue;
            };
            for bucket in buckets {
                let Some(b_obj) = bucket.as_object() else {
                    continue;
                };
                if b_obj.get("disabled").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                let Some(rem) = b_obj
                    .get("remaining_fraction")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite())
                else {
                    continue;
                };
                let kind = match b_obj.get("window").and_then(Value::as_str) {
                    Some("5h") => AgentLimitWindowKind::Session,
                    Some("weekly") => AgentLimitWindowKind::Weekly,
                    _ => AgentLimitWindowKind::Other,
                };
                let resets_at_ms = b_obj
                    .get("reset_time")
                    .and_then(Value::as_str)
                    .and_then(parse_rfc3339_ms)
                    .filter(|&ms| ms > 0);
                windows.push(ParsedLimitWindow {
                    kind,
                    label: Some(label.clone()),
                    used_percent: clamp_percent(((1.0 - rem) * 100.0).round()),
                    resets_at_ms,
                });
            }
        }

        return if windows.is_empty() {
            AgyUsageParse::Reading(ParsedLimitReading::Unreported {
                reported_at_ms: now_ms,
            })
        } else {
            AgyUsageParse::Reading(ParsedLimitReading::Reported {
                reported_at_ms: now_ms,
                windows,
            })
        };
    }
    AgyUsageParse::Absent
}

fn with_resets(reading: ParsedLimitReading, now_ms: i64) -> ParsedLimitReading {
    match reading {
        ParsedLimitReading::Reported {
            reported_at_ms,
            windows,
        } => ParsedLimitReading::Reported {
            reported_at_ms,
            windows: windows
                .into_iter()
                .map(|mut w| {
                    if w.resets_at_ms.is_some_and(|r| r <= now_ms) {
                        w.used_percent = 0.0;
                    }
                    w
                })
                .collect(),
        },
        other => other,
    }
}

#[derive(Clone, Copy, Debug)]
struct BotExhaustion {
    exhausted_at_ms: i64,
    resets_at_ms: Option<i64>,
}

fn with_bot_exhaustion(
    reading: ParsedLimitReading,
    exhaustion: BotExhaustion,
) -> ParsedLimitReading {
    let reported_at = reading_reported_at(&reading);
    let mut windows = match reading {
        ParsedLimitReading::Reported { windows, .. } => windows,
        _ => Vec::new(),
    };
    if windows.iter().any(|w| w.used_percent >= 100.0) {
        return ParsedLimitReading::Reported {
            reported_at_ms: reported_at,
            windows,
        };
    }
    windows.push(ParsedLimitWindow {
        kind: AgentLimitWindowKind::Other,
        label: None,
        used_percent: 100.0,
        resets_at_ms: exhaustion.resets_at_ms,
    });
    ParsedLimitReading::Reported {
        reported_at_ms: reported_at.max(exhaustion.exhausted_at_ms),
        windows,
    }
}

/// Best-effort read-only check of an existing `model-access.sqlite` quota window without
/// ever creating a database file or waking `sigo-runtime`.
fn read_local_bot_exhaustion(state_dir: &Path, agent: &str, now_ms: i64) -> Option<BotExhaustion> {
    let db_path = state_dir.join("model-access.sqlite");
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_millis(200)).ok()?;
    let (exhausted_at_ms, resets_at_ms): (i64, Option<i64>) = conn
        .query_row(
            "SELECT exhausted_at, resets_at FROM quota_windows
             WHERE provider_kind = ?1 AND state = 'exhausted'
               AND (resets_at IS NULL OR resets_at > ?2)
             ORDER BY exhausted_at DESC LIMIT 1",
            params![agent, now_ms],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    Some(BotExhaustion {
        exhausted_at_ms,
        resets_at_ms,
    })
}

fn reading_reported_at(reading: &ParsedLimitReading) -> i64 {
    match reading {
        ParsedLimitReading::None => 0,
        ParsedLimitReading::Unreported { reported_at_ms }
        | ParsedLimitReading::Reported { reported_at_ms, .. } => *reported_at_ms,
    }
}

fn limit_reading_to_proto(agent: &str, reading: ParsedLimitReading) -> AgentLimitEntry {
    match reading {
        ParsedLimitReading::None => AgentLimitEntry {
            agent: agent.to_owned(),
            state: AgentLimitState::None as i32,
            has_reported_at: false,
            reported_at_ms: 0,
            windows: Vec::new(),
        },
        ParsedLimitReading::Unreported { reported_at_ms } => AgentLimitEntry {
            agent: agent.to_owned(),
            state: AgentLimitState::Unreported as i32,
            has_reported_at: true,
            reported_at_ms,
            windows: Vec::new(),
        },
        ParsedLimitReading::Reported {
            reported_at_ms,
            windows,
        } => AgentLimitEntry {
            agent: agent.to_owned(),
            state: AgentLimitState::Reported as i32,
            has_reported_at: true,
            reported_at_ms,
            windows: windows
                .into_iter()
                .take(32)
                .map(|w| AgentLimitWindow {
                    kind: w.kind as i32,
                    label: w.label,
                    used_percent: w.used_percent,
                    has_resets_at: w.resets_at_ms.is_some(),
                    resets_at_ms: w.resets_at_ms.unwrap_or(0),
                })
                .collect(),
        },
    }
}

fn clamp_percent(value: f64) -> f64 {
    value.clamp(0.0, 100.0)
}

/// Parses an RFC 3339 timestamp (e.g. `2026-04-19T12:34:56.789Z` or `+08:00`) to epoch ms
/// with zero external crate dependencies.
fn parse_rfc3339_ms(input: &str) -> Option<i64> {
    let s = input.trim();
    if s.len() < 20 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' || !matches!(bytes[10], b'T' | b't' | b' ') {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: u32 = s[11..13].parse().ok()?;
    if bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let minute: u32 = s[14..16].parse().ok()?;
    let second: u32 = s[17..19].parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }

    let mut idx = 19;
    let mut millis: i64 = 0;
    if idx < bytes.len() && bytes[idx] == b'.' {
        idx += 1;
        let frac_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        let frac = &s[frac_start..idx];
        if frac.is_empty() {
            return None;
        }
        let mut scale = 100i64;
        for ch in frac.bytes().take(3) {
            millis += i64::from(ch - b'0') * scale;
            scale /= 10;
        }
    }

    let tz = &s[idx..];
    let offset_secs: i64 = if tz.eq_ignore_ascii_case("Z") {
        0
    } else if tz.len() == 6 && matches!(tz.as_bytes()[0], b'+' | b'-') && tz.as_bytes()[3] == b':' {
        let sign: i64 = if tz.as_bytes()[0] == b'+' { 1 } else { -1 };
        let tz_h: i64 = tz[1..3].parse().ok()?;
        let tz_m: i64 = tz[4..6].parse().ok()?;
        if tz_h > 23 || tz_m > 59 {
            return None;
        }
        sign * (tz_h * 3600 + tz_m * 60)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day)?;
    let total_secs = days
        .checked_mul(86_400)?
        .checked_add(i64::from(hour) * 3600 + i64::from(minute) * 60 + i64::from(second))?
        .checked_sub(offset_secs)?;
    total_secs.checked_mul(1000)?.checked_add(millis)
}

/// Howard Hinnant's civil-from-days inverse algorithm (exact for proleptic Gregorian calendar).
fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
            if leap { 29 } else { 28 }
        }
        _ => return None,
    };
    if day > max_day {
        return None;
    }
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

// ---------------------------------------------------------------------------
// Scratch helpers (Decision 0113)
// ---------------------------------------------------------------------------

async fn summon_resolved_scratch(
    environment_id: &str,
    core_id: &str,
    session: &CoreSession,
    root_path: &str,
    name: &str,
) -> Result<SummonScratchResponse, Trailer> {
    let list = tokio::time::timeout(
        SCRATCH_SUMMON_TIMEOUT,
        session.terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        }),
    )
    .await
    .map_err(|_| {
        Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_CORE_UNAVAILABLE,
            "Timed out reading terminal directory.",
        )
    })?
    .map_err(|_| {
        Trailer::error(
            StatusCode::Unavailable,
            DOMAIN_CODE_CORE_UNAVAILABLE,
            "Could not read terminal directory.",
        )
    })?;

    let matches: Vec<&CoreTerminal> = list
        .terminals
        .iter()
        .filter(|t| t.labels.get(SCRATCH_LABEL).map(String::as_str) == Some(root_path))
        .collect();

    if let Some(live) = matches.iter().find(|t| t.state == TerminalState::Live) {
        return Ok(SummonScratchResponse {
            reference: Some(ScratchTerminalRef {
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                address: live.address.clone(),
            }),
            root: root_path.to_owned(),
            name: name.to_owned(),
        });
    }

    for finished in matches {
        if finished.state != TerminalState::Live {
            let _ = tokio::time::timeout(
                SCRATCH_CLEANUP_TIMEOUT,
                kill_and_rm_terminal(session, &finished.address),
            )
            .await;
        }
    }

    let mut labels = BTreeMap::new();
    labels.insert(SCRATCH_LABEL.to_owned(), root_path.to_owned());
    let params = TerminalRunParams {
        argv: Some(vec![login_shell(), "-l".to_owned()]),
        cwd: Some(root_path.to_owned()),
        labels: Some(labels),
        keep: Some(true),
        no_parent: Some(true),
        no_notify: Some(true),
        ..Default::default()
    };

    let run_res = tokio::time::timeout(SCRATCH_SUMMON_TIMEOUT, session.terminal_run(params))
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::DeadlineExceeded,
                DOMAIN_CODE_OUTCOME_UNKNOWN,
                "Scratch terminal launch timed out.",
            )
        })?
        .map_err(|err| {
            if err.is_write_outcome_unknown() {
                Trailer::error(
                    StatusCode::DeadlineExceeded,
                    DOMAIN_CODE_OUTCOME_UNKNOWN,
                    "Scratch terminal launch outcome is unknown.",
                )
            } else {
                Trailer::error(
                    StatusCode::Unavailable,
                    DOMAIN_CODE_CORE_UNAVAILABLE,
                    format!("Could not start Scratch terminal: {err}"),
                )
            }
        })?;

    Ok(SummonScratchResponse {
        reference: Some(ScratchTerminalRef {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            address: run_res.address,
        }),
        root: root_path.to_owned(),
        name: name.to_owned(),
    })
}

async fn resolve_local_scratch_root(cwd: &str) -> Option<(String, String)> {
    let real_cwd = fs::canonicalize(cwd).ok()?;
    if !real_cwd.is_dir() {
        return None;
    }
    let real_cwd_str = real_cwd.to_string_lossy().into_owned();
    if let Ok(top) = run_hardened_git(
        &["rev-parse", "--show-toplevel"],
        &real_cwd_str,
        GIT_READ_TIMEOUT,
    )
    .await
        && top.ok
    {
        let trimmed = top.stdout.trim();
        if !trimmed.is_empty() {
            let root = canonicalize_path(trimmed).unwrap_or_else(|_| trimmed.to_owned());
            let name = path_basename(&root);
            return Some((root, name));
        }
    }
    let name = path_basename(&real_cwd_str);
    Some((real_cwd_str, name))
}

async fn authorize_file_pane_target(session: &CoreSession, file_path: &str) -> bool {
    if !is_valid_absolute_file_path(file_path) {
        return false;
    }
    let canonical_target = canonical_local_file_path(file_path);

    // 1. Check pinned `{ file: { path } }` nodes in `herdr-app`.
    if let Ok(snapshot) = read_layout_doc(session).await
        && let Some(doc) = snapshot.value.as_ref()
    {
        for pinned in collect_layout_files(doc) {
            if pinned == file_path {
                return true;
            }
            if let Some(ref canon_target) = canonical_target
                && let Some(canon_pinned) = canonical_local_file_path(&pinned)
                && &canon_pinned == canon_target
            {
                return true;
            }
        }
    }

    // 2. Check whether the path lies inside any live terminal's resolved Files root.
    let target_to_check = canonical_target.as_deref().unwrap_or(file_path);
    let Ok(list) = session
        .terminal_list(TerminalListParams {
            all: Some(false),
            labels: None,
        })
        .await
    else {
        return false;
    };
    let mut seen_cwds = HashSet::new();
    for term in list.terminals {
        if term.state != TerminalState::Live {
            continue;
        }
        let Some(cwd) = terminal_effective_cwd(&term) else {
            continue;
        };
        if !seen_cwds.insert(cwd.clone()) {
            continue;
        }
        if let Some((root_path, _)) = resolve_local_scratch_root(&cwd).await
            && is_inside_root_path(&root_path, target_to_check)
        {
            return true;
        }
    }
    false
}

fn canonical_local_file_path(file_path: &str) -> Option<String> {
    if let Ok(canon) = fs::canonicalize(file_path) {
        return Some(canon.to_string_lossy().into_owned());
    }
    let path = Path::new(file_path);
    let parent = fs::canonicalize(path.parent()?).ok()?;
    let name = path.file_name()?;
    Some(parent.join(name).to_string_lossy().into_owned())
}

fn is_inside_root_path(root_path: &str, file_path: &str) -> bool {
    if file_path.contains('\0') {
        return false;
    }
    let root = Path::new(root_path);
    let file = Path::new(file_path);
    let Ok(rel) = file.strip_prefix(root) else {
        return false;
    };
    let mut has_normal = false;
    for comp in rel.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
            Component::Normal(_) => has_normal = true,
            Component::CurDir => {}
        }
    }
    has_normal
}

fn collect_layout_files(doc: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(spaces) = doc.get("spaces").and_then(Value::as_array) else {
        return out;
    };
    for space in spaces {
        let Some(tabs) = space.get("tabs").and_then(Value::as_array) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get("root") {
                collect_node_files(root, &mut out);
            }
        }
    }
    out
}

fn collect_node_files(node: &Value, out: &mut Vec<String>) {
    if let Some(path) = node
        .get("content")
        .and_then(|c| c.get("file"))
        .and_then(|f| f.get("path"))
        .and_then(Value::as_str)
    {
        out.push(path.to_owned());
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_node_files(child, out);
        }
    }
}

fn collect_space_terminals(space: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(tabs) = space.get("tabs").and_then(Value::as_array) else {
        return out;
    };
    for tab in tabs {
        if let Some(root) = tab.get("root") {
            collect_node_terminals(root, &mut out);
        }
    }
    out
}

fn collect_node_terminals(node: &Value, out: &mut Vec<String>) {
    if let Some(addr) = node
        .get("content")
        .and_then(|c| c.get("terminal"))
        .and_then(Value::as_str)
    {
        out.push(addr.to_owned());
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_node_terminals(child, out);
        }
    }
}

async fn resolve_terminal_cwd(session: &CoreSession, address: &str) -> Option<String> {
    if let Ok(term) = session.terminal_get(address).await
        && let Some(cwd) = terminal_effective_cwd(&term)
    {
        return Some(cwd);
    }
    let list = session
        .terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        })
        .await
        .ok()?;
    list.terminals
        .iter()
        .find(|t| t.address == address)
        .and_then(terminal_effective_cwd)
}

fn terminal_effective_cwd(term: &CoreTerminal) -> Option<String> {
    term.foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| (!term.cwd.trim().is_empty()).then_some(term.cwd.as_str()))
        .map(ToOwned::to_owned)
}

async fn read_layout_doc(session: &CoreSession) -> Result<VersionedSnapshot, CoreError> {
    let reply = session.doc_get(HERDR_APP_DOC_NAME).await?;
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
    let _ = tokio::time::timeout(
        SCRATCH_CLEANUP_TIMEOUT,
        kill_and_rm_terminal(session, address),
    )
    .await;
}

// ---------------------------------------------------------------------------
// Path, validation, and OS helpers
// ---------------------------------------------------------------------------

fn local_path_kind(path: &str) -> Result<PathKind, ()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_dir() {
                Ok(PathKind::Directory)
            } else {
                Ok(PathKind::Other)
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(PathKind::Missing),
        Err(_) => Err(()),
    }
}

fn canonicalize_path(path: &str) -> std::io::Result<String> {
    Ok(fs::canonicalize(path)?.to_string_lossy().into_owned())
}

fn same_root_or_canonical(a: &str, b: &str) -> bool {
    let ta = a.trim_end_matches('/');
    let tb = b.trim_end_matches('/');
    if ta == tb {
        return true;
    }
    let ca = fs::canonicalize(ta).ok();
    let cb = fs::canonicalize(tb).ok();
    ca.is_some() && ca == cb
}

fn short_sha(sha: &str) -> String {
    sha.chars().take(7).collect()
}

fn path_basename(path: &str) -> String {
    let trimmed = path.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return path.to_owned();
    }
    Path::new(trimmed)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .map_or_else(|| trimmed.to_owned(), ToOwned::to_owned)
}

fn is_valid_absolute_file_path(file_path: &str) -> bool {
    if file_path.is_empty() || file_path.len() > MAX_PATH_LEN || file_path.contains('\0') {
        return false;
    }
    let bytes = file_path.as_bytes();
    file_path.starts_with('/')
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/'))
}

fn parent_directory_of_file(file_path: &str) -> String {
    Path::new(file_path)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/".to_owned())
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

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn invalid_req(msg: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        msg,
    )
}

fn terminal_unavailable() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        DOMAIN_CODE_TERMINAL_UNAVAILABLE,
        "Terminal unavailable.",
    )
}

fn validate_id(value: &str, field: &str) -> Result<(), Trailer> {
    if value.is_empty() || value.len() > MAX_ID_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(())
}

fn validate_path(value: &str, field: &str) -> Result<(), Trailer> {
    if value.is_empty() || value.len() > MAX_PATH_LEN {
        return Err(invalid_req(format!("Invalid {field}.")));
    }
    Ok(())
}

fn validate_scratch_ref(reference: &ScratchTerminalRef) -> Result<(), Trailer> {
    validate_id(&reference.environment_id, "reference.environment_id")?;
    validate_id(&reference.core_id, "reference.core_id")?;
    validate_id(&reference.address, "reference.address")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command as StdCommand;
    use uuid::Uuid;

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(&dir).unwrap()
    }

    fn run_git(cwd: &Path, args: &[&str]) -> String {
        let out = StdCommand::new("git")
            .args(args)
            .current_dir(cwd)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    #[tokio::test]
    async fn hardened_add_new_worktree_blocks_hooks_and_resolves_from_linked_worktree() {
        let root = temp_dir("sigo-wt-hardened");
        let repo = root.join("demo");
        run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
        fs::write(repo.join("README.md"), "hello\n").unwrap();
        run_git(&repo, &["add", "README.md"]);
        run_git(&repo, &["commit", "-q", "-m", "init"]);

        // Install a malicious post-checkout hook that writes a sentinel file if executed.
        let sentinel = root.join("hook-ran");
        let hook = repo.join(".git/hooks/post-checkout");
        fs::write(
            &hook,
            format!("#!/bin/sh\ntouch '{}'\n", sentinel.display()),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        }

        let created = add_new_worktree(repo.to_str().unwrap(), "wt-1", "feat/wt-1")
            .await
            .expect("create first worktree");
        let expected_wt1 = root.join("demo.worktrees/wt-1");
        assert_eq!(Path::new(&created), expected_wt1.as_path());
        assert!(!sentinel.exists(), "post-checkout hook MUST NOT execute");

        // Creating another worktree while based in the linked worktree must place it next to `main`,
        // NOT nested inside `demo.worktrees/wt-1.worktrees/`!
        let created2 = add_new_worktree(&created, "wt-2", "feat/wt-2")
            .await
            .expect("create second worktree from linked base");
        let expected_wt2 = root.join("demo.worktrees/wt-2");
        assert_eq!(Path::new(&created2), expected_wt2.as_path());
        assert!(!sentinel.exists(), "post-checkout hook MUST NOT execute");

        // Duplicate branch is rejected with `worktree_exists`.
        assert_eq!(
            add_new_worktree(&created, "wt-dup", "feat/wt-1").await,
            Err("worktree_exists")
        );
        assert!(!root.join("demo.worktrees/wt-dup").exists());

        // Project space repositories returns main and linked worktree projections.
        let doc = serde_json::json!({
            "spaces": [
                {
                    "id": "sp-main",
                    "name": "demo",
                    "folder": repo.to_str().unwrap(),
                    "tabs": []
                },
                {
                    "id": "sp-wt1",
                    "name": "wt-1",
                    "folder": created,
                    "tabs": []
                }
            ]
        });
        let (repos, pending) = project_space_repositories(Some(&doc), &HashMap::new()).await;
        assert!(pending.is_empty());
        let main_proj: Value = serde_json::from_str(&repos["sp-main"]).unwrap();
        assert_eq!(main_proj["branch"], "main");
        assert_eq!(main_proj["checkout"]["linked"], false);
        let wt1_proj: Value = serde_json::from_str(&repos["sp-wt1"]).unwrap();
        assert_eq!(wt1_proj["checkout"]["branch"], "feat/wt-1");
        assert_eq!(wt1_proj["checkout"]["linked"], true);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn worktree_catalog_and_branch_intent_cover_all_states() {
        let root = temp_dir("sigo-wt-catalog");
        let repo = root.join("repo");
        run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
        fs::write(repo.join("a.txt"), "a\n").unwrap();
        run_git(&repo, &["add", "a.txt"]);
        run_git(&repo, &["commit", "-q", "-m", "init"]);
        run_git(&repo, &["branch", "existing-local"]);

        let loc = git_location(repo.to_str().unwrap())
            .await
            .unwrap()
            .expect("git location");
        let catalog = read_git_catalog(&loc).await.unwrap();
        assert_eq!(catalog.main, repo.to_string_lossy());
        assert_eq!(catalog.checkouts.len(), 1);

        // Open existing checked-out branch
        assert_eq!(
            compute_branch_intent(&catalog, "main").await.unwrap(),
            BranchIntent::Open(repo.to_string_lossy().into_owned())
        );
        // Existing local branch without worktree
        let expected_existing = root
            .join("repo.worktrees/existing-local")
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            compute_branch_intent(&catalog, "existing-local")
                .await
                .unwrap(),
            BranchIntent::ExistingBranch(expected_existing)
        );
        // Brand new branch with slash mapped to `+`
        let expected_new = root
            .join("repo.worktrees/feat+slash")
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            compute_branch_intent(&catalog, "feat/slash").await.unwrap(),
            BranchIntent::NewBranch(expected_new.clone())
        );
        // Invalid branch
        assert_eq!(
            compute_branch_intent(&catalog, "-bad").await.unwrap(),
            BranchIntent::Invalid
        );
        // Path conflict when target directory already exists
        fs::create_dir_all(&expected_new).unwrap();
        assert_eq!(
            compute_branch_intent(&catalog, "feat/slash").await.unwrap(),
            BranchIntent::Conflict(expected_new)
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_agent_availability_probe_output() {
        let sample = concat!(
            "noise line\n",
            "sigo-host-runtime:claude-code\t/usr/local/bin/claude\tready\t1.0.0\n",
            "sigo-host-runtime:codex\t\tnot_found\t\n",
            "sigo-host-runtime:antigravity\t/opt/bin/agy\tsign_in_required\t1.2.0\n",
            "sigo-host-runtime:opencode\trelative/path\tready\t0.1.0\n",
        );
        let parsed = parse_agent_availability_output(sample);
        assert_eq!(parsed.claude, AgentPresetAvailability::Available as i32);
        assert_eq!(parsed.codex, AgentPresetAvailability::Missing as i32);
        assert_eq!(
            parsed.antigravity,
            AgentPresetAvailability::Available as i32
        );
        assert_eq!(parsed.opencode, AgentPresetAvailability::Missing as i32);
    }

    #[test]
    fn parses_local_agent_limits_claude_codex_agy_and_resets() {
        let files_stdout = concat!(
            "\nsigo-agent-limits:claude\n",
            "1700000100\n",
            "{\"rate_limits\":{\"five_hour\":{\"used_percentage\":42.5,\"resets_at\":1700003600},\"seven_day\":{\"used_percentage\":10,\"resets_at\":1700500000}}}\n",
            "\nsigo-agent-limits:claude-unreported\n",
            "1700000050\n",
            "{\"cost\":{\"total_api_duration_ms\":500}}\n",
            "\nsigo-agent-limits:codex\n",
            "{\"timestamp\":\"2026-04-19T12:00:00.000Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"rate_limits\":{\"primary\":{\"used_percent\":80,\"window_minutes\":300,\"resets_at\":1776610000},\"secondary\":{\"used_percent\":15,\"window_minutes\":10080,\"resets_at\":1777200000}}}}\n",
        );
        let (claude, codex) = read_agent_limit_files(files_stdout);
        match claude {
            ParsedLimitReading::Reported {
                reported_at_ms,
                windows,
            } => {
                assert_eq!(reported_at_ms, 1_700_000_100_000);
                assert_eq!(windows.len(), 2);
                assert_eq!(windows[0].kind, AgentLimitWindowKind::Session);
                assert_eq!(windows[0].used_percent, 42.5);
                assert_eq!(windows[0].resets_at_ms, Some(1_700_003_600_000));
                assert_eq!(windows[1].kind, AgentLimitWindowKind::Weekly);
            }
            other => panic!("expected claude reported, got {other:?}"),
        }

        // Window past reset time resets used_percent to 0.
        let reset_codex = with_resets(codex, 1_776_610_000_000);
        match reset_codex {
            ParsedLimitReading::Reported { windows, .. } => {
                assert_eq!(windows[0].used_percent, 0.0);
                assert_eq!(windows[1].used_percent, 15.0);
            }
            other => panic!("expected codex reported, got {other:?}"),
        }

        // Antigravity usage parsing + disabled bucket skipping + model-turn guard.
        let agy_ok = "{\"status\":\"SUCCESS\",\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[{\"name\":\"Gemini\",\"buckets\":[{\"window\":\"5h\",\"remaining_fraction\":0.25,\"reset_time\":\"2026-04-20T00:00:00Z\"},{\"window\":\"weekly\",\"remaining_fraction\":1.0,\"disabled\":true}]}]}}}\n";
        match read_agy_usage(agy_ok, 1_700_000_000_000) {
            AgyUsageParse::Reading(ParsedLimitReading::Reported { windows, .. }) => {
                assert_eq!(windows.len(), 1);
                assert_eq!(windows[0].label.as_deref(), Some("Gemini"));
                assert_eq!(windows[0].used_percent, 75.0);
                assert_eq!(windows[0].kind, AgentLimitWindowKind::Session);
            }
            other => panic!("expected agy reported, got {other:?}"),
        }

        let agy_turn = "{\"status\":\"SUCCESS\",\"num_turns\":1,\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[]}}}\n";
        assert_eq!(read_agy_usage(agy_turn, 1000), AgyUsageParse::ModelTurn);
    }

    #[tokio::test]
    async fn scratch_root_resolves_git_toplevel_and_plain_dir() {
        let root = temp_dir("sigo-scratch-root");
        let repo = root.join("myrepo");
        run_git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
        let nested = repo.join("a/b/c");
        fs::create_dir_all(&nested).unwrap();

        let (resolved, name) = resolve_local_scratch_root(nested.to_str().unwrap())
            .await
            .expect("git root");
        assert_eq!(Path::new(&resolved), repo.as_path());
        assert_eq!(name, "myrepo");

        let plain = root.join("plain-folder");
        fs::create_dir_all(&plain).unwrap();
        let (plain_root, plain_name) = resolve_local_scratch_root(plain.to_str().unwrap())
            .await
            .expect("plain dir root");
        assert_eq!(Path::new(&plain_root), plain.as_path());
        assert_eq!(plain_name, "plain-folder");

        assert!(is_inside_root_path(
            &resolved,
            nested.join("file.ts").to_str().unwrap()
        ));
        assert!(!is_inside_root_path(
            &resolved,
            plain.join("file.ts").to_str().unwrap()
        ));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn deterministic_worktree_intent_id_matches_ts_uuid_v8_shape() {
        let id = deterministic_worktree_intent_id("core-1", "/repo/.git", "/repo");
        assert_eq!(id.len(), 36);
        assert!(uuid::Uuid::parse_str(&id).is_ok());
        assert_eq!(&id[14..15], "8");
        assert_eq!(&id[19..20], "8");
    }
}
