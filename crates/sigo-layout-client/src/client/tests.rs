use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

use serde_json::json;
use sigo_layout_machine::{PaneContent, PureEditOutcome, StartedTerminal, apply_layout_intent};
use tokio::sync::{broadcast, oneshot};

use super::*;
use crate::port::LayoutWatchStreamPort;
use crate::types::LayoutEditResult;
use crate::types::{LayoutReadResult, LayoutWatchFrame, RestoredLocation};
use sigo_layout_machine::{
    AgentPreset, CloseDisposition, CreateTerminalPlacement, LayoutIntent, TerminalLaunch,
    VersionedLayoutDocument,
};
use sigo_types::BoxFuture;
use sigo_types::id::SplitId;

struct EditBarrier {
    entered: oneshot::Sender<()>,
    resume: oneshot::Receiver<()>,
}

struct FakeLayoutServer {
    next_edit_barrier: std::sync::Mutex<Option<EditBarrier>>,
    version: std::sync::Mutex<u64>,
    doc: std::sync::Mutex<Option<Value>>,
    next_terminal: AtomicUsize,
    force_conflict_once: AtomicUsize,
    lose_reply_once: AtomicUsize,
    read_count: AtomicUsize,
    provide_create_proof: bool,
    last_edit: std::sync::Mutex<Option<LayoutIntent>>,
    watch_tx: broadcast::Sender<LayoutWatchFrame>,
}

impl FakeLayoutServer {
    fn new(initial: Value) -> Self {
        let (watch_tx, _) = broadcast::channel(32);
        Self {
            next_edit_barrier: std::sync::Mutex::new(None),
            version: std::sync::Mutex::new(1),
            doc: std::sync::Mutex::new(Some(initial)),
            next_terminal: AtomicUsize::new(10),
            force_conflict_once: AtomicUsize::new(0),
            lose_reply_once: AtomicUsize::new(0),
            read_count: AtomicUsize::new(0),
            provide_create_proof: false,
            last_edit: std::sync::Mutex::new(None),
            watch_tx,
        }
    }

    fn pause_next_edit(&self) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
        let (entered, on_entered) = oneshot::channel();
        let (resume, on_resume) = oneshot::channel();
        *self.next_edit_barrier.lock().unwrap() = Some(EditBarrier {
            entered,
            resume: on_resume,
        });
        (on_entered, resume)
    }

    fn inject_conflict_once(&self) {
        self.force_conflict_once.store(1, AtomicOrdering::Release);
    }

    fn snapshot(&self) -> VersionedLayoutDocument {
        let v = *self.version.lock().unwrap();
        let d = self.doc.lock().unwrap().clone();
        VersionedLayoutDocument::from_value(v, d).unwrap()
    }
}

struct FakeWatchStream {
    rx: broadcast::Receiver<LayoutWatchFrame>,
}

impl LayoutWatchStreamPort for FakeWatchStream {
    fn next_frame(&mut self) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>> {
        Box::pin(async move {
            match self.rx.recv().await {
                Ok(frame) => Ok(Some(frame)),
                Err(
                    broadcast::error::RecvError::Closed | broadcast::error::RecvError::Lagged(_),
                ) => Ok(None),
            }
        })
    }

    fn cancel(&self) {}
}

impl LayoutTransportPort for FakeLayoutServer {
    fn read_layout<'a>(
        &'a self,
        _core_id: &'a CoreId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        self.read_count.fetch_add(1, AtomicOrdering::Relaxed);
        let doc = self.snapshot();
        Box::pin(async move {
            Ok(LayoutReadResult {
                verified_create_placement: None,
                document: doc,
                places: BTreeMap::new(),
                home: Some(String::from("/tmp")),
                pending_repositories: Vec::new(),
                repositories: BTreeMap::new(),
            })
        })
    }

    fn read_create_placement<'a>(
        &'a self,
        core_id: &'a CoreId,
        operation_id: &'a LayoutIntentId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        Box::pin(async move {
            let mut read = self.read_layout(core_id).await?;
            if self.provide_create_proof {
                let pane_id = sigo_layout_machine::layout_ids(operation_id)
                    .unwrap()
                    .pane_id;
                if let Some(terminal) = read
                    .document
                    .model
                    .locate_pane(&pane_id)
                    .and_then(|(_, _, pane)| pane.terminal_id())
                {
                    read.verified_create_placement = Some(crate::VerifiedCreatePlacement {
                        operation_id: operation_id.to_owned(),
                        pane_id,
                        terminal_id: terminal.to_owned(),
                    });
                }
            }
            Ok(read)
        })
    }

    fn edit_layout<'a>(
        &'a self,
        core_id: &'a CoreId,
        expected_version: u64,
        intent: LayoutIntent,
    ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>> {
        let core_id = core_id.to_owned();
        *self.last_edit.lock().unwrap() = Some(intent.clone());
        Box::pin(async move {
            let barrier = self.next_edit_barrier.lock().unwrap().take();
            if let Some(barrier) = barrier {
                barrier.entered.send(()).unwrap();
                if barrier.resume.await.is_err() {
                    return Ok(LayoutEditResult::Rejected {
                        code: String::from("edit_rejected"),
                    });
                }
            }
            if self.force_conflict_once.swap(0, AtomicOrdering::AcqRel) == 1 {
                let mut v = self.version.lock().unwrap();
                *v += 1;
                let latest =
                    VersionedLayoutDocument::from_value(*v, self.doc.lock().unwrap().clone())
                        .unwrap();
                return Ok(LayoutEditResult::Conflict { latest });
            }

            let mut v = self.version.lock().unwrap();
            let mut d = self.doc.lock().unwrap();
            let started = matches!(intent, LayoutIntent::CreateTerminal { .. }).then(|| {
                let n = self.next_terminal.fetch_add(1, AtomicOrdering::Relaxed);
                StartedTerminal {
                    address: format!("t{n}").parse().unwrap(),
                    cwd: Some(String::from("/tmp")),
                }
            });
            match apply_layout_intent(*v, d.as_ref(), expected_version, &intent, started.as_ref()) {
                PureEditOutcome::Conflict { .. } => {
                    let latest = VersionedLayoutDocument::from_value(*v, d.clone()).unwrap();
                    Ok(LayoutEditResult::Conflict { latest })
                }
                PureEditOutcome::Settled {
                    obsolete,
                    created_tab_id,
                    created_pane_id,
                    focused_pane_id,
                    after,
                    ..
                } => {
                    if let Some(next_doc) = after {
                        *v += 1;
                        *d = Some(next_doc);
                    }
                    if self.lose_reply_once.swap(0, AtomicOrdering::AcqRel) == 1 {
                        return Err(LayoutClientError::Domain {
                            code: "outcome_unknown".into(),
                            message: "The split could not be confirmed.".into(),
                        });
                    }
                    let snap = VersionedLayoutDocument::from_value(*v, d.clone()).unwrap();
                    let restored = matches!(intent, LayoutIntent::RestoreClosed { .. })
                        .then(|| {
                            let pid = focused_pane_id.as_ref()?;
                            snap.model
                                .locate_pane(pid)
                                .map(|(sp, tb, p)| RestoredLocation {
                                    space_id: sp.id.clone(),
                                    tab_id: tb.id.clone(),
                                    pane_id: p.id.clone(),
                                    moved: false,
                                    already_open: false,
                                    exited: 0,
                                })
                        })
                        .flatten();
                    let _ = self.watch_tx.send(LayoutWatchFrame {
                        core_id: Some(core_id),
                        document: Some(snap.clone()),
                        places: BTreeMap::new(),
                        home: Some(String::from("/tmp")),
                        pending_repositories: Vec::new(),
                        repositories: BTreeMap::new(),
                        cursor: Some(LayoutTopicCursor {
                            generation: String::from("g1"),
                            seq: *v,
                        }),
                        caught_up: false,
                        patch_json: None,
                    });
                    Ok(LayoutEditResult::Settled {
                        document: snap,
                        obsolete,
                        created_tab_id,
                        created_pane_id,
                        focused_pane_id,
                        release_failures: Vec::new(),
                        restored,
                        needs_confirmation: false,
                    })
                }
            }
        })
    }

    fn watch_layout(
        &self,
        _core_ids: Vec<CoreId>,
        _resume_cursor: Option<LayoutTopicCursor>,
    ) -> BoxFuture<'_, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>> {
        let rx = self.watch_tx.subscribe();
        Box::pin(async move {
            Ok::<Box<dyn LayoutWatchStreamPort>, _>(Box::new(FakeWatchStream { rx }))
        })
    }
}

