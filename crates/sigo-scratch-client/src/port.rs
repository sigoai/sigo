use crate::{Error, FocusReturn, ScratchSnapshot};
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

#[derive(Debug, thiserror::Error)]
pub enum PlacementFailure {
    #[error("The Workbench layout is not ready. Reconnect and try again.")]
    LayoutNotReady,
    #[error("Open the target Space in the Workbench, then try Open as pane again.")]
    SpaceMissing,
    #[error("The target Space has no Tab to split. Create a terminal or Tab first.")]
    TabMissing,
    #[error("The target Tab has no pane to split. Create a terminal first.")]
    TargetPaneMissing,
    #[error(
        "The layout changed before Scratch could be placed. Select an open pane and try Open as pane again."
    )]
    TargetChanged,
    #[error(
        "The split could not be confirmed. Reconnect, check the layout, and try Open as pane again."
    )]
    Unconfirmed,
    #[error(
        "Could not open Scratch as a pane. Select an open pane in the target Space and try again."
    )]
    Rejected,
    #[error(
        "The split was created, but the new pane could not be located. Check the layout and try again."
    )]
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
    fn mount(&self, pane: PaneId, terminal: TerminalId) -> BoxFuture<'static, Result<(), Error>>;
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
    fn paste(&self, pane: &TerminalPane, text: Option<String>) -> Result<PasteOutcome, Error>;
}
