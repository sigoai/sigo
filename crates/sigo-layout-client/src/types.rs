//! Pure domain types and typed errors for `sigo-layout-client` (ADR-0087 section 9).
//!
//! Zero generated `sigo_protocol` types appear anywhere in this module.

use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_environment_client::{CallError, ChannelError, EnvironmentClientError};
use sigo_layout_machine::{ClosedEntry, LayoutMachineError, VersionedLayoutDocument};
use sigo_types::id::{CoreId, IdError, LayoutIntentId, PaneId, SpaceId, TabId, TerminalId};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum LayoutTransportError {
    #[error(transparent)]
    Call(#[from] CallError),
    #[error(transparent)]
    Channel(#[from] ChannelError),
    #[error("decode {method}: {source}")]
    Decode {
        method: &'static str,
        #[source]
        source: prost::DecodeError,
    },
    #[error("{0}")]
    InvalidResponse(&'static str),
}

/// Typed errors returned by `sigo-layout-client` operations.
#[derive(Debug, Error)]
pub enum LayoutClientError {
    /// Underlying environment transport or RPC failure.
    #[error("layout transport error: {0}")]
    Transport(#[source] LayoutTransportError),

    /// Structured domain error returned by the Host daemon.
    #[error("layout domain error ({code}): {message}")]
    Domain { code: String, message: String },

    /// A read proved the original split was placed after the edit reply was lost.
    #[error("split placement verified after the reply was lost")]
    SplitPlacementVerified,

    /// Failed to decode or validate a layout document or patch.
    #[error("layout model error: {0}")]
    Model(#[from] LayoutMachineError),

    /// CAS edit exhausted maximum retries against concurrent writers.
    #[error(
        "layout edit conflict persisted after {attempts} attempts (latest version {latest_version})"
    )]
    ConflictExhausted {
        attempts: usize,
        latest_version: u64,
    },

    /// Host daemon rejected the layout edit with a typed domain code.
    #[error("layout edit rejected: {code}")]
    Rejected { code: String },

    /// An identifier in the Host response failed validation.
    #[error("invalid layout identifier: {0}")]
    InvalidId(#[from] IdError),

    /// Layout client has been shut down.
    #[error("layout client is closed")]
    Closed,
}

impl From<EnvironmentClientError> for LayoutClientError {
    fn from(err: EnvironmentClientError) -> Self {
        match err {
            // Without an answer the edit may still have happened, as after a lost channel.
            EnvironmentClientError::Call(call) if call.is_unanswered() => {
                Self::Transport(call.into())
            }
            EnvironmentClientError::Call(call) => Self::Domain {
                code: call.code().to_owned(),
                message: call.domain.message,
            },
            EnvironmentClientError::Channel(channel) => Self::Transport(channel.into()),
            EnvironmentClientError::Closed => Self::Closed,
        }
    }
}

/// Configuration for [`crate::LayoutClient`].
#[derive(Clone, Debug)]
pub struct LayoutClientConfig {
    /// Maximum automatic CAS conflict retries before returning [`LayoutClientError::ConflictExhausted`].
    pub max_cas_retries: usize,
    /// Backoff delay before re-subscribing to `WatchLayout` after stream loss.
    pub watch_retry_delay: Duration,
}

impl Default for LayoutClientConfig {
    fn default() -> Self {
        Self {
            max_cas_retries: 5,
            watch_retry_delay: Duration::from_millis(250),
        }
    }
}

/// Resume cursor for `LayoutService/WatchLayout`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutTopicCursor {
    pub generation: String,
    pub seq: u64,
}

/// One Git worktree entry in a Space's repository projection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryWorktreeInfo {
    pub path: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub head: Option<String>,
}

/// Git checkout metadata for a Space's actual working directory.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryCheckoutInfo {
    pub path: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub head: Option<String>,
    #[serde(default)]
    pub behind: Option<u64>,
    #[serde(default)]
    pub linked: bool,
}

/// Pure domain repository projection for a Space (decoded from `repositories_json`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceRepositoryInfo {
    pub common_dir: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub head: Option<String>,
    #[serde(default)]
    pub behind: Option<u64>,
    #[serde(default)]
    pub worktrees: Vec<RepositoryWorktreeInfo>,
    pub checkout: RepositoryCheckoutInfo,
}

