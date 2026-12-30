use crate::core::{
    CompleteOpen, FocusReturn, PendingHeldPaste, Phase, SCRATCH_SHEET_FILE, ScratchCore,
    ScratchSession, ShellExitOutcome, is_paste_enabled_for_focus, is_scratch_pane_id,
    load_sheet_height, save_sheet_height, scratch_pane_id_for_root,
};
use crate::{
    Computer, Connection, FocusAction, Placement, PlacementFailure, PlacementPhase, Port,
    ScratchPhase, ScratchSnapshot,
};
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    EnvironmentClientError, EnvironmentStreamEvent, ScratchSummonTarget, ScratchTerminalInfo,
};
use sigo_layout_client::{
    FilesRootTarget, FilesRootTargetKind, LayoutSceneView, fallback_retained,
    resolve_target_from_scene, target_root_hint, workspace_space_target,
};
use sigo_terminal_client::{ClipboardPayload, PasteOutcome};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::JoinSet,
};
use tokio_util::sync::CancellationToken;
mod events;
mod lifecycle;
mod paste;
mod placement;
#[cfg(test)]
mod tests;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("The Scratch controller stopped. Reopen the desktop app and try again.")]
    Stopped,
    #[error("The Scratch controller is busy. Try again.")]
    Busy,
    #[error("{0}")]
    Workbench(String),
    #[error("{0}")]
    Desktop(#[source] Box<dyn std::error::Error + Send + Sync>),
    #[error("{0}")]
    InvalidIntent(String),
    #[error("pane not mounted: {0}")]
    PaneNotFound(String),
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

pub struct OpenAsPaneOutcome {
    pub ok: bool,
    pub space_id: Option<SpaceId>,
    pub tab_id: Option<TabId>,
    pub pane_id: Option<PaneId>,
    pub terminal_id: Option<TerminalId>,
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
            space_id: space_id.cloned(),
            tab_id: tab_id.cloned(),
            pane_id: None,
            terminal_id: terminal_id.cloned(),
            error,
            recovery_action: String::from("retry_open_as_pane"),
        }
    }
}

pub enum Action {
    Toggle,
    Open,
    Close,
    Retry,
    OpenForSpace(SpaceId),
    CancelSpacePicker,
    RestoreSpacePickerFocus,
    DismissError,
    ToggleZoom,
    SetZoomed(bool),
    SetFocus(String),
    SetSearchOpen(bool),
    SetStageGeometry(f64, f64),
    SetSheetHeight(f64),
    SetSheetSize(f64, f64),
}

type Reply<T> = oneshot::Sender<Result<T, Error>>;

#[derive(Clone, Copy)]
pub struct CaptureTarget {
    pub generation: u64,
    pub paste_generation: u64,
}

impl CaptureTarget {
    fn matches(self, core: &ScratchCore) -> bool {
        self.generation == core.generation && self.paste_generation == core.paste_generation
    }
}

enum Command {
    Action(Action, Reply<ScratchSnapshot>),
    Input(String, Reply<()>),
    NativeInput(CaptureTarget, String),
    NativeFocus { generation: u64, pane: PaneId },
    Paste(Option<CaptureTarget>, Reply<GuardedPasteOutcome>),
    HoldPaste(bool, Reply<bool>),
    FinishPaste(String, Reply<GuardedPasteOutcome>),
    Place(Reply<OpenAsPaneOutcome>),
    Scene(Box<LayoutSceneView>),
    Connected(Computer, Option<Connection>),
    Event(EnvironmentId, EnvironmentStreamEvent),
}

enum Completion {
    Summoned {
        generation: u64,
        target: FilesRootTarget,
        result: Result<ScratchTerminalInfo, EnvironmentClientError>,
    },
    Mounted {
        generation: u64,
        target: FilesRootTarget,
        info: ScratchTerminalInfo,
        pane: PaneId,
        result: Result<(), Error>,
    },
    Placed {
        token: u64,
        terminal: TerminalId,
        pane: PaneId,
        placement: Placement,
        result: Result<PaneId, PlacementFailure>,
        reply: Reply<OpenAsPaneOutcome>,
    },
    Finished,
}

#[derive(Clone)]
pub struct Controller {
    commands: mpsc::Sender<Command>,
    snapshots: watch::Receiver<ScratchSnapshot>,
}

