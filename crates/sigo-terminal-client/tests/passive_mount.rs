//! Mounting and becoming visible are passive: only the user's attention takes control (ADR-0016,
//! ADR-0095, SIGO-1159). Asserts the records a pane sends on a fake records stream.

use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
use std::sync::Arc;
use std::time::Duration;

use sigo_environment_client::{EnvironmentClientError, RecordsStreamPort, TerminalStreamPriority};
use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, RecordDecoder, TERMINAL_RECORDS_VERSION,
    TakeResult, TerminalGrid, UpstreamRecord, encode_downstream,
};
use sigo_terminal_client::{
    GridSize, KeyMods, MouseAction, MouseButton, MouseInput, PendingTextSubmission,
    TerminalAddress, TerminalPane, TerminalPaneConfig, TerminalSession,
};
use sigo_types::BoxFuture;
use tokio::sync::{Mutex, mpsc};

struct FakeStream {
    up: mpsc::UnboundedSender<Vec<u8>>,
    down: Mutex<mpsc::UnboundedReceiver<Vec<u8>>>,
}

impl RecordsStreamPort for FakeStream {
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        let sent = self.up.send(bytes).is_ok();
        Box::pin(async move { sent.then_some(()).ok_or(EnvironmentClientError::Closed) })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move { Ok(self.down.lock().await.recv().await) })
    }

    fn close(&self) {}
}

/// The Host daemon's end of one records stream.
struct Host {
    down: mpsc::UnboundedSender<Vec<u8>>,
    up: mpsc::UnboundedReceiver<Vec<u8>>,
    decoder: RecordDecoder<UpstreamRecord>,
}

impl Host {
    fn open() -> (Box<FakeStream>, Self) {
        let (up_tx, up) = mpsc::unbounded_channel();
        let (down, down_rx) = mpsc::unbounded_channel();
        let host = Self {
            down,
            up,
            decoder: RecordDecoder::upstream(),
        };
        host.send(&DownstreamRecord::Hello {
            version: TERMINAL_RECORDS_VERSION,
            max_record_bytes: 65_536,
        });
        let stream = FakeStream {
            up: up_tx,
            down: Mutex::new(down_rx),
        };
        (Box::new(stream), host)
    }

    fn send(&self, record: &DownstreamRecord) {
        self.down.send(encode_downstream(record).unwrap()).unwrap();
    }

    fn control(&self, take_id: u32, take: TakeResult, owner: ControlOwner) {
        let taken = take == TakeResult::Taken;
        self.send(&DownstreamRecord::Control {
            mount_id: 1,
            epoch: 3,
            take_id,
            take,
            grid: taken.then_some(TerminalGrid { cols: 90, rows: 28 }),
            owner,
            viewers: Vec::new(),
        });
    }

    /// Every record sent until the stream stays quiet for 200 ms.
    async fn sent(&mut self) -> Vec<UpstreamRecord> {
        let mut records = Vec::new();
        while let Ok(Some(chunk)) =
            tokio::time::timeout(Duration::from_millis(200), self.up.recv()).await
        {
            records.extend(self.decoder.push(&chunk).unwrap());
        }
        records
    }
}

fn phone() -> ControlOwner {
    ControlOwner::Other {
        holder: ControlHolder::Device {
            name: Some(String::from("iPhone")),
        },
        same_device: false,
    }
}

const GRID: GridSize = GridSize::new(90, 28);

async fn open(grid: Option<GridSize>, visible: bool) -> (TerminalSession, Arc<TerminalPane>, Host) {
    let (stream, host) = Host::open();
    let session = TerminalSession::from_streams(stream, None).await.unwrap();
    let address = TerminalAddress {
        environment_id: EnvironmentId::from_static("env-1"),
        core_id: CoreId::from_static("core-1"),
        terminal_id: TerminalId::from_static("t7"),
    };
    let mut config = TerminalPaneConfig::new(PaneId::from_static("pane-0"), address, grid);
    config.visible = visible;
    let pane = session
        .mount_pane(config, TerminalStreamPriority::Interactive)
        .unwrap();
    (session, pane, host)
}

