//! End-to-end in-memory fake-port integration tests for all `SIGO-1068` terminal interactions
//! on `sigo-terminal-client` (scrollback, selection, bracketed paste, image paste, search, links,
//! mouse reporting, Kitty graphics, font settings, redraw, file upload, accessibility).

use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
use std::sync::Arc;
use std::time::Duration;

use sigo_environment_client::{EnvironmentClientError, RecordsStreamPort};
use sigo_records::records::{
    ControlHolder, ControlOwner, DownstreamRecord, FileUploadStatus, PasteResult, RecordDecoder,
    TERMINAL_RECORDS_VERSION, TakeResult, TerminalGrid, TerminalImageType, UpstreamRecord,
    encode_downstream,
};
use sigo_terminal_client::{
    HistoryBoundary, KeyMods, KeyboardAccessMode, LinkTarget, MouseAction, MouseButton, MouseInput,
    MouseRouteOutcome, SelectionMode, TerminalAddress, TerminalFontSettings, TerminalPane,
    TerminalPaneConfig, TerminalSession, TerminalStreamPriority, UploadReceipt, WheelDelta,
    WheelInput, WheelMotion, WheelPhase, WheelPointer,
};
use sigo_types::BoxFuture;
use tokio::sync::{Mutex as AsyncMutex, mpsc};

struct FakeStream {
    upstream_tx: mpsc::UnboundedSender<Vec<u8>>,
    downstream_rx: AsyncMutex<mpsc::UnboundedReceiver<Vec<u8>>>,
}

impl RecordsStreamPort for FakeStream {
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        let ok = self.upstream_tx.send(bytes).is_ok();
        Box::pin(async move {
            if ok {
                Ok(())
            } else {
                Err(EnvironmentClientError::Closed)
            }
        })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move { Ok(self.downstream_rx.lock().await.recv().await) })
    }

    fn close(&self) {}
}

type PaneSetup = (
    TerminalSession,
    Arc<TerminalPane>,
    mpsc::UnboundedSender<Vec<u8>>,
    mpsc::UnboundedReceiver<Vec<u8>>,
    RecordDecoder<UpstreamRecord>,
);

fn control(epoch: u32, take: TakeResult, owner: ControlOwner) -> Vec<u8> {
    encode_downstream(&DownstreamRecord::Control {
        mount_id: 1,
        epoch,
        take_id: u32::from(take != TakeResult::None),
        take,
        grid: (take == TakeResult::Taken).then_some(TerminalGrid { cols: 80, rows: 24 }),
        owner,
        viewers: vec![],
    })
    .unwrap()
}

/// A pane whose take is not answered yet.
async fn setup_taking_pane(cols: u16, rows: u16) -> PaneSetup {
    let (up_tx, mut up_rx) = mpsc::unbounded_channel();
    let (down_tx, down_rx) = mpsc::unbounded_channel();
    down_tx
        .send(
            encode_downstream(&DownstreamRecord::Hello {
                version: TERMINAL_RECORDS_VERSION,
                max_record_bytes: 65_536,
            })
            .unwrap(),
        )
        .unwrap();

    let session = TerminalSession::from_streams(
        Box::new(FakeStream {
            upstream_tx: up_tx,
            downstream_rx: AsyncMutex::new(down_rx),
        }),
        None,
    )
    .await
    .unwrap();

    let mut cfg = TerminalPaneConfig::new(
        PaneId::from_static("pane-0"),
        TerminalAddress {
            environment_id: EnvironmentId::from_static("env-1"),
            core_id: CoreId::from_static("core-1"),
            terminal_id: TerminalId::from_static("t7"),
        },
        sigo_terminal_client::GridSize::new(cols, rows),
    );
    cfg.cell_width_px = 16;
    cfg.cell_height_px = 32;
    let pane = session
        .mount_pane(cfg, TerminalStreamPriority::Interactive)
        .unwrap();

    let mut dec = RecordDecoder::<UpstreamRecord>::upstream();
    let _mount = next_upstream(&mut up_rx, &mut dec).await;
    pane.take_control();
    down_tx
        .send(encode_downstream(&DownstreamRecord::Mounted { mount_id: 1 }).unwrap())
        .unwrap();
    let _take = next_upstream(&mut up_rx, &mut dec).await;
    (session, pane, down_tx, up_rx, dec)
}

