//! Worktree catalog & entry, Scratch terminal lifecycle, and coding-agent availability
//! RPCs (`sigo.terminals.v1.WorktreeService`) for `sigo-daemon`
//! (ADR-0008, ADR-0009, ADR-0057, ADR-0072, Decision 0113, SIGO-843).
//!
//! All procedures execute locally inside `sigo-daemon` (and via `herdr-core` RPCs) and
//! NEVER spawn or wake the on-demand `sigo-runtime` process.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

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
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sigo_types::error::codes;
use sigo_types::error::{DomainError, ErrorKind};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalRef};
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
    "probe opencode \"\" opencode\n",
    "probe pi \"\" pi",
    "'",
);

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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AgentPresetAvailability {
    Available,
    Missing,
}

#[derive(Clone, Copy, Debug)]
struct AgentAvailability {
    claude: AgentPresetAvailability,
    codex: AgentPresetAvailability,
    opencode: AgentPresetAvailability,
    antigravity: AgentPresetAvailability,
    pi: AgentPresetAvailability,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WorktreeBranchPlanKind {
    Open,
    ExistingBranch,
    NewBranch,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
enum WorktreeRemovalRefusal {
    #[default]
    Unspecified,
    RemoteMachine,
    NoFolder,
    NotWorktree,
    MainCheckout,
    Locked,
    Shared,
    ChangedFiles,
}

struct WorktreeCatalogCheckout {
    path: String,
    branch: Option<String>,
    head: Option<String>,
    space: Option<(SpaceId, String)>,
}

enum Catalog {
    NotGit,
    Repository {
        source: WorktreeLocation,
        main: String,
        checkouts: Vec<WorktreeCatalogCheckout>,
        intent: Option<BranchIntent>,
    },
}

struct EnteredWorktree {
    space_id: SpaceId,
    checkout: String,
    snapshot: VersionedSnapshot,
}

enum Choice {
    Open(String),
    Branch {
        branch: String,
        kind: WorktreeBranchPlanKind,
        path: String,
    },
}

struct Removal {
    core_id: CoreId,
    space_id: SpaceId,
    expected_path: Option<String>,
    check_only: bool,
    discard_changes: bool,
}

struct RemovalResult {
    removed: bool,
    path: String,
    branch: String,
    changed_files: u32,
    refusal: WorktreeRemovalRefusal,
}

enum ScratchTarget {
    Terminal(TerminalRef),
    File { core_id: CoreId, path: String },
    Space { core_id: CoreId, space_id: SpaceId },
}

#[derive(Clone)]
struct Scratch {
    terminal: TerminalRef,
    root: String,
    name: String,
}

#[derive(Clone, Debug)]
struct LocalAvailabilityCache {
    availability: AgentAvailability,
    last_background_refresh: Option<Instant>,
}

type ScratchInFlightOutcome = Result<Scratch, DomainError>;
type ScratchInFlightMap =
    HashMap<(CoreId, String), watch::Receiver<Option<ScratchInFlightOutcome>>>;

/// Shared Worktree, Scratch, and Agent availability service owned by `sigo-daemon`.
#[derive(Clone)]
pub struct WorktreeManager {
    config: Config,
    streams: TerminalStreams,
    layout: LayoutManager,
    enter_locks: Arc<Mutex<HashMap<CoreId, Arc<Mutex<()>>>>>,
    uncertain_launches: Arc<Mutex<HashSet<(CoreId, sigo_types::id::LayoutIntentId)>>>,
    scratch_in_flight: Arc<Mutex<ScratchInFlightMap>>,
    local_availability: Arc<Mutex<Option<LocalAvailabilityCache>>>,
    remembered_availability: Arc<Mutex<HashMap<CoreId, AgentAvailability>>>,
}

mod availability;
mod enter_support;
mod git;
mod helpers;
mod removal;
mod repo;
mod repository_reads;
mod rpc;
mod scratch_support;
mod service_ops;
mod worktree_ops;

#[cfg(test)]
mod tests;

pub(crate) use repo::{add_new_worktree, space_repositories_fingerprint};
pub(crate) use repository_reads::{RepositoryProjection, RepositoryReads};
pub use rpc::WorktreeRpcService;

use availability::{probe_local_agent_availability, probe_remote_agent_availability};
use enter_support::{
    build_enter_response, deterministic_worktree_intent_id, find_spaces_for_checkouts,
    layout_has_space, recover_worktree_terminal, resolve_or_create_branch_checkout,
};
use git::{
    CheckoutError, GitOutput, checkout_worktree, compute_branch_intent, git_behind_count,
    git_has_local_branch, git_location, git_short_head, git_symbolic_branch, git_valid_branch,
    git_worktree_list, read_git, read_git_catalog, verify_git_checkout,
};
use helpers::{
    canonicalize_path, invalid_req, is_valid_absolute_file_path, local_path_kind, login_shell,
    parent_directory_of_file, path_basename, same_root_or_canonical, short_sha,
    terminal_unavailable, validate_id, validate_path,
};
use scratch_support::{
    authorize_file_pane_target, collect_space_terminals, kill_and_rm_terminal, read_layout_doc,
    reclaim_terminal, resolve_local_scratch_root, resolve_terminal_cwd, summon_resolved_scratch,
    terminal_effective_cwd,
};