/// A pane that is mounted and Observing while a phone holds control at 72x22.
async fn observing_a_phone() -> (TerminalSession, Arc<TerminalPane>, Host) {
    let (session, pane, mut host) = open(Some(GRID), true).await;
    host.send(&DownstreamRecord::Mounted { mount_id: 1 });
    host.send(&DownstreamRecord::Size {
        mount_id: 1,
        cols: 72,
        rows: 22,
    });
    host.control(0, TakeResult::None, phone());
    let sent = host.sent().await;
    assert!(
        matches!(
            sent.as_slice(),
            [UpstreamRecord::Mount { visible: true, .. }]
        ),
        "opening a pane is passive: {sent:?}"
    );
    (session, pane, host)
}

#[tokio::test]
async fn a_hidden_pane_mounts_not_visible_and_never_takes_control() {
    let (session, _pane, mut host) = open(Some(GRID), false).await;
    host.send(&DownstreamRecord::Mounted { mount_id: 1 });
    host.control(0, TakeResult::None, ControlOwner::None);
    let sent = host.sent().await;
    assert!(
        matches!(
            sent.as_slice(),
            [UpstreamRecord::Mount { visible: false, .. }]
        ),
        "{sent:?}"
    );
    session.shutdown().await;
}

#[tokio::test]
async fn a_pane_without_a_measured_grid_does_not_mount() {
    let (session, pane, mut host) = open(None, true).await;
    assert_eq!(host.sent().await, Vec::new());
    // The pane waits for its place on screen; it is not disconnected.
    assert_eq!(
        pane.view_model().control_state,
        sigo_terminal_client::ControlPhase::Mounting
    );

    // A new connection does not mount it either.
    let (stream, mut next) = Host::open();
    session.reattach_streams(stream, None).await.unwrap();
    assert_eq!(next.sent().await, Vec::new());

    pane.set_visible(false);
    pane.resize(90, 28, 16, 34);
    let sent = next.sent().await;
    assert!(
        matches!(
            sent.as_slice(),
            [UpstreamRecord::Mount { visible: false, .. }]
        ),
        "the first measured grid mounts it as it shows now: {sent:?}"
    );
    session.shutdown().await;
}

#[tokio::test]
async fn a_pane_that_closed_before_it_was_measured_never_mounts() {
    let (session, pane, mut host) = open(None, true).await;
    session
        .unmount_pane(&PaneId::from_static("pane-0"))
        .unwrap();
    pane.resize(90, 28, 16, 34);
    assert_eq!(host.sent().await, Vec::new());
    session.shutdown().await;
}

#[tokio::test]
async fn attention_before_the_first_measured_grid_waits_for_it() {
    let (session, pane, mut host) = open(None, true).await;
    pane.take_control();
    pane.send_text("ls");
    assert_eq!(host.sent().await, Vec::new());
    pane.resize(90, 28, 0, 0);
    host.send(&DownstreamRecord::Mounted { mount_id: 1 });
    let sent = host.sent().await;
    let [
        UpstreamRecord::Mount { .. },
        UpstreamRecord::Take {
            take_id,
            cols: 90,
            rows: 28,
            resume: false,
            ..
        },
    ] = sent.as_slice()
    else {
        panic!("{sent:?}");
    };
    host.control(*take_id, TakeResult::Taken, ControlOwner::SelfOwned);
    let sent = host.sent().await;
    assert!(
        matches!(sent.as_slice(), [UpstreamRecord::Input { data, .. }] if data == b"ls"),
        "{sent:?}"
    );
    session.shutdown().await;
}