async fn setup_controlled_pane(cols: u16, rows: u16) -> PaneSetup {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_taking_pane(cols, rows).await;
    down_tx
        .send(
            encode_downstream(&DownstreamRecord::Control {
                mount_id: 1,
                epoch: 7,
                take_id: 1,
                take: TakeResult::Taken,
                grid: Some(TerminalGrid { cols, rows }),
                owner: ControlOwner::SelfOwned,
                viewers: vec![],
            })
            .unwrap(),
        )
        .unwrap();

    let mut vm_rx = pane.subscribe_view_model();
    tokio::time::timeout(Duration::from_secs(2), async {
        while vm_rx.borrow().control_state != sigo_terminal_client::ControlPhase::Controlled {
            vm_rx.changed().await.unwrap();
        }
    })
    .await
    .unwrap();

    // Initial Cell record is emitted on Control grant when cell dimensions are configured.
    let cell_rec = next_upstream(&mut up_rx, &mut dec).await;
    assert!(matches!(
        cell_rec,
        UpstreamRecord::Cell {
            width: 16,
            height: 32,
            ..
        }
    ));

    (session, pane, down_tx, up_rx, dec)
}

async fn next_upstream(
    rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    dec: &mut RecordDecoder<UpstreamRecord>,
) -> UpstreamRecord {
    loop {
        let chunk = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let recs = dec.push(&chunk).unwrap();
        if let Some(first) = recs.into_iter().next() {
            return first;
        }
    }
}

