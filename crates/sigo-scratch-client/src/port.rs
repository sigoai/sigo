use crate::{FocusReturn, ScratchSnapshot};
use sigo_environment_client::EnvironmentClient;
use sigo_layout_client::LayoutSceneView;
use sigo_terminal_client::{ClipboardPayload, PasteOutcome, TerminalPane};
use sigo_types::{
    BoxFuture,
    id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId},
};
use std::sync::Arc;
use tokio::sync::watch;

pub struct Connection {
    pub env: EnvironmentClient,
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub epoch: u64,
}

pub struct Computer {
    pub input_allowed: bool,
    pub offline: bool,
    pub core_phase: String,
}

pub enum FocusAction {
    Capture(u64),
    FocusPane(u64, PaneId),
    Restore(u64, FocusReturn),
    ReturnToWorkbench,
}

pub struct Placement {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
}

pub enum PlacementFailure {
    TargetChanged,
    Unconfirmed,
    Rejected,
    PaneMissing,
}

pub trait Port: Send + Sync + 'static {
    fn connection(&self) -> Option<Connection>;
    fn environment_id(&self) -> Option<EnvironmentId>;
    fn scene(&self) -> Option<LayoutSceneView>;
    fn page_in_front(&self) -> bool;
    fn return_focus(&self) -> Option<FocusReturn>;
    fn suspend_web_focus(&self);
    fn focus(&self, action: FocusAction, state: watch::Receiver<ScratchSnapshot>);
    fn active_pane(&self) -> Option<PaneId>;
    fn visible_overlays(&self) -> Vec<PaneId>;
    fn terminal(&self, pane: &PaneId) -> Option<Arc<TerminalPane>>;
    fn show_overlay(&self, pane: &PaneId);
    fn hide_overlay(&self, pane: &PaneId);
    fn unmount(&self, pane: &PaneId);
    fn sync(&self);
    fn mount(&self, pane: PaneId, terminal: TerminalId) -> BoxFuture<'static, Result<(), String>>;
    fn split(
        &self,
        placement: &Placement,
        terminal: TerminalId,
        title: String,
    ) -> BoxFuture<'static, Result<PaneId, PlacementFailure>>;
    fn reveal(
        &self,
        placement: Placement,
        pane: PaneId,
        token: u64,
        current: watch::Receiver<u64>,
    ) -> BoxFuture<'static, ()>;
    fn clipboard(&self) -> ClipboardPayload;
    fn paste(&self, pane: &TerminalPane, text: Option<String>) -> Result<PasteOutcome, String>;
}