#[tokio::test]
async fn showing_and_focusing_a_pane_leaves_the_phone_in_control() {
    let (session, pane, mut host) = observing_a_phone().await;
    pane.set_focused(false);
    pane.set_visible(false);
    pane.set_visible(true);
    pane.set_focused(true);
    pane.resize(100, 30, 16, 34);
    let sent = host.sent().await;
    assert!(
        matches!(
            sent.as_slice(),
            [
                UpstreamRecord::Visibility { visible: false, .. },
                UpstreamRecord::Visibility { visible: true, .. }
            ]
        ),
        "{sent:?}"
    );
    session.shutdown().await;
}

#[tokio::test]
async fn an_observing_pane_draws_at_the_size_of_the_pty() {
    let (session, pane, mut host) = observing_a_phone().await;
    let grid = |pane: &TerminalPane| {
        let model = pane.view_model();
        (model.cols, model.rows)
    };
    assert_eq!(grid(&pane), (72, 22));
    // The layout measures the pane; the program keeps the phone's size.
    pane.resize(100, 30, 0, 0);
    assert_eq!(grid(&pane), (72, 22));

    pane.take_control();
    let sent = host.sent().await;
    assert!(
        matches!(
            sent.as_slice(),
            [UpstreamRecord::Take {
                cols: 100,
                rows: 30,
                ..
            }]
        ),
        "taking control uses the pane's own viewport: {sent:?}"
    );
    host.control(1, TakeResult::Taken, ControlOwner::SelfOwned);
    let _ = host.sent().await;
    assert_eq!(grid(&pane), (100, 30));

    // The phone takes control back: the pane shows the phone's size again.
    host.control(0, TakeResult::None, phone());
    let _ = host.sent().await;
    assert_eq!(
        pane.view_model().control_state,
        sigo_terminal_client::ControlPhase::Observing
    );
    assert_eq!(grid(&pane), (72, 22));
    session.shutdown().await;
}

type Attend<'a> = &'a dyn Fn(&TerminalPane);

