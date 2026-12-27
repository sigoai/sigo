//! Black-box contract tests for the `TerminalStreams` public facade with a fake host port.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_environment_store::EnvironmentStore;
use sigo_terminal_streams::{
    Config, CoreHostPort, PowerSignal, TerminalStreams, resolve_local_environment_id,
};
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio::sync::watch;

struct FakeCoreHostPort {
    sockets: Vec<PathBuf>,
    suspended: bool,
    power: watch::Sender<PowerSignal>,
    events: std::sync::Mutex<Vec<String>>,
}

impl FakeCoreHostPort {
    fn new(suspended: bool) -> Self {
        let (power, _) = watch::channel(PowerSignal {
            suspended,
            revision: 0,
        });
        Self {
            sockets: Vec::new(),
            suspended,
            power,
            events: std::sync::Mutex::new(Vec::new()),
        }
    }
}

impl CoreHostPort for FakeCoreHostPort {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        self.sockets.clone()
    }
    fn is_suspended(&self) -> bool {
        self.suspended
    }
    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        self.power.subscribe()
    }
    fn log_connected(&self, _sockets: &[PathBuf]) {}
    fn log_unreachable(
        &self,
        _sockets: &[PathBuf],
        stage: &'static str,
        code: &str,
        _elapsed_ms: Option<u32>,
    ) {
        self.events.lock().unwrap().push(format!("{stage}:{code}"));
    }
    fn notify_core_lost(&self, stage: &str, code: &str) {
        self.events
            .lock()
            .unwrap()
            .push(format!("lost:{stage}:{code}"));
    }
}

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[tokio::test]
async fn local_environment_id_reads_host_environment_sqlite_without_creating_files() {
    let state = temp_state_dir("sigo-ts-env");
    let store = EnvironmentStore::new(&state);
    let created = store.load_or_create_environment_id().await.unwrap();
    let clock = FakeClock::new(UnixMs(1_735_000_000_000));
    assert_eq!(clock.now(), UnixMs(1_735_000_000_000));
    let port: Arc<dyn CoreHostPort> = Arc::new(FakeCoreHostPort::new(false));
    let streams = TerminalStreams::new(Config::new(state.clone()), port);
    assert_eq!(
        streams.local_environment_id().await.as_str(),
        created.as_str()
    );
    assert_eq!(
        resolve_local_environment_id(&state).await.as_str(),
        created.as_str()
    );
    assert!(state.join("environment.sqlite").exists());
    let _ = std::fs::remove_dir_all(&state);
}

#[tokio::test]
async fn blocked_machines_and_clean_shutdown_keep_state_isolated() {
    let state = temp_state_dir("sigo-ts-close");
    let port: Arc<dyn CoreHostPort> = Arc::new(FakeCoreHostPort::new(false));
    let streams = TerminalStreams::new(Config::new(state.clone()), port);
    streams.set_blocked_machines(
        &"host-1".parse().unwrap(),
        HashSet::from(["impostor".to_owned()]),
    );
    assert!(streams.is_machine_blocked(&"host-1".parse().unwrap(), "impostor"));
    assert!(!streams.is_machine_blocked(&"host-1".parse().unwrap(), "other"));
    assert!(!streams.is_machine_blocked(&"host-2".parse().unwrap(), "impostor"));
    streams.set_blocked_machines(&"host-1".parse().unwrap(), HashSet::new());
    assert!(!streams.is_machine_blocked(&"host-1".parse().unwrap(), "impostor"));
    let mut events = streams.subscribe_events();
    assert!(
        tokio::time::timeout(Duration::from_millis(10), events.recv())
            .await
            .is_err()
    );
    streams.close_all().await;
    let _ = std::fs::remove_dir_all(&state);
}

#[cfg(unix)]
#[tokio::test]
async fn a_core_runs_when_something_listens_on_a_socket_even_without_an_answer() {
    let state = temp_state_dir("sigo-ts-runs");
    let (mute, dead) = (state.join("mute.sock"), state.join("dead.sock"));
    let listener = std::os::unix::net::UnixListener::bind(&mute).unwrap();
    drop(std::os::unix::net::UnixListener::bind(&dead).unwrap());
    let runs = async |sockets: Vec<PathBuf>| {
        let port = FakeCoreHostPort {
            sockets,
            ..FakeCoreHostPort::new(false)
        };
        TerminalStreams::new(Config::new(state.clone()), Arc::new(port))
            .is_core_running()
            .await
    };
    assert!(!runs(Vec::new()).await);
    assert!(!runs(vec![state.join("absent.sock"), dead.clone()]).await);
    // Longer than a socket address can be.
    assert!(!runs(vec![state.join("a".repeat(200))]).await);
    assert!(runs(vec![dead, mute]).await);
    drop(listener);
    let _ = std::fs::remove_dir_all(&state);
}