fn seed() -> Value {
    json!({
        "spaces": [{
            "id": "sp-1",
            "name": "Local",
            "folder": "/tmp",
            "tabs": [{
                "id": "tb-1",
                "name": "Main",
                "root": {
                    "id": "row-1",
                    "type": "row",
                    "children": [
                        { "id": "p-left", "type": "block", "content": { "terminal": "t1" } },
                        { "id": "p-right", "type": "block", "content": { "terminal": "t2" } }
                    ]
                }
            }]
        }]
    })
}

#[tokio::test]
async fn unconfirmed_split_reads_committed_layout_without_authorizing_input_or_replaying() {
    for provide_create_proof in [false, true] {
        check_unconfirmed_split_readback(provide_create_proof).await;
    }
}

async fn check_unconfirmed_split_readback(provide_create_proof: bool) {
    let mut fixture = FakeLayoutServer::new(seed());
    fixture.provide_create_proof = provide_create_proof;
    let server = Arc::new(fixture);
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    server.lose_reply_once.store(1, AtomicOrdering::Release);
    let mut pane_id = None;
    let result = client
        .create_split_with_preview(
            Some(&PaneId::from_static("p-right")),
            SplitDirection::Down,
            TerminalLaunch::Shell,
            None,
            |id| pane_id = Some(id.clone()),
        )
        .await;
    if provide_create_proof {
        assert!(matches!(
            result,
            Err(LayoutClientError::SplitPlacementVerified)
        ));
    } else {
        assert!(
            matches!(result, Err(LayoutClientError::Domain { code, .. }) if code == "outcome_unknown")
        );
    }
    let view = client.snapshot();
    assert_eq!(
        view.model
            .locate_pane(pane_id.as_ref().unwrap())
            .unwrap()
            .2
            .terminal_id()
            .map(TerminalId::as_str),
        Some("t10")
    );
    assert_eq!(view.waiting_pane_ids, Vec::<PaneId>::new());
    assert_eq!(server.read_count.load(AtomicOrdering::Relaxed), 2);
    assert_eq!(server.next_terminal.load(AtomicOrdering::Relaxed), 11);
    assert_eq!(server.snapshot().version, 2);
    client.shutdown().await;
}

#[tokio::test]
async fn keyboard_navigation_uses_the_pending_split_and_preserves_later_focus() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    client.focus_pane(&PaneId::from_static("p-right"));
    let (entered, resume) = server.pause_next_edit();
    let split_client = client.clone();
    let splitting = tokio::spawn(async move {
        split_client
            .create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None)
            .await
    });
    entered.await.unwrap();
    let view = client.snapshot();
    let waiting = view.waiting_pane_ids[0].as_str();
    assert_eq!(
        view.focused_pane_id.as_ref().map(PaneId::as_str),
        Some(waiting)
    );
    assert_eq!(view.focus_directions, [SplitDirection::Left]);
    assert_eq!(
        client
            .focus_pane_direction(SplitDirection::Left)
            .focused_pane_id
            .as_ref()
            .map(PaneId::as_str),
        Some("p-right")
    );
    assert_eq!(
        client
            .step_pane_focus(1)
            .focused_pane_id
            .as_ref()
            .map(PaneId::as_str),
        Some(waiting)
    );
    assert_eq!(
        client
            .step_pane_focus(1)
            .focused_pane_id
            .as_ref()
            .map(PaneId::as_str),
        Some("p-left")
    );
    resume.send(()).unwrap();
    splitting.await.unwrap().unwrap();
    assert_eq!(
        client
            .snapshot()
            .focused_pane_id
            .as_ref()
            .map(PaneId::as_str),
        Some("p-left")
    );
    client.shutdown().await;
}

#[tokio::test]
async fn automatic_close_is_unsent_if_the_active_tab_changes_while_the_writer_is_held() {
    let mut document = seed();
    document["spaces"][0]["tabs"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id": "other-tab",
            "root": {"id": "other-pane", "type": "block", "content": {"terminal": "other-terminal"}}
        }));
    let server = Arc::new(FakeLayoutServer::new(document));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    let (entered, resume) = server.pause_next_edit();
    let split_client = client.clone();
    let splitting = tokio::spawn(async move {
        split_client
            .create_split(
                Some(&PaneId::from_static("p-left")),
                SplitDirection::Right,
                TerminalLaunch::Shell,
                None,
            )
            .await
    });
    entered.await.unwrap();
    let mut scenes = client.subscribe();
    let collapse_client = client.clone();
    let collapsing = tokio::spawn(async move {
        collapse_client
            .collapse_finished_shell_if(
                LayoutIntent::CollapseFinishedShell {
                    space_id: SpaceId::from_static("sp-1"),
                    tab_id: TabId::from_static("tb-1"),
                    pane_id: PaneId::from_static("p-right"),
                    terminal: TerminalId::from_static("t2"),
                    created_ms: 10,
                    finished_ms: 20,
                },
                || {
                    collapse_client
                        .snapshot()
                        .active_tab_id
                        .as_ref()
                        .map(TabId::as_str)
                        == Some("tb-1")
                },
            )
            .await
    });
    scenes
        .wait_for(|view| {
            view.closing_pane_ids
                .iter()
                .any(|id| id.as_str() == "p-right")
        })
        .await
        .unwrap();
    client.select_tab(
        &SpaceId::from_static("sp-1"),
        &TabId::from_static("other-tab"),
    );
    resume.send(()).unwrap();
    splitting.await.unwrap().unwrap();
    assert!(matches!(
        collapsing.await.unwrap().unwrap(),
        LayoutEditResult::Settled { obsolete: true, .. }
    ));
    assert_eq!(server.snapshot().version, 2);
    assert!(
        server
            .snapshot()
            .model
            .locate_pane(&PaneId::from_static("p-right"))
            .is_some()
    );
    client.shutdown().await;
}

