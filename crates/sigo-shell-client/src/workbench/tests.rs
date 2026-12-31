use super::{Workbench, WorkbenchError};
use sigo_environment_client::{ComputerOrigin, FakeHost, ReachableComputer};
use sigo_terminal_client::{
    ClipboardPayload, InteractionError, SecureInputState, TerminalInteractionController,
    TerminalInteractionPort,
};
use std::path::PathBuf;
use std::sync::Arc;

struct TestPort;

impl TerminalInteractionPort for TestPort {
    fn read_clipboard(&self) -> ClipboardPayload {
        ClipboardPayload::Empty
    }

    fn write_clipboard_text(&self, _: &str) -> bool {
        false
    }

    fn open_external(&self, _: &str) -> Result<(), InteractionError> {
        Ok(())
    }

    fn secure_input(&self, _: bool) -> SecureInputState {
        SecureInputState::from_os(false, false)
    }
}

fn workbench(open: bool) -> Workbench {
    let interactions = TerminalInteractionController::new(None, Arc::new(TestPort), true);
    Workbench::new(PathBuf::from("/nonexistent"), interactions, open, |_| false)
}

#[tokio::test]
async fn a_remote_computers_own_core_survives_local_disconnect() {
    let host = FakeHost::connect("env-remote").await;
    let workbench = workbench(true);
    let (core, catalog) = workbench
        .layout_target(
            ReachableComputer {
                env: host.client.clone(),
                origin: ComputerOrigin::Remote,
                name: String::from("vps-tokyo"),
            },
            None,
        )
        .await
        .unwrap();
    assert_eq!(core.core_id.as_str(), "core-1");
    assert!(!core.location.is_machine());
    workbench.activate_layout_target(core, Some(catalog));
    workbench.disconnect_local().await;
    assert!(
        workbench
            .connected_core()
            .is_some_and(|core| core.env.same_client(&host.client))
    );
    host.client.shutdown().await;
}

#[tokio::test]
async fn failed_stream_start_keeps_the_connected_channel_until_disconnect() {
    let host = FakeHost::connect("env-local").await;
    let workbench = workbench(true);
    workbench.allow_local_connection(true);
    workbench.retain_for_retry(host.client.clone());
    for _ in 0..3 {
        assert!(workbench.connect_local(None).await.is_err());
        assert!(workbench.local_environment().is_none());
        assert!(workbench.has_unopened_connection().await);
    }
    assert_eq!(host.host.connects(), 1);
    assert_eq!(host.client.snapshot().generation, 1);
    workbench.disconnect_local().await;
    assert!(!host.client.snapshot().connected);
    assert!(!workbench.has_unopened_connection().await);
}

#[tokio::test]
async fn a_queued_connection_cannot_reopen_an_offline_computer() {
    let workbench = workbench(true);
    workbench.allow_local_connection(true);
    let guard = workbench.inner.connect_lock.lock().await;
    let connect = workbench.connect_local(None);
    let stop = workbench.disconnect_local();
    tokio::pin!(connect, stop);
    tokio::select! {
        biased;
        _ = &mut connect => panic!("connection ran before obtaining the lock"),
        () = &mut stop => panic!("offline teardown ran before obtaining the lock"),
        () = tokio::task::yield_now() => {}
    }
    drop(guard);
    let (result, ()) = tokio::join!(connect, stop);
    assert!(matches!(result, Err(WorkbenchError::Offline)));
    assert!(workbench.local_environment().is_none());
}

#[tokio::test(start_paused = true)]
async fn window_watcher_stops_even_when_a_stream_change_is_blocked() {
    let workbench = workbench(false);
    let stream_lock = workbench.inner.stream_lock.lock().await;
    let stop = tokio_util::sync::CancellationToken::new();
    let watcher = workbench.watch_window(stop.clone());
    tokio::pin!(watcher);
    tokio::select! {
        biased;
        () = &mut watcher => panic!("watcher ended before shutdown"),
        () = tokio::task::yield_now() => {}
    }
    workbench.window_demand().set_open(true);
    tokio::select! {
        biased;
        () = &mut watcher => panic!("watcher ended before shutdown"),
        () = tokio::task::yield_now() => {}
    }
    stop.cancel();
    tokio::time::timeout(std::time::Duration::from_secs(1), &mut watcher)
        .await
        .expect("shutdown must not wait for an unrelated stream operation");
    drop(stream_lock);
}

#[tokio::test]
async fn shutdown_waits_for_the_connection_owner_and_closes_its_client() {
    let host = FakeHost::connect("env-local").await;
    let workbench = workbench(true);
    let connecting = workbench.inner.connect_lock.lock().await;
    let shutdown = workbench.shutdown();
    tokio::pin!(shutdown);
    tokio::select! {
        biased;
        () = &mut shutdown => panic!("the shutdown did not wait for the connect"),
        () = tokio::task::yield_now() => {}
    }
    workbench.bind_environment(host.client.clone());
    drop(connecting);
    shutdown.await;
    assert!(!host.client.snapshot().connected);
    assert!(workbench.local_environment().is_none());
}

#[test]
fn pending_split_input_is_owned_by_one_workbench() {
    use sigo_types::id::PaneId;
    let first = workbench(true);
    let second = workbench(true);
    let pane = PaneId::from_static("split");
    let registration = first.layout_input().start_split(&pane);
    assert!(first.layout_input().waits(&pane));
    assert!(!second.layout_input().waits(&pane));
    drop(registration);
    assert!(!first.layout_input().waits(&pane));
}
