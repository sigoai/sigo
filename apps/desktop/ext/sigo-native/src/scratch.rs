//! Native Scratch terminal sheet model and controller (`Decision 0113`, `DP-091`, `DP-112`,
//! `SIGO-1189`).
//!
//! Ownership:
//! - Host (`sigo-workbench`) resolves the canonical Files root and finds/creates/reuses one
//!   Scratch terminal per `(core_id, root)` across trusted devices.
//! - `herdr-core` owns terminal sessions, PTYs, labels, and lifecycle.
//! - This module owns the desktop sheet intent, phases, generations, per-root session cache,
//!   focus handoff, input gating, geometry contract, shell-exit observation, and `Open as pane`.
//!
//! Every open, hide, root switch, core loss, retry, and placement attempt advances a generation
//! so stale async results can never reopen the sheet, move focus, or route input to an old target.

use crate::binding_id::OptionalJsId;
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};
use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_environment_client::{
    EnvironmentClient, EnvironmentStreamEvent, ProjectedTerminalInfo, ScratchSummonTarget,
    ScratchTerminalInfo,
};
use sigo_layout_client::{LayoutSceneView, SplitDirection};
use tokio::sync::{oneshot, watch};

use crate::daemon_supervisor::{ComputerController, ComputerSnapshot};
use crate::files_root::{
    FilesRootTarget, FilesRootTargetKind, TerminalCwdIndex, resolve_files_root_target,
    resolve_target_from_scene, target_root_hint, workspace_space_target,
};
use crate::host_service::HostService;
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::numeric::{f32_from_u32, narrow_f32, saturating_u16, saturating_u32};
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::shortcuts::ShortcutsController;
use crate::state::{ShellError, SplitPlacementFailure};
use crate::terminal_interactions::{ClipboardPayload, PasteOutcome};
use crate::web_surface::{WebSurfaceController, WebSurfacePresentation};
use crate::workbench::{ConnectedCoreHandle, WorkbenchManager};

/// Default snapshot pane ID before a per-root Scratch pane is resolved (`DP-091`, `DP-112`).
pub const SCRATCH_PANE_ID: &str = "__sigo_scratch__";

/// Returns whether `pane_id` belongs to any retained Scratch overlay pane.
#[must_use]
pub(crate) fn is_scratch_pane_id(pane_id: &PaneId) -> bool {
    pane_id.as_str() == SCRATCH_PANE_ID || pane_id.as_str().starts_with("__sigo_scratch__:")
}

/// Provides the deterministic per-root overlay pane ID so cached roots keep their own mounted
/// pane (and live VT history) when switching roots.
#[must_use]
pub fn scratch_pane_id_for_root(
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    root: &str,
) -> PaneId {
    let mut hasher = Sha256::new();
    hasher.update(environment_id.as_str().as_bytes());
    hasher.update([0]);
    hasher.update(core_id.as_str().as_bytes());
    hasher.update([0]);
    hasher.update(root.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(16);
    for byte in digest.iter().take(8) {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    format!("{SCRATCH_PANE_ID}:{hex}")
        .parse()
        .expect("valid Scratch pane prefix and digest")
}

const DEFAULT_STAGE_WIDTH: f32 = 1120.0;
const DEFAULT_STAGE_HEIGHT: f32 = 740.0;
/// Default sheet height is 40% of the stage height (`Decision 0113`).
const DEFAULT_HEIGHT_RATIO: f32 = 0.4;
const MIN_HEIGHT_PX: f32 = 120.0;
const MAX_HEIGHT_RATIO: f32 = 0.85;
const SCRATCH_HEADER_PX: f32 = 40.0;
const SCRATCH_PADDING_X_PX: f32 = 32.0;
const SCRATCH_PADDING_Y_PX: f32 = 20.0;
const SCRATCH_CELL_W_PX: f32 = 8.4;
const SCRATCH_CELL_H_PX: f32 = 18.0;
const MAX_PENDING_INPUT_BYTES: usize = 64 * 1024;
/// Device-local Scratch sheet height preference in the desktop data directory (`0600`).
const SCRATCH_SHEET_FILE: &str = "scratch-sheet.json";
const SCRATCH_SHEET_VERSION: u32 = 1;
const MAX_STORED_HEIGHT_PX: f64 = 4000.0;

/// Acyclic, read-only Scratch sheet view-model exposed to NSH TSX via `SigoScratch.snapshot()`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ScratchSnapshot {
    /// `true` while the sheet is visible (including `opening`, `core_lost`, and `error`).
    pub open: bool,
    /// `"hidden" | "opening" | "ready" | "core_lost" | "error" | "needs_space"`.
    pub phase: String,
    pub pane_id: OptionalJsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    /// Canonical Files root path (empty before the first Host resolution).
    pub root: String,
    /// Short root name (`repo`).
    pub name: String,
    /// `Scratch` heading suffix derived from the short root name.
    pub heading: String,
    pub zoomed: bool,
    /// `"main-pane"` | `"scratch-input"` | `"scratch-header"` | `"scratch-search"` | `"sidebar"`.
    pub focus_target: String,
    /// Whether the native Edit -> Paste menu item is enabled for the current focus target (`DP-091`).
    pub paste_menu_enabled: bool,
    /// Whether Command palette `"Search terminal"` is enabled for the current focus target (`DP-091`).
    pub search_command_enabled: bool,
    pub search_open: bool,
    pub observing: bool,
    pub paste_generation: u64,
    /// Current generation; advances on every open, hide, root switch, core loss, retry, placement.
    pub generation: u64,
    /// Actionable error copy (placement/summon/recovery); empty when no error.
    pub error: String,
    /// `"" | "retry" | "reconnect" | "retry_open_as_pane" | "choose_space"`.
    pub recovery_action: String,
    /// `"terminal" | "file" | "space" | "retained" | "workspace_space"`.
    pub root_source: String,
    /// Target Space ID for Workspace `Open as pane` reveal (`SIGO-1191`).
    pub space_id: OptionalJsId<SpaceId>,
    /// Whether the hidden Scratch for the current root has an active foreground process.
    pub foreground_busy: bool,
    /// Runtime menu state: whether Scratch can open right now.
    pub can_open: bool,
    /// `"" | "offline" | "core_lost" | "no_root"`.
    pub disabled_reason: String,
    /// `true` when no usable Files root exists and the Space chooser should be shown (`SIGO-1191`).
    pub needs_space: bool,
    /// `true` while `Open as pane` is awaiting the layout edit.
    pub open_as_pane_busy: bool,
    /// Remembered default/dragged height ratio (`0.4` default, bounded to the stage).
    pub height_ratio: f32,
    /// Remembered non-zoomed sheet height in points.
    pub height_px: u32,
    pub stage_width_px: u32,
    pub stage_height_px: u32,
    pub sheet_width_px: u32,
    pub sheet_height_px: u32,
    /// Scratch-only PTY grid matching the sheet geometry contract (`SIGO-1190`).
    pub cols: u16,
    pub rows: u16,
    /// Bytes of input gated while `opening` and flushed into the ready Scratch PTY.
    pub pending_input_bytes: u32,
    /// Whether the current root has a live cached Scratch session.
    pub has_live_session: bool,
    pub revision: u64,
}

impl Default for ScratchSnapshot {
    fn default() -> Self {
        let (cols, rows) = compute_grid(
            DEFAULT_STAGE_WIDTH,
            DEFAULT_STAGE_HEIGHT * DEFAULT_HEIGHT_RATIO,
        );
        Self {
            open: false,
            phase: String::from("hidden"),
            pane_id: PaneId::from_static(SCRATCH_PANE_ID).into(),
            terminal_id: Default::default(),
            root: String::new(),
            name: String::new(),
            heading: String::from("Scratch"),
            zoomed: false,
            focus_target: String::from("main-pane"),
            paste_menu_enabled: true,
            search_command_enabled: true,
            search_open: false,
            observing: false,
            paste_generation: 0,
            generation: 0,
            error: String::new(),
            recovery_action: String::new(),
            root_source: String::new(),
            space_id: Default::default(),
            foreground_busy: false,
            can_open: false,
            disabled_reason: String::from("core_lost"),
            needs_space: false,
            open_as_pane_busy: false,
            height_ratio: DEFAULT_HEIGHT_RATIO,
            height_px: pixels((DEFAULT_STAGE_HEIGHT * DEFAULT_HEIGHT_RATIO).round()),
            stage_width_px: pixels(DEFAULT_STAGE_WIDTH),
            stage_height_px: pixels(DEFAULT_STAGE_HEIGHT),
            sheet_width_px: pixels(DEFAULT_STAGE_WIDTH),
            sheet_height_px: pixels((DEFAULT_STAGE_HEIGHT * DEFAULT_HEIGHT_RATIO).round()),
            cols,
            rows,
            pending_input_bytes: 0,
            has_live_session: false,
            revision: 0,
        }
    }
}

/// Outcome of a focus-guarded paste attempt (`DP-091`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardedPasteOutcome {
    pub target: String,
    pub status: String,
    pub bytes_sent: usize,
    pub generation_at_start: u64,
    pub generation_at_commit: u64,
    pub paste: Option<PasteOutcome>,
}

/// Outcome of the native `Open as pane` flow (`SIGO-1189`; `SIGO-1191` binds the UI).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct OpenAsPaneOutcome {
    pub ok: bool,
    pub space_id: OptionalJsId<SpaceId>,
    pub tab_id: OptionalJsId<TabId>,
    pub pane_id: OptionalJsId<PaneId>,
    pub terminal_id: OptionalJsId<TerminalId>,
    pub error: String,
    pub recovery_action: String,
}

impl OpenAsPaneOutcome {
    fn failure(
        space_id: Option<&SpaceId>,
        tab_id: Option<&TabId>,
        terminal_id: Option<&TerminalId>,
        error: String,
    ) -> Self {
        Self {
            ok: false,
            space_id: space_id.cloned().into(),
            tab_id: tab_id.cloned().into(),
            pane_id: Default::default(),
            terminal_id: terminal_id.cloned().into(),
            error,
            recovery_action: String::from("retry_open_as_pane"),
        }
    }
}

/// A sheet or stage length in whole pixels.
fn pixels(length: f32) -> u32 {
    saturating_u32(f64::from(length))
}