#[tokio::test]
async fn native_presenter_delivers_independent_closes_during_held_existing_split() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    let (present_tx, mut presented) = tokio::sync::mpsc::unbounded_channel();
    client.set_pane_edit_presenter(move |scene| {
        present_tx.send(scene.clone()).unwrap();
    });

    let (entered, resume) = server.pause_next_edit();
    let split_client = client.clone();
    let splitting = tokio::spawn(async move {
        split_client
            .split_existing_terminal(
                (
                    SpaceId::from_static("sp-1"),
                    TabId::from_static("tb-1"),
                    PaneId::from_static("p-right"),
                ),
                TerminalId::from_static("t3"),
                SplitDirection::Down,
                None,
                |_| {},
            )
            .await
            .unwrap()
    });
    entered.await.unwrap();
    let first = presented.try_recv().unwrap();
    let [waiting] = first.waiting_pane_ids.as_slice() else {
        panic!("expected an existing-terminal split placeholder");
    };
    assert_eq!(first.focused_pane_id.as_ref(), Some(waiting));
    assert_eq!(first.visible_pane_ids.len(), 3);

    let close_client = client.clone();
    let closing = tokio::spawn(async move {
        close_client
            .close_pane(
                SpaceId::from_static("sp-1"),
                TabId::from_static("tb-1"),
                PaneId::from_static("p-left"),
                CloseDisposition::Keep,
            )
            .await
    });
    let second = tokio::time::timeout(std::time::Duration::from_secs(5), presented.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(second.closing_pane_ids, [PaneId::from_static("p-left")]);
    let collapse_client = client.clone();
    let collapsing = tokio::spawn(async move {
        collapse_client
            .edit_cas(LayoutIntent::CollapseFinishedShell {
                space_id: SpaceId::from_static("sp-1"),
                tab_id: TabId::from_static("tb-1"),
                pane_id: PaneId::from_static("p-right"),
                terminal: TerminalId::from_static("t2"),
                created_ms: 123,
                finished_ms: 456,
            })
            .await
    });
    let third = tokio::time::timeout(std::time::Duration::from_secs(5), presented.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        third.closing_pane_ids,
        [
            PaneId::from_static("p-left"),
            PaneId::from_static("p-right")
        ]
    );
    assert_eq!(third.visible_pane_ids, std::slice::from_ref(waiting));
    assert_eq!(server.snapshot().version, 1);
    assert_eq!(third.closed_history_len, 0);

    resume.send(()).unwrap();
    splitting.await.unwrap();
    closing.await.unwrap().unwrap();
    collapsing.await.unwrap().unwrap();
    let confirmed = client.snapshot();
    assert_eq!(
        confirmed
            .model
            .locate_pane(waiting)
            .unwrap()
            .2
            .terminal_id()
            .map(TerminalId::as_str),
        Some("t3")
    );
    assert_eq!(confirmed.closed_history_len, 1);
    assert_eq!(confirmed.closing_pane_ids, Vec::<PaneId>::new());
    client.shutdown().await;
}

#[tokio::test]
async fn finished_shell_preview_withdraws_when_cas_rebinds_its_pane() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    let (entered, resume) = server.pause_next_edit();
    let closing_client = client.clone();
    let closing = tokio::spawn(async move {
        closing_client
            .edit_cas(LayoutIntent::CollapseFinishedShell {
                space_id: SpaceId::from_static("sp-1"),
                tab_id: TabId::from_static("tb-1"),
                pane_id: PaneId::from_static("p-left"),
                terminal: TerminalId::from_static("t1"),
                created_ms: 123,
                finished_ms: 456,
            })
            .await
    });
    entered.await.unwrap();
    let preview = client.snapshot();
    assert_eq!(preview.closing_pane_ids, [PaneId::from_static("p-left")]);
    assert_eq!(preview.visible_pane_ids, [PaneId::from_static("p-right")]);
    assert_eq!(preview.closed_history_len, 0);
    assert!(preview.undo_toast.is_none());

    {
        let mut document = server.doc.lock().unwrap();
        *document
            .as_mut()
            .unwrap()
            .pointer_mut("/spaces/0/tabs/0/root/children/0/content/terminal")
            .unwrap() = json!("t3");
    }
    *server.version.lock().unwrap() += 1;
    resume.send(()).unwrap();
    closing.await.unwrap().unwrap();
    let confirmed = client.snapshot();
    assert_eq!(confirmed.version, 2);
    assert_eq!(
        confirmed.visible_pane_ids,
        [
            PaneId::from_static("p-left"),
            PaneId::from_static("p-right")
        ]
    );
    assert_eq!(confirmed.closed_history_len, 0);
    assert!(confirmed.undo_toast.is_none());
    assert_eq!(confirmed.closing_pane_ids, Vec::<PaneId>::new());
    assert_eq!(confirmed.edit_write_count, 0);
    client.shutdown().await;
}

#[tokio::test]
async fn rejected_splits_restore_the_confirmed_scene() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    let (entered, reject) = server.pause_next_edit();
    let opening_client = client.clone();
    let opening = tokio::spawn(async move {
        opening_client
            .create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None)
            .await
    });
    entered.await.unwrap();
    assert_eq!(client.snapshot().waiting_pane_ids.len(), 1);
    assert_eq!(client.snapshot().visible_pane_ids.len(), 3);
    drop(reject);
    assert!(matches!(
        opening.await.unwrap(),
        Err(LayoutClientError::Rejected { .. })
    ));
    let restored = client.snapshot();
    assert_eq!(restored.version, 1);
    assert_eq!(
        restored.focused_pane_id.as_ref().map(PaneId::as_str),
        Some("p-left")
    );
    assert_eq!(
        restored.visible_pane_ids,
        [
            PaneId::from_static("p-left"),
            PaneId::from_static("p-right")
        ]
    );
    assert_eq!(restored.waiting_pane_ids, Vec::<PaneId>::new());
    assert_eq!(server.next_terminal.load(AtomicOrdering::Relaxed), 10);
}

#[tokio::test]
async fn kept_close_collapses_locally_and_records_undo_only_after_confirmation() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    let (entered, confirm) = server.pause_next_edit();
    let closing_client = client.clone();
    let closing = tokio::spawn(async move {
        closing_client
            .close_pane(
                SpaceId::from_static("sp-1"),
                TabId::from_static("tb-1"),
                PaneId::from_static("p-left"),
                CloseDisposition::Keep,
            )
            .await
    });
    entered.await.unwrap();
    let preview = client.snapshot();
    assert_eq!(preview.visible_pane_ids, [PaneId::from_static("p-right")]);
    assert_eq!(preview.closed_history_len, 0);
    assert_eq!(preview.version, 1);
    assert!(
        server
            .snapshot()
            .model
            .locate_pane(&PaneId::from_static("p-left"))
            .is_some()
    );
    confirm.send(()).unwrap();
    closing.await.unwrap().unwrap();
    let confirmed = client.snapshot();
    assert_eq!(confirmed.visible_pane_ids, [PaneId::from_static("p-right")]);
    assert_eq!(confirmed.closed_history_len, 1);
    assert_eq!(confirmed.closing_pane_ids, Vec::<PaneId>::new());
    assert!(
        server
            .snapshot()
            .model
            .locate_pane(&PaneId::from_static("p-left"))
            .is_none()
    );
}

