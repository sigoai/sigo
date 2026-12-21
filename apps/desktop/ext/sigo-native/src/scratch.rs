//! Safe Scratch terminal sheet controller with focus-guarded clipboard paste and stale async
//! paste cancellation (`DP-091`, `DP-112`, ADR-0087).
//!
//! Zero `unsafe` code and zero `sigo-protocol` types. Summoning and hiding Scratch NEVER resizes,
//! sends `SIGWINCH` to, or leaks input bytes into the active main layout pane, and preserves main
//! pane selection while Scratch holds input focus.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::ScratchSummonTarget;
use tokio::sync::{oneshot, watch};

use crate::layout::LayoutController;
use crate::shortcuts::ShortcutsController;
use crate::state::ShellError;
use crate::terminal_interactions::{ClipboardPayload, PasteOutcome};
use crate::workbench::WorkbenchManager;

/// Reserved mounted pane ID for the floating Scratch terminal sheet (`DP-091`, `DP-112`).
pub const SCRATCH_PANE_ID: &str = "__sigo_scratch__";

/// Default cols/rows for the floating Scratch sheet (independent of main layout panes).
const DEFAULT_SCRATCH_COLS: u16 = 96;
const DEFAULT_SCRATCH_ROWS: u16 = 22;

/// Acyclic, read-only Scratch sheet view-model exposed to NSH TSX via `SigoScratch.snapshot()`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ScratchSnapshot {
    pub open: bool,
    pub pane_id: String,
    pub terminal_id: String,
    pub root: String,
    pub name: String,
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
    pub revision: u64,
}

