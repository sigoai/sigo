//! Owned Tokio runtime, panic log hook, and structured concurrency root for `sigo-native`
//! (ADR-0082, ADR-0087 §3).

use sigo_types::sync::MutexExt;
use std::fmt::Write as _;
use std::fs::OpenOptions;
use std::future::Future;
use std::io::Write as _;
use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use tokio::runtime::{Builder, Handle, Runtime};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::state::ShellError;

static PANIC_HOOK_INSTALLED: OnceLock<()> = OnceLock::new();

/// Resolves the Desktop panic log file path (`SIGO_STATE_DIR/logs/desktop-panic.log` when
/// `SIGO_STATE_DIR` is set, otherwise `~/Library/Logs/Sigo/desktop-panic.log` on macOS).
#[must_use]
pub fn resolve_panic_log_path() -> PathBuf {
    if let Some(state_dir) = std::env::var_os("SIGO_STATE_DIR")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
    {
        return state_dir.join("logs").join("desktop-panic.log");
    }
    if let Some(home) = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
    {
        #[cfg(target_os = "macos")]
        {
            return home
                .join("Library")
                .join("Logs")
                .join("Sigo")
                .join("desktop-panic.log");
        }
        #[cfg(not(target_os = "macos"))]
        {
            return home.join(".sigo").join("logs").join("desktop-panic.log");
        }
    }
    std::env::temp_dir().join("sigo-desktop-panic.log")
}

fn format_panic_record(
    timestamp_ms: u128,
    thread_name: &str,
    location: Option<(&str, u32, u32)>,
    payload: &str,
) -> String {
    let mut line = String::with_capacity(128 + payload.len());
    let _ = writeln!(line, "[{timestamp_ms}ms] panic in thread '{thread_name}'");
    if let Some((file, line_no, col_no)) = location {
        let _ = writeln!(line, "  location: {file}:{line_no}:{col_no}");
    } else {
        let _ = writeln!(line, "  location: <unknown>");
    }
    let _ = writeln!(line, "  payload: {payload}");
    line
}

fn extract_panic_payload(info: &PanicHookInfo<'_>) -> String {
    if let Some(msg) = info.payload().downcast_ref::<&str>() {
        (*msg).to_owned()
    } else if let Some(msg) = info.payload().downcast_ref::<String>() {
        msg.clone()
    } else {
        String::from("<non-string panic payload>")
    }
}

fn append_panic_record(path: &Path, record: &str) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
        }
    }
    let mut options = OpenOptions::new();
    let _ = options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        let _ = options.mode(0o600);
    }
    if let Ok(mut file) = options.open(path) {
        let _ = file.write_all(record.as_bytes());
        let _ = file.flush();
    }
}

/// Installs an idempotent panic hook that writes timestamp, thread, location, and payload to the
/// app panic log and stderr before delegating to the previous hook / aborting (ADR-0087 §3).
pub fn install_panic_hook() {
    let () = PANIC_HOOK_INSTALLED.get_or_init(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let timestamp_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_millis());
            let current = std::thread::current();
            let thread_name = current.name().unwrap_or("<unnamed>");
            let location = info
                .location()
                .map(|loc| (loc.file(), loc.line(), loc.column()));
            let payload = extract_panic_payload(info);
            let record = format_panic_record(timestamp_ms, thread_name, location, &payload);
            let log_path = resolve_panic_log_path();
            append_panic_record(&log_path, &record);
            let _ = std::io::stderr().write_all(record.as_bytes());
            let _ = std::io::stderr().flush();
            previous(info);
        }));
    });
}

/// Starts `<state_dir>/logs/desktop.log`. Warnings and errors also go to NSH, which shows them in
/// the `nsh run` terminal.
fn init_logging(state_dir: &Path) -> Option<sigo_host_core::DesktopLogGuard> {
    match sigo_host_core::init_desktop_logging(state_dir, forward_to_nsh) {
        Ok(guard) => Some(guard),
        Err(error) => {
            tracing::warn!(%error, state_dir = %state_dir.display(), "could not open desktop.log");
            None
        }
    }
}

/// NSH reads the `log` facade.
fn forward_to_nsh(level: tracing::Level, target: &str, message: &str) {
    let level = if level == tracing::Level::ERROR {
        log::Level::Error
    } else {
        log::Level::Warn
    };
    log::log!(target: target, level, "{message}");
}