#[tokio::test]
async fn reopen_waits_for_the_close_and_focuses_the_tabs_last_pane() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    client.focus_pane(&PaneId::from_static("p-right"));
    let (entered, confirm) = server.pause_next_edit();
    let closing_client = client.clone();
    let closing = tokio::spawn(async move {
        closing_client
            .close_tab(
                SpaceId::from_static("sp-1"),
                TabId::from_static("tb-1"),
                CloseDisposition::Keep,
            )
            .await
    });
    entered.await.unwrap();
    let reopening = client.reopen_closed();
    tokio::pin!(reopening);
    tokio::select! {
        biased;
        _ = &mut reopening => panic!("reopen must wait for the in-flight close"),
        () = std::future::ready(()) => {}
    }
    confirm.send(()).unwrap();
    closing.await.unwrap().unwrap();
    assert!(reopening.await.unwrap().is_some());
    assert_eq!(
        client
            .snapshot()
            .focused_pane_id
            .as_ref()
            .map(PaneId::as_str),
        Some("p-right")
    );
    assert_eq!(client.snapshot().closed_history_len, 0);
}

#[tokio::test]
async fn the_notice_calls_a_close_what_the_screen_calls_it() {
    let mut doc = seed_two_spaces();
    let tabs = doc["spaces"][1]["tabs"].as_array_mut().unwrap();
    tabs[1].as_object_mut().unwrap().remove("name");
    tabs[2].as_object_mut().unwrap().remove("name");
    let client = connect(&Arc::new(FakeLayoutServer::new(doc))).await;
    client.set_terminal_title(|id| (id.as_str() == "t2").then(|| String::from("Fix login")));
    for (tab, text) in [
        ("tb-1", "Closed tb-1"),
        ("tb-2", "Closed Fix login"),
        ("tb-3", "Closed tab"),
    ] {
        client.dismiss_undo_toast(None);
        client
            .close_tab(
                SpaceId::from_static("sp-1"),
                tab.parse().unwrap(),
                CloseDisposition::Keep,
            )
            .await
            .unwrap();
        assert_eq!(client.snapshot().undo_toast.unwrap().text, text);
    }
}

/// `sp-1` with three tabs, behind `sp-0`.
fn seed_two_spaces() -> Value {
    let tab = |id: &str, pane: &str, terminal: &str| {
        json!({
            "id": id,
            "name": id,
            "root": { "id": pane, "type": "block", "content": { "terminal": terminal } }
        })
    };
    json!({
        "spaces": [
            { "id": "sp-0", "name": "First", "folder": "/tmp", "tabs": [tab("tb-0", "p0", "t0")] },
            { "id": "sp-1", "name": "sigo", "folder": "/tmp", "tabs": [
                tab("tb-1", "p1", "t1"), tab("tb-2", "p2", "t2"), tab("tb-3", "p3", "t3")
            ] }
        ]
    })
}