#[tokio::test]
async fn typing_pasting_and_pressing_take_control_at_the_measured_viewport() {
    let press = |pane: &TerminalPane| {
        let _ = pane.handle_mouse_event(&MouseInput {
            action: MouseAction::Press,
            button: Some(MouseButton::Left),
            mods: KeyMods::NONE,
            x: 1.0,
            y: 1.0,
            cell_width: 8.0,
            cell_height: 17.0,
            track_last_cell: true,
        });
    };
    let ways: [(&str, Attend<'_>); 5] = [
        // An IME commit and a dropped path arrive as text too.
        ("text", &|pane| {
            pane.send_text("\u{4f60}\u{597d}");
        }),
        ("paste", &|pane| {
            pane.paste_text("ls");
        }),
        ("bytes", &|pane| {
            pane.send_raw_bytes(b"\r");
        }),
        ("press", &press),
        ("Take control", &TerminalPane::take_control),
    ];
    for (name, attend) in ways {
        let (session, pane, mut host) = observing_a_phone().await;
        attend(&pane);
        let sent = host.sent().await;
        assert!(
            matches!(
                sent.as_slice(),
                [UpstreamRecord::Take {
                    cols: 90,
                    rows: 28,
                    resume: false,
                    ..
                }]
            ),
            "{name}: {sent:?}"
        );
        session.shutdown().await;
    }
}

/// Selecting a Tab shows its pane, which resumes, and gives it attention right after that.
#[tokio::test]
async fn attention_during_a_refused_resume_takes_control() {
    let (session, pane, mut host) = observing_a_phone().await;
    pane.take_control();
    host.control(1, TakeResult::Taken, ControlOwner::SelfOwned);
    let _ = host.sent().await;
    pane.set_visible(false);
    host.control(0, TakeResult::None, ControlOwner::None);
    let _ = host.sent().await;

    pane.set_visible(true);
    pane.take_control();
    pane.send_text("ls");
    let sent = host.sent().await;
    let [
        UpstreamRecord::Visibility { visible: true, .. },
        UpstreamRecord::Take {
            take_id,
            resume: true,
            ..
        },
    ] = sent.as_slice()
    else {
        panic!("{sent:?}");
    };
    host.control(*take_id, TakeResult::Conflict, phone());
    let sent = host.sent().await;
    let [
        UpstreamRecord::Take {
            take_id,
            resume: false,
            ..
        },
    ] = sent.as_slice()
    else {
        panic!("{sent:?}");
    };
    host.control(*take_id, TakeResult::Taken, ControlOwner::SelfOwned);
    let sent = host.sent().await;
    assert!(
        matches!(sent.as_slice(), [UpstreamRecord::Input { data, .. }] if data == b"ls"),
        "{sent:?}"
    );
    session.shutdown().await;
}

/// Chat covers the screen of a pane that the layout still shows. A reply types into the program.
#[tokio::test]
async fn a_covered_screen_keeps_control() {
    let (session, pane, mut host) = observing_a_phone().await;
    pane.take_control();
    host.control(1, TakeResult::Taken, ControlOwner::SelfOwned);
    let _ = host.sent().await;
    pane.set_drawn(false);
    pane.send_text("ls");
    let sent = host.sent().await;
    assert!(
        matches!(sent.as_slice(), [UpstreamRecord::Input { data, .. }] if data == b"ls"),
        "{sent:?}"
    );
    session.shutdown().await;
}

/// The user splits a pane and turns to another Tab before the new terminal is there.
#[tokio::test]
async fn attention_on_a_hidden_pane_waits_until_it_shows() {
    let (session, pane, mut host) = open(Some(GRID), false).await;
    host.send(&DownstreamRecord::Mounted { mount_id: 1 });
    host.control(0, TakeResult::None, ControlOwner::None);
    let _ = host.sent().await;
    pane.take_control();
    assert_eq!(host.sent().await, Vec::new());
    pane.set_visible(true);
    let sent = host.sent().await;
    assert!(
        matches!(
            sent.as_slice(),
            [
                UpstreamRecord::Visibility { visible: true, .. },
                UpstreamRecord::Take { resume: false, .. }
            ]
        ),
        "{sent:?}"
    );
    session.shutdown().await;
}

#[tokio::test]
async fn mounts_with_the_same_ids_differ_over_sessions() {
    let (_first_session, first, _first_host) = open(None, true).await;
    let (_second_session, second, _second_host) = open(None, true).await;
    assert_eq!(first.mount_id(), second.mount_id());
    assert_ne!(first.mount_key(), second.mount_key());
}

/// Text typed into a split that still opens waits outside the pane until the pane holds control.
#[tokio::test]
async fn text_queued_for_a_new_split_is_sent_once_its_pane_took_control() {
    let (session, pane, mut host) = open(Some(GRID), true).await;
    host.send(&DownstreamRecord::Mounted { mount_id: 1 });
    host.control(0, TakeResult::None, ControlOwner::None);
    let _ = host.sent().await;
    assert_eq!(
        pane.submit_pending_text("z", false),
        PendingTextSubmission::NotReady
    );
    assert_eq!(host.sent().await, Vec::new(), "waiting text takes nothing");

    pane.request_take();
    let sent = host.sent().await;
    let [UpstreamRecord::Take { take_id, .. }] = sent.as_slice() else {
        panic!("{sent:?}");
    };
    host.control(*take_id, TakeResult::Taken, ControlOwner::SelfOwned);
    let _ = host.sent().await;
    assert_eq!(
        pane.submit_pending_text("z", false),
        PendingTextSubmission::Submitted
    );
    let sent = host.sent().await;
    assert!(
        matches!(sent.as_slice(), [UpstreamRecord::Input { data, .. }] if data == b"z"),
        "{sent:?}"
    );
    session.shutdown().await;
}
