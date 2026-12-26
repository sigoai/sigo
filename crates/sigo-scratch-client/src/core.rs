use crate::numeric::{narrow_f32, saturating_u16, saturating_u32};
use crate::{Availability, Controls, Error, PlacementPhase, ScratchPhase, ScratchSnapshot};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_environment_client::{ProjectedTerminalInfo, ScratchTerminalInfo};
use sigo_layout_client::{FilesRootTarget, TerminalCwdIndex};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};
use std::collections::{BTreeMap, VecDeque};
use std::path::Path;

mod sessions;

#[cfg(test)]
mod tests;

/// Default snapshot pane ID before a per-root Scratch pane is resolved (`DP-091`, `DP-112`).
pub const SCRATCH_PANE_ID: &str = "__sigo_scratch__";

/// Returns whether `pane_id` belongs to any retained Scratch overlay pane.
#[must_use]
pub fn is_scratch_pane_id(pane_id: &PaneId) -> bool {
    pane_id.as_str() == SCRATCH_PANE_ID || pane_id.as_str().starts_with("__sigo_scratch__:")
}

/// Provides the deterministic per-root overlay pane ID so cached roots keep their own mounted
/// pane (and live VT history) when switching roots.
#[must_use]
#[expect(
    clippy::expect_used,
    reason = "the fixed Scratch prefix and a 16-digit digest are always a valid pane ID"
)]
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
    let (prefix, _) = digest.split_at(8);
    let hex = sigo_types::hex_lower(prefix);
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
pub(crate) const SCRATCH_SHEET_FILE: &str = "scratch-sheet.json";
const SCRATCH_SHEET_VERSION: u32 = 1;
const MAX_STORED_HEIGHT_PX: f64 = 4000.0;

/// A sheet or stage length in whole pixels.
pub(crate) fn pixels(length: f32) -> u32 {
    saturating_u32(f64::from(length))
}