async fn feed_and_wait(
    down_tx: &mpsc::UnboundedSender<Vec<u8>>,
    pane: &TerminalPane,
    bytes: &[u8],
) {
    let target_bytes = pane.output_bytes() + bytes.len() as u64;
    down_tx
        .send(
            encode_downstream(&DownstreamRecord::Output {
                mount_id: 1,
                data: bytes.to_vec(),
            })
            .unwrap(),
        )
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while pane.output_bytes() < target_bytes {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_title_alone_updates_metadata_without_waking_the_renderer() {
    let (_session, pane, down_tx, _up_rx, _dec) = setup_controlled_pane(60, 5).await;
    let before = pane.dirty_generation();
    let mut updates = pane.subscribe_view_model();
    for (bytes, expected, changed) in [
        ("\x1b]0;\u{280b} Build\x07", "Build", true),
        ("\x1b]2;\u{2819} Build\x1b\\", "Build", false),
        ("\x1b]2;Build\x07", "Build", false),
        ("\x1b]2;Renamed\x07", "Renamed", true),
    ] {
        feed_and_wait(&down_tx, &pane, bytes.as_bytes()).await;
        assert_eq!(pane.view_model().title, expected);
        assert_eq!(updates.has_changed().unwrap(), changed);
        assert_eq!(updates.borrow_and_update().title, expected);
        assert_eq!(pane.dirty_generation(), before);
    }
    for bytes in [
        "\x1b]0;Build\x07visible",
        "visible\x1b]2;Build\x07",
        "\x1b]2;A\x07visible\x1b]0;B\x07",
    ] {
        let before = pane.dirty_generation();
        feed_and_wait(&down_tx, &pane, bytes.as_bytes()).await;
        assert!(pane.dirty_generation() > before);
    }
}

#[tokio::test]
async fn scrollback_search_selection_links_kitty_accessibility_and_redraw_work_end_to_end() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_controlled_pane(60, 5).await;

    // Emit scrollback lines + OSC 7 CWD + OSC 8 link + plain URL + CJK text + Kitty 1x1 red image.
    let mut payload = Vec::new();
    for i in 0..15 {
        payload.extend_from_slice(format!("hist-{i:02} alpha\r\n").as_bytes());
    }
    payload.extend_from_slice(
        b"\x1b]7;file://mac/Users/dev/project\x07src/main.rs:12 \x1b]8;;https://sigo.ai/docs\x07docs\x1b]8;;\x07\r\n",
    );
    payload.extend_from_slice("中文世界 https://example.org/test, end\r\n".as_bytes());
    payload.extend_from_slice(b"\x1b_Gi=9,f=32,s=1,v=1,a=T;/wAA/w==\x1b\\");
    feed_and_wait(&down_tx, &pane, &payload).await;

    // Kitty graphics reply went upstream automatically, and render frame extracts RGBA pixels.
    let mut saw_kitty_reply = false;
    while let Ok(chunk) = up_rx.try_recv() {
        for rec in dec.push(&chunk).unwrap() {
            if matches!(rec, UpstreamRecord::Reply { ref data, .. } if data == b"\x1b_Gi=9;OK\x1b\\")
            {
                saw_kitty_reply = true;
            }
        }
    }
    assert!(saw_kitty_reply);

    let placed = pane
        .with_render_frame(true, |state, _extras| {
            state
                .placements
                .iter()
                .map(|p| (p.image_id, p.generation))
                .collect::<Vec<_>>()
        })
        .unwrap();
    // A skipped frame or a new renderer asks again, so reading the pixels must not use them up.
    for _ in 0..2 {
        let image = pane.kitty_image(9).expect("pixels of a placed image");
        assert_eq!(placed, [(9, image.generation)]);
        assert_eq!(image.rgba, [255, 0, 0, 255]);
    }
    assert_eq!(pane.kitty_image(10), None);

    // Trackpad scroll up by 2.5 rows (40 pt at 16 pt rows) detaches from bottom with the next frame.
    let wheel = pane.handle_wheel(&trackpad(WheelPhase::Changed, 40.0), POINTER);
    assert_eq!(wheel, WheelMotion::Scroll { rows: 2.5 });
    let snap = pane.apply_pending_scroll();
    assert_eq!(snap.rows_from_bottom, 2);
    assert!((snap.sub_row - 0.5).abs() < 1e-6);
    assert!(!pane.scrollback_snapshot().at_bottom);

    // Search across scrollback finds `hist-00` and scrolls viewport to row 0.
    let search = pane.set_search_query("hist-00", false).unwrap();
    assert_eq!(search.total_matches, 1);
    assert_eq!(search.active_index_1based, 1);
    assert!(pane.grid_text().unwrap().text.contains("hist-00"));
    // Escape closes an open search; with no search open it belongs to the program.
    assert!(pane.dismiss_search());
    assert!(!pane.search_snapshot().open);
    assert!(!pane.dismiss_search());

    // Snap back to bottom and verify link detection (OSC 7 file path + OSC 8 URL + plain URL).
    let _ = pane.scroll_to_bottom();
    let grid = pane.grid_text().unwrap();
    let file_row = u16::try_from(
        grid.lines
            .iter()
            .position(|l| l.contains("src/main.rs:12"))
            .expect("file row"),
    )
    .unwrap();
    let file_link = pane.hover_at(2, file_row.into()).expect("file link");
    assert_eq!(
        file_link.target,
        LinkTarget::FilePath {
            raw: String::from("src/main.rs:12"),
            resolved_path: String::from("/Users/dev/project/src/main.rs"),
            line: Some(12),
            column: None,
        }
    );
    let osc8_link = pane.link_at(16, file_row.into()).expect("osc8 link");
    assert_eq!(
        osc8_link.target,
        LinkTarget::ExternalUrl(String::from("https://sigo.ai/docs"))
    );

    // Selection + Accessibility snapshot reflect CJK text cleanly.
    let cjk_row = u16::try_from(
        grid.lines
            .iter()
            .position(|l| l.contains("中文世界"))
            .expect("cjk row"),
    )
    .unwrap();
    // A click selects nothing, so there is nothing to draw or to copy.
    pane.begin_selection(0, cjk_row.into(), SelectionMode::Char);
    assert!(!pane.has_selection());
    assert!(!pane.finish_selection());
    assert_eq!(pane.selected_text(), None);
    // A drag selects, and the next click ends that selection.
    pane.begin_selection(0, cjk_row.into(), SelectionMode::Char);
    pane.update_selection(3, cjk_row.into());
    assert!(pane.finish_selection());
    assert_eq!(pane.selected_text().as_deref(), Some("中文"));
    pane.begin_selection(6, cjk_row.into(), SelectionMode::Char);
    assert!(!pane.finish_selection());
    assert!(!pane.has_selection());
    pane.begin_selection(0, cjk_row.into(), SelectionMode::Word);
    assert_eq!(pane.selected_text().as_deref(), Some("中文世界"));
    let ax = pane.accessibility_snapshot().unwrap();
    assert_eq!(ax.selected_text, "中文世界");
    assert!(ax.value.contains("中文世界"));

    // Keyboard access toggle & font live update across session.
    pane.set_keyboard_access(KeyboardAccessMode::Output);
    assert_eq!(pane.view_model().keyboard_access, "output");
    session.set_font_all(&TerminalFontSettings::normalized("JetBrains Mono", 18.0));
    assert_eq!(pane.view_model().font_size_px, 18);

    // Redraw emits exactly one rows-1 then rows Resize pair (DP-082).
    assert!(pane.trigger_redraw());
    let r1 = next_upstream(&mut up_rx, &mut dec).await;
    let r2 = next_upstream(&mut up_rx, &mut dec).await;
    assert!(matches!(
        r1,
        UpstreamRecord::Resize {
            cols: 60,
            rows: 4,
            ..
        }
    ));
    assert!(matches!(
        r2,
        UpstreamRecord::Resize {
            cols: 60,
            rows: 5,
            ..
        }
    ));

    session.shutdown().await;
}

/// AppKit delivers the redraw shortcut on the main thread, which is outside the Tokio runtime.
#[tokio::test]
async fn redraw_works_from_a_thread_outside_the_runtime() {
    let (session, pane, _down_tx, mut up_rx, mut dec) = setup_controlled_pane(60, 5).await;

    let ui_pane = Arc::clone(&pane);
    let triggered = std::thread::scope(|scope| scope.spawn(|| ui_pane.trigger_redraw()).join())
        .expect("redraw must not panic outside the runtime");
    assert!(triggered);

    for expected_rows in [4, 5] {
        let record = next_upstream(&mut up_rx, &mut dec).await;
        assert!(
            matches!(record, UpstreamRecord::Resize { cols: 60, rows, .. } if rows == expected_rows),
            "expected {expected_rows} rows, got {record:?}"
        );
    }

    session.shutdown().await;
}

#[tokio::test]
async fn bracketed_paste_mouse_reporting_image_paste_and_file_upload_flow() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_controlled_pane(80, 24).await;

    // Enable DEC 2004 bracketed paste + SGR button mouse reporting.
    feed_and_wait(&down_tx, &pane, b"\x1b[?2004h\x1b[?1002h\x1b[?1006h").await;

    let typed = pane.subscribe_typed();
    assert_eq!(*typed.borrow(), 0, "program output is not typing");

    // Paste CJK multiline text -> wrapped in ESC[200~ ... ESC[201~ with \r normalization.
    let sent = pane.paste_text("你好\nworld");
    assert!(sent > 0);
    assert_eq!(*typed.borrow(), 1);
    let rec = next_upstream(&mut up_rx, &mut dec).await;
    assert!(matches!(
        rec,
        UpstreamRecord::Input { ref data, .. } if data == "\x1b[200~你好\rworld\x1b[201~".as_bytes()
    ));

    // Mouse press reports SGR 1006 directly to PTY and ends the local selection; Shift+click stays local.
    pane.select_viewport_range(0, 0, 3, 0, false);
    let mouse_out = pane.handle_mouse_event(&MouseInput {
        action: MouseAction::Press,
        button: Some(MouseButton::Left),
        mods: KeyMods::NONE,
        x: 17.0,
        y: 33.0,
        cell_width: 8.0,
        cell_height: 16.0,
        track_last_cell: true,
    });
    assert_eq!(
        mouse_out,
        MouseRouteOutcome::ReportToPty(b"\x1b[<0;3;3M".to_vec())
    );
    assert!(!pane.has_selection());
    let mouse_rec = next_upstream(&mut up_rx, &mut dec).await;
    assert!(matches!(
        mouse_rec,
        UpstreamRecord::Input { ref data, .. } if data == b"\x1b[<0;3;3M"
    ));
    assert_eq!(*typed.borrow(), 1, "a mouse report is not typing");

    let shift_out = pane.handle_mouse_event(&MouseInput {
        action: MouseAction::Press,
        button: Some(MouseButton::Left),
        mods: KeyMods::SHIFT,
        x: 17.0,
        y: 33.0,
        cell_width: 8.0,
        cell_height: 16.0,
        track_last_cell: true,
    });
    assert_eq!(shift_out, MouseRouteOutcome::HandleLocally);

    // Image paste emits UpstreamRecord::Image.
    let png = b"\x89PNG\r\n\x1a\n1234";
    let paste_id = pane.paste_image_now(TerminalImageType::Png, png).unwrap();
    let img_rec = next_upstream(&mut up_rx, &mut dec).await;
    assert!(
        matches!(
            img_rec,
            UpstreamRecord::Image {
                paste_id: id,
                epoch: 7,
                seq: 3,
                last: true,
                bracketed: true,
                ..
            } if id == paste_id
        ),
        "chunks go on with the sequence of the paste and the mouse report: {img_rec:?}"
    );

    // File upload emits UpstreamRecord::FileUpload; DownstreamRecord::FileUploaded(Done) pastes the escaped POSIX path.
    let upload_id = pane.upload_file("my shot.png", b"data", true).unwrap();
    let upload_rec = next_upstream(&mut up_rx, &mut dec).await;
    assert!(matches!(
        upload_rec,
        UpstreamRecord::FileUpload {
            paste_id: id,
            ref name,
            ..
        } if id == upload_id && name == "my shot.png"
    ));

    down_tx
        .send(
            encode_downstream(&DownstreamRecord::FileUploaded {
                mount_id: 1,
                paste_id: upload_id,
                status: FileUploadStatus::Done {
                    path: String::from("/tmp/remote dir/my shot.png"),
                },
            })
            .unwrap(),
        )
        .unwrap();

    let inserted = next_upstream(&mut up_rx, &mut dec).await;
    assert!(matches!(
        inserted,
        UpstreamRecord::Input { ref data, .. } if data == b"\x1b[200~'/tmp/remote dir/my shot.png'\x1b[201~"
    ));

    session.shutdown().await;
}