impl Default for ScratchSnapshot {
    fn default() -> Self {
        Self {
            open: false,
            pane_id: String::from(SCRATCH_PANE_ID),
            terminal_id: String::new(),
            root: String::new(),
            name: String::new(),
            heading: String::new(),
            zoomed: false,
            focus_target: String::from("main-pane"),
            paste_menu_enabled: true,
            search_command_enabled: true,
            search_open: false,
            observing: false,
            paste_generation: 0,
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

struct PendingHeldPaste {
    generation: u64,
    target_pane_id: String,
    tx: oneshot::Sender<String>,
}

struct ScratchInner {
    snapshot: ScratchSnapshot,
    held_paste_enabled: bool,
    pending_held_paste: Option<PendingHeldPaste>,
}

/// Thread-safe controller managing the Scratch terminal sheet, focus guards, and stale paste
/// invalidation (`DP-091`, `DP-112`).
#[derive(Clone)]
pub struct ScratchController {
    inner: Arc<Mutex<ScratchInner>>,
    workbench: WorkbenchManager,
    layout: LayoutController,
    shortcuts: ShortcutsController,
    snapshot_tx: watch::Sender<ScratchSnapshot>,
    revision: Arc<AtomicU64>,
}

impl ScratchController {
    #[must_use]
    pub fn new(
        workbench: WorkbenchManager,
        layout: LayoutController,
        shortcuts: ShortcutsController,
    ) -> Self {
        let initial = ScratchSnapshot::default();
        let (snapshot_tx, _) = watch::channel(initial.clone());
        Self {
            inner: Arc::new(Mutex::new(ScratchInner {
                snapshot: initial,
                held_paste_enabled: false,
                pending_held_paste: None,
            })),
            workbench,
            layout,
            shortcuts,
            snapshot_tx,
            revision: Arc::new(AtomicU64::new(0)),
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

    /// Toggles the Scratch terminal sheet (`Cmd+J`, View -> Toggle Scratch, Create -> New Scratch Terminal).
    ///
    /// Works completely offline/signed-out against the local Host daemon (`WorktreeService/SummonScratch`).
    /// Never resizes or disturbs the active layout pane PTY (`DP-112`).
    pub async fn toggle(&self) -> Result<ScratchSnapshot, ShellError> {
        let currently_open = self.snapshot().open;
        if currently_open {
            return Ok(self.close());
        }
        self.open().await
    }

    /// Opens (or re-opens) the Scratch terminal sheet for the active terminal / Space (`DP-091`, `DP-112`).
    pub async fn open(&self) -> Result<ScratchSnapshot, ShellError> {
        let connected = self
            .workbench
            .connected_core()
            .ok_or_else(|| ShellError::Workbench("local core is not connected".into()))?;
        let env_id = self
            .workbench
            .store_snapshot()
            .map(|s| s.environment_id)
            .unwrap_or_default();
        let layout_snap = self.layout.snapshot();

        let target = if let Some(focused_pane) = layout_snap
            .panes
            .iter()
            .find(|p| p.pane_id == layout_snap.focused_pane_id)
            && !focused_pane.terminal_id.is_empty()
        {
            ScratchSummonTarget::Terminal {
                environment_id: env_id,
                core_id: connected.core_id.clone(),
                terminal_id: focused_pane.terminal_id.clone(),
            }
        } else if !layout_snap.active_space_id.is_empty() {
            ScratchSummonTarget::Space {
                environment_id: env_id,
                core_id: connected.core_id.clone(),
                space_id: layout_snap.active_space_id.clone(),
            }
        } else {
            return Err(ShellError::Workbench(
                "no active terminal or Space available to summon Scratch".into(),
            ));
        };

        let summoned = connected
            .env
            .summon_scratch(target)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;

        // Mount Scratch as an independent overlay pane (`auto_take = true`, NOT `Observing`) so
        // main layout panes are NEVER touched, unmounted, or resized (zero SIGWINCH).
        let already_mounted = self
            .workbench
            .terminal_pane(SCRATCH_PANE_ID)
            .is_some_and(|pane| pane.view_model().terminal_id == summoned.terminal_id);

        if already_mounted {
            let _ = self
                .workbench
                .set_pane_visibility_quiet(SCRATCH_PANE_ID, true);
        } else {
            self.workbench
                .mount_overlay_pane(
                    SCRATCH_PANE_ID.to_owned(),
                    summoned.terminal_id.clone(),
                    DEFAULT_SCRATCH_COLS,
                    DEFAULT_SCRATCH_ROWS,
                )
                .await?;
        }

        let heading = if summoned.name.is_empty() {
            String::from("Scratch")
        } else {
            format!("Scratch · {}", summoned.name)
        };

        let snap = self.update(|inner| {
            inner.snapshot.open = true;
            inner.snapshot.terminal_id = summoned.terminal_id;
            inner.snapshot.root = summoned.root;
            inner.snapshot.name = summoned.name;
            inner.snapshot.heading = heading;
            inner.snapshot.search_open = false;
            inner.snapshot.observing = false;
            apply_focus_target_locked(&mut inner.snapshot, "scratch-input");
        });
        self.shortcuts.set_scratch_open(true);
        Ok(snap)
    }

    /// Closes/hides the Scratch sheet without killing the underlying Scratch terminal and returns
    /// focus cleanly to the main layout pane (`DP-112`).
    pub fn close(&self) -> ScratchSnapshot {
        let _ = self
            .workbench
            .set_pane_visibility_quiet(SCRATCH_PANE_ID, false);
        let snap = self.update(|inner| {
            inner.snapshot.open = false;
            inner.snapshot.search_open = false;
            inner.pending_held_paste = None;
            apply_focus_target_locked(&mut inner.snapshot, "main-pane");
        });
        self.shortcuts.set_scratch_open(false);
        snap
    }

    /// Toggles the Scratch sheet zoomed state.
    pub fn toggle_zoom(&self) -> ScratchSnapshot {
        self.update(|inner| {
            inner.snapshot.zoomed = !inner.snapshot.zoomed;
        })
    }

    /// Moves logical focus between `"main-pane"`, `"scratch-input"`, `"scratch-header"`,
    /// `"scratch-search"`, and `"sidebar"`, updating Edit -> Paste / Command palette `Search
    /// terminal` enablement and invalidating any in-flight async paste (`DP-091`).
    pub fn set_focus(&self, target: &str) -> Result<ScratchSnapshot, ShellError> {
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
        let snap = self.update(|inner| {
            apply_focus_target_locked(&mut inner.snapshot, normalized);
        });
        Ok(snap)
    }

    /// Opens or closes Scratch's in-pane terminal search (`DP-091`).
    pub fn set_search_open(&self, open: bool) -> Result<ScratchSnapshot, ShellError> {
        let current = self.snapshot();
        if open && !current.search_command_enabled {
            return Err(ShellError::InvalidIntent(
                "Search terminal is disabled for the current focus target.".into(),
            ));
        }
        if let Some(pane) = self.workbench.terminal_pane(SCRATCH_PANE_ID) {
            if open {
                let _ = pane.open_search();
            } else {
                let _ = pane.close_search();
            }
        }
        let snap = self.update(|inner| {
            inner.snapshot.search_open = open;
            if open {
                apply_focus_target_locked(&mut inner.snapshot, "scratch-search");
            } else if inner.snapshot.open {
                apply_focus_target_locked(&mut inner.snapshot, "scratch-input");
            } else {
                apply_focus_target_locked(&mut inner.snapshot, "main-pane");
            }
        });
        Ok(snap)
    }

    /// Sends UTF-8 text input into the Scratch terminal pane (strictly isolated from main panes).
    pub fn send_input(&self, text: &str) -> Result<(), ShellError> {
        let pane = self
            .workbench
            .terminal_pane(SCRATCH_PANE_ID)
            .ok_or_else(|| ShellError::PaneNotFound(String::from(SCRATCH_PANE_ID)))?;
        let _ = pane.send_raw_bytes(text.as_bytes());
        Ok(())
    }

    /// Configures test-mode held async paste so `DP-091` can verify stale async pastes are
    /// discarded when focus changes mid-read.
    pub fn set_hold_paste(&self, hold: bool) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.held_paste_enabled = hold;
            if !hold {
                guard.pending_held_paste = None;
            }
        }
    }

    /// Returns whether a held async paste is currently awaiting resolution.
    #[must_use]
    pub fn has_pending_held_paste(&self) -> bool {
        self.inner
            .lock()
            .is_ok_and(|guard| guard.pending_held_paste.is_some())
    }

    /// Resolves a held async paste with `text` and discards it if focus/generation changed (`DP-091`).
    pub fn finish_held_paste(&self, text: String) -> Result<GuardedPasteOutcome, ShellError> {
        let (pending, current_gen, current_focus) = {
            let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            let pending = guard.pending_held_paste.take().ok_or_else(|| {
                ShellError::InvalidIntent(String::from("no held paste is currently pending"))
            })?;
            (
                pending,
                guard.snapshot.paste_generation,
                guard.snapshot.focus_target.clone(),
            )
        };
        let _ = pending.tx.send(text.clone());

        if pending.generation != current_gen
            || !is_paste_enabled_for_focus(&current_focus)
            || (pending.target_pane_id == SCRATCH_PANE_ID && current_focus != "scratch-input")
        {
            return Ok(GuardedPasteOutcome {
                target: pending.target_pane_id,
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
            .ok_or_else(|| ShellError::PaneNotFound(pending.target_pane_id.clone()))?;
        self.workbench
            .interactions()
            .set_test_clipboard(ClipboardPayload::Text(text));
        let outcome = self.workbench.paste_into_pane(&pane)?;
        Ok(GuardedPasteOutcome {
            target: pending.target_pane_id,
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: pending.generation,
            generation_at_commit: current_gen,
            paste: Some(outcome),
        })
    }

    /// Performs a focus-guarded paste (`Cmd+V` or Edit -> Paste) into whichever terminal owns
    /// focus (`SCRATCH_PANE_ID` when `"scratch-input"`, active layout pane when `"main-pane"`).
    ///
    /// Returns `"ignored_disabled"` with zero bytes sent when focus is on `"scratch-header"`,
    /// `"scratch-search"`, or `"sidebar"` (`DP-091`).
    pub fn paste_active(&self) -> Result<GuardedPasteOutcome, ShellError> {
        let (focus_target, paste_gen, hold_enabled) = {
            let guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            (
                guard.snapshot.focus_target.clone(),
                guard.snapshot.paste_generation,
                guard.held_paste_enabled,
            )
        };

        if !is_paste_enabled_for_focus(&focus_target) {
            return Ok(GuardedPasteOutcome {
                target: focus_target,
                status: String::from("ignored_disabled"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }

        let target_pane_id = if focus_target == "scratch-input" {
            String::from(SCRATCH_PANE_ID)
        } else {
            let focused = self.layout.snapshot().focused_pane_id;
            if focused.is_empty() {
                self.workbench
                    .store_snapshot()
                    .ok()
                    .and_then(|s| s.panes.first().map(|p| p.pane_id.clone()))
                    .unwrap_or_default()
            } else {
                focused
            }
        };

        if target_pane_id.is_empty() {
            return Err(ShellError::PaneNotFound(String::from("active")));
        }

        if hold_enabled {
            let (tx, _rx) = oneshot::channel();
            let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            guard.pending_held_paste = Some(PendingHeldPaste {
                generation: paste_gen,
                target_pane_id: target_pane_id.clone(),
                tx,
            });
            return Ok(GuardedPasteOutcome {
                target: target_pane_id,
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
            .ok_or_else(|| ShellError::PaneNotFound(target_pane_id.clone()))?;
        let outcome = self.workbench.paste_into_pane(&pane)?;
        Ok(GuardedPasteOutcome {
            target: target_pane_id,
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: paste_gen,
            generation_at_commit: paste_gen,
            paste: Some(outcome),
        })
    }

    fn update(&self, f: impl FnOnce(&mut ScratchInner)) -> ScratchSnapshot {
        let snap = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            f(&mut guard);
            guard.snapshot.revision = self
                .revision
                .fetch_add(1, Ordering::AcqRel)
                .saturating_add(1);
            guard.snapshot.clone()
        };
        let _ = self.snapshot_tx.send_replace(snap.clone());
        snap
    }
}

fn is_paste_enabled_for_focus(target: &str) -> bool {
    matches!(target, "scratch-input" | "main-pane")
}

fn is_search_enabled_for_focus(target: &str) -> bool {
    matches!(target, "scratch-input" | "main-pane" | "scratch-search")
}

fn apply_focus_target_locked(snap: &mut ScratchSnapshot, target: &str) {
    if snap.focus_target != target {
        target.clone_into(&mut snap.focus_target);
        snap.paste_generation = snap.paste_generation.saturating_add(1);
    }
    snap.paste_menu_enabled = is_paste_enabled_for_focus(target);
    snap.search_command_enabled = is_search_enabled_for_focus(target);
}