struct Owner {
    core: ScratchCore,
    pending_space_picker_focus: Option<(u64, FocusReturn)>,
    port: Arc<dyn Port>,
    sheet_store_path: PathBuf,
    snapshots: watch::Sender<ScratchSnapshot>,
    placement_token: watch::Sender<u64>,
    pending: JoinSet<Completion>,
}

impl Controller {
    pub fn new(
        port: Arc<dyn Port>,
        data_dir: &std::path::Path,
        shutdown: CancellationToken,
    ) -> (Self, impl Future<Output = ()> + Send + 'static) {
        let sheet_store_path = data_dir.join(SCRATCH_SHEET_FILE);
        let mut core = ScratchCore::default();
        if let Some(height) = load_sheet_height(&sheet_store_path) {
            core.height_px = height;
            core.geometry.height_user_set = true;
            core.recompute_geometry();
        }
        let (snapshots, state) = watch::channel(core.snapshot());
        let (commands, rx) = mpsc::channel(64);
        let owner = Owner {
            core,
            pending_space_picker_focus: None,
            port,
            sheet_store_path,
            snapshots,
            placement_token: watch::channel(0).0,
            pending: JoinSet::new(),
        };
        (
            Self {
                commands,
                snapshots: state,
            },
            owner.run(rx, shutdown),
        )
    }

    #[must_use]
    pub fn snapshot(&self) -> ScratchSnapshot {
        self.snapshots.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ScratchSnapshot> {
        self.snapshots.clone()
    }

    async fn ask<T>(&self, make: impl FnOnce(Reply<T>) -> Command) -> Result<T, Error> {
        let (reply, rx) = oneshot::channel();
        self.commands
            .send(make(reply))
            .await
            .map_err(|_| Error::Stopped)?;
        rx.await.map_err(|_| Error::Stopped)?
    }

    pub async fn act(&self, action: Action) -> Result<ScratchSnapshot, Error> {
        self.ask(|reply| Command::Action(action, reply)).await
    }

    pub async fn input(&self, text: String) -> Result<(), Error> {
        self.ask(|reply| Command::Input(text, reply)).await
    }

    /// Observe a completed AppKit handoff without requesting focus a second time.
    pub fn native_focus(&self, pane: &PaneId) {
        let snapshot = self.snapshots.borrow();
        if snapshot.open && snapshot.phase == ScratchPhase::Ready {
            let _ = self.commands.try_send(Command::NativeFocus {
                generation: snapshot.generation,
                pane: pane.clone(),
            });
        }
    }

    pub fn capture_target(&self, generation: u64) -> Option<CaptureTarget> {
        self.snapshots
            .borrow()
            .capture_target()
            .filter(|target| target.generation == generation)
    }

    pub fn native_input(&self, target: CaptureTarget, text: String) -> Result<(), Error> {
        self.commands
            .try_send(Command::NativeInput(target, text))
            .map_err(|_| Error::Busy)
    }

    pub async fn paste(
        &self,
        generation: Option<CaptureTarget>,
    ) -> Result<GuardedPasteOutcome, Error> {
        self.ask(|reply| Command::Paste(generation, reply)).await
    }

    pub async fn hold_paste(&self, hold: bool) -> Result<bool, Error> {
        self.ask(|reply| Command::HoldPaste(hold, reply)).await
    }

    pub async fn finish_paste(&self, text: String) -> Result<GuardedPasteOutcome, Error> {
        self.ask(|reply| Command::FinishPaste(text, reply)).await
    }

    pub async fn open_as_pane(&self) -> Result<OpenAsPaneOutcome, Error> {
        self.ask(Command::Place).await
    }

    pub async fn scene(&self, scene: LayoutSceneView) {
        let _ = self.commands.send(Command::Scene(Box::new(scene))).await;
    }

    pub async fn connection(&self, computer: Computer, connected: Option<Connection>) {
        let _ = self
            .commands
            .send(Command::Connected(computer, connected))
            .await;
    }

    pub async fn event(&self, environment_id: EnvironmentId, event: EnvironmentStreamEvent) {
        let _ = self
            .commands
            .send(Command::Event(environment_id, event))
            .await;
    }

    /// Automation waits for this request only. A later open supersedes it.
    pub async fn wait_for_settled(&self, generation: u64) -> ScratchSnapshot {
        let mut rx = self.subscribe();
        let result = tokio::time::timeout(
            Duration::from_secs(15),
            rx.wait_for(|state| {
                state.generation != generation || state.phase != ScratchPhase::Opening
            }),
        )
        .await;
        match result {
            Ok(Ok(state)) => state.clone(),
            _ => self.snapshot(),
        }
    }
}

impl Owner {
    async fn run(mut self, mut commands: mpsc::Receiver<Command>, shutdown: CancellationToken) {
        loop {
            tokio::select! {
                () = shutdown.cancelled() => break,
                command = commands.recv() => {
                    let Some(command) = command else { break };
                    self.dispatch(command);
                }
                Some(result) = self.pending.join_next(), if !self.pending.is_empty() => {
                    if let Ok(completion) = result {
                        self.complete(completion);
                    }
                }
            }
        }
    }