#[tokio::test]
async fn a_dropped_file_waits_for_control_and_is_refused_without_it() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_taking_pane(80, 24).await;
    let upload_id = pane.upload_file("shot.png", b"data", true).unwrap();
    down_tx
        .send(control(9, TakeResult::Taken, ControlOwner::SelfOwned))
        .unwrap();
    let epoch = loop {
        if let UpstreamRecord::FileUpload {
            paste_id, epoch, ..
        } = next_upstream(&mut up_rx, &mut dec).await
        {
            assert_eq!(paste_id, upload_id);
            break epoch;
        }
    };
    assert_eq!(epoch, 9, "the file belongs to the control this pane got");
    session.shutdown().await;

    let (session, pane, down_tx, _up_rx, _dec) = setup_taking_pane(80, 24).await;
    let refused_id = pane.upload_file("shot.png", b"data", true).unwrap();
    assert_eq!(pane.take_upload_receipts(), []);
    let other = ControlOwner::Other {
        holder: ControlHolder::Computer,
        same_device: false,
    };
    down_tx
        .send(control(9, TakeResult::Conflict, other))
        .unwrap();
    let receipts = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let receipts = pane.take_upload_receipts();
            if !receipts.is_empty() {
                break receipts;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("a file that cannot be sent says so");
    assert_eq!(
        receipts,
        [UploadReceipt::File {
            paste_id: refused_id,
            status: FileUploadStatus::Rejected,
        }]
    );
    session.shutdown().await;
}

