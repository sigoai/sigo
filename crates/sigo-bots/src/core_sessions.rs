//! The local `herdr-core` sessions of the Bots service.

use std::collections::{BTreeMap, HashMap};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::FileTypeExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreSession, CoreSessionOptions};
use sigo_host_core::EnvironmentStore;

const CORE_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
pub(crate) const CORE_RPC_TIMEOUT: Duration = Duration::from_secs(15);

/// Open sessions, made when they are first needed and again after a core went away.
pub(crate) struct CoreSessions {
    state_dir: PathBuf,
    open: tokio::sync::Mutex<HashMap<PathBuf, CoreSession>>,
}

impl CoreSessions {
    pub(crate) fn new(state_dir: PathBuf) -> Self {
        Self {
            state_dir,
            open: tokio::sync::Mutex::default(),
        }
    }

    /// The core that new terminals go to: the first one that answers.
    pub(crate) async fn first(&self) -> Option<CoreSession> {
        self.matching(|_| true).await
    }

    pub(crate) async fn with_id(&self, core_id: &str) -> Option<CoreSession> {
        self.matching(|session| session.core_id() == core_id).await
    }

    async fn matching(&self, wanted: impl Fn(&CoreSession) -> bool) -> Option<CoreSession> {
        let mut open = self.open.lock().await;
        for socket in discover_core_sockets(&self.state_dir) {
            let session = match open.get(&socket).filter(|session| session.is_open()) {
                Some(session) => session.clone(),
                None => match connect_core(&socket).await {
                    Ok(session) => {
                        open.insert(socket, session.clone());
                        session
                    }
                    Err(error) => {
                        tracing::debug!(%error, "A local core cannot be reached");
                        open.remove(&socket);
                        continue;
                    }
                },
            };
            if wanted(&session) {
                return Some(session);
            }
        }
        None
    }
}

pub(crate) async fn connect_core(socket: &Path) -> Result<CoreSession, CoreError> {
    let options = CoreSessionOptions {
        framed: true,
        connect_timeout: CORE_CONNECT_TIMEOUT,
        handshake_timeout: CORE_CONNECT_TIMEOUT,
        default_rpc_timeout: CORE_RPC_TIMEOUT,
        idle_heartbeat: Some(Duration::from_secs(15)),
        ..Default::default()
    };
    Box::pin(CoreSession::connect(socket, options)).await
}

/// Discovers local `herdr-core` Unix sockets matching `sigo-daemon` precedence:
/// 1. Explicit `HC_SOCKET` (+ optional `SIGO_CORE_SOCKETS` JSON array)
/// 2. Saved selection in `<state_dir>/environment.sqlite` (`core_selection` table)
/// 3. Standard local socket directories (`XDG_RUNTIME_DIR/herdr-core`, `XDG_STATE_HOME/herdr-core`, `~/.herdr`)
pub(crate) fn discover_core_sockets(state_dir: &Path) -> Vec<PathBuf> {
    if let Ok(primary) = std::env::var("HC_SOCKET")
        && !primary.trim().is_empty()
    {
        let mut out = vec![PathBuf::from(primary.trim())];
        if let Ok(extra_raw) = std::env::var("SIGO_CORE_SOCKETS")
            && let Ok(extra) = serde_json::from_str::<Vec<String>>(&extra_raw)
        {
            for s in extra {
                let p = PathBuf::from(s.trim());
                if !s.trim().is_empty() && !out.contains(&p) {
                    out.push(p);
                }
            }
        }
        return out;
    }

    if let Some(saved) = read_saved_core_selection(state_dir) {
        return vec![saved];
    }

    scan_local_core_sockets()
}

fn read_saved_core_selection(state_dir: &Path) -> Option<PathBuf> {
    let socket = EnvironmentStore::new(state_dir)
        .read_core_selection()
        .ok()
        .flatten()?;
    let p = PathBuf::from(socket.trim());
    p.is_absolute().then_some(p)
}

fn scan_local_core_sockets() -> Vec<PathBuf> {
    let mut raw_paths = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
        && !xdg.is_empty()
        && Path::new(&xdg).is_absolute()
    {
        collect_sock_files(&PathBuf::from(&xdg).join("herdr-core"), &mut raw_paths);
        collect_sock_files(&PathBuf::from(&xdg).join("herdr"), &mut raw_paths);
    }

    let state_base = std::env::var("XDG_STATE_HOME")
        .ok()
        .filter(|v| !v.is_empty() && Path::new(v).is_absolute())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .filter(|v| !v.is_empty())
                .map(|home| PathBuf::from(home).join(".local").join("state"))
        });

    if let Some(base) = state_base {
        let hc_state = base.join("herdr-core");
        if let Ok(entries) = fs::read_dir(&hc_state) {
            for entry in entries.flatten() {
                if entry.file_type().is_ok_and(|ft| ft.is_dir())
                    && let Some(name) = entry.file_name().to_str()
                {
                    let candidate = entry.path().join(format!("{name}.sock"));
                    if is_candidate_socket(&candidate) {
                        raw_paths.push(candidate);
                    }
                }
            }
        }
        collect_sock_files(&base.join("herdr"), &mut raw_paths);
    }

    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        collect_sock_files(&PathBuf::from(&home).join(".herdr"), &mut raw_paths);
        #[cfg(target_os = "macos")]
        collect_sock_files(
            &PathBuf::from(&home).join("Library/Application Support/herdr"),
            &mut raw_paths,
        );
    }

    let session_filter = std::env::var("HC_SESSION")
        .ok()
        .filter(|v| !v.is_empty())
        .map(|s| format!("{s}.sock"));

    let mut by_canonical: BTreeMap<PathBuf, PathBuf> = BTreeMap::new();
    for path in raw_paths {
        if let Some(ref wanted) = session_filter
            && path.file_name().and_then(|n| n.to_str()) != Some(wanted.as_str())
        {
            continue;
        }
        let identity = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        match by_canonical.get(&identity) {
            Some(existing) if existing.as_os_str().len() <= path.as_os_str().len() => {}
            _ => {
                by_canonical.insert(identity, path);
            }
        }
    }

    let mut sockets: Vec<PathBuf> = by_canonical.into_values().collect();
    sockets.sort();
    sockets
}

fn collect_sock_files(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if is_candidate_socket(&path) {
                out.push(path);
            }
        }
    }
}

fn is_candidate_socket(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sock"))
        || name.contains(".holder.")
    {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        meta.file_type().is_socket()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}
