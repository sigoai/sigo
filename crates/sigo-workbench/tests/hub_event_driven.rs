//! Event-driven Environment projection supervisor: no periodic core rescans while waiting for
//! a local `herdr-core` socket, and immediate rescan on filesystem change or selection update.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use sigo_terminal_streams::{Config, CoreHostPort, PowerSignal, TerminalStreams};
use sigo_workbench::{
    CoreStatePort, EnvironmentProjectionHub, EnvironmentScopePort, LocalEnvironment,
};
use tokio::sync::watch;
use uuid::Uuid;

struct CountingHost {
    resolved_calls: AtomicUsize,
}

impl CoreHostPort for CountingHost {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        self.resolved_calls.fetch_add(1, Ordering::SeqCst);
        Vec::new()
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        let (tx, _) = watch::channel(PowerSignal {
            suspended: false,
            revision: 0,
        });
        tx.subscribe()
    }
    fn log_connected(&self, _sockets: &[PathBuf]) {}
    fn log_unreachable(
        &self,
        _sockets: &[PathBuf],
        _stage: &'static str,
        _code: &str,
        _elapsed_ms: Option<u32>,
    ) {
    }
    fn notify_core_lost(&self, _stage: &str, _code: &str) {}
}

struct RootsCoreState {
    root: PathBuf,
    selection_tx: watch::Sender<u64>,
}

impl CoreStatePort for RootsCoreState {
    fn selection_generation(&self) -> u64 {
        *self.selection_tx.borrow()
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_selection_changes(&self) -> watch::Receiver<u64> {
        self.selection_tx.subscribe()
    }
    fn source_roots(&self) -> Vec<PathBuf> {
        vec![self.root.clone()]
    }
}

struct TestScope;

impl EnvironmentScopePort for TestScope {
    fn local_environment(&self) -> LocalEnvironment {
        LocalEnvironment {
            id: "env-test".to_owned(),
            name: "test-env".to_owned(),
        }
    }
    fn environment_id(&self) -> String {
        "env-test".to_owned()
    }
}

fn temp_root(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sigo-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[tokio::test]
async fn supervisor_waits_event_driven_without_polling_and_rescans_on_socket_change() {
    let state_dir = temp_root("hub-event-state");
    let watched = temp_root("hub-event-root");
    let host = Arc::new(CountingHost {
        resolved_calls: AtomicUsize::new(0),
    });
    let host_port: Arc<dyn CoreHostPort> = host.clone();
    let streams = TerminalStreams::new(Config::new(state_dir.clone()), host_port);
    let (selection_tx, _) = watch::channel(0u64);
    let core_state: Arc<dyn CoreStatePort> = Arc::new(RootsCoreState {
        root: watched.clone(),
        selection_tx,
    });
    let hub = EnvironmentProjectionHub::new(core_state, Arc::new(TestScope));

    // No core is present, so subscribe returns None after starting the supervisor.
    let subscribed = hub.subscribe_with_resume(&streams, "env-test", None).await;
    assert!(subscribed.is_none());

    // Give the supervisor a moment to park on the filesystem watcher.
    tokio::time::sleep(Duration::from_millis(150)).await;
    let baseline = host.resolved_calls.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(
        host.resolved_calls.load(Ordering::SeqCst),
        baseline,
        "supervisor must not periodically rescan when waiting for a core"
    );

    // A new socket file in a watched root wakes discovery.
    std::fs::write(watched.join("core.sock"), b"").unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline {
        if host.resolved_calls.load(Ordering::SeqCst) > baseline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        host.resolved_calls.load(Ordering::SeqCst) > baseline,
        "filesystem event must trigger a core source rescan"
    );

    hub.stop().await;
    streams.close_all().await;
    let _ = std::fs::remove_dir_all(&state_dir);
    let _ = std::fs::remove_dir_all(&watched);
}