pub(crate) fn compute_grid(sheet_width: f32, sheet_height: f32) -> (u16, u16) {
    let body_w = (sheet_width - SCRATCH_PADDING_X_PX).max(1.0);
    let body_h = (sheet_height - SCRATCH_HEADER_PX - SCRATCH_PADDING_Y_PX).max(1.0);
    let cols = saturating_u16((body_w / SCRATCH_CELL_W_PX).floor()).clamp(20, 400);
    let rows = saturating_u16((body_h / SCRATCH_CELL_H_PX).floor()).clamp(4, 200);
    (cols, rows)
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct ScratchKey {
    pub(crate) environment_id: EnvironmentId,
    pub(crate) core_id: CoreId,
    pub(crate) root: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScratchSession {
    pub(crate) environment_id: EnvironmentId,
    pub(crate) core_id: CoreId,
    pub(crate) root_path: String,
    pub(crate) name: String,
    pub(crate) pane_id: PaneId,
    pub(crate) terminal_id: TerminalId,
    pub(crate) space_id: SpaceId,
    pub(crate) source: String,
    pub(crate) target_key: String,
    pub(crate) foreground_busy: bool,
    pub(crate) terminal_live: bool,
}

impl ScratchSession {
    pub(crate) fn key(&self) -> ScratchKey {
        ScratchKey {
            environment_id: self.environment_id.clone(),
            core_id: self.core_id.clone(),
            root: self.root_path.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ActiveInfo {
    pub(crate) environment_id: EnvironmentId,
    pub(crate) core_id: CoreId,
    pub(crate) pane_id: Option<PaneId>,
    pub(crate) terminal_id: Option<TerminalId>,
    pub(crate) root: String,
    pub(crate) name: String,
    pub(crate) space_id: SpaceId,
    pub(crate) source: String,
    pub(crate) target_key: String,
}

impl ActiveInfo {
    pub(crate) fn from_target(target: &FilesRootTarget) -> Self {
        Self {
            environment_id: target.environment_id.clone(),
            core_id: target.core_id.clone(),
            pane_id: None,
            terminal_id: None,
            root: target.root_path_hint.clone(),
            name: target.name_hint.clone(),
            space_id: target.space_id.clone(),
            source: target.source.clone(),
            target_key: target.target_key(),
        }
    }

    pub(crate) fn from_session(session: &ScratchSession) -> Self {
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

    pub(crate) fn key(&self) -> Option<ScratchKey> {
        (!self.root.is_empty()).then(|| ScratchKey {
            environment_id: self.environment_id.clone(),
            core_id: self.core_id.clone(),
            root: self.root.clone(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Phase {
    Hidden,
    Opening { generation: u64 },
    Ready { generation: u64 },
    CoreLost,
    Error { recovery: String },
    NeedsSpace,
}

impl Phase {
    pub(crate) fn snapshot_phase(&self) -> ScratchPhase {
        match self {
            Self::Hidden => ScratchPhase::Hidden,
            Self::Opening { .. } => ScratchPhase::Opening,
            Self::Ready { .. } => ScratchPhase::Ready,
            Self::CoreLost => ScratchPhase::CoreLost,
            Self::Error { .. } => ScratchPhase::Error,
            Self::NeedsSpace => ScratchPhase::NeedsSpace,
        }
    }

    pub(crate) fn is_shown(&self) -> bool {
        matches!(
            self,
            Self::Opening { .. } | Self::Ready { .. } | Self::CoreLost | Self::Error { .. }
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FocusReturn {
    Pane {
        pane_id: PaneId,
    },
    Web {
        tab_id: Option<TabId>,
        route: String,
    },
}

#[derive(Debug)]
pub(crate) struct PendingHeldPaste {
    pub(crate) generation: u64,
    pub(crate) scratch_generation: u64,
    pub(crate) target_pane_id: PaneId,
}

#[derive(Debug, Clone)]
pub(crate) struct Connectivity {
    pub(crate) connected: bool,
    pub(crate) environment_id: Option<EnvironmentId>,
    pub(crate) core_id: Option<CoreId>,
    pub(crate) epoch: u64,
    pub(crate) disabled_reason: String,
    pub(crate) input_allowed: bool,
    pub(crate) core_phase: String,
}

impl Default for Connectivity {
    fn default() -> Self {
        Self {
            connected: false,
            environment_id: None,
            core_id: None,
            epoch: 0,
            disabled_reason: String::from("core_lost"),
            input_allowed: true,
            core_phase: String::from("connected"),
        }
    }
}

pub(crate) struct HideOutcome {
    pub(crate) generation: u64,
    pub(crate) restore_focus: Option<FocusReturn>,
    pub(crate) pane_to_hide: Option<PaneId>,
    pub(crate) was_open: bool,
}

pub(crate) struct ShellExitOutcome {
    pub(crate) was_open: bool,
    pub(crate) restore_focus: Option<FocusReturn>,
    pub(crate) pane_to_unmount: Option<PaneId>,
    pub(crate) terminal_id: TerminalId,
    pub(crate) environment_id: EnvironmentId,
    pub(crate) core_id: CoreId,
    /// The shell runs on as an ordinary terminal, so nothing may remove it.
    pub(crate) terminal_live: bool,
}

pub(crate) enum CompleteOpen {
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

pub(crate) fn load_sheet_height(path: &Path) -> Option<f32> {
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

pub(crate) fn save_sheet_height(path: &Path, height_px: f32) {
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
    let _ =
        sigo_platform::private_file::write_private_file(path, format!("{content}\n").as_bytes());
}

#[derive(Default)]
pub(crate) struct GeometryPreference {
    pub(crate) zoomed: bool,
    pub(crate) height_user_set: bool,
}

pub(crate) struct ScratchCore {
    pub(crate) phase: Phase,
    pub(crate) generation: u64,
    pub(crate) active: Option<ActiveInfo>,
    pub(crate) active_target: Option<FilesRootTarget>,
    pub(crate) sessions: BTreeMap<ScratchKey, ScratchSession>,
    pub(crate) target_index: BTreeMap<(EnvironmentId, CoreId, String), ScratchKey>,
    pub(crate) terminal_cwds: TerminalCwdIndex,
    pub(crate) busy_roots: BTreeMap<(EnvironmentId, CoreId, String), bool>,
    pub(crate) retained_target: Option<FilesRootTarget>,
    pub(crate) pending_input: VecDeque<String>,
    pub(crate) pending_input_bytes: usize,
    pub(crate) return_focus: Option<FocusReturn>,
    pub(crate) focus_target: String,
    pub(crate) paste_generation: u64,
    pub(crate) held_paste_enabled: bool,
    pub(crate) pending_held_paste: Option<PendingHeldPaste>,
    pub(crate) search_open: bool,

    pub(crate) stage_width: f32,
    pub(crate) stage_height: f32,
    pub(crate) height_ratio: f32,
    pub(crate) height_px: f32,
    pub(crate) geometry: GeometryPreference,
    pub(crate) sheet_width_px: f32,
    pub(crate) sheet_height_px: f32,
    pub(crate) cols: u16,
    pub(crate) rows: u16,
    pub(crate) error: String,
    pub(crate) recovery_action: String,
    pub(crate) placement: PlacementPhase,
    pub(crate) open_as_pane_generation: u64,
    pub(crate) connectivity: Connectivity,
    pub(crate) root_available: bool,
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

            stage_width: DEFAULT_STAGE_WIDTH,
            stage_height: DEFAULT_STAGE_HEIGHT,
            height_ratio: DEFAULT_HEIGHT_RATIO,
            height_px: 0.0,
            geometry: GeometryPreference::default(),
            sheet_width_px: DEFAULT_STAGE_WIDTH,
            sheet_height_px: 0.0,
            cols: 20,
            rows: 4,
            error: String::new(),
            recovery_action: String::new(),
            placement: PlacementPhase::Idle,
            open_as_pane_generation: 0,
            connectivity: Connectivity::default(),
            root_available: false,
        };
        core.recompute_geometry();
        core
    }
}

impl ScratchCore {
    pub(crate) fn bump_generation(&mut self) -> u64 {
        self.generation = self.generation.saturating_add(1);
        self.generation
    }

    pub(crate) fn bump_open_as_pane_generation(&mut self) {
        self.open_as_pane_generation = self.open_as_pane_generation.saturating_add(1);
        self.placement = PlacementPhase::Idle;
    }

    pub(crate) fn recompute_geometry(&mut self) {
        let stage_h = self.stage_height.max(1.0);
        let stage_w = self.stage_width.max(1.0);
        let min = MIN_HEIGHT_PX.min(stage_h);
        let max = (stage_h * MAX_HEIGHT_RATIO).floor().max(min);
        if self.geometry.height_user_set {
            self.height_px = self.height_px.clamp(min, max);
            self.height_ratio = (self.height_px / stage_h).clamp(0.0, MAX_HEIGHT_RATIO);
        } else {
            let ratio = self.height_ratio.clamp(0.1, MAX_HEIGHT_RATIO);
            self.height_px = (stage_h * ratio).round().clamp(min, max);
        }
        self.sheet_width_px = stage_w;
        self.sheet_height_px = if self.geometry.zoomed {
            stage_h
        } else {
            self.height_px
        };
        let (cols, rows) = compute_grid(self.sheet_width_px, self.sheet_height_px);
        self.cols = cols;
        self.rows = rows;
    }

    pub(crate) fn set_stage_geometry(&mut self, width: f64, height: f64) {
        if width.is_finite() && width > 0.0 {
            self.stage_width = narrow_f32(width);
        }
        if height.is_finite() && height > 0.0 {
            self.stage_height = narrow_f32(height);
        }
        self.recompute_geometry();
    }

    pub(crate) fn set_sheet_height(&mut self, height_px: f64) {
        if !height_px.is_finite() || height_px <= 0.0 {
            return;
        }
        let stage_h = self.stage_height.max(1.0);
        let min = MIN_HEIGHT_PX.min(stage_h);
        let max = (stage_h * MAX_HEIGHT_RATIO).floor().max(min);
        self.height_px = narrow_f32(height_px).clamp(min, max);
        self.geometry.height_user_set = true;
        self.height_ratio = (self.height_px / stage_h).clamp(0.0, MAX_HEIGHT_RATIO);
        self.sheet_height_px = if self.geometry.zoomed {
            stage_h
        } else {
            self.height_px
        };
        let (cols, rows) = compute_grid(self.sheet_width_px, self.sheet_height_px);
        self.cols = cols;
        self.rows = rows;
    }

    /// Records measured outer sheet dimensions for exact PTY grid sizing without changing the
    /// remembered height ratio / drag preference (`SIGO-1190`).
    pub(crate) fn set_sheet_size(&mut self, width_px: f64, height_px: f64) {
        if width_px.is_finite() && width_px > 0.0 {
            self.sheet_width_px = narrow_f32(width_px);
        }
        if height_px.is_finite() && height_px > 0.0 {
            let stage_h = self.stage_height.max(1.0);
            let min = MIN_HEIGHT_PX.min(stage_h);
            let max = (stage_h * MAX_HEIGHT_RATIO).floor().max(min);
            self.sheet_height_px = if self.geometry.zoomed {
                narrow_f32(height_px).max(1.0)
            } else {
                narrow_f32(height_px).clamp(min, max)
            };
        }
        let (cols, rows) = compute_grid(self.sheet_width_px, self.sheet_height_px);
        self.cols = cols;
        self.rows = rows;
    }

    pub(crate) fn current_grid(&self) -> (u16, u16) {
        (self.cols, self.rows)
    }

    pub(crate) fn snapshot(&self) -> ScratchSnapshot {
        let phase = self.phase.snapshot_phase();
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
        ScratchSnapshot {
            open,
            phase,
            pane_id,
            terminal_id,
            root,
            name,
            heading,
            zoomed: self.geometry.zoomed,
            focus_target: self.focus_target.clone(),
            controls: Controls {
                paste_menu_enabled: paste_enabled,
                search_command_enabled: search_enabled,
            },
            search_open: self.search_open,
            paste_generation: self.paste_generation,
            generation: self.generation,
            error: self.error.clone(),
            recovery_action: self.recovery_action.clone(),
            root_source,
            space_id,
            availability: Availability {
                can_open,
                foreground_busy,
                has_live_session,
            },
            disabled_reason,
            placement: self.placement,
            height_ratio: self.height_ratio,
            height_px: pixels(self.height_px.round()),
            stage_width_px: pixels(self.stage_width.round()),
            stage_height_px: pixels(self.stage_height.round()),
            sheet_width_px: pixels(self.sheet_width_px.round()),
            sheet_height_px: pixels(self.sheet_height_px.round()),
            cols: self.cols,
            rows: self.rows,
            pending_input_bytes: u32::try_from(self.pending_input_bytes).unwrap_or(u32::MAX),
        }
    }

    pub(crate) fn disabled_reason(&self) -> String {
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

    pub(crate) fn apply_focus_locked(&mut self, target: &str) {
        if self.focus_target != target {
            target.clone_into(&mut self.focus_target);
            self.paste_generation = self.paste_generation.saturating_add(1);
        }
    }

    pub(crate) fn record_retained_target(&mut self, target: &FilesRootTarget) {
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

    pub(crate) fn refresh_root_available(&mut self, resolved: Option<&FilesRootTarget>) {
        if let Some(target) = resolved
            && target.source != "retained"
        {
            self.record_retained_target(target);
        }
        self.root_available = resolved.is_some() || self.retained_target.is_some();
    }

    pub(crate) fn start_open(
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

    pub(crate) fn begin_needs_space(&mut self, return_focus: Option<FocusReturn>) -> u64 {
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

    pub(crate) fn cancel_needs_space(&mut self) -> Option<FocusReturn> {
        if !matches!(self.phase, Phase::NeedsSpace) {
            return None;
        }
        self.bump_generation();
        self.phase = Phase::Hidden;
        self.error.clear();
        self.recovery_action.clear();
        self.return_focus.take()
    }

    pub(crate) fn hide(&mut self) -> HideOutcome {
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

    pub(crate) fn set_zoomed(&mut self, zoomed: bool) -> (u16, u16) {
        if self.geometry.zoomed != zoomed {
            self.geometry.zoomed = zoomed;
            self.recompute_geometry();
        }
        self.current_grid()
    }

    pub(crate) fn apply_focus_target(&mut self, target: &str) -> Result<(), Error> {
        let normalized = match target {
            "main-pane" | "scratch-input" | "scratch-header" | "scratch-search" | "sidebar" => {
                target
            }
            other => {
                return Err(Error::InvalidIntent(format!(
                    "unsupported scratch focus target: {other}"
                )));
            }
        };
        self.apply_focus_locked(normalized);
        Ok(())
    }

    pub(crate) fn queue_input(&mut self, text: &str) {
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

    pub(crate) fn active_pane_id(&self) -> Option<PaneId> {
        self.active.as_ref().and_then(|a| a.pane_id.clone())
    }

    pub(crate) fn active_terminal_and_pane(&self) -> Option<(TerminalId, PaneId)> {
        if !matches!(self.phase, Phase::Ready { .. }) {
            return None;
        }
        let active = self.active.as_ref()?;
        Some((active.terminal_id.clone()?, active.pane_id.clone()?))
    }

    /// Ends every session after the core went away; returns whether the sheet was shown.
    pub(crate) fn on_core_lost(&mut self, disabled_reason: &str) -> bool {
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

    pub(crate) fn on_core_replaced(&mut self) -> bool {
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
    pub(crate) fn apply_connectivity(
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
}

/// Whether a logical focus target belongs to the Scratch surface (terminal or header/search).
pub fn owns_scratch_focus(target: &str) -> bool {
    matches!(
        target,
        "scratch-input" | "scratch-header" | "scratch-search"
    )
}

pub(crate) fn is_paste_enabled_for_focus(target: &str, phase: &Phase) -> bool {
    target == "main-pane" || (target == "scratch-input" && matches!(phase, Phase::Ready { .. }))
}
