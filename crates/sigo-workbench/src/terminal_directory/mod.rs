//! Terminal directory, finished-terminal rerun, finished screen snapshot,
//! live read-only terminal previews, and owner-only Desktop screenshot staging
//! (`sigo.terminals.v1.TerminalDirectoryService`, ADR-0072 / SIGO-842).

use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;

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
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_protocol::terminals::v1::{
    DirectoryFreshness, EndTerminalRequest, EndTerminalResponse, EnvironmentDirectory,
    ListDirectoryRequest, ListDirectoryResponse, LocalCoreConnectionState, LocalCoreStatus,
    PreviewTopicCursor, ProjectedCoreDirectory, ProjectedMachineTarget, ProjectedTerminal,
    ProjectedTerminalProgram, ProjectedTerminalScratch, ReadFinishedScreenRequest,
    ReadFinishedScreenResponse, ReadTerminalPreviewsRequest, ReadTerminalPreviewsResponse,
    ReconnectMachineRequest, ReconnectMachineResponse, RemoveMachineRequest, RemoveMachineResponse,
    RerunTerminalRequest, RerunTerminalResponse, StageScreenshotRequest, StageScreenshotResponse,
    StreamTerminalPreviewsRequest, StreamTerminalPreviewsResponse, TerminalDirectoryService,
    TerminalPreviewCaughtUp, TerminalPreviewDelta, TerminalRef, stream_terminal_previews_response,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, RpcContext, StatusCode, Trailer, WorkbenchCall};
use sigo_terminal_streams::TerminalStreams;
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex, Notify, watch};
use uuid::Uuid;

use crate::config::Config;
use crate::environment_projection::EnvironmentProjectionHub;
use crate::layout::{LayoutManager, VersionedSnapshot, kill_and_rm_terminal};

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
/// SSH gives up by itself long before this.
const RECONNECT_TIMEOUT: Duration = Duration::from_secs(30);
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

type RerunSlot = watch::Receiver<Option<Result<TerminalId, RerunError>>>;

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

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct DirectoryTarget {
    environment: EnvironmentId,
    core_id: CoreId,
    terminal_id: TerminalId,
}

fn preview_replay_key(
    targets: &[DirectoryTarget],
    environment_id: &EnvironmentId,
    max_lines: usize,
) -> String {
    let mut pairs: Vec<(&str, &str)> = targets
        .iter()
        .filter(|r| r.environment == *environment_id)
        .map(|r| (r.core_id.as_str(), r.terminal_id.as_str()))
        .collect();
    pairs.sort_unstable();
    pairs.dedup();
    format!("{max_lines}:{pairs:?}")
}

/// Display name for a local core derived from its socket filename: `default.sock` displays as
/// "Default core", matching `coreDisplayName` in `@sigo/environment/contract`.
pub fn core_display_name(socket_path: &Path) -> String {
    let raw = socket_path.to_string_lossy();
    let filename = if let Some(pipe) = raw.strip_prefix("\\\\.\\pipe\\") {
        let rest = pipe.strip_prefix("herdr-core-").unwrap_or(pipe);
        rest.split_once('-').map_or(rest, |(_, tail)| tail)
    } else {
        socket_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
    };
    let name = filename.strip_suffix(".sock").unwrap_or(filename);
    if name.is_empty() {
        raw.into_owned()
    } else if name == "default" {
        "Default core".to_owned()
    } else {
        name.to_owned()
    }
}

/// Shared manager for terminal directory, rerun coalescing, finished screen reads,
/// live previews, and Desktop screenshot staging.
#[derive(Clone)]
pub struct TerminalDirectoryManager {
    config: Config,
    streams: TerminalStreams,
    hub: EnvironmentProjectionHub,
    layout: LayoutManager,
    pending_reruns: Arc<Mutex<HashMap<DirectoryTarget, RerunSlot>>>,
    preview_replays: Arc<StdMutex<HashMap<String, PreviewTopicReplay>>>,
}

mod layout_swap;
mod machines;
mod manager;
mod projection;
mod service;
mod upload;
mod validation;

#[cfg(test)]
mod tests;

pub use projection::{resolve_program, shown_title, trim_preview_screen};
pub use service::TerminalDirectoryRpcService;

pub(crate) use projection::project_terminal;
use service::ResolvedCoreTarget;
pub use validation::{image_type_for_name, is_valid_upload_name, valid_terminal_image};

use layout_swap::{
    best_effort_remove_terminal, read_layout_doc_for_target, replace_terminal_in_layout,
};
use projection::{diff_preview_maps, project_machine};
use upload::upload_local_core_file;
use validation::{
    core_unavailable_trailer, invalid_request_trailer, is_valid_ref_part, session_required_trailer,
    terminal_unavailable_trailer, validate_preview_request, validate_terminal_ref,
};