    fn dispatch(&mut self, command: Command) {
        match command {
            Command::Action(action, reply) => {
                let _ = reply.send(self.act(action));
            }
            Command::Input(text, reply) => {
                let _ = reply.send(self.send_input(&text));
            }
            Command::NativeFocus { generation, pane } => {
                let snapshot = self.snapshots.borrow();
                let target = if snapshot.pane_id == pane {
                    "scratch-input"
                } else if is_scratch_pane_id(&pane) {
                    return;
                } else {
                    "main-pane"
                };
                if snapshot.generation != generation
                    || snapshot.phase != ScratchPhase::Ready
                    || snapshot.focus_target == target
                {
                    return;
                }
                drop(snapshot);
                self.update_core(|core| core.apply_focus_locked(target));
            }
            Command::NativeInput(target, text) => {
                if target.matches(&self.core) {
                    let _ = self.send_input(&text);
                }
            }
            Command::Paste(generation, reply) => {
                let _ = reply.send(self.paste_active(generation));
            }
            Command::HoldPaste(hold, reply) => {
                self.set_hold_paste(hold);
                let _ = reply.send(Ok(self.core.pending_held_paste.is_some()));
            }
            Command::FinishPaste(text, reply) => {
                let _ = reply.send(self.finish_held_paste(text));
            }
            Command::Place(reply) => self.open_as_pane(reply),
            Command::Scene(scene) => self.on_scene_changed(&scene),
            Command::Connected(computer, connected) => {
                self.on_connectivity_changed(&computer, connected);
            }
            Command::Event(environment_id, event) => {
                self.observe_environment_event(&environment_id, &event);
            }
        }
    }

    fn complete(&mut self, completion: Completion) {
        match completion {
            Completion::Summoned {
                generation,
                target,
                result,
            } => self.finish_summon(generation, target, result),
            Completion::Mounted {
                generation,
                target,
                info,
                pane,
                result,
            } => self.finish_mount(generation, &target, &info, &pane, result),
            Completion::Placed {
                token,
                terminal,
                pane,
                placement,
                result,
                reply,
            } => self.finish_placement(token, terminal, &pane, placement, result, reply),
            Completion::Finished => {}
        }
    }

    fn snapshot(&self) -> ScratchSnapshot {
        self.snapshots.borrow().clone()
    }

    fn update_core<R>(&mut self, f: impl FnOnce(&mut ScratchCore) -> R) -> (R, ScratchSnapshot) {
        let result = f(&mut self.core);
        let snapshot = self.core.snapshot();
        self.placement_token.send_if_modified(|current| {
            if *current == self.core.open_as_pane_generation {
                return false;
            }
            *current = self.core.open_as_pane_generation;
            true
        });
        if snapshot != *self.snapshots.borrow() {
            self.snapshots.send_replace(snapshot.clone());
        }
        (result, snapshot)
    }

    fn act(&mut self, action: Action) -> Result<ScratchSnapshot, Error> {
        Ok(match action {
            Action::Toggle => self.toggle()?,
            Action::Open => self.request_open(None, false)?,
            Action::Close => self.close(),
            Action::Retry => self.retry()?,
            Action::OpenForSpace(space) => self.open_for_space(&space)?,
            Action::CancelSpacePicker => self.cancel_space_picker(),
            Action::RestoreSpacePickerFocus => self.restore_space_picker_focus(),
            Action::DismissError => self.dismiss_error(),
            Action::ToggleZoom => self.set_zoomed(!self.core.geometry.zoomed),
            Action::SetZoomed(zoomed) => self.set_zoomed(zoomed),
            Action::SetFocus(target) => self.set_focus(&target)?,
            Action::SetSearchOpen(open) => self.set_search_open(open)?,
            Action::SetStageGeometry(width, height) => self.set_stage_geometry(width, height),
            Action::SetSheetHeight(height) => self.set_sheet_height(height),
            Action::SetSheetSize(width, height) => self.set_sheet_size(width, height),
        })
    }
}