impl SpaceRepositoryInfo {
    fn is_valid(&self) -> bool {
        !self.common_dir.trim().is_empty() && !self.checkout.path.trim().is_empty()
    }
}

/// Tolerantly decodes `repositories_json` entries into domain [`SpaceRepositoryInfo`] values.
///
/// Malformed entries or entries missing `commonDir` / `checkout.path` are skipped so a single bad
/// repository projection never fails a layout read or watch update.
pub(crate) fn parse_repositories_json(
    raw: HashMap<String, String>,
) -> BTreeMap<SpaceId, SpaceRepositoryInfo> {
    let mut out = BTreeMap::new();
    for (space_id, json_str) in raw {
        if let Ok(repo) = serde_json::from_str::<SpaceRepositoryInfo>(&json_str)
            && repo.is_valid()
            && let Ok(space_id) = space_id.parse()
        {
            out.insert(space_id, repo);
        }
    }
    out
}

/// Tolerantly decodes the `"repositories"` JSON object inside a patched layout topic view.
pub(crate) fn parse_repositories_value(
    value: Option<&Value>,
) -> BTreeMap<SpaceId, SpaceRepositoryInfo> {
    let mut out = BTreeMap::new();
    let Some(obj) = value.and_then(Value::as_object) else {
        return out;
    };
    for (space_id, entry) in obj {
        if let Ok(repo) = serde_json::from_value::<SpaceRepositoryInfo>(entry.clone())
            && repo.is_valid()
            && let Ok(space_id) = space_id.parse()
        {
            out.insert(space_id, repo);
        }
    }
    out
}

/// Result of `LayoutService/ReadLayout`.
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutReadResult {
    pub verified_create_placement: Option<VerifiedCreatePlacement>,
    pub document: VersionedLayoutDocument,
    pub places: BTreeMap<SpaceId, String>,
    pub home: Option<String>,
    pub pending_repositories: Vec<SpaceId>,
    pub repositories: BTreeMap<SpaceId, SpaceRepositoryInfo>,
}

/// Binding verified against the original Host's operation record and live core identity.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedCreatePlacement {
    pub operation_id: LayoutIntentId,
    pub pane_id: PaneId,
    pub terminal_id: TerminalId,
}

/// Partial failure releasing a terminal after closing a pane or tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReleaseFailureInfo {
    pub terminal_id: TerminalId,
    pub operation: String,
    pub reason: String,
}

/// Restored placement metadata returned by `RestoreClosed`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RestoredLocation {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
    pub moved: bool,
    pub already_open: bool,
    pub exited: u32,
}

/// Result of `LayoutService/EditLayout`.
#[derive(Clone, Debug, PartialEq)]
pub enum LayoutEditResult {
    Settled {
        document: VersionedLayoutDocument,
        obsolete: bool,
        created_tab_id: Option<TabId>,
        created_pane_id: Option<PaneId>,
        focused_pane_id: Option<PaneId>,
        release_failures: Vec<ReleaseFailureInfo>,
        restored: Option<RestoredLocation>,
        needs_confirmation: bool,
    },
    Conflict {
        latest: VersionedLayoutDocument,
    },
    Rejected {
        code: String,
    },
}

/// Decoded frame from `LayoutService/WatchLayout`.
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutWatchFrame {
    pub core_id: Option<CoreId>,
    pub document: Option<VersionedLayoutDocument>,
    pub places: BTreeMap<SpaceId, String>,
    pub home: Option<String>,
    pub pending_repositories: Vec<SpaceId>,
    pub repositories: BTreeMap<SpaceId, SpaceRepositoryInfo>,
    pub cursor: Option<LayoutTopicCursor>,
    pub caught_up: bool,
    pub patch_json: Option<String>,
}

/// Persistence port for closed-history entries so Reopen Closed survives Desktop restart (`DP-060`).
pub trait ClosedHistoryStore: Send + Sync {
    fn load(&self) -> Vec<ClosedEntry>;
    fn save(&self, entries: &[ClosedEntry]);
}

/// In-memory no-op closed-history store used when persistence is not configured.
#[derive(Default)]
pub struct MemoryClosedHistoryStore {
    entries: std::sync::Mutex<Vec<ClosedEntry>>,
}

impl ClosedHistoryStore for MemoryClosedHistoryStore {
    fn load(&self) -> Vec<ClosedEntry> {
        self.entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn save(&self, entries: &[ClosedEntry]) {
        *self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = entries.to_vec();
    }
}