#[tokio::test]
async fn a_cancelled_paste_does_not_send_when_control_arrives() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_taking_pane(80, 24).await;
    tokio::select! {
        biased;
        _ = pane.paste_image(TerminalImageType::Png, vec![1], true, Duration::from_secs(5)) => {
            panic!("paste completed before control arrived");
        }
        () = std::future::ready(()) => {}
    }
    pane.send_text("next");
    down_tx
        .send(control(9, TakeResult::Taken, ControlOwner::SelfOwned))
        .unwrap();
    // A subsequent upload is a barrier on the same lane. The cancelled image
    // must never take the sequence number reserved for this new request.
    let expected = pane.paste_image_now(TerminalImageType::Png, &[2]).unwrap();
    loop {
        if let UpstreamRecord::Image { paste_id, .. } = next_upstream(&mut up_rx, &mut dec).await {
            assert_eq!(paste_id, expected);
            break;
        }
    }
    session.shutdown().await;
}

#[tokio::test]
async fn an_image_waits_for_control_and_is_refused_without_it() {
    let png = b"\x89PNG\r\n\x1a\n1234";
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_taking_pane(80, 24).await;
    let paste_id = pane.paste_image_now(TerminalImageType::Png, png).unwrap();
    pane.send_text("a");
    down_tx
        .send(control(9, TakeResult::Taken, ControlOwner::SelfOwned))
        .unwrap();
    let mut seen = Vec::new();
    while seen.len() < 2 {
        match next_upstream(&mut up_rx, &mut dec).await {
            UpstreamRecord::Input { epoch, seq, .. } => seen.push((epoch, seq, None)),
            UpstreamRecord::Image {
                epoch,
                seq,
                paste_id,
                ..
            } => seen.push((epoch, seq, Some(paste_id))),
            _ => {}
        }
    }
    assert_eq!(seen, [(9, 1, None), (9, 2, Some(paste_id))]);
    session.shutdown().await;

    let (session, pane, down_tx, _up_rx, _dec) = setup_taking_pane(80, 24).await;
    let refused = {
        let pane = Arc::clone(&pane);
        tokio::spawn(async move {
            pane.paste_image(
                TerminalImageType::Png,
                png.to_vec(),
                true,
                Duration::from_secs(5),
            )
            .await
        })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    let other = ControlOwner::Other {
        holder: ControlHolder::Computer,
        same_device: false,
    };
    down_tx
        .send(control(9, TakeResult::Conflict, other))
        .unwrap();
    assert_eq!(refused.await.unwrap().unwrap(), PasteResult::Rejected);
    session.shutdown().await;
}

/// A drag along the text the user sees selects that text while the view rests between two rows.
#[tokio::test]
async fn a_drag_selects_the_drawn_row_during_sub_row_scrolling() {
    let (_session, pane, down_tx, _up_rx, _dec) = setup_controlled_pane(60, 5).await;
    let mut lines = Vec::new();
    for i in 0..15 {
        lines.extend_from_slice(format!("hist-{i:02}\r\n").as_bytes());
    }
    feed_and_wait(&down_tx, &pane, &lines).await;

    // 2.75 rows up: the 16 pt rows are drawn 12 pt lower, below the last 12 pt of the row above.
    let _ = pane.handle_wheel(&trackpad(WheelPhase::Changed, 44.0), POINTER);
    let snap = pane.apply_pending_scroll();
    assert_eq!((snap.rows_from_bottom, snap.sub_row), (2, 0.75));
    let top = pane.grid_text().unwrap().lines;
    assert_eq!(top[..2], ["hist-09", "hist-10"]);

    let drag = |y: f32| {
        let from = pane.grid_point(1.0, y, POINTER.cell);
        let to = pane.grid_point(6.5 * 8.0, y, POINTER.cell);
        pane.begin_selection(from.col, from.row, SelectionMode::Char);
        pane.update_selection(to.col, to.row);
        assert!(pane.finish_selection());
        pane.selected_text().unwrap()
    };
    // The visible part of the row above, then the first and last points of two whole rows.
    for (y, text) in [
        (0.0, "hist-08"),
        (11.5, "hist-08"),
        (12.5, "hist-09"),
        (27.5, "hist-09"),
        (28.5, "hist-10"),
        (43.5, "hist-10"),
    ] {
        assert_eq!(drag(y), text, "y = {y}");
    }

    // At the live bottom nothing is shifted.
    let _ = pane.scroll_to_bottom();
    assert_eq!(drag(0.5), "hist-11");
    assert_eq!(drag(16.5), "hist-12");
}

const POINTER: WheelPointer = WheelPointer {
    x: 10.0,
    y: 10.0,
    cell: sigo_terminal_client::CellPoints {
        width: 8.0,
        height: 16.0,
    },
};

fn trackpad(phase: WheelPhase, y: f64) -> WheelInput {
    WheelInput {
        delta: WheelDelta::Pixels { x: 0.0, y },
        phase,
        mods: KeyMods::NONE,
    }
}

/// Collects every upstream record that arrives within `wait`.
async fn drain_upstream(
    rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    dec: &mut RecordDecoder<UpstreamRecord>,
    wait: Duration,
) -> Vec<UpstreamRecord> {
    let mut out = Vec::new();
    while let Ok(Some(chunk)) = tokio::time::timeout(wait, rx.recv()).await {
        out.extend(dec.push(&chunk).unwrap());
    }
    out
}

fn input_bytes(records: &[UpstreamRecord]) -> Vec<u8> {
    records
        .iter()
        .filter_map(|r| match r {
            UpstreamRecord::Input { data, .. } => Some(data.clone()),
            _ => None,
        })
        .flatten()
        .collect()
}

#[tokio::test]
async fn the_published_view_model_counts_the_input_just_sent() {
    let (session, pane, _down_tx, _up_rx, _dec) = setup_controlled_pane(80, 24).await;
    let before = pane.view_model().input_bytes;
    assert_eq!(pane.send_text("abc"), 3);
    assert_eq!(pane.view_model().input_bytes, before + 3);
    session.shutdown().await;
}

#[tokio::test]
async fn trackpad_wheel_over_a_mouse_tracking_program_reports_rows_travelled() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_controlled_pane(80, 24).await;
    feed_and_wait(&down_tx, &pane, b"\x1b[?1000h\x1b[?1006h").await;

    let _ = pane.handle_wheel(&trackpad(WheelPhase::Began, 0.0), POINTER);
    for _ in 0..10 {
        let _ = pane.handle_wheel(&trackpad(WheelPhase::Changed, 8.0), POINTER);
    }
    // Lifting the fingers carries no delta and must not report a reversed wheel step.
    let _ = pane.handle_wheel(&trackpad(WheelPhase::Ended, 0.0), POINTER);
    for _ in 0..2 {
        let _ = pane.handle_wheel(&trackpad(WheelPhase::Changed, -8.0), POINTER);
    }

    let records = drain_upstream(&mut up_rx, &mut dec, Duration::from_millis(150)).await;
    let wheel_up = b"\x1b[<64;2;1M";
    let wheel_down = b"\x1b[<65;2;1M";
    let mut expected = wheel_up.repeat(5);
    expected.extend_from_slice(wheel_down);
    assert_eq!(input_bytes(&records), expected);
    assert!(pane.scrollback_snapshot().at_bottom);

    session.shutdown().await;
}

