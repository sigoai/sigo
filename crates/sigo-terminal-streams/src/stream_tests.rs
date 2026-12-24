use std::time::Duration;

use super::*;

/// How long a burst from core has waited for the first mount; `None` when it still waits.
async fn waited(stream: &SharedTerminalStream, incoming: usize) -> Option<Duration> {
    let started = tokio::time::Instant::now();
    let deadline = started + Duration::from_secs(5);
    tokio::time::timeout(
        Duration::from_secs(1),
        stream.keep_for_first_reader(incoming, deadline),
    )
    .await
    .ok()
    .map(|()| started.elapsed())
}

fn stream(first_reader: Option<u64>) -> SharedTerminalStream {
    let mut ring = ResumeRing::new(RESUME_RING_CAPACITY);
    ring.append_data(&vec![b'x'; RESUME_RING_CAPACITY]);
    SharedTerminalStream {
        stream_id: String::new(),
        resume_scope: String::new(),
        reference: TerminalReference {
            environment_id: "environment".to_owned(),
            core_id: "core".to_owned(),
            address: "t1".to_owned(),
        },
        socket_path: PathBuf::new(),
        machine: None,
        state: StdMutex::new(StreamInnerState {
            ring,
            closed: false,
            end_reason: None,
            pty_pid: None,
            pty_created_ms: 0,
            cols: 80,
            rows: 24,
            observe_channel_id: 0,
            features: AttachFeatures::default(),
            active_viewers: 1,
            last_core_rx_at: None,
        }),
        data_notify: Arc::new(Notify::new()),
        reader_stop_tx: Mutex::new(None),
        reader_handle: Mutex::new(None),
        detach_timer: StdMutex::new(None),
        first_reader: watch::Sender::new(first_reader),
    }
}

#[tokio::test(start_paused = true)]
async fn a_full_ring_waits_until_the_first_mount_has_read_what_the_next_bytes_replace() {
    let stream = stream(Some(0));
    assert_eq!(waited(&stream, 100).await, None);
    stream.first_reader.send_replace(Some(99));
    assert_eq!(waited(&stream, 100).await, None);
    stream.first_reader.send_replace(Some(100));
    assert_eq!(waited(&stream, 100).await, Some(Duration::ZERO));
}

#[tokio::test(start_paused = true)]
async fn nothing_waits_without_a_first_mount_or_after_the_deadline() {
    assert_eq!(waited(&stream(None), 100).await, Some(Duration::ZERO));
    let stream = stream(Some(0));
    let now = tokio::time::Instant::now();
    stream
        .keep_for_first_reader(100, now + Duration::from_secs(5))
        .await;
    assert_eq!(now.elapsed(), Duration::from_secs(5));
}
