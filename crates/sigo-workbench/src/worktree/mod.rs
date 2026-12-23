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
use std::time::{Duration, Instant, UNIX_EPOCH};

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
use rusqlite::params;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sigo_protocol::terminals::v1::{
    AgentLimitEntry, AgentLimitState, AgentLimitWindow, AgentLimitWindowKind,
    AgentPresetAvailability, EnterWorktreeRequest, EnterWorktreeResponse,
    GetAgentAvailabilityRequest, GetAgentAvailabilityResponse, GetAgentLimitsRequest,
    GetAgentLimitsResponse, GetWorktreeCatalogRequest, GetWorktreeCatalogResponse,
    RemoveScratchRequest, RemoveScratchResponse, RemoveWorktreeRequest, RemoveWorktreeResponse,
    SummonScratchRequest, SummonScratchResponse, TerminalRef, WorktreeBranchPlanKind,
    WorktreeCatalogCheckout, WorktreeCatalogKind, WorktreeIntent, WorktreeIntentKind,
    WorktreeRemovalRefusal, WorktreeService, WorktreeSource, WorktreeSpaceRef,
    enter_worktree_request, summon_scratch_request,
};
use sigo_rpc::{RpcAuthorizer, StatusCode, Trailer, WorkbenchCall};
use sigo_store::open_query_only_existing;
use sigo_types::error::codes;
use sigo_types::time::{Clock, SystemClock, parse_rfc3339};
use tokio::process::Command;
use tokio::sync::{Mutex, watch};

use sigo_terminal_streams::TerminalStreams;

use crate::config::Config;
use crate::layout::{LayoutManager, VersionedSnapshot};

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
const AGY_INTERVAL: Duration = Duration::from_mins(5);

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
    locked: bool,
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
    config: Config,
    streams: TerminalStreams,
    layout: LayoutManager,
    enter_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    uncertain_launches: Arc<Mutex<HashSet<(String, String)>>>,
    scratch_in_flight: Arc<Mutex<ScratchInFlightMap>>,
    local_availability: Arc<Mutex<Option<LocalAvailabilityCache>>>,
    remembered_availability: Arc<Mutex<HashMap<String, GetAgentAvailabilityResponse>>>,
    agy_cache: Arc<Mutex<HashMap<String, AgyCacheEntry>>>,
}

mod availability;
mod enter_support;
mod git;
mod helpers;
mod limits;
mod removal;
mod repo;
mod scratch_support;
mod service;
mod service_ops;
mod worktree_ops;

#[cfg(test)]
mod tests;

pub(crate) use repo::{
    add_new_worktree, project_space_repositories, space_repositories_fingerprint,
};
pub use service::WorktreeRpcService;

use availability::{probe_local_agent_availability, probe_remote_agent_availability};
use enter_support::{
    branch_intent_to_proto, build_enter_response, deterministic_worktree_intent_id,
    find_spaces_for_checkouts, layout_has_space, recover_worktree_terminal,
    resolve_or_create_branch_checkout,
};
use git::{
    checkout_worktree, compute_branch_intent, git_behind_count, git_has_local_branch, git_location,
    git_short_head, git_symbolic_branch, git_valid_branch, git_worktree_list, read_git_catalog,
    repository_filter_overrides, run_hardened_git, verify_git_checkout,
};
use helpers::{
    canonicalize_path, invalid_req, is_valid_absolute_file_path, local_path_kind, login_shell,
    parent_directory_of_file, path_basename, same_root_or_canonical, short_sha,
    terminal_unavailable, validate_id, validate_path, validate_scratch_ref,
};
use limits::{
    AgyUsageParse, exec_for_limits, limit_reading_to_proto, read_agent_limit_files, read_agy_usage,
    read_local_bot_exhaustion, target_login_argv, with_bot_exhaustion, with_resets,
};
use scratch_support::{
    authorize_file_pane_target, collect_space_terminals, kill_and_rm_terminal, read_layout_doc,
    reclaim_terminal, resolve_local_scratch_root, resolve_terminal_cwd, summon_resolved_scratch,
    terminal_effective_cwd,
};
