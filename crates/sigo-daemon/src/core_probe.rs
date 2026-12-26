//! On-demand `herdr-core` socket resolution and liveness probing (zero idle polling).

use std::path::PathBuf;

use serde::Serialize;

mod rpc;
pub use rpc::CoreConfig;
pub(crate) use rpc::{describe_core_human, format_core_report_json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CoreSourceKind {
    Explicit,
    Selected,
    Scanned,
}

impl CoreSourceKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Explicit => "explicit",
            Self::Selected => "selected",
            Self::Scanned => "scanned",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CoreHealth {
    Reachable,
    NotFound,
    Unreachable,
}

pub(crate) struct CoreDiagnostics {
    pub state: CoreHealth,
    pub source: CoreSourceKind,
}

/// Serializable `core` report matching `daemon_ready` JSON contract.
#[derive(Debug, Clone, Serialize)]
pub struct CoreReportJson {
    pub state: &'static str,
    pub source: CoreSourceJson,
}

#[derive(Debug, Clone, Serialize)]
pub struct CoreSourceJson {
    pub kind: &'static str,
    pub sockets: Vec<String>,
}

/// Discovers candidate `herdr-core` Unix sockets in standard runtime directories without spawning processes.
fn discover_default_core_sockets() -> Vec<PathBuf> {
    let mut candidates = sigo_host_state::scan_local_core_sockets();
    let mut dirs = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
        && !xdg.is_empty()
    {
        dirs.push(PathBuf::from(xdg).join("herdr"));
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        dirs.push(PathBuf::from(&home).join(".herdr"));
        dirs.push(PathBuf::from(&home).join(".local/state/herdr"));
        #[cfg(target_os = "macos")]
        dirs.push(PathBuf::from(&home).join("Library/Application Support/herdr"));
    }

    for dir in dirs {
        let default_sock = dir.join("hc.sock");
        if default_sock.exists() && !candidates.contains(&default_sock) {
            candidates.push(default_sock);
        }
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("sock")
                    && !candidates.contains(&path)
                {
                    candidates.push(path);
                }
            }
        }
    }
    candidates
}