async fn connect(server: &Arc<FakeLayoutServer>) -> LayoutClient {
    LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_new_agent_starts_in_the_folder_of_the_terminal_in_front_as_a_new_terminal_does() {
    let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
    let client = connect(&server).await;
    let in_front = CreateTerminalPlacement::TabCurrentDirectory {
        space_id: SpaceId::from_static("sp-1"),
        terminal: Some(TerminalId::from_static("t2")),
    };
    let placed = || match server.last_edit.lock().unwrap().take() {
        Some(LayoutIntent::CreateTerminal { placement, .. }) => placement,
        other => panic!("no terminal was created: {other:?}"),
    };
    let space = || Some(SpaceId::from_static("sp-1"));

    client.select_tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-2"));
    client
        .create_agent_tab(space(), AgentPreset::Claude, String::new(), None)
        .await
        .unwrap();
    assert_eq!(placed(), in_front);

    client.select_tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-2"));
    client
        .create_tab(space(), TerminalLaunch::Shell, None)
        .await
        .unwrap();
    assert_eq!(placed(), in_front);
}

#[tokio::test]
async fn a_closed_space_comes_back_whole_with_one_undo() {
    let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
    let client = connect(&server).await;
    client.select_tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-2"));
    let before = server.snapshot().model.spaces;

    client
        .close_space(SpaceId::from_static("sp-1"), |id| id.as_str() != "t3")
        .await
        .unwrap();
    let view = client.snapshot();
    assert!(view.model.space(&SpaceId::from_static("sp-1")).is_none());
    let toast = view.undo_toast.unwrap();
    assert_eq!(toast.variant, "space");
    assert_eq!(toast.text, "Closed sigo and its 2 agents");
    assert_eq!(toast.detail, None);
    let mut terminals = view.closing_terminal_ids;
    terminals.sort();
    assert_eq!(
        terminals,
        [
            TerminalId::from_static("t1"),
            TerminalId::from_static("t2"),
            TerminalId::from_static("t3")
        ]
    );

    client.reopen_closed().await.unwrap();
    let view = client.snapshot();
    assert_eq!(server.snapshot().model.spaces, before);
    assert_eq!(
        view.active_space_id.as_ref().map(SpaceId::as_str),
        Some("sp-1")
    );
    assert_eq!(view.active_tab_id.as_ref().map(TabId::as_str), Some("tb-2"));
    assert_eq!(view.undo_toast, None);
    assert_eq!(view.closed_history_len, 0);
    assert_eq!(view.closing_terminal_ids.len(), 0);
    client.dismiss_undo_toast(None);
    assert!(client.start_ending().is_empty(), "what came back runs on");
}

#[tokio::test]
async fn a_terminal_elsewhere_gets_its_name_and_ends_without_coming_to_the_front() {
    let mut seed = seed_two_spaces();
    seed["spaces"][1]["tabs"][0]["root"]["title"] = json!("Old name");
    let server = Arc::new(FakeLayoutServer::new(seed));
    let client = connect(&server).await;
    client.select_space(&SpaceId::from_static("sp-0"));
    let front = |view: &LayoutSceneView| {
        (
            view.active_space_id.clone(),
            view.active_tab_id.clone(),
            view.focused_pane_id.clone(),
        )
    };
    let before = front(&client.snapshot());

    client
        .rename_terminal(&TerminalId::from_static("t1"), String::from("Payments"))
        .await
        .unwrap();
    let view = client.snapshot();
    let (_, tab, pane) = view
        .model
        .locate_terminal(&TerminalId::from_static("t1"))
        .unwrap();
    assert_eq!(tab.name.as_deref(), Some("Payments"));
    assert_eq!(pane.title, None, "the older name would hide the new one");
    assert_eq!(front(&view), before);

    assert!(
        client
            .end_terminal(&TerminalId::from_static("t2"))
            .await
            .unwrap()
    );
    let view = client.snapshot();
    assert!(
        view.model
            .locate_terminal(&TerminalId::from_static("t2"))
            .is_none()
    );
    assert_eq!(front(&view), before);
    assert_eq!(view.undo_toast, None, "an ended program cannot come back");

    assert!(
        !client
            .end_terminal(&TerminalId::from_static("t2"))
            .await
            .unwrap()
    );
    client
        .rename_terminal(&TerminalId::from_static("t2"), String::from("Gone"))
        .await
        .unwrap_err();
}

#[tokio::test]
async fn without_its_notice_the_programs_of_a_closed_space_are_to_end() {
    let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
    let client = connect(&server).await;
    client
        .close_space(SpaceId::from_static("sp-1"), |_| false)
        .await
        .unwrap();
    assert_eq!(
        client.snapshot().undo_toast.unwrap().text,
        "Closed sigo and its 3 terminals"
    );
    assert_eq!(client.start_ending().len(), 0);

    let view = client.dismiss_undo_toast(None);
    assert_eq!(view.closed_history_len, 0);
    let mut ending = client.start_ending();
    ending.sort();
    assert_eq!(
        ending,
        [
            TerminalId::from_static("t1"),
            TerminalId::from_static("t2"),
            TerminalId::from_static("t3")
        ]
    );
    assert_eq!(client.snapshot().closing_terminal_ids.len(), 3);
    let view = client.ending_failed(&ending);
    assert!(
        view.closing_terminal_ids.is_empty(),
        "they are listed again"
    );
    assert!(client.reopen_closed().await.unwrap().is_none());
}

#[tokio::test]
async fn a_space_that_does_not_close_keeps_what_closed_undoable() {
    let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
    let client = connect(&server).await;
    let (entered, resume) = server.pause_next_edit();
    let closing_client = client.clone();
    let closing = tokio::spawn(async move {
        closing_client
            .close_space(SpaceId::from_static("sp-1"), |_| true)
            .await
    });
    entered.await.unwrap();
    let (second, reject) = server.pause_next_edit();
    resume.send(()).unwrap();
    second.await.unwrap();
    drop(reject);
    assert!(closing.await.unwrap().is_err());
    let view = client.snapshot();
    assert_eq!(
        view.model
            .space(&SpaceId::from_static("sp-1"))
            .unwrap()
            .tabs
            .len(),
        2
    );
    assert_eq!(view.closed_history_len, 1);
    assert!(view.undo_toast.unwrap().can_undo);
    client.reopen_closed().await.unwrap();
    assert_eq!(
        client
            .snapshot()
            .model
            .space(&SpaceId::from_static("sp-1"))
            .unwrap()
            .tabs
            .len(),
        3
    );
}

#[tokio::test]
async fn closing_the_last_tab_says_that_its_space_closed_too() {
    let server = Arc::new(FakeLayoutServer::new(seed_two_spaces()));
    let client = connect(&server).await;
    let close = |space: &str, tab: &str| {
        client.close_tab(
            space.parse().unwrap(),
            tab.parse().unwrap(),
            CloseDisposition::Keep,
        )
    };
    close("sp-1", "tb-1").await.unwrap();
    let view = client.snapshot();
    assert_eq!(view.undo_toast.unwrap().detail, None);
    assert_eq!(view.closing_terminal_ids, [TerminalId::from_static("t1")]);
    client.dismiss_undo_toast(None);
    close("sp-0", "tb-0").await.unwrap();
    let toast = client.snapshot().undo_toast.unwrap();
    assert_eq!(toast.text, "Closed tb-0");
    assert_eq!(
        toast.detail.as_deref(),
        Some("It was the last tab, so First closed too.")
    );
}

#[tokio::test]
async fn open_file_pane_splits_the_origin_and_focuses_the_pane_that_already_shows_the_file() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    let target = |pane: &str| {
        (
            SpaceId::from_static("sp-1"),
            TabId::from_static("tb-1"),
            pane.parse().unwrap(),
        )
    };
    let open = |pane: &str| {
        client.open_file_pane(
            target(pane),
            String::from("/tmp/notes.md"),
            SplitDirection::Right,
        )
    };
    let file_panes = || {
        server
            .snapshot()
            .model
            .tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-1"))
            .unwrap()
            .panes()
            .iter()
            .map(|pane| match &pane.content {
                PaneContent::File { path } => path.clone(),
                _ => pane.id.to_string(),
            })
            .collect::<Vec<_>>()
    };

    client.focus_pane(&PaneId::from_static("p-left"));
    open("p-left").await.unwrap();
    assert_eq!(file_panes(), ["p-left", "/tmp/notes.md", "p-right"]);
    let opened = client.snapshot().focused_pane_id.unwrap();

    client.focus_pane(&PaneId::from_static("p-right"));
    open("p-right").await.unwrap();
    assert_eq!(file_panes(), ["p-left", "/tmp/notes.md", "p-right"]);
    assert_eq!(client.snapshot().focused_pane_id, Some(opened));

    // The pane can close on another device before the edit arrives.
    assert!(matches!(
        client
            .open_file_pane(
                target("p-gone"),
                String::from("/tmp/other.md"),
                SplitDirection::Right,
            )
            .await,
        Err(LayoutClientError::Rejected { code }) if code == "split_target_changed"
    ));
}

#[tokio::test]
async fn rejecting_a_split_prunes_only_its_dependent_requests() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    let (started, reject) = server.pause_next_edit();
    let first_client = client.clone();
    let first = tokio::spawn(async move {
        first_client
            .create_split(None, SplitDirection::Down, TerminalLaunch::Shell, None)
            .await
    });
    started.await.unwrap();
    let dependent = client.create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None);
    tokio::pin!(dependent);
    tokio::select! {
        biased;
        _ = &mut dependent => panic!("dependent must wait for its source"),
        () = std::future::ready(()) => {}
    }
    let right = PaneId::from_static("p-right");
    let independent = client.create_split(
        Some(&right),
        SplitDirection::Down,
        TerminalLaunch::Shell,
        None,
    );
    tokio::pin!(independent);
    tokio::select! {
        biased;
        _ = &mut independent => panic!("writer must remain serialized"),
        () = std::future::ready(()) => {}
    }
    let before = client.snapshot();
    assert_eq!(before.waiting_pane_ids.len(), 3);
    drop(reject);
    assert!(first.await.unwrap().is_err());
    assert_eq!(
        client.snapshot().waiting_pane_ids,
        &before.waiting_pane_ids[2..]
    );
    assert!(
        matches!(dependent.await, Err(LayoutClientError::Rejected { code }) if code == "split_target_changed")
    );
    assert!(independent.await.unwrap().is_some());
    let confirmed = client.snapshot();
    assert_eq!(confirmed.edit_write_count, 1);
    assert_eq!(confirmed.visible_pane_ids.len(), 3);
    assert_eq!(server.next_terminal.load(AtomicOrdering::Acquire), 11);
    assert!(
        before.waiting_pane_ids[..2]
            .iter()
            .all(|id| confirmed.model.locate_pane(id).is_none())
    );
}

