//! The local `herdr-core` sessions of the Bots service.

use std::collections::{BTreeMap, HashMap};
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::FileTypeExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreSession, CoreSessionOptions};
use sigo_types::id::CoreId;

use crate::config::SavedCoreSelectionPort;

const CORE_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
use sigo_attempts::core_sessions::{CORE_RPC_TIMEOUT, TerminalSessions};

/// Open sessions, made when they are first needed and again after a core went away.
pub(crate) struct CoreSessions {
    saved_core: Arc<dyn SavedCoreSelectionPort>,
    open: tokio::sync::Mutex<HashMap<PathBuf, CoreSession>>,
}

impl CoreSessions {
    pub(crate) fn new(saved_core: Arc<dyn SavedCoreSelectionPort>) -> Self {
        Self {
            saved_core,
            open: tokio::sync::Mutex::default(),
        }
    }
}

impl TerminalSessions for CoreSessions {
    fn first(&self) -> sigo_types::BoxFuture<'_, Option<CoreSession>> {
        Box::pin(self.matching(|_| true))
    }
    fn with_id<'a>(
        &'a self,
        core_id: &'a CoreId,
    ) -> sigo_types::BoxFuture<'a, Option<CoreSession>> {
        Box::pin(self.matching(move |session| session.core_id() == core_id))
    }
}

impl CoreSessions {
    async fn matching(&self, wanted: impl Fn(&CoreSession) -> bool) -> Option<CoreSession> {
        let mut open = self.open.lock().await;
        for socket in discover_core_sockets(self.saved_core.as_ref()).await {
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
/// 2. The Host's current saved selection
/// 3. Standard local socket directories (`XDG_RUNTIME_DIR/herdr-core`, `XDG_STATE_HOME/herdr-core`, `~/.herdr`)
async fn discover_core_sockets(saved_core: &dyn SavedCoreSelectionPort) -> Vec<PathBuf> {
    let primary = std::env::var("HC_SOCKET").ok();
    let extra = std::env::var("SIGO_CORE_SOCKETS").ok();
    discover_with_selection(saved_core, primary.as_deref(), extra.as_deref()).await
}

async fn discover_with_selection(
    saved_core: &dyn SavedCoreSelectionPort,
    primary: Option<&str>,
    extra: Option<&str>,
) -> Vec<PathBuf> {
    if let Some(primary) = primary
        && !primary.trim().is_empty()
    {
        let mut out = vec![PathBuf::from(primary.trim())];
        if let Some(extra_raw) = extra
            && let Ok(extra) = serde_json::from_str::<Vec<String>>(extra_raw)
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

    if let Ok(Some(saved)) = saved_core.saved_core_socket().await
        && saved.is_absolute()
    {
        return vec![saved];
    }

    scan_local_core_sockets()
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

#[cfg(test)]
mod tests {
    use super::*;

    struct Host(std::sync::Mutex<Vec<sigo_service_client::ServiceResult<Option<PathBuf>>>>);

    impl SavedCoreSelectionPort for Host {
        fn saved_core_socket(
            &self,
        ) -> sigo_types::BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>>
        {
            Box::pin(async { self.0.lock().unwrap().remove(0) })
        }
    }

    #[tokio::test]
    async fn explicit_sockets_win_and_saved_selection_is_refreshed_on_every_discovery() {
        let host = Host(std::sync::Mutex::new(vec![
            Ok(Some("/first.sock".into())),
            Ok(Some("/second.sock".into())),
            Ok(Some("relative.sock".into())),
            Ok(None),
            Err(sigo_service_client::ServiceError::Protocol(
                "Host unavailable".into(),
            )),
        ]));
        let explicit = discover_with_selection(
            &host,
            Some(" /primary.sock "),
            Some(r#"["/extra.sock", " /primary.sock ", "", "/extra.sock"]"#),
        )
        .await;
        assert_eq!(
            explicit,
            [PathBuf::from("/primary.sock"), PathBuf::from("/extra.sock")]
        );
        for expected in ["/first.sock", "/second.sock"] {
            assert_eq!(
                discover_with_selection(&host, None, None).await,
                [PathBuf::from(expected)]
            );
        }
        for _ in 0..3 {
            assert_eq!(
                discover_with_selection(&host, None, None).await,
                scan_local_core_sockets()
            );
        }
    }
}
