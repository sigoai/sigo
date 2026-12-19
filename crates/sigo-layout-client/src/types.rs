//! Pure domain types and typed errors for `sigo-layout-client` (ADR-0087 section 9).
//!
//! Zero generated `sigo_protocol` types appear anywhere in this module.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_environment_client::EnvironmentClientError;
use sigo_layout_machine::{ClosedEntry, LayoutMachineError, VersionedLayoutDocument};
use thiserror::Error;

/// Typed errors returned by `sigo-layout-client` operations.
#[derive(Debug, Error)]
pub enum LayoutClientError {
    /// Underlying environment transport or RPC failure.
    #[error("layout transport error: {0}")]
    Transport(String),

    /// Structured domain error returned by the Host daemon.
    #[error("layout domain error ({code}): {message}")]
    Domain { code: String, message: String },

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

    /// Layout client has been shut down.
    #[error("layout client is closed")]
    Closed,
}

impl From<EnvironmentClientError> for LayoutClientError {
    fn from(err: EnvironmentClientError) -> Self {
        match err {
            EnvironmentClientError::Domain { code, message } => Self::Domain { code, message },
            EnvironmentClientError::Closed => Self::Closed,
            other => Self::Transport(other.to_string()),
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

/// Result of `LayoutService/ReadLayout`.
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutReadResult {
    pub document: VersionedLayoutDocument,
    pub places: BTreeMap<String, String>,
    pub home: Option<String>,
}

/// Partial failure releasing a terminal after closing a pane or tab.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReleaseFailureInfo {
    pub terminal_id: String,
    pub operation: String,
    pub reason: String,
}

/// Restored placement metadata returned by `RestoreClosed`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RestoredLocation {
    pub space_id: String,
    pub tab_id: String,
    pub pane_id: String,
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
        created_tab_id: Option<String>,
        created_pane_id: Option<String>,
        focused_pane_id: Option<String>,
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
    pub core_id: String,
    pub document: Option<VersionedLayoutDocument>,
    pub places: BTreeMap<String, String>,
    pub home: Option<String>,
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
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    fn save(&self, entries: &[ClosedEntry]) {
        *self.entries.lock().unwrap_or_else(|p| p.into_inner()) = entries.to_vec();
    }
}