#[tokio::test]
async fn split_completion_respects_pane_tab_and_space_selection() {
    for (space, tab, pane) in [
        ("sp-1", "tb-1", "p-right"),
        ("sp-1", "tb-2", "p-other-tab"),
        ("sp-2", "tb-3", "p-other-space"),
    ] {
        let mut document = seed();
        document["spaces"][0]["tabs"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id": "tb-2",
                "root": { "id": "p-other-tab", "type": "block", "content": { "terminal": "t3" } }
            }));
        document["spaces"].as_array_mut().unwrap().push(json!({
            "id": "sp-2",
            "folder": "/tmp",
            "tabs": [{
                "id": "tb-3",
                "root": { "id": "p-other-space", "type": "block", "content": { "terminal": "t4" } }
            }]
        }));
        let server = Arc::new(FakeLayoutServer::new(document));
        let client = LayoutClient::connect_with_transport(
            CoreId::from_static("core-1"),
            Arc::<FakeLayoutServer>::clone(&server),
            LayoutClientConfig::default(),
        )
        .await
        .unwrap();

        let (started, resume) = server.pause_next_edit();
        let split_client = client.clone();
        let split = tokio::spawn(async move {
            split_client
                .create_split(None, SplitDirection::Down, TerminalLaunch::Shell, None)
                .await
        });
        started.await.unwrap();
        let queued = client.create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None);
        tokio::pin!(queued);
        tokio::select! {
            biased;
            _ = &mut queued => panic!("queued split ran ahead of the first"),
            () = std::future::ready(()) => {}
        }
        match pane {
            "p-right" => client.focus_visible_pane(&pane.parse().unwrap()),
            "p-other-tab" => {
                client.select_tab(&space.parse().unwrap(), &tab.parse().unwrap());
            }
            _ => {
                client.select_space(&space.parse().unwrap());
            }
        }
        resume.send(()).unwrap();
        assert!(split.await.unwrap().unwrap().is_some());
        assert!(queued.await.unwrap().is_some());

        let view = client.snapshot();
        assert_eq!(
            view.active_space_id.as_ref().map(SpaceId::as_str),
            Some(space)
        );
        assert_eq!(view.active_tab_id.as_ref().map(TabId::as_str), Some(tab));
        assert_eq!(
            view.focused_pane_id.as_ref().map(PaneId::as_str),
            Some(pane)
        );
        assert_eq!(
            view.model
                .tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-1"))
                .unwrap()
                .panes()
                .len(),
            4
        );
        assert_eq!(view.edit_write_count, 2);
    }
}

#[tokio::test]
async fn a_queued_split_uses_the_pane_created_by_the_previous_edit() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    let (started, resume) = server.pause_next_edit();
    let first_client = client.clone();
    let first = tokio::spawn(async move {
        first_client
            .create_split(None, SplitDirection::Down, TerminalLaunch::Shell, None)
            .await
    });
    started.await.unwrap();
    let preview = client.snapshot();
    let pending_id = preview
        .focused_pane_id
        .expect("split immediately focuses its new pane");
    let (_, _, pending) = preview.model.locate_pane(&pending_id).unwrap();
    assert_eq!(pending.terminal_id(), None);
    assert_eq!(preview.visible_pane_ids.len(), 3);
    assert_eq!(
        server
            .snapshot()
            .model
            .tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-1"))
            .unwrap()
            .panes()
            .len(),
        2
    );

    let second = client.create_split(None, SplitDirection::Right, TerminalLaunch::Shell, None);
    tokio::pin!(second);
    tokio::select! {
        biased;
        _ = &mut second => panic!("second split ran ahead of the first"),
        () = std::future::ready(()) => {}
    }
    assert_eq!(client.snapshot().visible_pane_ids.len(), 4);
    assert_ne!(
        client
            .snapshot()
            .focused_pane_id
            .as_ref()
            .map(PaneId::as_str),
        Some(pending_id.as_str())
    );
    resume.send(()).unwrap();
    first.await.unwrap().unwrap().unwrap();
    assert_eq!(
        client
            .snapshot()
            .model
            .locate_pane(&pending_id)
            .unwrap()
            .2
            .terminal_id()
            .map(TerminalId::as_str),
        Some("t10")
    );
    second.await.unwrap().unwrap();

    let view = client.snapshot();
    let (_, _, new_pane) = view
        .model
        .locate_pane(view.focused_pane_id.as_ref().unwrap())
        .unwrap();
    assert_eq!(new_pane.terminal_id().map(TerminalId::as_str), Some("t11"));
    let tab = view
        .model
        .tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-1"))
        .unwrap();
    let document = server.snapshot();
    let child = &document.raw.as_ref().unwrap()["spaces"][0]["tabs"][0]["root"]["children"][0];
    assert_eq!(
        child["children"][1]["children"][0]["content"]["terminal"],
        "t10"
    );
    assert_eq!(
        child["children"][1]["children"][1]["content"]["terminal"],
        "t11"
    );
    assert_eq!(tab.panes().len(), 4);
}