async fn lose_control_to_phone(down_tx: &mpsc::UnboundedSender<Vec<u8>>, pane: &TerminalPane) {
    down_tx
        .send(
            encode_downstream(&DownstreamRecord::Control {
                mount_id: 1,
                epoch: 8,
                take_id: 0,
                take: TakeResult::None,
                grid: None,
                owner: ControlOwner::Other {
                    holder: ControlHolder::Device {
                        name: Some(String::from("iPhone")),
                    },
                    same_device: false,
                },
                viewers: vec![],
            })
            .unwrap(),
        )
        .unwrap();
    let mut vm_rx = pane.subscribe_view_model();
    tokio::time::timeout(Duration::from_secs(2), async {
        while vm_rx.borrow().control_state != sigo_terminal_client::ControlPhase::Observing {
            vm_rx.changed().await.unwrap();
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn wheel_after_a_press_that_takes_control_follows_the_press() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_controlled_pane(80, 24).await;
    feed_and_wait(&down_tx, &pane, b"\x1b[?1000h\x1b[?1006h").await;
    lose_control_to_phone(&down_tx, &pane).await;

    // Pressing the screen takes control; the wheel right after it queues behind the take.
    let _ = pane.handle_mouse_event(&MouseInput {
        action: MouseAction::Press,
        button: Some(MouseButton::Left),
        mods: KeyMods::NONE,
        x: 10.0,
        y: 10.0,
        cell_width: 8.0,
        cell_height: 16.0,
        track_last_cell: true,
    });
    assert_eq!(
        pane.handle_wheel(&trackpad(WheelPhase::Changed, 16.0), POINTER),
        WheelMotion::Report { cols: 0, rows: 1 }
    );
    let take = next_upstream(&mut up_rx, &mut dec).await;
    let UpstreamRecord::Take { take_id, .. } = take else {
        panic!("expected a take, got {take:?}");
    };
    down_tx
        .send(
            encode_downstream(&DownstreamRecord::Control {
                mount_id: 1,
                epoch: 9,
                take_id,
                take: TakeResult::Taken,
                grid: Some(TerminalGrid { cols: 80, rows: 24 }),
                owner: ControlOwner::SelfOwned,
                viewers: vec![],
            })
            .unwrap(),
        )
        .unwrap();
    let records = drain_upstream(&mut up_rx, &mut dec, Duration::from_millis(200)).await;
    assert_eq!(input_bytes(&records), b"\x1b[<0;2;1M\x1b[<64;2;1M");

    session.shutdown().await;
}

#[tokio::test]
async fn observing_wheel_scrolls_local_history_and_never_takes_control() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_controlled_pane(40, 5).await;
    let mut history = Vec::new();
    for i in 0..30 {
        history.extend_from_slice(format!("row-{i:02}\r\n").as_bytes());
    }
    history.extend_from_slice(b"\x1b[?1000h\x1b[?1006h");
    feed_and_wait(&down_tx, &pane, &history).await;
    lose_control_to_phone(&down_tx, &pane).await;

    let motion = pane.handle_wheel(&trackpad(WheelPhase::Changed, 48.0), POINTER);
    assert_eq!(motion, WheelMotion::Scroll { rows: 3.0 });
    assert_eq!(pane.apply_pending_scroll().rows_from_bottom, 3);

    let records = drain_upstream(&mut up_rx, &mut dec, Duration::from_millis(150)).await;
    assert!(records.is_empty(), "scrolling sent {records:?}");
    assert_eq!(
        pane.view_model().control_state,
        sigo_terminal_client::ControlPhase::Observing
    );

    session.shutdown().await;
}

#[tokio::test]
async fn alternate_screen_wheel_sends_cursor_keys_only_while_alternate_scroll_is_on() {
    let (session, pane, down_tx, mut up_rx, mut dec) = setup_controlled_pane(80, 24).await;
    feed_and_wait(&down_tx, &pane, b"\x1b[?1049h\x1b[?1h").await;

    assert_eq!(
        pane.handle_wheel(&trackpad(WheelPhase::Changed, 32.0), POINTER),
        WheelMotion::CursorKeys { rows: 2 }
    );
    let records = drain_upstream(&mut up_rx, &mut dec, Duration::from_millis(150)).await;
    assert_eq!(input_bytes(&records), b"\x1bOA\x1bOA");

    feed_and_wait(&down_tx, &pane, b"\x1b[?1007l").await;
    assert_eq!(
        pane.handle_wheel(&trackpad(WheelPhase::Changed, 32.0), POINTER),
        WheelMotion::None
    );
    assert_eq!(
        drain_upstream(&mut up_rx, &mut dec, Duration::from_millis(150)).await,
        Vec::<UpstreamRecord>::new()
    );

    session.shutdown().await;
}

#[tokio::test]
async fn typing_discards_wheel_scroll_not_yet_rendered() {
    let (session, pane, down_tx, _up_rx, _dec) = setup_controlled_pane(40, 5).await;
    let mut history = Vec::new();
    for i in 0..30 {
        history.extend_from_slice(format!("row-{i:02}\r\n").as_bytes());
    }
    feed_and_wait(&down_tx, &pane, &history).await;

    let _ = pane.handle_wheel(&trackpad(WheelPhase::Changed, 64.0), POINTER);
    let _ = pane.send_text("x");
    let snap = pane.apply_pending_scroll();
    assert!(snap.at_bottom);
    assert!(snap.follow_bottom);

    session.shutdown().await;
}

fn numbered_lines(count: usize) -> Vec<u8> {
    (0..count)
        .flat_map(|i| format!("row-{i:05}\r\n").into_bytes())
        .collect()
}

#[tokio::test]
async fn top_of_history_reports_the_earliest_output_until_the_view_leaves_it() {
    let (session, pane, down_tx, _up_rx, _dec) = setup_controlled_pane(40, 5).await;

    // Without scrollable history the top is also the bottom.
    feed_and_wait(&down_tx, &pane, b"hello\r\n").await;
    let _ = pane.scroll_to_top();
    assert_eq!(pane.view_model().history_boundary, None);

    feed_and_wait(&down_tx, &pane, &numbered_lines(30)).await;
    assert_eq!(pane.view_model().history_boundary, None);
    let _ = pane.scroll_to_top();
    assert_eq!(
        pane.view_model().history_boundary,
        Some(HistoryBoundary::Earliest)
    );

    let _ = pane.handle_wheel(&trackpad(WheelPhase::Changed, -32.0), POINTER);
    let _ = pane.apply_pending_scroll();
    assert_eq!(pane.view_model().history_boundary, None);
    let _ = pane.handle_wheel(&trackpad(WheelPhase::Changed, 32.0), POINTER);
    let _ = pane.apply_pending_scroll();
    assert_eq!(
        pane.view_model().history_boundary,
        Some(HistoryBoundary::Earliest)
    );

    // A full-screen program has no history of its own; leaving it restores the main screen.
    feed_and_wait(&down_tx, &pane, b"\x1b[?1049h").await;
    assert_eq!(pane.view_model().history_boundary, None);
    assert!(pane.view_model().at_bottom);

    session.shutdown().await;
}

#[tokio::test]
async fn top_of_history_reports_output_dropped_past_the_retention_limit() {
    let (session, pane, down_tx, _up_rx, _dec) = setup_controlled_pane(40, 5).await;
    feed_and_wait(&down_tx, &pane, &numbered_lines(30)).await;
    let _ = pane.scroll_to_top();
    assert_eq!(
        pane.view_model().history_boundary,
        Some(HistoryBoundary::Earliest)
    );

    // Lines dropped while the user reads the top change the notice without another scroll.
    for _ in 0..12 {
        feed_and_wait(&down_tx, &pane, &numbered_lines(1_000)).await;
    }
    assert_eq!(
        pane.view_model().history_boundary,
        Some(HistoryBoundary::Trimmed)
    );

    // Clearing the scrollback starts a new history.
    feed_and_wait(&down_tx, &pane, b"\x1b[3J").await;
    feed_and_wait(&down_tx, &pane, &numbered_lines(30)).await;
    let _ = pane.scroll_to_top();
    assert_eq!(
        pane.view_model().history_boundary,
        Some(HistoryBoundary::Earliest)
    );

    session.shutdown().await;
}

#[tokio::test]
async fn new_output_refreshes_an_open_search_without_moving_the_view() {
    let (session, pane, down_tx, _up_rx, _dec) = setup_controlled_pane(40, 5).await;
    feed_and_wait(&down_tx, &pane, b"error one\r\n").await;
    feed_and_wait(&down_tx, &pane, &numbered_lines(20)).await;
    feed_and_wait(&down_tx, &pane, b"error two\r\n").await;
    feed_and_wait(&down_tx, &pane, &numbered_lines(20)).await;
    let _ = pane.set_search_query("error", false).unwrap();
    assert_eq!(pane.search_next().active_index_1based, 2);
    let offset = pane.scrollback_snapshot().viewport_offset;

    let mut updates = pane.subscribe_view_model();
    feed_and_wait(&down_tx, &pane, b"error three\r\n").await;
    tokio::time::timeout(
        Duration::from_secs(5),
        updates.wait_for(|view| view.search.total_matches == 3),
    )
    .await
    .expect("the count follows the output")
    .unwrap();
    assert_eq!(pane.search_snapshot().active_index_1based, 2);
    assert_eq!(pane.scrollback_snapshot().viewport_offset, offset);

    session.shutdown().await;
}