fn compute_grid(sheet_width: f32, sheet_height: f32) -> (u16, u16) {
    let body_w = (sheet_width - SCRATCH_PADDING_X_PX).max(1.0);
    let body_h = (sheet_height - SCRATCH_HEADER_PX - SCRATCH_PADDING_Y_PX).max(1.0);
    let cols = saturating_u16((body_w / SCRATCH_CELL_W_PX).floor()).clamp(20, 400);
    let rows = saturating_u16((body_h / SCRATCH_CELL_H_PX).floor()).clamp(4, 200);
    (cols, rows)
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct ScratchKey {
    environment_id: EnvironmentId,
    core_id: CoreId,
    root: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ScratchSession {
    environment_id: EnvironmentId,
    core_id: CoreId,
    root_path: String,
    name: String,
    pane_id: PaneId,
    terminal_id: TerminalId,
    space_id: SpaceId,
    source: String,
    target_key: String,
    foreground_busy: bool,
    terminal_live: bool,
}

impl ScratchSession {
    fn key(&self) -> ScratchKey {
        ScratchKey {
            environment_id: self.environment_id.clone(),
            core_id: self.core_id.clone(),
            root: self.root_path.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveInfo {
    environment_id: EnvironmentId,
    core_id: CoreId,
    pane_id: Option<PaneId>,
    terminal_id: Option<TerminalId>,
    root: String,
    name: String,
    space_id: SpaceId,
    source: String,
    target_key: String,
}

impl ActiveInfo {
    fn from_target(target: &FilesRootTarget) -> Self {
        Self {
            environment_id: target.environment_id.clone(),
            core_id: target.core_id.clone(),
            pane_id: Default::default(),
            terminal_id: Default::default(),
            root: target.root_path_hint.clone(),
            name: target.name_hint.clone(),
            space_id: target.space_id.clone(),
            source: target.source.clone(),
            target_key: target.target_key(),
        }
    }

    fn from_session(session: &ScratchSession) -> Self {
        Self {
            environment_id: session.environment_id.clone(),
            core_id: session.core_id.clone(),
            pane_id: Some(session.pane_id.clone()),
            terminal_id: Some(session.terminal_id.clone()),
            root: session.root_path.clone(),
            name: session.name.clone(),
            space_id: session.space_id.clone(),
            source: session.source.clone(),
            target_key: session.target_key.clone(),
        }
    }

    fn key(&self) -> Option<ScratchKey> {
        (!self.root.is_empty()).then(|| ScratchKey {
            environment_id: self.environment_id.clone(),
            core_id: self.core_id.clone(),
            root: self.root.clone(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Phase {
    Hidden,
    Opening { generation: u64 },
    Ready { generation: u64 },
    CoreLost,
    Error { recovery: String },
    NeedsSpace,
}

impl Phase {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Hidden => "hidden",
            Self::Opening { .. } => "opening",
            Self::Ready { .. } => "ready",
            Self::CoreLost => "core_lost",
            Self::Error { .. } => "error",
            Self::NeedsSpace => "needs_space",
        }
    }

    fn is_shown(&self) -> bool {
        matches!(
            self,
            Self::Opening { .. } | Self::Ready { .. } | Self::CoreLost | Self::Error { .. }
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum FocusReturn {
    Pane {
        pane_id: PaneId,
    },
    Web {
        tab_id: OptionalJsId<TabId>,
        route: String,
    },
}

#[derive(Debug)]
struct PendingHeldPaste {
    generation: u64,
    scratch_generation: u64,
    target_pane_id: PaneId,
    tx: oneshot::Sender<String>,
}

#[derive(Debug, Clone)]
struct Connectivity {
    connected: bool,
    environment_id: Option<EnvironmentId>,
    core_id: Option<CoreId>,
    epoch: u64,
    disabled_reason: String,
    input_allowed: bool,
    core_phase: String,
}

impl Default for Connectivity {
    fn default() -> Self {
        Self {
            connected: false,
            environment_id: Default::default(),
            core_id: Default::default(),
            epoch: 0,
            disabled_reason: String::from("core_lost"),
            input_allowed: true,
            core_phase: String::from("connected"),
        }
    }
}

struct HideOutcome {
    generation: u64,
    restore_focus: Option<FocusReturn>,
    pane_to_hide: Option<PaneId>,
    was_open: bool,
}

struct ShellExitOutcome {
    was_open: bool,
    restore_focus: Option<FocusReturn>,
    pane_to_unmount: Option<PaneId>,
    terminal_id: TerminalId,
    environment_id: EnvironmentId,
    core_id: CoreId,
    /// The shell runs on as an ordinary terminal, so nothing may remove it.
    terminal_live: bool,
}

enum CompleteOpen {
    Stale,
    Applied {
        flush: Vec<String>,
        previous_pane: Option<PaneId>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScratchSheetPreference {
    version: u32,
    height_px: f64,
}

fn load_sheet_height(path: &Path) -> Option<f32> {
    let raw = std::fs::read_to_string(path).ok()?;
    let parsed: ScratchSheetPreference = serde_json::from_str(&raw).ok()?;
    if parsed.version != SCRATCH_SHEET_VERSION
        || !parsed.height_px.is_finite()
        || !(f64::from(MIN_HEIGHT_PX)..=MAX_STORED_HEIGHT_PX).contains(&parsed.height_px)
    {
        return None;
    }
    Some(narrow_f32(parsed.height_px))
}

fn save_sheet_height(path: &Path, height_px: f32) {
    let rounded = (f64::from(height_px) * 100.0).round() / 100.0;
    let Ok(content) = serde_json::to_string(&ScratchSheetPreference {
        version: SCRATCH_SHEET_VERSION,
        height_px: rounded,
    }) else {
        return;
    };
    let Some(parent) = path.parent() else {
        return;
    };
    if std::fs::create_dir_all(parent).is_err() {
        return;
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, format!("{content}\n")).is_err() {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "independent sheet facts (zoom, search, drag preference, placement in flight, root available); the lifecycle itself is the `Phase` enum"
)]
struct ScratchCore {
    phase: Phase,
    generation: u64,
    active: Option<ActiveInfo>,
    active_target: Option<FilesRootTarget>,
    sessions: BTreeMap<ScratchKey, ScratchSession>,
    target_index: BTreeMap<(EnvironmentId, CoreId, String), ScratchKey>,
    terminal_cwds: TerminalCwdIndex,
    busy_roots: BTreeMap<(EnvironmentId, CoreId, String), bool>,
    retained_target: Option<FilesRootTarget>,
    pending_input: VecDeque<String>,
    pending_input_bytes: usize,
    return_focus: Option<FocusReturn>,
    focus_target: String,
    paste_generation: u64,
    held_paste_enabled: bool,
    pending_held_paste: Option<PendingHeldPaste>,
    search_open: bool,
    zoomed: bool,
    stage_width: f32,
    stage_height: f32,
    height_ratio: f32,
    height_px: f32,
    height_user_set: bool,
    sheet_width_px: f32,
    sheet_height_px: f32,
    cols: u16,
    rows: u16,
    error: String,
    recovery_action: String,
    open_as_pane_busy: bool,
    open_as_pane_generation: u64,
    connectivity: Connectivity,
    root_available: bool,
    revision: u64,
}

impl Default for ScratchCore {
    fn default() -> Self {
        let mut core = Self {
            phase: Phase::Hidden,
            generation: 0,
            active: None,
            active_target: None,
            sessions: BTreeMap::new(),
            target_index: BTreeMap::new(),
            terminal_cwds: TerminalCwdIndex::new(),
            busy_roots: BTreeMap::new(),
            retained_target: None,
            pending_input: VecDeque::new(),
            pending_input_bytes: 0,
            return_focus: None,
            focus_target: String::from("main-pane"),
            paste_generation: 0,
            held_paste_enabled: false,
            pending_held_paste: None,
            search_open: false,
            zoomed: false,
            stage_width: DEFAULT_STAGE_WIDTH,
            stage_height: DEFAULT_STAGE_HEIGHT,
            height_ratio: DEFAULT_HEIGHT_RATIO,
            height_px: 0.0,
            height_user_set: false,
            sheet_width_px: DEFAULT_STAGE_WIDTH,
            sheet_height_px: 0.0,
            cols: 20,
            rows: 4,
            error: String::new(),
            recovery_action: String::new(),
            open_as_pane_busy: false,
            open_as_pane_generation: 0,
            connectivity: Connectivity::default(),
            root_available: false,
            revision: 0,
        };
        core.recompute_geometry();
        core
    }
}

impl ScratchCore {
    fn bump_generation(&mut self) -> u64 {
        self.generation = self.generation.saturating_add(1);
        self.generation
    }

    fn bump_open_as_pane_generation(&mut self) {
        self.open_as_pane_generation = self.open_as_pane_generation.saturating_add(1);
        self.open_as_pane_busy = false;
    }

    fn recompute_geometry(&mut self) {
        let stage_h = self.stage_height.max(1.0);
        let stage_w = self.stage_width.max(1.0);
        let min = MIN_HEIGHT_PX.min(stage_h);
        let max = (stage_h * MAX_HEIGHT_RATIO).floor().max(min);
        if self.height_user_set {
            self.height_px = self.height_px.clamp(min, max);
            self.height_ratio = (self.height_px / stage_h).clamp(0.0, MAX_HEIGHT_RATIO);
        } else {
            let ratio = self.height_ratio.clamp(0.1, MAX_HEIGHT_RATIO);
            self.height_px = (stage_h * ratio).round().clamp(min, max);
        }
        self.sheet_width_px = stage_w;
        self.sheet_height_px = if self.zoomed { stage_h } else { self.height_px };
        let (cols, rows) = compute_grid(self.sheet_width_px, self.sheet_height_px);
        self.cols = cols;
        self.rows = rows;
    }

    fn set_stage_geometry(&mut self, width: f64, height: f64) {
        if width.is_finite() && width > 0.0 {
            self.stage_width = narrow_f32(width);
        }
        if height.is_finite() && height > 0.0 {
            self.stage_height = narrow_f32(height);
        }
        self.recompute_geometry();
    }

    fn set_sheet_height(&mut self, height_px: f64) {
        if !height_px.is_finite() || height_px <= 0.0 {
            return;
        }
        let stage_h = self.stage_height.max(1.0);
        let min = MIN_HEIGHT_PX.min(stage_h);
        let max = (stage_h * MAX_HEIGHT_RATIO).floor().max(min);
        self.height_px = narrow_f32(height_px).clamp(min, max);
        self.height_user_set = true;
        self.height_ratio = (self.height_px / stage_h).clamp(0.0, MAX_HEIGHT_RATIO);
        self.sheet_height_px = if self.zoomed { stage_h } else { self.height_px };
        let (cols, rows) = compute_grid(self.sheet_width_px, self.sheet_height_px);
        self.cols = cols;
        self.rows = rows;
    }

    /// Records measured outer sheet dimensions for exact PTY grid sizing without changing the
    /// remembered height ratio / drag preference (`SIGO-1190`).
    fn set_sheet_size(&mut self, width_px: f64, height_px: f64) {
        if width_px.is_finite() && width_px > 0.0 {
            self.sheet_width_px = narrow_f32(width_px);
        }
        if height_px.is_finite() && height_px > 0.0 {
            let stage_h = self.stage_height.max(1.0);
            let min = MIN_HEIGHT_PX.min(stage_h);
            let max = (stage_h * MAX_HEIGHT_RATIO).floor().max(min);
            self.sheet_height_px = if self.zoomed {
                narrow_f32(height_px).max(1.0)
            } else {
                narrow_f32(height_px).clamp(min, max)
            };
        }
        let (cols, rows) = compute_grid(self.sheet_width_px, self.sheet_height_px);
        self.cols = cols;
        self.rows = rows;
    }

    fn current_grid(&self) -> (u16, u16) {
        (self.cols, self.rows)
    }

    fn snapshot(&self) -> ScratchSnapshot {
        let phase = self.phase.as_str();
        let open = self.phase.is_shown();
        let active = self.active.as_ref();
        let pane_id = active
            .and_then(|a| a.pane_id.clone())
            .unwrap_or_else(|| PaneId::from_static(SCRATCH_PANE_ID));
        let terminal_id = active.and_then(|a| a.terminal_id.clone());
        let root = active.map(|a| a.root.clone()).unwrap_or_default();
        let name = active.map(|a| a.name.clone()).unwrap_or_default();
        let space_id = active.map(|a| a.space_id.clone());
        let root_source = active.map(|a| a.source.clone()).unwrap_or_default();
        let heading = if name.is_empty() {
            String::from("Scratch")
        } else {
            format!("Scratch · {name}")
        };
        let ready = matches!(self.phase, Phase::Ready { .. });
        let paste_enabled = is_paste_enabled_for_focus(&self.focus_target, &self.phase);
        let search_enabled = match self.focus_target.as_str() {
            "scratch-input" => ready,
            "scratch-search" | "main-pane" => true,
            _ => false,
        };
        let has_live_session = active
            .and_then(ActiveInfo::key)
            .is_some_and(|key| self.sessions.contains_key(&key));
        let env_id = self.connectivity.environment_id.clone();
        let core_id = self.connectivity.core_id.clone();
        let busy_root = if root.is_empty() {
            self.retained_target
                .as_ref()
                .map(|t| t.root_path_hint.clone())
                .filter(|r| !r.is_empty())
        } else {
            Some(root.clone())
        };
        let foreground_busy = if let (Some(env_id), Some(core_id), Some(root)) =
            (env_id, core_id, busy_root.as_ref())
        {
            self.busy_roots
                .get(&(env_id.clone(), core_id.clone(), root.clone()))
                .copied()
                .unwrap_or(false)
                || self.sessions.values().any(|session| {
                    session.environment_id == env_id
                        && session.core_id == core_id
                        && &session.root_path == root
                        && session.foreground_busy
                })
        } else {
            false
        };
        let disabled_reason = self.disabled_reason();
        let can_open = !matches!(self.phase, Phase::CoreLost)
            && self.connectivity.connected
            && disabled_reason.is_empty();
        let needs_space = matches!(self.phase, Phase::NeedsSpace);
        ScratchSnapshot {
            open,
            phase: phase.to_owned(),
            pane_id: pane_id.into(),
            terminal_id: terminal_id.into(),
            root,
            name,
            heading,
            zoomed: self.zoomed,
            focus_target: self.focus_target.clone(),
            paste_menu_enabled: paste_enabled,
            search_command_enabled: search_enabled,
            search_open: self.search_open,
            observing: false,
            paste_generation: self.paste_generation,
            generation: self.generation,
            error: self.error.clone(),
            recovery_action: self.recovery_action.clone(),
            root_source,
            space_id: space_id.into(),
            foreground_busy,
            can_open,
            disabled_reason,
            needs_space,
            open_as_pane_busy: self.open_as_pane_busy,
            height_ratio: self.height_ratio,
            height_px: pixels(self.height_px.round()),
            stage_width_px: pixels(self.stage_width.round()),
            stage_height_px: pixels(self.stage_height.round()),
            sheet_width_px: pixels(self.sheet_width_px.round()),
            sheet_height_px: pixels(self.sheet_height_px.round()),
            cols: self.cols,
            rows: self.rows,
            pending_input_bytes: u32::try_from(self.pending_input_bytes).unwrap_or(u32::MAX),
            has_live_session,
            revision: self.revision,
        }
    }

    fn disabled_reason(&self) -> String {
        if !self.connectivity.connected {
            return self.connectivity.disabled_reason.clone();
        }
        if !self.root_available
            && self.active.is_none()
            && self.active_target.is_none()
            && !self.phase.is_shown()
        {
            return String::from("no_root");
        }
        if matches!(self.phase, Phase::CoreLost)
            || !self.connectivity.input_allowed
            || matches!(
                self.connectivity.core_phase.as_str(),
                "warning" | "reconnecting" | "grace"
            )
        {
            return String::from("core_lost");
        }
        String::new()
    }

    fn apply_focus_locked(&mut self, target: &str) {
        if self.focus_target != target {
            target.clone_into(&mut self.focus_target);
            self.paste_generation = self.paste_generation.saturating_add(1);
        }
    }

    fn record_retained_target(&mut self, target: &FilesRootTarget) {
        if target.source == "retained" {
            return;
        }
        let mut next = target.clone();
        if next.root_path_hint.trim().is_empty()
            && let Some(previous) = &self.retained_target
            && previous.environment_id == next.environment_id
            && previous.core_id == next.core_id
            && previous.target_key() == next.target_key()
        {
            // Keep the last Host-verified canonical root/name hint for the same Workbench surface.
            next.root_path_hint.clone_from(&previous.root_path_hint);
            next.name_hint.clone_from(&previous.name_hint);
        }
        self.retained_target = Some(next);
        self.root_available = true;
    }

    fn refresh_root_available(&mut self, resolved: Option<&FilesRootTarget>) {
        if let Some(target) = resolved
            && target.source != "retained"
        {
            self.record_retained_target(target);
        }
        self.root_available = resolved.is_some() || self.retained_target.is_some();
    }

    fn start_open(
        &mut self,
        target: Option<FilesRootTarget>,
        cache_hit: Option<ScratchSession>,
        return_focus: Option<FocusReturn>,
        keep_active: bool,
    ) -> u64 {
        let generation = self.bump_generation();
        self.bump_open_as_pane_generation();
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.error.clear();
        self.recovery_action.clear();
        self.apply_focus_locked("scratch-input");
        if !keep_active && return_focus.is_some() {
            self.return_focus = return_focus;
        }
        let Some(target) = target else {
            self.phase = Phase::NeedsSpace;
            self.active = None;
            self.active_target = None;
            return generation;
        };
        if let Some(session) = cache_hit {
            let resolved_target = target.clone().with_hint(&session.root_path, &session.name);
            self.record_retained_target(&resolved_target);
            self.target_index.insert(
                (
                    target.environment_id.clone(),
                    target.core_id.clone(),
                    target.target_key(),
                ),
                session.key(),
            );
            self.phase = Phase::Ready { generation };
            self.active = Some(ActiveInfo::from_session(&session));
            self.active_target = Some(resolved_target);
            self.focus_target = String::from("scratch-input");
            self.pending_input.clear();
            self.pending_input_bytes = 0;
            return generation;
        }
        if !keep_active
            || self
                .active
                .as_ref()
                .is_none_or(|active| active.target_key != target.target_key())
        {
            self.active = Some(ActiveInfo::from_target(&target));
            self.active_target = Some(target);
        }
        self.phase = Phase::Opening { generation };
        generation
    }

    fn begin_needs_space(&mut self, return_focus: Option<FocusReturn>) -> u64 {
        let generation = self.bump_generation();
        self.bump_open_as_pane_generation();
        self.phase = Phase::NeedsSpace;
        self.active = None;
        self.active_target = None;
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.error.clear();
        self.recovery_action.clear();
        if self.return_focus.is_none() {
            self.return_focus = return_focus;
        }
        generation
    }

    fn cancel_needs_space(&mut self) -> Option<FocusReturn> {
        if !matches!(self.phase, Phase::NeedsSpace) {
            return None;
        }
        self.bump_generation();
        self.phase = Phase::Hidden;
        self.error.clear();
        self.recovery_action.clear();
        self.return_focus.take()
    }

    fn find_session_by_root(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        root: &str,
    ) -> Option<ScratchSession> {
        self.sessions
            .get(&ScratchKey {
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                root: root.to_owned(),
            })
            .cloned()
    }

    fn find_session_for_target(&self, target: &FilesRootTarget) -> Option<ScratchSession> {
        let index_key = (
            target.environment_id.clone(),
            target.core_id.clone(),
            target.target_key(),
        );
        if let Some(key) = self.target_index.get(&index_key)
            && let Some(session) = self.sessions.get(key)
        {
            return Some(session.clone());
        }
        let root_hint = target.root_path_hint.trim();
        if !root_hint.is_empty() {
            return self.find_session_by_root(&target.environment_id, &target.core_id, root_hint);
        }
        None
    }

    fn remove_session(&mut self, key: &ScratchKey) -> Option<ScratchSession> {
        let removed = self.sessions.remove(key);
        self.target_index.retain(|_, value| value != key);
        removed
    }

    fn invalidate_session_pane(&mut self, pane_id: &PaneId, terminal_id: Option<&TerminalId>) {
        let keys: Vec<ScratchKey> = self
            .sessions
            .iter()
            .filter(|(_, s)| &s.pane_id == pane_id || Some(&s.terminal_id) == terminal_id)
            .map(|(k, _)| k.clone())
            .collect();
        for key in keys {
            self.remove_session(&key);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "state transition carries resolved terminal identity and target metadata"
    )]
    fn complete_open(
        &mut self,
        generation: u64,
        info: &ScratchTerminalInfo,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        target: &FilesRootTarget,
        pane_id: PaneId,
        foreground_busy: bool,
    ) -> CompleteOpen {
        if self.generation != generation
            || !matches!(self.phase, Phase::Opening { generation: g } if g == generation)
        {
            return CompleteOpen::Stale;
        }
        let key = ScratchKey {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            root: info.root.clone(),
        };
        let previous = self.sessions.get(&key).cloned();
        let previous_pane = previous
            .as_ref()
            .filter(|old| old.pane_id != pane_id)
            .map(|old| old.pane_id.clone());
        if let Some(old_pane) = &previous_pane {
            self.invalidate_session_pane(old_pane, None);
        }
        let session = ScratchSession {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            root_path: info.root.clone(),
            name: info.name.clone(),
            pane_id: pane_id.clone(),
            terminal_id: info.terminal_id.clone(),
            space_id: target.space_id.clone(),
            source: target.source.clone(),
            target_key: target.target_key(),
            foreground_busy,
            terminal_live: true,
        };
        self.sessions.insert(key.clone(), session);
        self.target_index.insert(
            (
                environment_id.to_owned(),
                core_id.to_owned(),
                target.target_key(),
            ),
            key,
        );
        let resolved_target = target.clone().with_hint(&info.root, &info.name);
        self.retained_target = Some(resolved_target.clone());
        self.root_available = true;
        self.active = Some(ActiveInfo {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            pane_id: Some(pane_id),
            terminal_id: Some(info.terminal_id.clone()),
            root: info.root.clone(),
            name: info.name.clone(),
            space_id: target.space_id.clone(),
            source: target.source.clone(),
            target_key: target.target_key(),
        });
        self.active_target = Some(resolved_target);
        self.phase = Phase::Ready { generation };
        self.error.clear();
        self.recovery_action.clear();
        self.focus_target = String::from("scratch-input");
        self.pending_input_bytes = 0;
        let flush: Vec<String> = self.pending_input.drain(..).collect();
        self.pending_input_bytes = 0;
        CompleteOpen::Applied {
            flush,
            previous_pane,
        }
    }

    fn fail_open(&mut self, generation: u64, message: String, recovery: String) -> bool {
        if self.generation != generation
            || !matches!(self.phase, Phase::Opening { generation: g } if g == generation)
        {
            return false;
        }
        self.phase = Phase::Error {
            recovery: recovery.clone(),
        };
        self.error = message;
        self.recovery_action = recovery;
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.focus_target = String::from("scratch-input");
        self.paste_generation = self.paste_generation.saturating_add(1);
        true
    }

    fn begin_recovery(&mut self) -> Option<(u64, Option<FilesRootTarget>)> {
        if !matches!(self.phase, Phase::CoreLost) {
            return None;
        }
        let generation = self.bump_generation();
        self.bump_open_as_pane_generation();
        self.phase = Phase::Opening { generation };
        self.error.clear();
        self.recovery_action.clear();
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.focus_target = String::from("scratch-input");
        self.paste_generation = self.paste_generation.saturating_add(1);
        Some((generation, self.active_target.clone()))
    }

    fn retry(&mut self) -> Option<(u64, Option<FilesRootTarget>)> {
        if !self.connectivity.connected {
            return None;
        }
        match self.phase {
            Phase::CoreLost | Phase::Error { .. } => {
                let generation = self.bump_generation();
                self.bump_open_as_pane_generation();
                self.phase = Phase::Opening { generation };
                self.error.clear();
                self.recovery_action.clear();
                self.pending_input.clear();
                self.pending_input_bytes = 0;
                self.pending_held_paste = None;
                self.search_open = false;
                self.focus_target = String::from("scratch-input");
                self.paste_generation = self.paste_generation.saturating_add(1);
                Some((generation, self.active_target.clone()))
            }
            _ => None,
        }
    }

    fn hide(&mut self) -> HideOutcome {
        let was_open = self.phase.is_shown() || matches!(self.phase, Phase::NeedsSpace);
        let pane_to_hide = self.active.as_ref().and_then(|a| a.pane_id.clone());
        self.bump_generation();
        self.bump_open_as_pane_generation();
        self.phase = Phase::Hidden;
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.error.clear();
        self.recovery_action.clear();
        self.apply_focus_locked("main-pane");
        let restore_focus = if was_open {
            self.return_focus.take()
        } else {
            None
        };
        HideOutcome {
            generation: self.generation,
            restore_focus,
            pane_to_hide,
            was_open,
        }
    }

    fn set_zoomed(&mut self, zoomed: bool) -> (u16, u16) {
        if self.zoomed != zoomed {
            self.zoomed = zoomed;
            self.recompute_geometry();
        }
        self.current_grid()
    }

    fn apply_focus_target(&mut self, target: &str) -> Result<(), ShellError> {
        let normalized = match target {
            "main-pane" | "scratch-input" | "scratch-header" | "scratch-search" | "sidebar" => {
                target
            }
            other => {
                return Err(ShellError::InvalidIntent(format!(
                    "unsupported scratch focus target: {other}"
                )));
            }
        };
        self.apply_focus_locked(normalized);
        Ok(())
    }

    fn queue_input(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let available = MAX_PENDING_INPUT_BYTES.saturating_sub(self.pending_input_bytes);
        if available == 0 {
            return;
        }
        let bytes = text.as_bytes();
        if bytes.len() <= available {
            self.pending_input.push_back(text.to_owned());
            self.pending_input_bytes += bytes.len();
        } else {
            let mut end = available;
            while end > 0 && !text.is_char_boundary(end) {
                end -= 1;
            }
            if end > 0 {
                let clipped = &text[..end];
                self.pending_input.push_back(clipped.to_owned());
                self.pending_input_bytes += clipped.len();
            }
        }
    }

    fn active_pane_id(&self) -> Option<PaneId> {
        self.active.as_ref().and_then(|a| a.pane_id.clone())
    }

    fn active_terminal_and_pane(&self) -> Option<(TerminalId, PaneId)> {
        if !matches!(self.phase, Phase::Ready { .. }) {
            return None;
        }
        let active = self.active.as_ref()?;
        Some((active.terminal_id.clone()?, active.pane_id.clone()?))
    }

    /// Ends every session after the core went away; returns whether the sheet was shown.
    fn on_core_lost(&mut self, disabled_reason: &str) -> bool {
        self.connectivity.connected = false;
        disabled_reason.clone_into(&mut self.connectivity.disabled_reason);
        self.connectivity.input_allowed = false;
        self.root_available = self.retained_target.is_some();
        let was_open = self.phase.is_shown();
        self.bump_generation();
        self.bump_open_as_pane_generation();
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.sessions.clear();
        self.target_index.clear();
        self.terminal_cwds.clear();
        self.busy_roots.clear();
        if was_open {
            self.phase = Phase::CoreLost;
            self.error = String::from(
                "The computer disconnected. Reconnect to continue using this Scratch terminal.",
            );
            self.recovery_action = String::from("reconnect");
            self.focus_target = String::from("scratch-input");
            self.paste_generation = self.paste_generation.saturating_add(1);
            return true;
        }
        if matches!(
            self.phase,
            Phase::Opening { .. } | Phase::Ready { .. } | Phase::Error { .. }
        ) {
            self.phase = Phase::CoreLost;
        }
        false
    }

    fn on_core_replaced(&mut self) -> bool {
        self.sessions.clear();
        self.target_index.clear();
        self.terminal_cwds.clear();
        self.busy_roots.clear();
        self.phase.is_shown()
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "connectivity snapshot mirrors workbench/core state fields"
    )]
    fn apply_connectivity(
        &mut self,
        disabled_reason: &str,
        environment_id: Option<&EnvironmentId>,
        core_id: Option<&CoreId>,
        epoch: u64,
        input_allowed: bool,
        core_phase: &str,
        root_available_hint: bool,
    ) {
        self.connectivity = Connectivity {
            connected: disabled_reason.is_empty(),
            environment_id: environment_id.cloned(),
            core_id: core_id.cloned(),
            epoch,
            disabled_reason: disabled_reason.to_owned(),
            input_allowed,
            core_phase: core_phase.to_owned(),
        };
        self.root_available = self.retained_target.is_some() || root_available_hint;
    }

    fn apply_terminal_event(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        term: &ProjectedTerminalInfo,
    ) -> Option<ShellExitOutcome> {
        let is_live = term.state == "live";
        let cwd_key = (
            environment_id.to_owned(),
            core_id.to_owned(),
            term.terminal_id.clone(),
        );
        if is_live {
            if let Some(cwd) = term.cwd.as_deref().filter(|cwd| !cwd.trim().is_empty()) {
                self.terminal_cwds.insert(cwd_key, cwd.to_owned());
            }
        } else {
            self.terminal_cwds.remove(&cwd_key);
        }
        if let Some(scratch) = &term.scratch {
            if scratch.root.is_empty() {
                return None;
            }
            let busy = is_live && scratch.foreground_busy.unwrap_or(false);
            self.busy_roots.insert(
                (
                    environment_id.to_owned(),
                    core_id.to_owned(),
                    scratch.root.clone(),
                ),
                busy,
            );
            let key = ScratchKey {
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                root: scratch.root.clone(),
            };
            if is_live {
                if let Some(session) = self.sessions.get_mut(&key)
                    && session.terminal_id == term.terminal_id
                {
                    session.foreground_busy = busy;
                }
                return None;
            }
            return self.handle_shell_gone(
                environment_id,
                core_id,
                &scratch.root,
                &term.terminal_id,
            );
        }
        if !is_live {
            return self.handle_removed_terminal(environment_id, core_id, &term.terminal_id);
        }
        // A live terminal without the Scratch label is an ordinary layout terminal: Host cleared the
        // label after `Open as pane`. A placement of this app settles by itself; one of another
        // device ends the cached Scratch session here.
        if self.open_as_pane_busy {
            return None;
        }
        let mut outcome = self.forget_terminal(environment_id, core_id, &term.terminal_id)?;
        outcome.terminal_live = true;
        Some(outcome)
    }

    fn handle_removed_terminal(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> Option<ShellExitOutcome> {
        self.terminal_cwds.remove(&(
            environment_id.to_owned(),
            core_id.to_owned(),
            terminal_id.to_owned(),
        ));
        self.forget_terminal(environment_id, core_id, terminal_id)
    }

    /// The terminal is no longer the Scratch of its root.
    fn forget_terminal(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> Option<ShellExitOutcome> {
        let session = self
            .sessions
            .values()
            .find(|s| {
                &s.environment_id == environment_id
                    && &s.core_id == core_id
                    && &s.terminal_id == terminal_id
            })
            .cloned();
        let active_match = self.active.as_ref().is_some_and(|a| {
            &a.environment_id == environment_id
                && &a.core_id == core_id
                && a.terminal_id.as_ref() == Some(terminal_id)
        });
        if let Some(session) = session {
            self.remove_session(&session.key());
            if active_match
                || self
                    .active
                    .as_ref()
                    .is_some_and(|a| a.root == session.root_path && &a.core_id == core_id)
            {
                return Some(self.clear_active_after_exit(&session));
            }
            return None;
        }
        if active_match {
            let active = self.active.as_ref()?;
            let pane_id = active.pane_id.clone();
            let was_open = self.phase.is_shown();
            self.finish_exit_state();
            return Some(ShellExitOutcome {
                was_open,
                restore_focus: if was_open {
                    self.return_focus.clone()
                } else {
                    None
                },
                pane_to_unmount: pane_id,
                terminal_id: terminal_id.to_owned(),
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                terminal_live: false,
            });
        }
        None
    }

    fn handle_shell_gone(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        root: &str,
        terminal_id: &TerminalId,
    ) -> Option<ShellExitOutcome> {
        let key = ScratchKey {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            root: root.to_owned(),
        };
        let removed = self.remove_session(&key);
        self.terminal_cwds.remove(&(
            environment_id.to_owned(),
            core_id.to_owned(),
            terminal_id.to_owned(),
        ));
        self.busy_roots.insert(
            (
                environment_id.to_owned(),
                core_id.to_owned(),
                root.to_owned(),
            ),
            false,
        );
        let active_match = self.active.as_ref().is_some_and(|a| {
            &a.environment_id == environment_id
                && &a.core_id == core_id
                && (a.root == root || a.terminal_id.as_ref() == Some(terminal_id))
        });
        if active_match {
            let active = self.active.as_ref()?;
            let session = removed.unwrap_or_else(|| ScratchSession {
                environment_id: environment_id.to_owned(),
                core_id: core_id.to_owned(),
                root_path: root.to_owned(),
                name: String::new(),
                pane_id: active
                    .pane_id
                    .clone()
                    .unwrap_or_else(|| PaneId::from_static(SCRATCH_PANE_ID)),
                terminal_id: terminal_id.to_owned(),
                space_id: active.space_id.clone(),
                source: String::new(),
                target_key: String::new(),
                foreground_busy: false,
                terminal_live: false,
            });
            return Some(self.clear_active_after_exit(&session));
        }
        None
    }

    fn clear_active_after_exit(&mut self, session: &ScratchSession) -> ShellExitOutcome {
        let was_open = self.phase.is_shown();
        let pane_to_unmount = self
            .active
            .as_ref()
            .and_then(|a| a.pane_id.clone())
            .or_else(|| Some(session.pane_id.clone()));
        self.finish_exit_state();
        let restore_focus = if was_open {
            self.return_focus.take()
        } else {
            self.return_focus = None;
            None
        };
        ShellExitOutcome {
            was_open,
            restore_focus,
            pane_to_unmount,
            terminal_id: session.terminal_id.clone(),
            environment_id: session.environment_id.clone(),
            core_id: session.core_id.clone(),
            terminal_live: false,
        }
    }

    fn finish_exit_state(&mut self) {
        self.bump_generation();
        self.bump_open_as_pane_generation();
        self.phase = Phase::Hidden;
        self.active = None;
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.pending_held_paste = None;
        self.search_open = false;
        self.error.clear();
        self.recovery_action.clear();
        self.apply_focus_locked("main-pane");
    }

    fn begin_open_as_pane(&mut self) -> Option<(u64, TerminalId, PaneId, FilesRootTarget)> {
        if self.open_as_pane_busy {
            return None;
        }
        let (terminal_id, pane_id) = self.active_terminal_and_pane()?;
        let active = self.active.as_ref()?;
        let target = self
            .active_target
            .clone()
            .unwrap_or_else(|| FilesRootTarget {
                environment_id: active.environment_id.clone(),
                core_id: active.core_id.clone(),
                space_id: active.space_id.clone(),
                tab_id: Default::default(),
                origin_pane_id: Default::default(),
                kind: FilesRootTargetKind::Space {
                    space_id: active.space_id.clone(),
                },
                source: active.source.clone(),
                root_path_hint: active.root.clone(),
                name_hint: active.name.clone(),
            });
        self.open_as_pane_generation = self.open_as_pane_generation.saturating_add(1);
        self.open_as_pane_busy = true;
        self.error.clear();
        self.recovery_action.clear();
        Some((self.open_as_pane_generation, terminal_id, pane_id, target))
    }

    fn settle_open_as_pane_success(
        &mut self,
        token: u64,
        terminal_id: &TerminalId,
        pane_id: &PaneId,
    ) -> bool {
        if token != self.open_as_pane_generation
            || !self.open_as_pane_busy
            || !matches!(self.phase, Phase::Ready { .. })
        {
            return false;
        }
        let Some(active) = self.active.as_ref() else {
            return false;
        };
        if active.terminal_id.as_ref() != Some(terminal_id)
            || active.pane_id.as_ref() != Some(pane_id)
        {
            return false;
        }
        let key = active.key();
        if let Some(key) = key {
            self.remove_session(&key);
        }
        self.invalidate_session_pane(pane_id, Some(terminal_id));
        self.bump_generation();
        self.open_as_pane_busy = false;
        self.phase = Phase::Hidden;
        self.active = None;
        self.search_open = false;
        self.error.clear();
        self.recovery_action.clear();
        self.apply_focus_locked("main-pane");
        self.pending_input.clear();
        self.pending_input_bytes = 0;
        self.return_focus = None;
        true
    }

    fn settle_open_as_pane_failure(&mut self, token: u64, message: String) -> bool {
        if token != self.open_as_pane_generation || !self.open_as_pane_busy {
            return false;
        }
        self.open_as_pane_busy = false;
        if matches!(self.phase, Phase::Ready { .. }) {
            self.error = message;
            self.recovery_action = String::from("retry_open_as_pane");
        }
        true
    }

    fn clear_placement_error(&mut self) {
        if matches!(self.phase, Phase::Ready { .. }) {
            self.error.clear();
            self.recovery_action.clear();
        }
    }

    fn open_as_pane_success_after_stale(&mut self, terminal_id: &TerminalId, pane_id: &PaneId) {
        self.invalidate_session_pane(pane_id, Some(terminal_id));
        if self.active.as_ref().is_some_and(|a| {
            a.terminal_id.as_ref() == Some(terminal_id) || a.pane_id.as_ref() == Some(pane_id)
        }) {
            self.active = None;
            self.active_target = None;
            if self.phase.is_shown() {
                self.phase = Phase::Hidden;
            }
        }
        if self.open_as_pane_busy {
            self.open_as_pane_busy = false;
        }
    }

    fn placement_token_current(&self, token: u64) -> bool {
        token == self.open_as_pane_generation && !self.open_as_pane_busy
    }

    #[cfg(test)]
    fn shell_exit_state_for_test(
        &mut self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        root: &str,
        terminal_id: &TerminalId,
    ) {
        let _ = self.handle_shell_gone(environment_id, core_id, root, terminal_id);
    }
}

struct ScratchInner {
    core: ScratchCore,
    last_menu_state: (bool, bool, bool),
    pending_space_picker_focus: Option<(u64, FocusReturn)>,
}

/// Thread-safe controller managing the Scratch sheet, per-root session cache, input guards, and
/// stale request invalidation (`DP-091`, `DP-112`, `SIGO-1189`).
#[derive(Clone)]
pub struct ScratchController {
    inner: Arc<Mutex<ScratchInner>>,
    workbench: WorkbenchManager,
    layout: LayoutController,
    shortcuts: ShortcutsController,
    web_surface: WebSurfaceController,
    spawner: RuntimeSpawner,
    snapshot_tx: watch::Sender<ScratchSnapshot>,
    revision: Arc<AtomicU64>,
    sheet_store_path: PathBuf,
}

impl ScratchController {
    #[must_use]
    pub fn new(
        workbench: WorkbenchManager,
        layout: LayoutController,
        shortcuts: ShortcutsController,
        web_surface: WebSurfaceController,
        spawner: RuntimeSpawner,
    ) -> Self {
        let sheet_store_path = crate::shortcuts::resolve_data_dir().join(SCRATCH_SHEET_FILE);
        let mut core = ScratchCore::default();
        if let Some(height) = load_sheet_height(&sheet_store_path) {
            core.height_px = height;
            core.height_user_set = true;
            core.recompute_geometry();
        }
        let initial_core_snap = core.snapshot();
        let last_menu_state = (
            initial_core_snap.open,
            initial_core_snap.can_open,
            initial_core_snap.foreground_busy,
        );
        let initial = initial_core_snap;
        let (snapshot_tx, _) = watch::channel(initial);
        Self {
            inner: Arc::new(Mutex::new(ScratchInner {
                core,
                last_menu_state,
                pending_space_picker_focus: None,
            })),
            workbench,
            layout,
            shortcuts,
            web_surface,
            spawner,
            snapshot_tx,
            revision: Arc::new(AtomicU64::new(0)),
            sheet_store_path,
        }
    }

    #[must_use]
    pub fn snapshot(&self) -> ScratchSnapshot {
        self.snapshot_tx.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ScratchSnapshot> {
        self.snapshot_tx.subscribe()
    }

    fn connected(&self) -> Option<ConnectedCoreHandle> {
        self.workbench.connected_core()
    }

    fn environment_id(&self) -> Option<EnvironmentId> {
        self.connected()
            .map(|handle| handle.environment_id)
            .or_else(|| {
                self.workbench
                    .store_snapshot()
                    .ok()
                    .and_then(|snapshot| snapshot.environment_id.into_option())
            })
    }

    fn return_focus_now(&self) -> Option<FocusReturn> {
        let web = self.web_surface.snapshot();
        match web.presentation {
            WebSurfacePresentation::Page => {
                return Some(FocusReturn::Web {
                    tab_id: web.active_tab_id,
                    route: web.active_route,
                });
            }
            WebSurfacePresentation::Peek => {
                return Some(FocusReturn::Web {
                    tab_id: web.peek_tab_id,
                    route: web.peek_route,
                });
            }
            WebSurfacePresentation::Workbench => {}
        }
        let pane_id = self.layout.snapshot().focused_pane_id.into_option()?;
        Some(FocusReturn::Pane { pane_id })
    }

    fn resolve_target(&self, core_retained: Option<&FilesRootTarget>) -> Option<FilesRootTarget> {
        let web = self.web_surface.snapshot();
        if web.presentation == WebSurfacePresentation::Page {
            let connected = self.connected();
            let environment_id = self.environment_id();
            if let (Some(core), Some(retained)) = (connected, core_retained)
                && Some(&retained.environment_id) == environment_id.as_ref()
                && retained.core_id == core.core_id
            {
                let mut target = retained.clone();
                target.source = String::from("retained");
                return Some(target);
            }
        }
        resolve_files_root_target(&self.workbench, &self.layout, core_retained)
    }

    /// Returns a target copy carrying a locally derivable canonical root hint when possible.
    fn target_with_local_root_hint(
        &self,
        mut target: FilesRootTarget,
        scene: Option<&LayoutSceneView>,
    ) -> FilesRootTarget {
        if target.root_path_hint.trim().is_empty() {
            let hint = self.inner.lock().map_or(None, |guard| {
                target_root_hint(&target, scene, &guard.core.terminal_cwds)
            });
            if let Some(hint) = hint {
                target.root_path_hint = hint;
            }
        }
        target
    }

    /// Looks up a live cached session for `target` by exact target key or canonical root, so the
    /// same root reopened from another surface (terminal, file, empty tab/Space, retained root)
    /// reuses the retained session without a Host summon.
    fn cached_session_for_target(
        &self,
        target: &FilesRootTarget,
        scene: Option<&LayoutSceneView>,
    ) -> Option<ScratchSession> {
        let lookup = self.target_with_local_root_hint(target.clone(), scene);
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.core.find_session_for_target(&lookup)
    }

    fn commit<R>(&self, f: impl FnOnce(&mut ScratchInner) -> R) -> (R, ScratchSnapshot) {
        let mut publish = None;
        let mut menu_state = None;
        let (result, snap) = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let before = guard.core.snapshot();
            let result = f(&mut guard);
            let mut after = guard.core.snapshot();
            if after != before {
                let rev = self
                    .revision
                    .fetch_add(1, Ordering::AcqRel)
                    .saturating_add(1);
                guard.core.revision = rev;
                after = guard.core.snapshot();
                publish = Some(after.clone());
                let state = (after.open, after.can_open, after.foreground_busy);
                if state != guard.last_menu_state {
                    guard.last_menu_state = state;
                    menu_state = Some(state);
                }
            }
            (result, after)
        };
        if let Some(snap) = publish {
            let _ = self.snapshot_tx.send_replace(snap);
        }
        if let Some((open, can_open, foreground_busy)) = menu_state {
            self.shortcuts
                .set_scratch_menu_state(open, can_open, foreground_busy);
        }
        (result, snap)
    }

    fn update_core<R>(&self, f: impl FnOnce(&mut ScratchCore) -> R) -> (R, ScratchSnapshot) {
        self.commit(|inner| f(&mut inner.core))
    }

    /// Requests opening or hiding Scratch; returns immediately with the visible phase (`opening`
    /// or `ready`/`hidden`) without awaiting Host resolution (`Decision 0113`, `SIGO-1189`).
    pub fn toggle(&self) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.snapshot();
        if snap.open || snap.needs_space {
            return Ok(self.close());
        }
        self.open()
    }

    /// Opens Scratch synchronously for the current Files root. Warm reopen reuses the cached live
    /// session without a Host summon; cold open shows the preparing sheet immediately.
    pub fn open(&self) -> Result<ScratchSnapshot, ShellError> {
        self.request_open(None, false)
    }

    fn request_open(
        &self,
        forced_target: Option<FilesRootTarget>,
        root_switch: bool,
    ) -> Result<ScratchSnapshot, ShellError> {
        let connected = self
            .connected()
            .ok_or_else(|| ShellError::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let return_focus = if root_switch {
            None
        } else {
            self.return_focus_now()
        };
        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let target = match forced_target {
            Some(target) => Some(target),
            None => self.resolve_target(retained.as_ref()),
        };
        let Some(target) = target else {
            self.web_surface.suspend_web_focus_for_native();
            let ((), snap) = self.update_core(|core| {
                core.apply_connectivity(
                    "",
                    Some(&environment_id),
                    Some(&core_id),
                    connected.epoch,
                    true,
                    "connected",
                    false,
                );
                core.refresh_root_available(None);
                core.begin_needs_space(return_focus);
            });
            self.capture_focus_from_web(snap.generation);
            return Ok(snap);
        };

        let scene = self.layout.current_scene();
        // Warm reopen check: cached session for this target (or its canonical root) whose mounted
        // pane still matches.
        let cached = self.cached_session_for_target(&target, scene.as_ref());
        let valid_cached = cached.and_then(|session| {
            let mounted_matches = self
                .workbench
                .terminal_pane(&session.pane_id)
                .is_some_and(|pane| pane.view_model().terminal_id == session.terminal_id);
            if mounted_matches && session.terminal_live {
                Some(session)
            } else {
                let _ = self.update_core(|core| {
                    let key = session.key();
                    core.remove_session(&key);
                });
                None
            }
        });

        let (_, snap) = self.update_core(|core| {
            core.apply_connectivity(
                "",
                Some(&environment_id),
                Some(&core_id),
                connected.epoch,
                true,
                "connected",
                true,
            );
            core.start_open(
                Some(target.clone()),
                valid_cached,
                return_focus,
                root_switch,
            )
        });
        if snap.phase == "ready" {
            let session = {
                let guard = self
                    .inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                guard.core.find_session_for_target(&target)
            };
            let _ = self.web_surface.suspend_web_focus_for_native();
            self.capture_focus_from_web(snap.generation);
            if let Some(session) = session {
                self.show_warm_session(snap.generation, &session);
            }
            return Ok(self.snapshot());
        }
        if snap.phase == "opening" {
            let generation = snap.generation;
            let _ = self.web_surface.suspend_web_focus_for_native();
            self.capture_focus_from_web(generation);
            self.spawn_summon(generation, target, connected, environment_id, core_id);
            return Ok(self.snapshot());
        }
        Ok(snap)
    }

    fn show_warm_session(&self, generation: u64, session: &ScratchSession) {
        for pane_id in self.visible_scratch_panes_except(&session.pane_id) {
            let _ = self.workbench.set_pane_visibility_quiet(&pane_id, false);
        }
        let _ = self
            .workbench
            .set_pane_visibility_quiet(&session.pane_id, true);
        self.workbench.focus_pane_if_present(&session.pane_id);
        self.workbench.attend_pane(&session.pane_id);
        self.focus_scratch_guarded(generation, &session.pane_id);
        let _ = self.workbench.sync_snapshot();
    }

    fn visible_scratch_panes_except(&self, keep: &PaneId) -> Vec<PaneId> {
        self.workbench
            .store_snapshot()
            .map(|s| {
                s.panes
                    .into_iter()
                    .filter(|p| {
                        p.visible
                            && p.pane_id.as_ref() != keep
                            && is_scratch_pane_id(p.pane_id.as_ref())
                    })
                    .map(|p| p.pane_id.into_inner())
                    .collect()
            })
            .unwrap_or_default()
    }

    fn spawn_summon(
        &self,
        generation: u64,
        target: FilesRootTarget,
        connected: ConnectedCoreHandle,
        environment_id: EnvironmentId,
        core_id: CoreId,
    ) {
        let this = self.clone();
        self.spawner.spawn_tracked(async move {
            let summon_target = match &target.kind {
                FilesRootTargetKind::Terminal { terminal_id } => ScratchSummonTarget::Terminal {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                    terminal_id: terminal_id.clone(),
                },
                FilesRootTargetKind::File { path } => ScratchSummonTarget::File {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                    path: path.clone(),
                },
                FilesRootTargetKind::Space { space_id } => ScratchSummonTarget::Space {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                    space_id: space_id.clone(),
                },
            };
            let result = connected.env.summon_scratch(summon_target).await;
            this.finish_summon(
                generation,
                &environment_id,
                &core_id,
                &target,
                result.map_err(|err| ShellError::Workbench(err.to_string())),
            )
            .await;
        });
    }

    async fn finish_summon(
        &self,
        generation: u64,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        target: &FilesRootTarget,
        result: Result<ScratchTerminalInfo, ShellError>,
    ) {
        match result {
            Ok(info) => {
                if !self.is_opening_generation(generation) {
                    return;
                }
                let pane_id = scratch_pane_id_for_root(environment_id, core_id, &info.root);
                let existing_matches = self
                    .workbench
                    .terminal_pane(&pane_id)
                    .is_some_and(|pane| pane.view_model().terminal_id == info.terminal_id);
                let mut newly_mounted = false;
                if !existing_matches {
                    if self.workbench.terminal_pane(&pane_id).is_some() {
                        self.workbench.unmount_pane_if_present(&pane_id);
                    }
                    if let Err(err) = self
                        .workbench
                        .mount_overlay_pane(pane_id.clone(), info.terminal_id.clone(), false)
                        .await
                    {
                        self.fail_open(
                            generation,
                            format!(
                                "Could not attach the Scratch terminal. Check the connection and try again. ({err})"
                            ),
                        );
                        return;
                    }
                    newly_mounted = true;
                }
                if !self.is_opening_generation(generation) {
                    if newly_mounted && !self.pane_is_cached(&pane_id) {
                        self.workbench.unmount_pane_if_present(&pane_id);
                    }
                    return;
                }
                let busy = self.inner.lock().is_ok_and(|guard| {
                    guard
                        .core
                        .busy_roots
                        .get(&(
                            environment_id.to_owned(),
                            core_id.to_owned(),
                            info.root.clone(),
                        ))
                        .copied()
                        .unwrap_or(false)
                });
                let (complete, _) = self.update_core(|core| {
                    core.complete_open(
                        generation,
                        &info,
                        environment_id,
                        core_id,
                        target,
                        pane_id.clone(),
                        busy,
                    )
                });
                match complete {
                    CompleteOpen::Stale => {
                        if newly_mounted && !self.pane_is_cached(&pane_id) {
                            self.workbench.unmount_pane_if_present(&pane_id);
                        }
                    }
                    CompleteOpen::Applied {
                        flush,
                        previous_pane,
                    } => {
                        if let Some(old) = previous_pane
                            && old != pane_id
                        {
                            self.workbench.unmount_pane_if_present(&old);
                        }
                        for other in self.visible_scratch_panes_except(&pane_id) {
                            let _ = self.workbench.set_pane_visibility_quiet(&other, false);
                        }
                        let _ = self.workbench.set_pane_visibility_quiet(&pane_id, true);
                        self.workbench.focus_pane_if_present(&pane_id);
                        self.workbench.attend_pane(&pane_id);
                        self.focus_scratch_guarded(generation, &pane_id);
                        self.flush_input(&pane_id, &flush);
                        let _ = self.workbench.sync_snapshot();
                    }
                }
            }
            Err(error) => {
                self.fail_open(
                    generation,
                    format!(
                        "Could not start the Scratch terminal. Check the connection and try again. ({error})"
                    ),
                );
            }
        }
    }

    fn pane_is_cached(&self, pane_id: &PaneId) -> bool {
        self.inner
            .lock()
            .is_ok_and(|guard| guard.core.sessions.values().any(|s| &s.pane_id == pane_id))
    }

    fn is_opening_generation(&self, generation: u64) -> bool {
        let snap = self.snapshot();
        snap.open && snap.phase == "opening" && snap.generation == generation
    }

    fn fail_open(&self, generation: u64, message: String) {
        let (applied, _) =
            self.update_core(|core| core.fail_open(generation, message, String::from("retry")));
        if applied {
            let _ = self.workbench.sync_snapshot();
        }
    }

    fn flush_input(&self, pane_id: &PaneId, chunks: &[String]) {
        let Some(pane) = self.workbench.terminal_pane(pane_id) else {
            return;
        };
        for chunk in chunks {
            let _ = pane.send_raw_bytes(chunk.as_bytes());
        }
    }

    fn focus_scratch_guarded(&self, generation: u64, pane_id: &PaneId) {
        let focus_token = self.web_surface.begin_focus_generation();
        let this = self.clone();
        let pane = pane_id.to_owned();
        self.spawner.spawn_tracked(async move {
            let snap = this.snapshot();
            if snap.generation != generation || snap.phase != "ready" {
                return;
            }
            let _ = this
                .web_surface
                .focus_pane_guarded(focus_token, Some(pane))
                .await;
        });
    }

    fn capture_focus_from_web(&self, generation: u64) {
        let snap = self.snapshot();
        if snap.generation == generation && (snap.open || snap.phase == "needs_space") {
            #[cfg(target_os = "macos")]
            let _ = crate::appkit::pane::focus_scratch_capture_if_current(generation);
        }
    }

    fn restore_focus(&self, hide_generation: u64, restore: Option<FocusReturn>) {
        self.restore_focus_with_policy(hide_generation, restore, true);
    }

    fn restore_focus_with_policy(
        &self,
        hide_generation: u64,
        restore: Option<FocusReturn>,
        allow_restore_caret: bool,
    ) {
        let Some(restore) = restore else {
            return;
        };
        let focus_token = self.web_surface.begin_focus_generation();
        let this = self.clone();
        self.spawner.spawn_tracked(async move {
            if this.snapshot().generation != hide_generation {
                return;
            }
            match restore {
                FocusReturn::Web { tab_id, route } => {
                    let ws = this.web_surface.snapshot();
                    let shown = match ws.presentation {
                        WebSurfacePresentation::Page => Some((ws.active_tab_id, ws.active_route)),
                        WebSurfacePresentation::Peek => Some((ws.peek_tab_id, ws.peek_route)),
                        WebSurfacePresentation::Workbench => None,
                    };
                    if let Some((active_id, active_route)) = shown {
                        let same_page = allow_restore_caret
                            && active_id == tab_id
                            && (route.is_empty() || active_route == route);
                        let _ = this
                            .web_surface
                            .focus_web_guarded(focus_token, same_page)
                            .await;
                    } else {
                        let target = this.valid_or_focused_pane(None);
                        let _ = this
                            .web_surface
                            .focus_pane_guarded(focus_token, target)
                            .await;
                        this.web_surface
                            .emit_web_focus_state_guarded(true, focus_token);
                    }
                }
                FocusReturn::Pane { pane_id } => {
                    let ws = this.web_surface.snapshot();
                    if ws.presentation == WebSurfacePresentation::Workbench {
                        let target = this.valid_or_focused_pane(Some(pane_id));
                        let _ = this
                            .web_surface
                            .focus_pane_guarded(focus_token, target)
                            .await;
                        this.web_surface
                            .emit_web_focus_state_guarded(true, focus_token);
                    } else if ws.presentation.shows_web() {
                        // The user moved to a Workspace page while Scratch was open: hide returns
                        // focus to the current page, not the old Workbench pane.
                        let _ = this.web_surface.focus_web_guarded(focus_token, false).await;
                    }
                }
            }
        });
    }

    fn valid_or_focused_pane(&self, candidate: Option<PaneId>) -> Option<PaneId> {
        if let Some(scene) = self.layout.current_scene() {
            if let Some(candidate) = candidate.as_ref()
                && scene.model.locate_pane(candidate).is_some()
            {
                return Some(candidate.to_owned());
            }
            return scene.focused_pane_id;
        }
        candidate.or_else(|| self.layout.snapshot().focused_pane_id.into_option())
    }

    /// Closes/hides the Scratch sheet without killing the underlying Scratch terminal; restores
    /// focus immediately at hide start to the still-valid previous owner (`Decision 0113`).
    pub fn close(&self) -> ScratchSnapshot {
        let (outcome, snap) = self.update_core(ScratchCore::hide);
        if let Some(pane_id) = &outcome.pane_to_hide {
            let _ = self.workbench.set_pane_visibility_quiet(pane_id, false);
        }
        if outcome.was_open {
            if outcome.restore_focus.is_some() {
                self.restore_focus(outcome.generation, outcome.restore_focus);
            } else {
                let focus_token = self.web_surface.begin_focus_generation();
                self.web_surface
                    .emit_web_focus_state_guarded(true, focus_token);
            }
        }
        let _ = self.workbench.sync_snapshot();
        snap
    }

    /// Retries the current failed or core-lost Scratch request with a fresh generation.
    pub fn retry(&self) -> Result<ScratchSnapshot, ShellError> {
        let connected = self
            .connected()
            .ok_or_else(|| ShellError::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = self.resolve_target(retained.as_ref());
        let (attempt, snap) = self.update_core(|core| {
            core.connectivity.connected = true;
            core.connectivity.environment_id = Some(environment_id.clone());
            core.connectivity.core_id = Some(core_id.clone());
            core.connectivity.disabled_reason.clear();
            core.refresh_root_available(resolved.as_ref());
            core.retry()
        });
        if let Some((generation, target)) = attempt {
            let target = target.or(resolved).or_else(|| retained.clone());
            if let Some(target) = target {
                self.capture_focus_from_web(generation);
                self.spawn_summon(generation, target, connected, environment_id, core_id);
            } else {
                self.update_core(|core| {
                    core.fail_open(
                        generation,
                        String::from("No Files root is available. Choose a Space to open Scratch."),
                        String::from("choose_space"),
                    );
                });
            }
            return Ok(self.snapshot());
        }
        Ok(snap)
    }

    /// Opens Scratch for an explicitly chosen Workspace Space (`SIGO-1191` chooser binding).
    pub fn open_for_space(&self, space_id: &SpaceId) -> Result<ScratchSnapshot, ShellError> {
        let connected = self
            .connected()
            .ok_or_else(|| ShellError::Workbench(String::from("local core is not connected")))?;
        let environment_id = connected.environment_id.clone();
        let target = workspace_space_target(&environment_id, &connected.core_id, space_id);
        self.request_open(Some(target), false)
    }

    /// Cancels the Workspace Space chooser (`needsSpace`) and schedules focus restoration to the
    /// page once the native dialog actually finishes closing (`SIGO-1191`).
    pub fn cancel_space_picker(&self) -> ScratchSnapshot {
        let ((restore, _), snap) =
            self.update_core(|core| (core.cancel_needs_space(), core.snapshot()));
        if let Some(restore) = restore {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.pending_space_picker_focus = Some((snap.generation, restore));
        }
        snap
    }

    /// Restores page focus after the Space chooser closed, without altering draft/selection/scroll.
    pub fn restore_space_picker_focus(&self) -> ScratchSnapshot {
        let pending = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.pending_space_picker_focus.take()
        };
        if let Some((generation, restore)) = pending {
            self.restore_focus(generation, Some(restore));
        }
        self.snapshot()
    }

    pub fn dismiss_error(&self) -> ScratchSnapshot {
        let ((), snap) = self.update_core(ScratchCore::clear_placement_error);
        snap
    }

    /// Toggles the Scratch sheet zoomed state and returns the updated geometry contract.
    pub fn toggle_zoom(&self) -> ScratchSnapshot {
        let zoomed = self.snapshot().zoomed;
        self.set_zoomed(!zoomed)
    }

    pub fn set_zoomed(&self, zoomed: bool) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            let grid = core.set_zoomed(zoomed);
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        self.snapshot()
    }

    /// Moves logical focus between `"main-pane"`, `"scratch-input"`, `"scratch-header"`,
    /// `"scratch-search"`, and `"sidebar"` (`DP-091`).
    pub fn set_focus(&self, target: &str) -> Result<ScratchSnapshot, ShellError> {
        let (_, snap) = self.update_core(|core| core.apply_focus_target(target));
        if target == "scratch-input"
            && snap.phase == "ready"
            && let Some(pane_id) = snap.pane_id.as_ref()
        {
            self.focus_scratch_guarded(snap.generation, pane_id);
            self.workbench.focus_pane_if_present(pane_id);
        } else if target == "main-pane" && snap.open && snap.phase == "ready" {
            if let Some(pane) = self.valid_or_focused_pane(None) {
                let focus_token = self.web_surface.begin_focus_generation();
                let this = self.clone();
                let generation = snap.generation;
                self.spawner.spawn_tracked(async move {
                    if this.snapshot().generation == generation {
                        let _ = this
                            .web_surface
                            .focus_pane_guarded(focus_token, Some(pane))
                            .await;
                    }
                });
            }
        }
        Ok(snap)
    }

    /// Opens or closes Scratch's in-pane terminal search (`DP-091`).
    pub fn set_search_open(&self, open: bool) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.snapshot();
        if open && (!snap.search_command_enabled || snap.phase != "ready") {
            return Err(ShellError::InvalidIntent(String::from(
                "Search terminal is disabled for the current focus target.",
            )));
        }
        if let Some(pane) = snap
            .pane_id
            .as_ref()
            .and_then(|id| self.workbench.terminal_pane(id))
        {
            if open {
                let _ = pane.open_search();
            } else {
                let _ = pane.close_search();
            }
        }
        let ((), snap) = self.update_core(|core| {
            core.search_open = open;
            if open {
                core.apply_focus_locked("scratch-search");
            } else if core.phase.is_shown() {
                core.apply_focus_locked("scratch-input");
            } else {
                core.apply_focus_locked("main-pane");
            }
        });
        let _ = self.workbench.sync_snapshot();
        Ok(snap)
    }

    /// Sends UTF-8 text to the ready Scratch terminal, or queues it while `opening` so input aimed
    /// at Scratch never reaches the previously focused pane or editor (`SIGO-1189`).
    pub fn send_input(&self, text: &str) -> Result<(), ShellError> {
        let snap = self.snapshot();
        match snap.phase.as_str() {
            "opening" => {
                self.update_core(|core| core.queue_input(text));
                Ok(())
            }
            "ready" => {
                let pane = snap
                    .pane_id
                    .as_ref()
                    .and_then(|id| self.workbench.terminal_pane(id))
                    .ok_or_else(|| ShellError::PaneNotFound(snap.pane_id.as_str().to_owned()))?;
                let _ = pane.send_raw_bytes(text.as_bytes());
                Ok(())
            }
            "hidden" | "needs_space" => Err(ShellError::InvalidIntent(String::from(
                "Scratch terminal is not open.",
            ))),
            _ => Err(ShellError::InvalidIntent(String::from(
                "Scratch terminal is not ready.",
            ))),
        }
    }

    /// Configures test-mode held async paste so `DP-091` can verify stale async pastes are
    /// discarded when focus changes mid-read.
    pub fn set_hold_paste(&self, hold: bool) {
        let _ = self.update_core(|core| {
            core.held_paste_enabled = hold;
            if !hold {
                core.pending_held_paste = None;
            }
        });
    }

    /// Returns whether a held async paste is currently awaiting resolution.
    #[must_use]
    pub fn has_pending_held_paste(&self) -> bool {
        self.inner
            .lock()
            .is_ok_and(|guard| guard.core.pending_held_paste.is_some())
    }

    /// Resolves a held async paste with `text` and discards it if focus/generation changed (`DP-091`).
    pub fn finish_held_paste(&self, text: String) -> Result<GuardedPasteOutcome, ShellError> {
        let (pending, current_gen, current_focus, current_generation, phase) = {
            let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            let pending = guard.core.pending_held_paste.take().ok_or_else(|| {
                ShellError::InvalidIntent(String::from("no held paste is currently pending"))
            })?;
            (
                pending,
                guard.core.paste_generation,
                guard.core.focus_target.clone(),
                guard.core.generation,
                guard.core.phase.clone(),
            )
        };
        let _ = pending.tx.send(text.clone());

        let scratch_invalid = pending.scratch_generation != current_generation
            || (is_scratch_target(&pending.target_pane_id)
                && (current_focus != "scratch-input" || !matches!(phase, Phase::Ready { .. })));
        if pending.generation != current_gen
            || scratch_invalid
            || !is_paste_enabled_for_focus(&current_focus, &phase)
        {
            return Ok(GuardedPasteOutcome {
                target: pending.target_pane_id.into_inner(),
                status: String::from("discarded_stale"),
                bytes_sent: 0,
                generation_at_start: pending.generation,
                generation_at_commit: current_gen,
                paste: None,
            });
        }

        let pane = self
            .workbench
            .terminal_pane(&pending.target_pane_id)
            .ok_or_else(|| ShellError::PaneNotFound(pending.target_pane_id.to_string()))?;
        self.workbench
            .interactions()
            .set_test_clipboard(ClipboardPayload::Text(text));
        let outcome = self.workbench.paste_into_pane(&pane)?;
        Ok(GuardedPasteOutcome {
            target: pending.target_pane_id.into_inner(),
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: pending.generation,
            generation_at_commit: current_gen,
            paste: Some(outcome),
        })
    }

    /// Performs a focus-guarded paste (`Cmd+V` or Edit -> Paste) into whichever terminal owns
    /// focus. While `opening`, pastes aimed at Scratch are queued instead of falling through to
    /// the previous pane (`SIGO-1189`, `DP-091`).
    pub fn paste_active(&self) -> Result<GuardedPasteOutcome, ShellError> {
        let snap = self.snapshot();
        let paste_gen = snap.paste_generation;
        if snap.focus_target == "scratch-input" && snap.phase == "opening" {
            let payload = self.workbench.interactions().read_clipboard();
            return match payload {
                ClipboardPayload::Text(text) => {
                    let bytes = text.len();
                    self.update_core(|core| core.queue_input(&text));
                    Ok(GuardedPasteOutcome {
                        target: snap.pane_id.as_str().to_owned(),
                        status: String::from("queued"),
                        bytes_sent: 0,
                        generation_at_start: paste_gen,
                        generation_at_commit: paste_gen,
                        paste: Some(PasteOutcome {
                            kind: String::from("text"),
                            bytes_sent: bytes,
                            paste_id: None,
                            alert: None,
                        }),
                    })
                }
                ClipboardPayload::Empty => Ok(GuardedPasteOutcome {
                    target: snap.pane_id.as_str().to_owned(),
                    status: String::from("empty"),
                    bytes_sent: 0,
                    generation_at_start: paste_gen,
                    generation_at_commit: paste_gen,
                    paste: Some(PasteOutcome {
                        kind: String::from("empty"),
                        bytes_sent: 0,
                        paste_id: None,
                        alert: None,
                    }),
                }),
                _ => Ok(GuardedPasteOutcome {
                    target: snap.pane_id.as_str().to_owned(),
                    status: String::from("discarded_unavailable"),
                    bytes_sent: 0,
                    generation_at_start: paste_gen,
                    generation_at_commit: paste_gen,
                    paste: None,
                }),
            };
        }

        let phase = self
            .inner
            .lock()
            .map_or(Phase::Hidden, |guard| guard.core.phase.clone());
        if !is_paste_enabled_for_focus(&snap.focus_target, &phase) {
            return Ok(GuardedPasteOutcome {
                target: snap.focus_target,
                status: String::from("ignored_disabled"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }

        let target_pane_id = if snap.focus_target == "scratch-input" {
            snap.pane_id.into_option()
        } else {
            self.layout
                .snapshot()
                .focused_pane_id
                .into_option()
                .or_else(|| {
                    self.workbench
                        .store_snapshot()
                        .ok()?
                        .panes
                        .first()
                        .map(|p| p.pane_id.as_ref().clone())
                })
        }
        .ok_or_else(|| ShellError::PaneNotFound(String::from("active")))?;

        let hold_enabled = self
            .inner
            .lock()
            .is_ok_and(|guard| guard.core.held_paste_enabled);
        if hold_enabled {
            let (tx, _rx) = oneshot::channel();
            let _ = self.update_core(|core| {
                core.pending_held_paste = Some(PendingHeldPaste {
                    generation: paste_gen,
                    scratch_generation: snap.generation,
                    target_pane_id: target_pane_id.clone(),
                    tx,
                });
            });
            return Ok(GuardedPasteOutcome {
                target: target_pane_id.into_inner(),
                status: String::from("held"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }

        let pane = self
            .workbench
            .terminal_pane(&target_pane_id)
            .ok_or_else(|| ShellError::PaneNotFound(target_pane_id.to_string()))?;
        let outcome = self.workbench.paste_into_pane(&pane)?;
        Ok(GuardedPasteOutcome {
            target: target_pane_id.into_inner(),
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: paste_gen,
            generation_at_commit: paste_gen,
            paste: Some(outcome),
        })
    }

    /// Exposes measured stage geometry so the default 40% sheet height and grid stay consistent
    /// with the sheet geometry contract (`SIGO-1190`). Never resizes layout panes/PTYs.
    pub fn set_stage_geometry(&self, width: f64, height: f64) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            core.set_stage_geometry(width, height);
            let grid = core.current_grid();
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        self.snapshot()
    }

    /// Commits a dragged sheet height (points, bounded to the stage) and resizes only the
    /// Scratch PTY (`SIGO-1190` drag resize seam).
    pub fn set_sheet_height(&self, height_px: f64) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            core.set_sheet_height(height_px);
            let grid = core.current_grid();
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        let snap = self.snapshot();
        save_sheet_height(&self.sheet_store_path, f32_from_u32(snap.height_px));
        snap
    }

    /// Reports the measured sheet outer size so the Scratch PTY grid matches it exactly.
    pub fn set_sheet_size(&self, width_px: f64, height_px: f64) -> ScratchSnapshot {
        let ((grid, pane), _) = self.update_core(|core| {
            core.set_sheet_size(width_px, height_px);
            let grid = core.current_grid();
            let pane = core
                .active_pane_id()
                .filter(|_| matches!(core.phase, Phase::Ready { .. }));
            (grid, pane)
        });
        self.resize_active_scratch_pane(pane.as_ref(), grid);
        self.snapshot()
    }

    fn resize_active_scratch_pane(&self, pane: Option<&PaneId>, grid: (u16, u16)) {
        if let Some(pane_id) = pane
            && let Some(pane) = self.workbench.terminal_pane(pane_id)
        {
            let vm = pane.view_model();
            // This grid comes from nominal cell sizes; only a measured one mounts a pane.
            if !pane.awaits_first_mount() && (vm.cols != grid.0 || vm.rows != grid.1) {
                pane.resize(grid.0, grid.1, 0, 0);
                let _ = self.workbench.sync_snapshot();
            }
        }
    }

    /// Converts the current Scratch session into a normal layout pane via the existing layout
    /// edit path (`Decision 0113`, `SIGO-1189`; `SIGO-1191` wires Workspace UI).
    pub async fn open_as_pane(&self) -> Result<OpenAsPaneOutcome, ShellError> {
        let started = self.update_core(ScratchCore::begin_open_as_pane);
        let Some((token, terminal_id, pane_id, target)) = started.0 else {
            return Ok(OpenAsPaneOutcome::failure(
                None,
                None,
                None,
                String::from("Scratch is not ready to open as a pane."),
            ));
        };
        let placement = match self.placement_for_target(&target) {
            Ok(placement) => placement,
            Err(error) => {
                let message = error.message();
                self.update_core(|core| core.settle_open_as_pane_failure(token, message.clone()));
                return Ok(OpenAsPaneOutcome::failure(
                    Some(&target.space_id),
                    target.tab_id.as_ref(),
                    Some(&terminal_id),
                    message,
                ));
            }
        };
        let title = if target.name_hint.is_empty() {
            String::from("Scratch")
        } else {
            target.name_hint.clone()
        };
        let result = self
            .layout
            .dispatch_intent_async(LayoutShellIntent::SplitPane {
                space_id: Some(placement.space_id.clone()),
                tab_id: Some(placement.tab_id.clone()),
                pane_id: Some(placement.pane_id.clone()),
                terminal: terminal_id.clone(),
                direction: SplitDirection::Right,
                title: Some(title),
            })
            .await;
        match result {
            Ok(updated) => {
                let new_pane = updated
                    .focused_pane_id
                    .into_option()
                    .filter(|id| {
                        !is_scratch_pane_id(id)
                            && updated.panes.iter().any(|p| {
                                p.pane_id.as_ref() == id
                                    && p.terminal_id.as_ref() == Some(&terminal_id)
                            })
                    })
                    .or_else(|| {
                        updated
                            .panes
                            .iter()
                            .find(|p| {
                                !is_scratch_pane_id(p.pane_id.as_ref())
                                    && p.terminal_id.as_ref() == Some(&terminal_id)
                            })
                            .map(|p| p.pane_id.as_ref().clone())
                    });
                let Some(new_pane) = new_pane else {
                    let message = String::from(
                        "The split was created, but the new pane could not be located. Check the layout and try again.",
                    );
                    self.update_core(|core| {
                        core.settle_open_as_pane_failure(token, message.clone())
                    });
                    return Ok(OpenAsPaneOutcome::failure(
                        Some(&placement.space_id),
                        Some(&placement.tab_id),
                        Some(&terminal_id),
                        message,
                    ));
                };
                let applied = self
                    .update_core(|core| {
                        core.settle_open_as_pane_success(token, &terminal_id, &pane_id)
                    })
                    .0;
                if !applied {
                    self.update_core(|core| {
                        core.open_as_pane_success_after_stale(&terminal_id, &pane_id);
                    });
                    if self.workbench.terminal_pane(&pane_id).is_some() {
                        self.workbench.unmount_pane_if_present(&pane_id);
                        let _ = self.workbench.sync_snapshot();
                    }
                    return Ok(OpenAsPaneOutcome::failure(
                        Some(&placement.space_id),
                        Some(&placement.tab_id),
                        Some(&terminal_id),
                        String::from("The Scratch request changed before placement finished."),
                    ));
                }
                if self.workbench.terminal_pane(&pane_id).is_some() {
                    self.workbench.unmount_pane_if_present(&pane_id);
                    let _ = self.workbench.sync_snapshot();
                }
                self.reveal_placed_pane(token, &placement.space_id, &placement.tab_id, &new_pane)
                    .await;
                Ok(OpenAsPaneOutcome {
                    ok: true,
                    space_id: placement.space_id.into(),
                    tab_id: placement.tab_id.into(),
                    pane_id: new_pane.into(),
                    terminal_id: terminal_id.into(),
                    error: String::new(),
                    recovery_action: String::new(),
                })
            }
            Err(error) => {
                let message = placement_error_message(&error);
                self.update_core(|core| core.settle_open_as_pane_failure(token, message.clone()));
                Ok(OpenAsPaneOutcome::failure(
                    Some(&placement.space_id),
                    Some(&placement.tab_id),
                    Some(&terminal_id),
                    message,
                ))
            }
        }
    }

    fn placement_for_target(&self, target: &FilesRootTarget) -> Result<Placement, PlacementError> {
        let scene = self.layout.current_scene().ok_or_else(|| {
            PlacementError::new("The Workbench layout is not ready. Reconnect and try again.")
        })?;
        let space_id = target.space_id.clone();
        let space = scene.model.space(&space_id).ok_or_else(|| {
            PlacementError::new(
                "Open the target Space in the Workbench, then try Open as pane again.",
            )
        })?;
        let tab = space
            .tabs
            .iter()
            .find(|t| Some(&t.id) == scene.active_tab_id.as_ref())
            .or_else(|| {
                space
                    .tabs
                    .iter()
                    .find(|t| Some(&t.id) == target.tab_id.as_ref())
            })
            .or_else(|| space.tabs.first())
            .ok_or_else(|| {
                PlacementError::new(
                    "The target Space has no Tab to split. Create a terminal or Tab first.",
                )
            })?;
        let panes = tab.panes();
        let pane_id = panes
            .iter()
            .find(|p| Some(&p.id) == scene.focused_pane_id.as_ref())
            .or_else(|| {
                panes
                    .iter()
                    .find(|p| Some(&p.id) == target.origin_pane_id.as_ref())
            })
            .or_else(|| panes.first())
            .map(|p| p.id.clone())
            .ok_or_else(|| {
                PlacementError::new("The target Tab has no pane to split. Create a terminal first.")
            })?;
        Ok(Placement {
            space_id,
            tab_id: tab.id.clone(),
            pane_id,
        })
    }

    async fn reveal_placed_pane(
        &self,
        token: u64,
        space_id: &SpaceId,
        tab_id: &TabId,
        pane_id: &PaneId,
    ) {
        let focus_token = self.web_surface.begin_focus_generation();
        let ws = self.web_surface.snapshot();
        if ws.presentation != WebSurfacePresentation::Workbench {
            self.web_surface.hide();
        }
        let is_current = || {
            self.inner
                .lock()
                .is_ok_and(|guard| guard.core.placement_token_current(token))
        };
        let layout = self.layout.clone();
        let snap = layout.snapshot();
        if snap.active_space_id.as_ref() != Some(space_id) && is_current() {
            let _ = layout
                .dispatch_intent_async(LayoutShellIntent::SelectSpace {
                    target: None,
                    space_id: space_id.to_owned(),
                })
                .await;
        }
        let snap = layout.snapshot();
        if snap.active_tab_id.as_ref() != Some(tab_id) && is_current() {
            let _ = layout
                .dispatch_intent_async(LayoutShellIntent::SelectTab {
                    space_id: Some(space_id.to_owned()),
                    tab_id: tab_id.to_owned(),
                    restored: false,
                })
                .await;
        }
        if is_current() {
            let _ = layout
                .dispatch_intent_async(LayoutShellIntent::FocusPane {
                    pane_id: pane_id.to_owned(),
                })
                .await;
        }
        if is_current() {
            let _ = self
                .web_surface
                .focus_pane_guarded(focus_token, Some(pane_id.to_owned()))
                .await;
            self.web_surface
                .emit_web_focus_state_guarded(true, focus_token);
        }
    }

    /// Observes environment directory events to track hidden foreground activity and shell exits
    /// (`Decision 0113`, `SIGO-1189`).
    pub fn observe_environment_event(
        &self,
        env: &EnvironmentClient,
        event: &EnvironmentStreamEvent,
    ) {
        let Some(environment_id) = env.snapshot().environment_id else {
            return;
        };
        let mut unmount: Vec<(EnvironmentId, CoreId, TerminalId)> = Vec::new();
        let mut focus_restores: Vec<Option<FocusReturn>> = Vec::new();
        let mut hide_panes: Vec<PaneId> = Vec::new();
        let mut live_terminals: Vec<(CoreId, TerminalId)> = Vec::new();
        let mut snapshot_cores: Option<Vec<CoreId>> = None;

        let (restore_generation, _) = self.update_core(|core| {
            let record = |outcome: ShellExitOutcome,
                          unmount: &mut Vec<(EnvironmentId, CoreId, TerminalId)>,
                          focus_restores: &mut Vec<Option<FocusReturn>>,
                          hide_panes: &mut Vec<PaneId>| {
                if let Some(pane) = &outcome.pane_to_unmount {
                    hide_panes.push(pane.clone());
                    if !outcome.terminal_live {
                        unmount.push((
                            outcome.environment_id.clone(),
                            outcome.core_id.clone(),
                            outcome.terminal_id.clone(),
                        ));
                    }
                }
                if outcome.was_open {
                    focus_restores.push(outcome.restore_focus);
                }
            };
            match event {
                EnvironmentStreamEvent::Snapshot {
                    directory: Some(dir),
                    ..
                } => {
                    let mut seen_cores = Vec::new();
                    for core_snap in &dir.cores {
                        seen_cores.push(core_snap.core_id.clone());
                        for term in &core_snap.terminals {
                            if term.state == "live" {
                                live_terminals
                                    .push((core_snap.core_id.clone(), term.terminal_id.clone()));
                            }
                            if let Some(outcome) =
                                core.apply_terminal_event(&environment_id, &core_snap.core_id, term)
                            {
                                record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                            }
                        }
                    }
                    snapshot_cores = Some(seen_cores);
                }
                EnvironmentStreamEvent::Delta {
                    core_id,
                    upserts,
                    removes,
                    ..
                } => {
                    for term in upserts {
                        if let Some(outcome) =
                            core.apply_terminal_event(&environment_id, core_id, term)
                        {
                            record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                        }
                    }
                    for removed in removes {
                        if let Some(outcome) =
                            core.handle_removed_terminal(&environment_id, core_id, removed)
                        {
                            record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                        }
                    }
                }
                _ => {}
            }
            if let Some(cores) = snapshot_cores {
                let stale_sessions: Vec<ScratchSession> = core
                    .sessions
                    .values()
                    .filter(|session| {
                        session.environment_id == environment_id
                            && cores.contains(&session.core_id)
                            && !live_terminals.iter().any(|(cid, tid)| {
                                *cid == session.core_id && *tid == session.terminal_id
                            })
                    })
                    .cloned()
                    .collect();
                for session in stale_sessions {
                    if let Some(outcome) = core.handle_shell_gone(
                        &session.environment_id,
                        &session.core_id,
                        &session.root_path,
                        &session.terminal_id,
                    ) {
                        record(outcome, &mut unmount, &mut focus_restores, &mut hide_panes);
                    }
                }
            }
            core.generation
        });

        for pane_id in hide_panes {
            let _ = self.workbench.set_pane_visibility_quiet(&pane_id, false);
            self.workbench.unmount_pane_if_present(&pane_id);
        }
        for (env_id, core_id, terminal_id) in unmount {
            if let Some(connected) = self.connected()
                && connected.core_id == core_id
                && connected.env.snapshot().environment_id.as_ref() == Some(&env_id)
            {
                let env = connected.env.clone();
                let env_id_clone = env_id.clone();
                let core_id_clone = core_id.clone();
                let terminal_id_clone = terminal_id.clone();
                self.spawner.spawn_tracked(async move {
                    let _ = env
                        .remove_scratch(&env_id_clone, &core_id_clone, &terminal_id_clone)
                        .await;
                });
            }
        }
        for restore in focus_restores {
            self.restore_focus(restore_generation, restore);
        }
        let _ = self.workbench.sync_snapshot();
    }

    /// Starts layout-scene and connectivity watchers (root retain/switch, core loss/recovery).
    pub fn start_watchers(&self, runtime: &ShellRuntime, computer: &ComputerController) {
        let scene_this = self.clone();
        let mut scene_rx = self.layout.subscribe_scene();
        let scene_shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            if let Some(scene) = scene_rx.borrow_and_update().clone() {
                scene_this.on_scene_changed(&scene);
            }
            loop {
                tokio::select! {
                    () = scene_shutdown.cancelled() => break,
                    res = scene_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        if let Some(scene) = scene_rx.borrow_and_update().clone() {
                            scene_this.on_scene_changed(&scene);
                        }
                    }
                }
            }
        });

        let this = self.clone();
        let mut core_rx = self.workbench.subscribe_connected_core();
        let mut computer_rx = computer.subscribe();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let initial_computer = computer_rx.borrow_and_update().clone();
            let initial_core = core_rx.borrow_and_update().clone();
            this.on_connectivity_changed(&initial_computer, initial_core);
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    res = core_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let core_handle = core_rx.borrow_and_update().clone();
                        let comp = computer_rx.borrow().clone();
                        this.on_connectivity_changed(&comp, core_handle);
                    }
                    res = computer_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let comp = computer_rx.borrow_and_update().clone();
                        let core_handle = core_rx.borrow().clone();
                        this.on_connectivity_changed(&comp, core_handle);
                    }
                }
            }
        });
    }

    fn on_scene_changed(&self, scene: &LayoutSceneView) {
        // The retained Workbench Files root follows only the visible Workbench. While a Workspace
        // Web surface is in front, layout updates do not overwrite it, so Workspace navigation
        // keeps the root that was selected in the window's Workbench (`SIGO-1191`).
        if self.web_surface.snapshot().presentation == WebSurfacePresentation::Page {
            return;
        }
        // Layout edits caused by `Open as pane` itself must not switch the Scratch root or
        // invalidate its placement token while the split settles (`SIGO-1191`).
        if self
            .inner
            .lock()
            .is_ok_and(|guard| guard.core.open_as_pane_busy)
        {
            return;
        }
        let Some(connected) = self.connected() else {
            return;
        };
        if scene.core_id != connected.core_id {
            return;
        }
        let current_retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = resolve_target_from_scene(
            scene,
            &connected.environment_id,
            &connected.core_id,
            current_retained.as_ref(),
        );
        let snap = self.snapshot();
        let current_target_key = self.inner.lock().ok().and_then(|guard| {
            guard
                .core
                .active_target
                .as_ref()
                .map(FilesRootTarget::target_key)
        });
        if let Some(target) = resolved.filter(|t| t.source != "retained") {
            let target = self.target_with_local_root_hint(target, Some(scene));
            let should_switch = snap.open
                && matches!(snap.phase.as_str(), "ready" | "error" | "opening")
                && snap.root_source != "workspace_space"
                && current_target_key.as_deref() != Some(target.target_key().as_str());
            if should_switch {
                self.switch_root_to(target);
                return;
            }
            self.update_core(|core| core.record_retained_target(&target));
        }
    }

    fn switch_root_to(&self, target: FilesRootTarget) {
        let old_pane = self.snapshot().pane_id;
        if let Some(id) = old_pane.as_ref()
            && is_scratch_pane_id(id)
        {
            let _ = self.workbench.set_pane_visibility_quiet(id, false);
        }
        let scene = self.layout.current_scene();
        let cached = self.cached_session_for_target(&target, scene.as_ref());
        let valid_cached = cached.and_then(|session| {
            self.workbench
                .terminal_pane(&session.pane_id)
                .is_some_and(|pane| pane.view_model().terminal_id == session.terminal_id)
                .then_some(session)
        });
        let (_, snap) = self.update_core(|core| {
            core.refresh_root_available(Some(&target));
            core.start_open(Some(target.clone()), valid_cached, None, true)
        });
        let _ = self.web_surface.suspend_web_focus_for_native();
        if snap.phase == "ready" {
            let session = {
                let guard = self
                    .inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                guard.core.find_session_for_target(&target)
            };
            self.capture_focus_from_web(snap.generation);
            if let Some(session) = session {
                self.show_warm_session(snap.generation, &session);
            }
            return;
        }
        if let Some(connected) = self.connected() {
            let env_id = connected.environment_id.clone();
            let core_id = connected.core_id.clone();
            self.capture_focus_from_web(snap.generation);
            self.spawn_summon(snap.generation, target, connected, env_id, core_id);
        }
    }

    fn on_connectivity_changed(
        &self,
        computer: &ComputerSnapshot,
        connected: Option<ConnectedCoreHandle>,
    ) {
        let previous = {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.core.connectivity.clone()
        };
        let env_id = connected
            .as_ref()
            .map_or_else(|| self.environment_id(), |h| Some(h.environment_id.clone()));
        let core_id = connected.as_ref().map(|h| h.core_id.clone());
        let epoch = connected.as_ref().map_or(0, |h| h.epoch);
        let input_allowed = computer.input_allowed;
        let is_connected = connected.is_some() && input_allowed;
        let disabled_reason = if is_connected {
            ""
        } else if computer.service == HostService::TurnedOff {
            "offline"
        } else {
            "core_lost"
        };

        if !is_connected {
            let (lost_open, _) = self.update_core(|core| {
                let had_live = core.phase.is_shown() || !core.sessions.is_empty();
                core.apply_connectivity(
                    disabled_reason,
                    env_id.as_ref(),
                    core_id.as_ref(),
                    epoch,
                    false,
                    &computer.core_phase,
                    core.retained_target.is_some(),
                );
                if had_live {
                    core.on_core_lost(disabled_reason);
                }
                core.phase.is_shown()
            });
            if lost_open {
                let generation = self.snapshot().generation;
                self.capture_focus_from_web(generation);
            }
            return;
        }

        let core_replaced = previous.epoch != 0 && epoch != previous.epoch;
        let same_core = previous.core_id == core_id && previous.environment_id == env_id;
        if core_replaced || (previous.epoch != 0 && !same_core && previous.connected) {
            let was_open = self
                .update_core(|core| {
                    core.apply_connectivity(
                        "",
                        env_id.as_ref(),
                        core_id.as_ref(),
                        epoch,
                        input_allowed,
                        &computer.core_phase,
                        core.retained_target.is_some(),
                    );
                    core.on_core_replaced()
                })
                .0;
            if was_open {
                self.update_core(|core| {
                    if core.phase.is_shown() {
                        core.on_core_lost("core_lost");
                    }
                });
                self.recover_after_connect(computer, connected);
            }
            return;
        }

        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = connected
            .as_ref()
            .filter(|_| input_allowed)
            .map(|_| self.resolve_target(retained.as_ref()));
        let resolved_target = resolved.flatten();
        let root_available = resolved_target.is_some() || retained.is_some();
        let was_core_lost = self.snapshot().phase == "core_lost";
        let _ = self.update_core(|core| {
            if let Some(target) = resolved_target.as_ref()
                && target.source != "retained"
            {
                core.record_retained_target(target);
            }
            core.apply_connectivity(
                "",
                env_id.as_ref(),
                core_id.as_ref(),
                epoch,
                input_allowed,
                &computer.core_phase,
                root_available,
            );
        });
        if was_core_lost {
            self.recover_after_connect(computer, connected);
        }
    }

    fn recover_after_connect(
        &self,
        computer: &ComputerSnapshot,
        connected: Option<ConnectedCoreHandle>,
    ) {
        if !computer.input_allowed {
            return;
        }
        let Some(connected) = connected else {
            return;
        };
        let env_id = connected.environment_id.clone();
        let core_id = connected.core_id.clone();
        let retained = self
            .inner
            .lock()
            .map_or(None, |guard| guard.core.retained_target.clone());
        let resolved = self.resolve_target(retained.as_ref());
        let attempt = self.update_core(|core| {
            core.connectivity.connected = true;
            core.connectivity.environment_id = Some(env_id.clone());
            core.connectivity.core_id = Some(core_id.clone());
            core.connectivity.disabled_reason.clear();
            core.refresh_root_available(resolved.as_ref());
            core.begin_recovery()
        });
        if let Some((generation, target)) = attempt.0 {
            let target = target.or(resolved).or_else(|| retained.clone());
            if let Some(target) = target {
                self.capture_focus_from_web(generation);
                self.spawn_summon(generation, target, connected, env_id, core_id);
            } else {
                self.update_core(|core| {
                    core.fail_open(
                        generation,
                        String::from("No Files root is available. Choose a Space to open Scratch."),
                        String::from("choose_space"),
                    );
                });
            }
        }
    }

    /// Waits until the current request settles (`ready`, `hidden`, `error`, `core_lost`, or
    /// `needs_space`) for deterministic automation semantics.
    pub async fn wait_for_settled(&self) -> ScratchSnapshot {
        let mut rx = self.subscribe();
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let snap = rx.borrow_and_update().clone();
            if snap.phase != "opening" {
                return snap;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return snap;
            }
            match tokio::time::timeout(remaining.min(Duration::from_millis(200)), rx.changed())
                .await
            {
                Ok(Ok(())) | Err(_) => {}
                Ok(Err(_)) => return self.snapshot(),
            }
        }
    }

    /// Automation helper: toggle and wait for the deterministic settled phase.
    pub async fn toggle_and_wait(&self) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.toggle()?;
        if snap.phase == "opening" {
            Ok(self.wait_for_settled().await)
        } else {
            Ok(snap)
        }
    }

    /// Automation helper: open and wait for the deterministic settled phase.
    pub async fn open_and_wait(&self) -> Result<ScratchSnapshot, ShellError> {
        let snap = self.open()?;
        if snap.phase == "opening" {
            Ok(self.wait_for_settled().await)
        } else {
            Ok(snap)
        }
    }

    /// Triggers `Open as pane` from the native `Cmd+Enter` shortcut while Scratch owns focus.
    #[cfg(target_os = "macos")]
    pub(crate) fn request_open_as_pane_from_shortcut(&self) {
        let snap = self.snapshot();
        if !snap.open
            || snap.phase != "ready"
            || snap.open_as_pane_busy
            || !owns_scratch_focus(&snap.focus_target)
        {
            return;
        }
        let this = self.clone();
        self.spawner.spawn_tracked(async move {
            let _ = this.open_as_pane().await;
        });
    }

    #[cfg(target_os = "macos")]
    fn should_claim_native(&self, source_pane_id: Option<&PaneId>) -> bool {
        let snap = self.snapshot();
        if !snap.open {
            return false;
        }
        match snap.phase.as_str() {
            "opening" => true,
            "ready" => {
                snap.focus_target == "scratch-input" && source_pane_id != snap.pane_id.as_ref()
            }
            "error" | "core_lost" => snap.focus_target == "scratch-input",
            _ => false,
        }
    }

    #[cfg(target_os = "macos")]
    fn handle_native_text(&self, source_pane_id: Option<&PaneId>, text: &str) -> bool {
        if !self.should_claim_native(source_pane_id) {
            return false;
        }
        let snap = self.snapshot();
        match snap.phase.as_str() {
            "opening" => {
                self.update_core(|core| core.queue_input(text));
            }
            "ready" => {
                if let Some(pane) = snap
                    .pane_id
                    .as_ref()
                    .and_then(|id| self.workbench.terminal_pane(id))
                {
                    let _ = pane.send_raw_bytes(text.as_bytes());
                }
            }
            _ => {}
        }
        true
    }
}

#[expect(
    clippy::struct_field_names,
    reason = "the three layout ids of one placement keep the names used by the layout document"
)]
struct Placement {
    space_id: SpaceId,
    tab_id: TabId,
    pane_id: PaneId,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PlacementError(String);

impl PlacementError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    fn message(&self) -> String {
        self.0.clone()
    }
}

fn is_scratch_target(pane_id: &PaneId) -> bool {
    is_scratch_pane_id(pane_id)
}

/// Whether a logical focus target belongs to the Scratch surface (terminal or header/search).
pub(crate) fn owns_scratch_focus(target: &str) -> bool {
    matches!(
        target,
        "scratch-input" | "scratch-header" | "scratch-search"
    )
}

fn is_paste_enabled_for_focus(target: &str, phase: &Phase) -> bool {
    target == "main-pane" || (target == "scratch-input" && matches!(phase, Phase::Ready { .. }))
}

fn placement_error_message(error: &ShellError) -> String {
    match error {
        ShellError::SplitPlacement {
            kind: SplitPlacementFailure::TargetChanged,
            ..
        } => String::from(
            "The layout changed before Scratch could be placed. Select an open pane and try Open as pane again.",
        ),
        ShellError::SplitPlacement {
            kind: SplitPlacementFailure::OutcomeUnconfirmed,
            ..
        } => String::from(
            "The split could not be confirmed. Reconnect, check the layout, and try Open as pane again.",
        ),
        _ => String::from(
            "Could not open Scratch as a pane. Select an open pane in the target Space and try again.",
        ),
    }
}

// ---------------------------------------------------------------------------
// Native AppKit input capture hooks (`SIGO-1189` input isolation)
// ---------------------------------------------------------------------------

static GLOBAL_CAPTURE: OnceLock<RwLock<Option<ScratchController>>> = OnceLock::new();

fn capture_cell() -> &'static RwLock<Option<ScratchController>> {
    GLOBAL_CAPTURE.get_or_init(|| RwLock::new(None))
}

/// Installs the process-wide Scratch controller for native AppKit input capture.
pub(crate) fn install_global_capture(controller: ScratchController) {
    if let Ok(mut guard) = capture_cell().write() {
        *guard = Some(controller);
    }
}

#[cfg(target_os = "macos")]
fn global_capture() -> Option<ScratchController> {
    capture_cell().read().ok().and_then(|guard| guard.clone())
}

/// Returns whether keys/paste from `source_pane_id` (`None` for capture/web) are currently
/// aimed at Scratch and must not reach the previously focused pane or editor.
#[cfg(target_os = "macos")]
pub(crate) fn capture_should_claim(source_pane_id: Option<&PaneId>) -> bool {
    global_capture().is_some_and(|c| c.should_claim_native(source_pane_id))
}

/// Returns whether `generation` is still the active open Scratch or Space-chooser generation for
/// capture handoff.
#[cfg(target_os = "macos")]
pub(crate) fn capture_generation_current(generation: u64) -> bool {
    global_capture().is_some_and(|controller| {
        let snap = controller.snapshot();
        snap.generation == generation && (snap.open || snap.phase == "needs_space")
    })
}

/// Routes typed text or a CJK IME commit into Scratch while gated/opening (`SIGO-1189`).
#[cfg(target_os = "macos")]
pub(crate) fn capture_text(source_pane_id: Option<&PaneId>, text: &str) -> bool {
    global_capture().is_some_and(|c| c.handle_native_text(source_pane_id, text))
}

/// Routes paste into Scratch while `opening`/ready instead of pasting into the old pane.
#[cfg(target_os = "macos")]
pub(crate) fn capture_paste(source_pane_id: Option<&PaneId>) -> bool {
    let Some(controller) = global_capture() else {
        return false;
    };
    if !controller.should_claim_native(source_pane_id) {
        return false;
    }
    let _ = controller.paste_active();
    true
}

/// Returns whether a mounted Scratch overlay pane currently owns logical focus and should become
/// the AppKit first responder even though the underlying layout pane stays selected.
#[cfg(target_os = "macos")]
pub(crate) fn scratch_pane_should_focus(pane_id: &PaneId) -> bool {
    if !is_scratch_pane_id(pane_id) {
        return false;
    }
    global_capture().is_some_and(|c| {
        let snap = c.snapshot();
        snap.open && snap.phase == "ready" && owns_scratch_focus(&snap.focus_target)
    })
}

/// Returns whether `Cmd+Enter` while Scratch owns focus should trigger `Open as pane`.
#[cfg(target_os = "macos")]
pub(crate) fn capture_should_open_as_pane(source_pane_id: Option<&PaneId>) -> bool {
    if source_pane_id.is_some_and(|id| !is_scratch_pane_id(id)) {
        return false;
    }
    global_capture().is_some_and(|c| {
        let snap = c.snapshot();
        snap.open
            && snap.phase == "ready"
            && !snap.open_as_pane_busy
            && owns_scratch_focus(&snap.focus_target)
    })
}

/// Starts `Open as pane` from the native shortcut path; errors remain on the sheet snapshot.
#[cfg(target_os = "macos")]
pub(crate) fn capture_open_as_pane() {
    if let Some(controller) = global_capture() {
        controller.request_open_as_pane_from_shortcut();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target_terminal() -> FilesRootTarget {
        FilesRootTarget {
            environment_id: "env-1".parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            space_id: "sp-1".parse().unwrap(),
            tab_id: "tab-1".parse().unwrap(),
            origin_pane_id: "main-pane".parse().unwrap(),
            kind: FilesRootTargetKind::Terminal {
                terminal_id: "term-1".parse().unwrap(),
            },
            source: "terminal".into(),
            root_path_hint: String::new(),
            name_hint: String::new(),
        }
    }

    fn connected_core() -> ScratchCore {
        let mut core = ScratchCore::default();
        core.apply_connectivity(
            "",
            Some(&EnvironmentId::from_static("env-1")),
            Some(&CoreId::from_static("core-1")),
            1,
            true,
            "connected",
            true,
        );
        core
    }

    fn info(terminal_id: &str, root: &str, name: &str) -> ScratchTerminalInfo {
        ScratchTerminalInfo {
            environment_id: "env-1".parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            terminal_id: terminal_id.parse().unwrap(),
            root: root.into(),
            name: name.into(),
        }
    }

    #[test]
    fn cold_open_enters_opening_immediately_and_flushes_input_on_ready() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(
            Some(target.clone()),
            None,
            Some(FocusReturn::Pane {
                pane_id: "main-pane".parse().unwrap(),
            }),
            false,
        );
        let snap = core.snapshot();
        assert!(snap.open);
        assert_eq!(snap.phase, "opening");
        assert_eq!(snap.generation, generation);
        assert_eq!(snap.pending_input_bytes, 0);
        assert!(!snap.paste_menu_enabled);
        core.queue_input("ls\r");
        core.queue_input("中文");
        assert!(core.snapshot().pending_input_bytes > 0);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let complete = core.complete_open(
            generation,
            &info("term-new", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane.clone(),
            false,
        );
        let CompleteOpen::Applied { flush, .. } = complete else {
            panic!("expected applied");
        };
        assert_eq!(flush, vec!["ls\r".to_owned(), "中文".to_owned()]);
        let snap = core.snapshot();
        assert_eq!(snap.phase, "ready");
        assert_eq!(snap.pane_id.as_ref(), Some(&pane));
        assert_eq!(snap.terminal_id.as_str(), "term-new");
        assert_eq!(snap.root, "/repo");
        assert_eq!(snap.heading, "Scratch · repo");
        assert_eq!(snap.focus_target, "scratch-input");
        assert_eq!(snap.pending_input_bytes, 0);
        assert!(snap.paste_menu_enabled);
    }

    #[test]
    fn hide_and_root_switch_invalidate_stale_results() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let hid = core.hide();
        assert!(hid.generation > generation);
        let stale = core.complete_open(
            generation,
            &info("term-new", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            "pane-a".parse().unwrap(),
            false,
        );
        assert!(matches!(stale, CompleteOpen::Stale));
        let snap = core.snapshot();
        assert!(!snap.open);
        assert_eq!(snap.phase, "hidden");
        assert!(!core.fail_open(generation, "late failure".into(), "retry".into()));
        assert_eq!(core.snapshot().phase, "hidden");
    }

    #[test]
    fn rapid_toggles_leave_sheet_hidden_or_open_by_last_intent() {
        let mut core = connected_core();
        let target = target_terminal();
        let g1 = core.start_open(Some(target.clone()), None, None, false);
        core.hide();
        let g2 = core.start_open(Some(target.clone()), None, None, false);
        assert!(g2 > g1);
        assert!(matches!(
            core.complete_open(
                g1,
                &info("term-old", "/repo", "repo"),
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                &target,
                "pane-old".parse().unwrap(),
                false
            ),
            CompleteOpen::Stale
        ));
        assert!(matches!(
            core.complete_open(
                g2,
                &info("term-new", "/repo", "repo"),
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                &target,
                "pane-new".parse().unwrap(),
                false
            ),
            CompleteOpen::Applied { .. }
        ));
        assert_eq!(core.snapshot().terminal_id.as_str(), "term-new");
    }

    #[test]
    fn warm_reopen_reuses_cached_session_without_opening() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane.clone(),
            false,
        );
        let _ = core.hide();
        let cached = core.find_session_for_target(&target).expect("cached");
        let generation = core.start_open(Some(target.clone()), Some(cached), None, false);
        assert!(generation > 0);
        assert_eq!(
            core.find_session_for_target(&target).map(|s| s.pane_id),
            Some(pane)
        );
        let snap = core.snapshot();
        assert_eq!(snap.phase, "ready");
        assert_eq!(snap.terminal_id.as_str(), "term-1");
        assert!(snap.open);
    }

    #[test]
    fn opening_gates_paste_and_errors_disable_paste() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        assert_eq!(core.snapshot().focus_target, "scratch-input");
        assert!(!core.snapshot().paste_menu_enabled);
        assert!(!core.snapshot().search_command_enabled);
        assert!(core.fail_open(generation, "failed".into(), "retry".into()));
        let snap = core.snapshot();
        assert_eq!(snap.phase, "error");
        assert_eq!(snap.error, "failed");
        assert_eq!(snap.recovery_action, "retry");
        assert!(!snap.paste_menu_enabled);
        // Header focus is always disabled for paste after ready.
        let _ = core.start_open(Some(target.clone()), None, None, false);
        let gen2 = core.snapshot().generation;
        let _ = core.complete_open(
            gen2,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            "pane-1".parse().unwrap(),
            false,
        );
        core.apply_focus_target("scratch-header").unwrap();
        assert!(!core.snapshot().paste_menu_enabled);
        assert!(!core.snapshot().search_command_enabled);
    }

    #[test]
    fn placement_failure_keeps_sheet_ready_and_session_alive() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane.clone(),
            false,
        );
        let Some((token, terminal_id, pane_id, _)) = core.begin_open_as_pane() else {
            panic!("placement begin");
        };
        assert!(core.snapshot().open_as_pane_busy);
        assert!(core.settle_open_as_pane_failure(token, "rejected".into()));
        let snap = core.snapshot();
        assert_eq!(snap.phase, "ready");
        assert!(snap.open);
        assert!(!snap.open_as_pane_busy);
        assert_eq!(snap.error, "rejected");
        assert_eq!(snap.recovery_action, "retry_open_as_pane");
        assert!(snap.has_live_session);
        assert_eq!(snap.pane_id.as_ref(), Some(&pane));
        let Some((token2, _, _, _)) = core.begin_open_as_pane() else {
            panic!("retry placement begin");
        };
        assert!(core.settle_open_as_pane_success(token2, &terminal_id, &pane_id));
        let snap = core.snapshot();
        assert_eq!(snap.phase, "hidden");
        assert!(!snap.open);
        assert!(core.find_session_for_target(&target).is_none());
        assert!(!snap.has_live_session);
    }

    #[test]
    fn scratch_that_another_device_placed_is_forgotten() {
        use sigo_environment_client::{ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo};
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane,
            false,
        );
        let scratch_live = ProjectedTerminalInfo {
            terminal_id: "term-1".parse().unwrap(),
            name: Some("repo".into()),
            title: "repo".into(),
            state: "live".into(),
            cwd: Some("/repo".into()),
            exit_code: None,
            finished_at_ms: None,
            program: Some(ProjectedTerminalProgramInfo {
                key: "zsh".into(),
                name: "zsh".into(),
                agent: false,
            }),
            chat_hook: false,
            scratch: Some(ProjectedTerminalScratchInfo {
                root: "/repo".into(),
                foreground_busy: Some(false),
            }),
            shell_completion: None,
        };
        let converted = ProjectedTerminalInfo {
            scratch: None,
            ..scratch_live
        };
        // The placement of this app settles by itself.
        let (token, _, _, _) = core.begin_open_as_pane().expect("scratch is ready");
        assert!(
            core.apply_terminal_event(
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                &converted
            )
            .is_none()
        );
        assert_eq!(core.snapshot().phase, "ready");
        assert!(core.settle_open_as_pane_failure(token, "lost".into()));

        let outcome = core
            .apply_terminal_event(
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                &converted,
            )
            .expect("the sheet has to go");
        assert!(outcome.was_open);
        assert!(outcome.terminal_live, "a pane's shell must not be removed");
        assert_eq!(outcome.terminal_id.as_str(), "term-1");
        let snap = core.snapshot();
        assert_eq!(snap.phase, "hidden");
        assert!(!snap.open);
        assert!(core.find_session_for_target(&target).is_none());
    }

    #[test]
    fn shell_exit_hides_sheet_and_removes_session() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(
            Some(target.clone()),
            None,
            Some(FocusReturn::Pane {
                pane_id: "main-pane".parse().unwrap(),
            }),
            false,
        );
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane.clone(),
            false,
        );
        let outcome = core
            .handle_shell_gone(
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                "/repo",
                &TerminalId::from_static("term-1"),
            )
            .expect("exit outcome");
        assert!(outcome.was_open);
        assert_eq!(
            outcome.pane_to_unmount.as_ref().map(PaneId::as_str),
            Some(pane.as_str())
        );
        let snap = core.snapshot();
        assert_eq!(snap.phase, "hidden");
        assert!(!snap.open);
        assert!(snap.terminal_id.is_empty());
        assert_eq!(snap.root, "");
        assert!(core.find_session_for_target(&target).is_none());
    }

    #[test]
    fn core_loss_gates_input_and_recovery_advances_generation() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane.clone(),
            false,
        );
        core.queue_input("late");
        let lost = core.on_core_lost("core_lost");
        assert!(lost);
        let snap = core.snapshot();
        assert_eq!(snap.phase, "core_lost");
        assert!(snap.open);
        assert!(!snap.can_open);
        assert_eq!(snap.disabled_reason, "core_lost");
        assert_eq!(snap.recovery_action, "reconnect");
        assert_eq!(snap.pending_input_bytes, 0);
        assert!(!snap.has_live_session);
        assert_eq!(snap.terminal_id.as_str(), "term-1");
        assert_eq!(snap.pane_id.as_ref(), Some(&pane));
        core.apply_connectivity(
            "",
            Some(&EnvironmentId::from_static("env-1")),
            Some(&CoreId::from_static("core-1")),
            2,
            true,
            "connected",
            true,
        );
        let recovered = core.begin_recovery().expect("recovery");
        assert!(recovered.0 > snap.generation);
        assert_eq!(core.snapshot().phase, "opening");
    }

    #[test]
    fn geometry_defaults_to_forty_percent_and_tracks_sheet_height() {
        let mut core = connected_core();
        core.set_stage_geometry(1440.0, 900.0);
        let snap = core.snapshot();
        assert!((snap.height_ratio - 0.4).abs() < f32::EPSILON);
        assert_eq!(snap.height_px, 360);
        assert_eq!(snap.sheet_height_px, 360);
        assert!(snap.cols >= 20);
        assert!(snap.rows >= 4);
        core.set_sheet_height(500.0);
        let snap = core.snapshot();
        assert_eq!(snap.height_px, 500);
        // Measured outer sheet size updates the PTY grid contract without clobbering the ratio.
        core.set_sheet_size(1168.0, 502.0);
        let snap = core.snapshot();
        assert_eq!(snap.sheet_width_px, 1168);
        assert_eq!(snap.sheet_height_px, 502);
        assert_eq!(snap.height_px, 500);
        assert!((snap.height_ratio - 500.0 / 900.0).abs() < 1e-4);
        core.set_zoomed(true);
        let snap = core.snapshot();
        assert!(snap.zoomed);
        assert_eq!(snap.sheet_height_px, 900);
        assert_eq!(snap.height_px, 500);
        core.set_zoomed(false);
        assert_eq!(core.snapshot().sheet_height_px, 500);
    }

    #[test]
    fn cancel_needs_space_returns_original_web_focus_and_advances_generation() {
        let mut core = connected_core();
        core.refresh_root_available(None);
        let generation = core.begin_needs_space(Some(FocusReturn::Web {
            tab_id: "tab-1".parse().unwrap(),
            route: "/?workspaces=ws-1&task=task-1".into(),
        }));
        let snap = core.snapshot();
        assert!(snap.needs_space);
        assert_eq!(snap.generation, generation);
        let restore = core.cancel_needs_space().expect("page focus restore");
        assert_eq!(
            restore,
            FocusReturn::Web {
                tab_id: "tab-1".parse().unwrap(),
                route: "/?workspaces=ws-1&task=task-1".into(),
            }
        );
        assert_eq!(core.snapshot().phase, "hidden");
        assert!(core.snapshot().generation > generation);
    }

    #[test]
    fn open_as_pane_ignores_a_second_start_while_busy() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane,
            false,
        );
        assert!(core.begin_open_as_pane().is_some());
        assert!(core.begin_open_as_pane().is_none());
        assert!(core.snapshot().open_as_pane_busy);
    }

    #[test]
    fn sheet_height_preference_roundtrips_and_ignores_corrupt_or_out_of_range_files() {
        let dir = std::env::temp_dir().join(format!("sigo-scratch-pref-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(SCRATCH_SHEET_FILE);
        assert_eq!(load_sheet_height(&path), None);
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(load_sheet_height(&path), None);
        std::fs::write(&path, r#"{"version":7,"heightPx":480}"#).unwrap();
        assert_eq!(load_sheet_height(&path), None);
        std::fs::write(&path, r#"{"version":1,"heightPx":9000}"#).unwrap();
        assert_eq!(load_sheet_height(&path), None);
        save_sheet_height(&path, 480.0);
        assert_eq!(load_sheet_height(&path), Some(480.0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn needs_space_and_placement_tokens_fail_closed() {
        let mut core = connected_core();
        core.refresh_root_available(None);
        core.begin_needs_space(None);
        let snap = core.snapshot();
        assert!(snap.needs_space);
        assert!(!snap.open);
        assert_eq!(snap.phase, "needs_space");
        assert_eq!(snap.disabled_reason, "no_root");
        let restore = core.cancel_needs_space();
        assert!(restore.is_none());
        assert_eq!(core.snapshot().phase, "hidden");
        assert!(core.begin_open_as_pane().is_none());
        assert!(!core.open_as_pane_busy);
    }

    #[test]
    fn terminal_event_updates_busy_and_hides_on_shell_exit() {
        use sigo_environment_client::{ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo};
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane,
            false,
        );
        let live = ProjectedTerminalInfo {
            terminal_id: "term-1".parse().unwrap(),
            name: Some("repo".into()),
            title: "repo".into(),
            state: "live".into(),
            cwd: Some("/repo".into()),
            exit_code: None,
            finished_at_ms: None,
            program: Some(ProjectedTerminalProgramInfo {
                key: "zsh".into(),
                name: "zsh".into(),
                agent: false,
            }),
            chat_hook: false,
            scratch: Some(ProjectedTerminalScratchInfo {
                root: "/repo".into(),
                foreground_busy: Some(true),
            }),
            shell_completion: None,
        };
        assert!(
            core.apply_terminal_event(
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                &live
            )
            .is_none()
        );
        assert!(core.snapshot().foreground_busy);
        let finished = ProjectedTerminalInfo {
            state: "finished".into(),
            ..live
        };
        let outcome = core
            .apply_terminal_event(
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                &finished,
            )
            .expect("exit outcome");
        assert!(outcome.was_open);
        let snap = core.snapshot();
        assert_eq!(snap.phase, "hidden");
        assert!(!snap.open);
        assert!(!snap.foreground_busy);
        assert!(core.find_session_for_target(&target).is_none());
    }

    #[test]
    fn stale_open_as_pane_token_cannot_close_newer_state() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane,
            false,
        );
        let Some((token, terminal_id, pane_id, _)) = core.begin_open_as_pane() else {
            panic!("placement begin");
        };
        let _ = core.hide();
        assert!(!core.settle_open_as_pane_success(token, &terminal_id, &pane_id));
        assert_eq!(core.snapshot().phase, "hidden");
        assert!(!core.snapshot().open_as_pane_busy);
        core.open_as_pane_success_after_stale(&terminal_id, &pane_id);
        assert!(!core.snapshot().open);
    }

    #[test]
    fn shell_exit_for_hidden_root_clears_cache_without_opening() {
        let mut core = connected_core();
        let target = target_terminal();
        let generation = core.start_open(Some(target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            pane,
            false,
        );
        let _ = core.hide();
        core.busy_roots.insert(
            (
                EnvironmentId::from_static("env-1"),
                CoreId::from_static("core-1"),
                "/repo".into(),
            ),
            true,
        );
        assert!(core.snapshot().foreground_busy);
        core.shell_exit_state_for_test(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
            &TerminalId::from_static("term-1"),
        );
        let snap = core.snapshot();
        assert_eq!(snap.phase, "hidden");
        assert!(!snap.foreground_busy);
        assert!(core.find_session_for_target(&target).is_none());
    }

    #[test]
    fn placement_errors_map_typed_failure_kinds_without_text_matching() {
        let target_changed = ShellError::SplitPlacement {
            kind: SplitPlacementFailure::TargetChanged,
            detail: "layout domain error (split_target_changed): rejected".into(),
        };
        assert_eq!(
            placement_error_message(&target_changed),
            "The layout changed before Scratch could be placed. Select an open pane and try Open as pane again."
        );
        let unconfirmed = ShellError::SplitPlacement {
            kind: SplitPlacementFailure::OutcomeUnconfirmed,
            detail: "layout transport error: disconnected".into(),
        };
        assert_eq!(
            placement_error_message(&unconfirmed),
            "The split could not be confirmed. Reconnect, check the layout, and try Open as pane again."
        );
        let rejected = ShellError::SplitPlacement {
            kind: SplitPlacementFailure::Rejected,
            detail: "layout edit rejected: no_tab".into(),
        };
        assert_eq!(
            placement_error_message(&rejected),
            "Could not open Scratch as a pane. Select an open pane in the target Space and try again."
        );
        // A non-placement error that happens to mention "target changed" stays generic.
        let unrelated = ShellError::Workbench(String::from("split_target_changed target changed"));
        assert_eq!(
            placement_error_message(&unrelated),
            "Could not open Scratch as a pane. Select an open pane in the target Space and try again."
        );
    }

    #[test]
    fn warm_reopen_by_canonical_root_hits_same_session_across_surfaces_without_host_summon() {
        let mut core = connected_core();
        let terminal_target = target_terminal();
        let generation = core.start_open(Some(terminal_target.clone()), None, None, false);
        let pane = scratch_pane_id_for_root(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
        );
        let _ = core.complete_open(
            generation,
            &info("term-1", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &terminal_target,
            pane.clone(),
            false,
        );
        let _ = core.hide();
        assert_eq!(
            core.find_session_for_target(&terminal_target)
                .map(|session| session.terminal_id),
            Some(TerminalId::from_static("term-1"))
        );

        // Same canonical root opened from a File pane surface (only the root hint differs).
        let file_target = FilesRootTarget {
            kind: FilesRootTargetKind::File {
                path: String::from("/repo/src/main.ts"),
            },
            source: String::from("file"),
            root_path_hint: String::from("/repo"),
            ..target_terminal()
        };
        let cached = core
            .find_session_for_target(&file_target)
            .expect("file target reuses same-root session");
        assert_eq!(cached.pane_id, pane);
        let generation = core.start_open(Some(file_target.clone()), Some(cached), None, false);
        let snap = core.snapshot();
        // Ready from the cached session is the warm path: no opening phase and no Host summon.
        assert_eq!(snap.phase, "ready");
        assert_eq!(snap.generation, generation);
        assert_eq!(snap.terminal_id.as_str(), "term-1");
        assert_eq!(snap.pane_id.as_ref(), Some(&pane));
        assert_eq!(snap.root, "/repo");

        // The warm hit cached the new target-to-root mapping for subsequent exact lookups.
        let space_target = FilesRootTarget {
            kind: FilesRootTargetKind::Space {
                space_id: SpaceId::from_static("sp-1"),
            },
            source: String::from("space"),
            root_path_hint: String::from("/repo"),
            ..target_terminal()
        };
        assert_eq!(
            core.find_session_for_target(&space_target)
                .map(|session| session.terminal_id),
            Some(TerminalId::from_static("term-1"))
        );
        assert_eq!(
            core.find_session_for_target(&file_target)
                .map(|session| session.terminal_id),
            Some(TerminalId::from_static("term-1"))
        );
    }

    #[test]
    fn terminal_cwd_cache_tracks_live_terminals_for_local_root_hints() {
        use sigo_environment_client::{ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo};
        let mut core = connected_core();
        let live = ProjectedTerminalInfo {
            terminal_id: "term-2".parse().unwrap(),
            name: Some("repo".into()),
            title: "repo".into(),
            state: "live".into(),
            cwd: Some("/repo/src".into()),
            exit_code: None,
            finished_at_ms: None,
            program: Some(ProjectedTerminalProgramInfo {
                key: "zsh".into(),
                name: "zsh".into(),
                agent: false,
            }),
            chat_hook: false,
            scratch: Some(ProjectedTerminalScratchInfo {
                root: "/repo".into(),
                foreground_busy: Some(false),
            }),
            shell_completion: None,
        };
        assert!(
            core.apply_terminal_event(
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                &live
            )
            .is_none()
        );
        assert_eq!(
            core.terminal_cwds.get(&(
                EnvironmentId::from_static("env-1"),
                CoreId::from_static("core-1"),
                "term-2".parse().unwrap()
            )),
            Some(&String::from("/repo/src"))
        );
        let finished = ProjectedTerminalInfo {
            state: "finished".into(),
            ..live
        };
        let _ = core.apply_terminal_event(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &finished,
        );
        assert!(!core.terminal_cwds.contains_key(&(
            EnvironmentId::from_static("env-1"),
            CoreId::from_static("core-1"),
            "term-2".parse().unwrap()
        )));
    }
}