#[tokio::test]
async fn isolated_divider_preview_does_not_publish_or_overwrite_a_concurrent_edit() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_ports(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        Arc::new(MemoryClosedHistoryStore::default()),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    let receiver = client.subscribe();
    let scene = client.snapshot();
    let tab = scene
        .model
        .tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-1"))
        .unwrap();
    let mut preview = client
        .divider_preview(
            &SplitId::from_static("row-1"),
            0,
            crate::StageSize::new(1120.0, 740.0),
            true,
        )
        .unwrap();
    let frame = preview.update(48.0);
    assert!(frame.divider(&SplitId::from_static("row-1"), 0).is_some());
    let mut drag = DividerDragSession::for_split(
        &SpaceId::from_static("sp-1"),
        &TabId::from_static("tb-1"),
        &tab.root,
        &SplitId::from_static("row-1"),
        0,
        true,
    )
    .unwrap();
    for step in [0.05, 0.1, 0.15, 0.2] {
        drag.apply_delta(step);
    }
    assert!(!receiver.has_changed().unwrap());
    assert_eq!(client.snapshot().edit_write_count, 0);

    // A different Computer can have the same core and document version.
    let replacement = LayoutClient::connect_with_ports(
        CoreId::from_static("core-1"),
        Arc::new(FakeLayoutServer::new(seed())),
        Arc::new(MemoryClosedHistoryStore::default()),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    preview.commit(&replacement).await.unwrap();
    assert_eq!(replacement.snapshot().edit_write_count, 0);
    replacement.shutdown().await;

    server.inject_conflict_once();
    let intent = drag.into_resize_intent().unwrap();
    let error = preview.commit(&client).await.unwrap_err();
    assert!(matches!(
        error,
        LayoutClientError::ConflictExhausted {
            attempts: 1,
            latest_version: 2
        }
    ));
    assert_eq!(client.snapshot().edit_write_count, 0);

    let settled_version = client.snapshot().version;
    client
        .edit_at_version(settled_version, intent)
        .await
        .unwrap();
    assert_eq!(client.snapshot().edit_write_count, 1);
    client.shutdown().await;
}

#[tokio::test]
async fn pane_resize_saves_once_and_never_over_another_device() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_ports(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        Arc::new(MemoryClosedHistoryStore::default()),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    let share = |client: &LayoutClient| {
        let view = client.snapshot();
        let tab = view
            .model
            .tab(&SpaceId::from_static("sp-1"), &TabId::from_static("tb-1"))
            .unwrap()
            .clone();
        let sigo_layout_machine::SplitNode::Split { children, .. } = tab.root else {
            panic!("expected a split");
        };
        let total: f64 = children
            .iter()
            .map(sigo_layout_machine::SplitNode::weight)
            .sum();
        children[0].weight() / total
    };
    let before = share(&client);

    assert!(client.begin_pane_resize(None, true));
    client.step_pane_resize(SplitDirection::Right);
    client.step_pane_resize(SplitDirection::Right);
    assert_eq!(client.snapshot().edit_write_count, 0);
    let save = client.begin_pane_resize_save().unwrap();
    assert_eq!(client.begin_pane_resize_save(), None);
    client.save_pane_resize(save).await.unwrap();
    let view = client.snapshot();
    assert_eq!((view.edit_write_count, view.pane_resize), (1, None));
    assert_eq!(view.pane_resize_stop.count, 0);
    assert!((share(&client) - before - 0.1).abs() < 1e-6);

    // Escape sends nothing.
    assert!(client.begin_pane_resize(None, true));
    client.step_pane_resize(SplitDirection::Left);
    assert_eq!(client.cancel_pane_resize().pane_resize, None);
    assert_eq!(client.begin_pane_resize_save(), None);

    // Another device wrote first: its layout stays, and the mode reports why it ended.
    assert!(client.begin_pane_resize(None, true));
    client.step_pane_resize(SplitDirection::Left);
    server.inject_conflict_once();
    let save = client.begin_pane_resize_save().unwrap();
    assert!(matches!(
        client.save_pane_resize(save).await,
        Err(LayoutClientError::ConflictExhausted { .. })
    ));
    let view = client.snapshot();
    assert_eq!((view.edit_write_count, view.pane_resize), (1, None));
    assert_eq!(view.pane_resize_stop.count, 1);
    client.shutdown().await;
}

#[tokio::test]
async fn fake_port_cas_retry_rename_drag_coalesce_and_reopen_persist() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let history = Arc::new(MemoryClosedHistoryStore::default());
    let client = LayoutClient::connect_with_ports(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        Arc::<MemoryClosedHistoryStore>::clone(&history),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    assert_eq!(client.snapshot().version, 1);
    assert_eq!(
        client
            .snapshot()
            .focused_pane_id
            .as_ref()
            .map(PaneId::as_str),
        Some("p-left")
    );

    // Inject a CAS conflict on rename: client automatically retries and converges cleanly.
    server.inject_conflict_once();
    let _ = client
        .rename_pane(
            SpaceId::from_static("sp-1"),
            TabId::from_static("tb-1"),
            PaneId::from_static("p-left"),
            String::from("Build"),
        )
        .await
        .unwrap();
    assert_eq!(client.snapshot().version, 3);
    assert_eq!(client.snapshot().window_title, "Sigo");

    // Continuous divider drag emits 0 writes during drag and exactly 1 write on release (`DP-074`).
    let writes_before_drag = client.snapshot().edit_write_count;
    assert!(client.begin_divider_drag(&SplitId::from_static("row-1"), 0, true));
    for step in [0.05, 0.1, 0.15, 0.2] {
        let _ = client.update_divider_drag(step);
    }
    assert_eq!(client.snapshot().edit_write_count, writes_before_drag);
    let _ = client.finish_divider_drag().await.unwrap();
    assert_eq!(client.snapshot().edit_write_count, writes_before_drag + 1);

    // Rapidly closing both panes coalesces into a single `CloseTab` write (`DP-062`).
    let writes_before_close = client.snapshot().edit_write_count;
    client.queue_rapid_close(LayoutIntent::ClosePane {
        space_id: SpaceId::from_static("sp-1"),
        tab_id: TabId::from_static("tb-1"),
        pane_id: PaneId::from_static("p-left"),
        disposition: CloseDisposition::Keep,
    });
    client.queue_rapid_close(LayoutIntent::ClosePane {
        space_id: SpaceId::from_static("sp-1"),
        tab_id: TabId::from_static("tb-1"),
        pane_id: PaneId::from_static("p-right"),
        disposition: CloseDisposition::Keep,
    });
    let flushed = client.flush_coalesced_closes().await.unwrap();
    assert_eq!(flushed, 1);
    assert_eq!(client.snapshot().edit_write_count, writes_before_close + 1);
    assert_eq!(
        client.snapshot().model.spaces,
        Vec::<sigo_layout_machine::SpaceModel>::new()
    );

    // Simulate app restart: new client hydrates closed history from store and restores closed tab (`DP-060`).
    client.shutdown().await;
    let reopened_client = LayoutClient::connect_with_ports(
        CoreId::from_static("core-1"),
        server,
        history,
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();
    assert_eq!(reopened_client.snapshot().closed_history_len, 1);
    let _ = reopened_client.reopen_closed().await.unwrap();
    assert_eq!(reopened_client.snapshot().model.spaces.len(), 1);
    assert_eq!(
        reopened_client.snapshot().model.spaces[0].tabs[0]
            .panes()
            .len(),
        2
    );

    reopened_client.shutdown().await;
}

#[tokio::test]
async fn explicit_cas_stops_after_one_conflict_without_creating_a_terminal() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = connect(&server).await;
    server.inject_conflict_once();
    let result = client
        .edit_at_version(
            1,
            LayoutIntent::CreateTerminal {
                id: new_intent_id(),
                placement: CreateTerminalPlacement::Tab {
                    space_id: SpaceId::from_static("sp-1"),
                },
                run: TerminalLaunch::Shell,
                worktree: None,
                new_worktree: None,
                name: None,
            },
        )
        .await;
    assert!(matches!(
        result,
        Err(LayoutClientError::ConflictExhausted {
            attempts: 1,
            latest_version: 2
        })
    ));
    assert_eq!(server.next_terminal.load(AtomicOrdering::Acquire), 10);
    assert_eq!(client.snapshot().edit_write_count, 0);
    assert_eq!(client.snapshot().version, 2);
    client.shutdown().await;
}

#[tokio::test]
async fn older_layout_frames_and_reads_cannot_rewind_the_next_patch() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = connect(&server).await;
    let mut rx = client.subscribe();
    let mut latest = seed();
    latest["spaces"][0]["name"] = json!("Renamed");
    let frame = |version, raw, home| LayoutWatchFrame {
        core_id: Some(CoreId::from_static("core-1")),
        document: Some(VersionedLayoutDocument::from_value(version, Some(raw)).unwrap()),
        home: Some(String::from(home)),
        places: BTreeMap::new(),
        pending_repositories: Vec::new(),
        repositories: BTreeMap::new(),
        cursor: None,
        caught_up: false,
        patch_json: None,
    };
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while server.watch_tx.receiver_count() == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    server.watch_tx.send(frame(5, latest, "/new")).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(2), rx.changed())
        .await
        .unwrap()
        .unwrap();
    server.watch_tx.send(frame(3, seed(), "/old")).unwrap();
    let mut patch = frame(6, seed(), "/ignored");
    patch.document = None;
    patch.patch_json = Some(json!([{"op":"set","path":["version"],"value":6}]).to_string());
    server.watch_tx.send(patch).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(2), rx.changed())
        .await
        .unwrap()
        .unwrap();
    let refreshed = client.refresh().await.unwrap();
    assert_eq!(refreshed.version, 6);
    assert_eq!(refreshed.home.as_deref(), Some("/new"));
    assert_eq!(refreshed.model.spaces[0].name.as_deref(), Some("Renamed"));
    client.shutdown().await;
}