/// Cloneable handle for spawning tracked tasks onto [`ShellRuntime`]
/// (ADR-0082 structured concurrency).
#[derive(Clone)]
pub struct RuntimeSpawner {
    handle: Handle,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

impl RuntimeSpawner {
    /// Returns the shared shutdown cancellation token.
    #[must_use]
    pub fn shutdown_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    /// Spawns a tracked async task on the owned Tokio runtime.
    pub fn spawn_tracked<F>(&self, future: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        drop(self.tracker.spawn_on(future, &self.handle));
    }
}

/// Process-scoped Tokio runtime owned by the `sigo-native` composition root.
///
/// All background tasks are tracked with `TaskTracker` and cancelled via `CancellationToken` on
/// shutdown (ADR-0082: no detached `tokio::spawn`).
pub struct ShellRuntime {
    runtime: Runtime,
    log: Mutex<Option<sigo_host_core::DesktopLogGuard>>,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

impl ShellRuntime {
    /// Builds a dedicated multi-threaded Tokio runtime for desktop client work.
    pub fn new() -> Result<Self, ShellError> {
        let runtime = Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("sigo-native-rt")
            .enable_all()
            .build()
            .map_err(|err| ShellError::RuntimeInit(err.to_string()))?;
        tracing::debug!("initialized sigo-native Tokio runtime");
        Ok(Self {
            runtime,
            log: Mutex::default(),
            tracker: TaskTracker::new(),
            shutdown: CancellationToken::new(),
        })
    }

    pub(crate) fn start_logging(&self, state_dir: &Path) {
        *self.log.lock_unpoisoned() = init_logging(state_dir);
    }

    /// Returns a handle to the owned Tokio runtime.
    pub fn handle(&self) -> Handle {
        self.runtime.handle().clone()
    }

    /// Returns a cloneable tracked spawner bound to this runtime's `TaskTracker` and `CancellationToken`.
    #[must_use]
    pub fn spawner(&self) -> RuntimeSpawner {
        RuntimeSpawner {
            handle: self.runtime.handle().clone(),
            tracker: self.tracker.clone(),
            shutdown: self.shutdown.clone(),
        }
    }

    /// Returns the shared shutdown cancellation token.
    pub fn shutdown_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    /// Spawns a tracked task on the owned runtime (ADR-0082 structured concurrency).
    pub fn spawn_tracked<F>(&self, future: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        drop(self.tracker.spawn_on(future, self.runtime.handle()));
    }

    /// Runs a tracked async task on the owned Tokio runtime and awaits its output without
    /// blocking the caller's thread (safe to `.await` from NSH's non-Tokio engine executor).
    pub async fn run_tracked<F, T>(&self, future: F) -> Result<T, ShellError>
    where
        F: Future<Output = T> + Send + 'static,
        T: Send + 'static,
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.spawn_tracked(async move {
            let _ = tx.send(future.await);
        });
        rx.await
            .map_err(|_| ShellError::Workbench(String::from("runtime task cancelled")))
    }

    /// Cancels all tracked tasks and marks the tracker closed.
    pub fn request_shutdown(&self) {
        self.shutdown.cancel();
        self.tracker.close();
    }

    pub(crate) async fn flush_logging(&self) {
        let guard = self.log.lock_unpoisoned().take();
        // Closing the subscriber joins its disk writer, which may still be rotating a file.
        let worker = crate::worker::Worker::new("sigo-log-shutdown", 1);
        let _ = worker.run(move || drop(guard)).await;
    }
}

impl Drop for ShellRuntime {
    fn drop(&mut self) {
        self.request_shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panic_record_formats_and_appends_to_log_file() {
        let dir = std::env::temp_dir().join(format!("sigo-panic-log-{}", uuid::Uuid::new_v4()));
        let log_path = dir.join("logs").join("desktop-panic.log");
        let record = format_panic_record(
            1_700_000_000_123,
            "sigo-main",
            Some(("apps/desktop/ext/sigo-native/src/lib.rs", 42, 9)),
            "invariant violated",
        );
        append_panic_record(&log_path, &record);

        let written = std::fs::read_to_string(&log_path).expect("panic log written");
        assert!(written.contains("[1700000000123ms] panic in thread 'sigo-main'"));
        assert!(written.contains("location: apps/desktop/ext/sigo-native/src/lib.rs:42:9"));
        assert!(written.contains("payload: invariant violated"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&log_path)
                .expect("log metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn run_tracked_resolves_future_on_owned_tokio_runtime() {
        let runtime = ShellRuntime::new().expect("runtime");
        let value = runtime
            .handle()
            .block_on(runtime.run_tracked(async { 123_u32 }))
            .expect("tracked result");
        assert_eq!(value, 123);
    }
}
