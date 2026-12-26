use super::*;
use sigo_terminal_client::TerminalPane;
use sigo_types::BoxFuture;
use std::path::Path;

struct Offline;

impl Port for Offline {
    fn connection(&self) -> Option<Connection> {
        None
    }
    fn environment_id(&self) -> Option<EnvironmentId> {
        None
    }
    fn scene(&self) -> Option<LayoutSceneView> {
        None
    }
    fn page_in_front(&self) -> bool {
        false
    }
    fn return_focus(&self) -> Option<FocusReturn> {
        None
    }
    fn suspend_web_focus(&self) {}
    fn focus(&self, _: FocusAction, _: watch::Receiver<ScratchSnapshot>) {}
    fn active_pane(&self) -> Option<PaneId> {
        None
    }
    fn visible_overlays(&self) -> Vec<PaneId> {
        Vec::new()
    }
    fn terminal(&self, _: &PaneId) -> Option<Arc<TerminalPane>> {
        None
    }
    fn show_overlay(&self, _: &PaneId) {
        panic!("offline effect unexpectedly invoked")
    }
    fn hide_overlay(&self, _: &PaneId) {
        panic!("offline effect unexpectedly invoked")
    }
    fn unmount(&self, _: &PaneId) {
        panic!("offline effect unexpectedly invoked")
    }
    fn sync(&self) {}
    fn mount(&self, _: PaneId, _: TerminalId) -> BoxFuture<'static, Result<(), String>> {
        panic!("offline effect unexpectedly invoked")
    }
    fn split(
        &self,
        _: &Placement,
        _: TerminalId,
        _: String,
    ) -> BoxFuture<'static, Result<PaneId, PlacementFailure>> {
        panic!("offline effect unexpectedly invoked")
    }
    fn reveal(
        &self,
        _: Placement,
        _: PaneId,
        _: u64,
        _: watch::Receiver<u64>,
    ) -> BoxFuture<'static, ()> {
        panic!("offline effect unexpectedly invoked")
    }
    fn clipboard(&self) -> ClipboardPayload {
        panic!("offline effect unexpectedly invoked")
    }
    fn paste(&self, _: &TerminalPane, _: Option<String>) -> Result<PasteOutcome, String> {
        panic!("offline effect unexpectedly invoked")
    }
}

#[tokio::test]
async fn command_reply_matches_committed_state_and_rejected_commands_do_not_publish() {
    let shutdown = CancellationToken::new();
    let (controller, task) = Controller::new(Arc::new(Offline), Path::new(""), shutdown.clone());
    let mut tasks = JoinSet::new();
    tasks.spawn(task);
    let mut snapshots = controller.subscribe();
    let result = controller
        .act(Action::SetFocus("sidebar".into()))
        .await
        .unwrap();
    assert_eq!(result.focus_target, "sidebar");
    assert_eq!(*snapshots.borrow_and_update(), result);
    assert!(matches!(
        controller.act(Action::SetFocus("unknown".into())).await,
        Err(Error::InvalidIntent(_))
    ));
    assert!(matches!(
        controller.act(Action::Open).await,
        Err(Error::Workbench(_))
    ));
    assert!(!snapshots.has_changed().unwrap());
    shutdown.cancel();
    tasks.join_next().await.unwrap().unwrap();
    assert!(matches!(
        controller.act(Action::Close).await,
        Err(Error::Stopped)
    ));
}

#[tokio::test]
async fn capture_queue_is_bounded_and_stale_paste_never_reads_clipboard() {
    let (controller, task) =
        Controller::new(Arc::new(Offline), Path::new(""), CancellationToken::new());
    let target = CaptureTarget {
        generation: 1,
        paste_generation: 0,
    };
    for _ in 0..64 {
        controller
            .native_input(target, String::from("text"))
            .unwrap();
    }
    assert!(matches!(
        controller.native_input(target, String::from("extra")),
        Err(Error::Busy)
    ));
    let mut tasks = JoinSet::new();
    tasks.spawn(task);
    let stale = controller.paste(Some(target)).await.unwrap();
    assert_eq!(stale.status, "discarded_stale");
    assert_eq!(stale.bytes_sent, 0);
    drop(controller);
    tasks.join_next().await.unwrap().unwrap();
}