#[tokio::test]
async fn watch_patch_frame_refreshes_places_home_and_repositories() {
    let server = Arc::new(FakeLayoutServer::new(seed()));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        Arc::<FakeLayoutServer>::clone(&server),
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    let mut rx = client.subscribe();
    assert_eq!(client.snapshot().home.as_deref(), Some("/tmp"));
    assert!(client.snapshot().places.is_empty());
    assert!(client.snapshot().repositories.is_empty());

    // Wait until the spawned watch loop has subscribed to the fake broadcast stream.
    for _ in 0..50 {
        if server.watch_tx.receiver_count() > 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    assert!(
        server.watch_tx.receiver_count() > 0,
        "watch loop subscribed"
    );

    // Emit a topic patch frame updating places, home, repositories, and pendingRepositories
    // (matching WatchLayout reconnect behavior when resume_cursor is supplied).
    let patch = json!([
        { "op": "set", "path": ["version"], "value": 2 },
        { "op": "set", "path": ["places"], "value": { "sp-1": "/Users/dev/sigo" } },
        { "op": "set", "path": ["home"], "value": "/Users/dev" },
        {
            "op": "set",
            "path": ["repositories"],
            "value": {
                "sp-1": {
                    "commonDir": "/Users/dev/sigo/.git",
                    "branch": "main",
                    "head": "abc1234",
                    "behind": 0,
                    "worktrees": [
                        { "path": "/Users/dev/sigo", "branch": "main", "head": "abc1234" }
                    ],
                    "checkout": {
                        "path": "/Users/dev/sigo",
                        "branch": "main",
                        "head": "abc1234",
                        "behind": 0,
                        "linked": false
                    }
                }
            }
        },
        { "op": "set", "path": ["pendingRepositories"], "value": ["sp-pending"] }
    ]);
    let _ = server.watch_tx.send(LayoutWatchFrame {
        core_id: Some(CoreId::from_static("core-1")),
        document: None,
        places: BTreeMap::new(),
        home: None,
        pending_repositories: Vec::new(),
        repositories: BTreeMap::new(),
        cursor: Some(LayoutTopicCursor {
            generation: String::from("g1"),
            seq: 2,
        }),
        caught_up: false,
        patch_json: Some(patch.to_string()),
    });

    tokio::time::timeout(std::time::Duration::from_secs(2), rx.changed())
        .await
        .expect("watch patch applied")
        .expect("watch channel open");

    let view = client.snapshot();
    assert_eq!(view.version, 2);
    assert_eq!(
        view.places.get("sp-1").map(String::as_str),
        Some("/Users/dev/sigo")
    );
    assert_eq!(view.home.as_deref(), Some("/Users/dev"));
    assert_eq!(
        view.pending_repositories,
        vec![SpaceId::from_static("sp-pending")]
    );
    let repo = view.repositories.get("sp-1").expect("sp-1 repo refreshed");
    assert_eq!(repo.common_dir, "/Users/dev/sigo/.git");
    assert_eq!(repo.checkout.branch.as_deref(), Some("main"));

    client.shutdown().await;
}

#[tokio::test]
async fn move_pane_to_tab_and_detach_to_new_tab_preserve_terminals_without_undo_toast() {
    let doc = json!({
        "spaces": [{
            "id": "sp-1",
            "tabs": [
                {
                    "id": "tab-1",
                    "root": {
                        "id": "g-1",
                        "type": "row",
                        "weight": 1.0,
                        "children": [
                            { "id": "p-1", "type": "block", "weight": 1.0, "content": { "terminal": "t-1" }, "title": "Claude" },
                            { "id": "p-2", "type": "block", "weight": 1.0, "content": { "terminal": "t-2" }, "title": "Codex" }
                        ]
                    }
                },
                {
                    "id": "tab-2",
                    "root": { "id": "p-3", "type": "block", "weight": 1.0, "content": { "terminal": "t-3" }, "title": "Shell" }
                }
            ]
        }]
    });
    let server = Arc::new(FakeLayoutServer::new(doc));
    let client = LayoutClient::connect_with_transport(
        CoreId::from_static("core-1"),
        server,
        LayoutClientConfig::default(),
    )
    .await
    .unwrap();

    // Move p-2 from tab-1 into tab-2.
    let _ = client
        .move_pane_to_tab(
            SpaceId::from_static("sp-1"),
            TabId::from_static("tab-1"),
            PaneId::from_static("p-2"),
            TabId::from_static("tab-2"),
        )
        .await
        .unwrap();
    let snap = client.snapshot();
    assert_eq!(
        snap.active_tab_id.as_ref().map(TabId::as_str),
        Some("tab-2")
    );
    assert_eq!(snap.closed_history_len, 0);
    let tab1 = snap.model.spaces[0]
        .tabs
        .iter()
        .find(|t| t.id.as_str() == "tab-1")
        .unwrap();
    let tab2 = snap.model.spaces[0]
        .tabs
        .iter()
        .find(|t| t.id.as_str() == "tab-2")
        .unwrap();
    assert_eq!(tab1.panes().len(), 1);
    assert_eq!(tab2.panes().len(), 2);
    assert!(
        tab2.panes()
            .iter()
            .any(|p| p.terminal_id().map(TerminalId::as_str) == Some("t-2"))
    );

    // Detach the moved pane from tab-2 into a brand new tab.
    let moved_pane_id = tab2
        .panes()
        .into_iter()
        .find(|p| p.terminal_id().map(TerminalId::as_str) == Some("t-2"))
        .unwrap()
        .id
        .clone();
    let _ = client
        .detach_pane_to_new_tab(
            SpaceId::from_static("sp-1"),
            TabId::from_static("tab-2"),
            moved_pane_id,
        )
        .await
        .unwrap();
    let snap2 = client.snapshot();
    assert_eq!(snap2.model.spaces[0].tabs.len(), 3);
    assert_eq!(snap2.closed_history_len, 0);
    let detached_tab = &snap2.model.spaces[0].tabs[2];
    assert_eq!(detached_tab.panes().len(), 1);
    assert_eq!(
        detached_tab.panes()[0]
            .terminal_id()
            .map(TerminalId::as_str),
        Some("t-2")
    );

    client.shutdown().await;
}
