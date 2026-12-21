//! On-demand `herdr-core` socket resolution and liveness probing (zero idle polling).

use std::path::PathBuf;

use serde::Serialize;
use sigo_protocol::environment::v1::{CoreDiagnostics, CoreHealthState, CoreSourceKind};

/// Resolved `herdr-core` socket configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreConfig {
    pub source: CoreSourceKind,
    pub sockets: Vec<PathBuf>,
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

impl CoreConfig {
    /// Resolves configured core sockets from `HC_SOCKET` / `SIGO_CORE_SOCKETS` or local discovery.
    pub fn from_env(explicit_sockets: Option<Vec<PathBuf>>) -> Self {
        if let Some(sockets) = explicit_sockets {
            return Self {
                source: CoreSourceKind::Explicit,
                sockets,
            };
        }
        if let Ok(hc_socket) = std::env::var("HC_SOCKET")
            && !hc_socket.is_empty()
        {
            return Self {
                source: CoreSourceKind::Explicit,
                sockets: vec![PathBuf::from(hc_socket)],
            };
        }
        Self {
            source: CoreSourceKind::Scanned,
            sockets: discover_default_core_sockets(),
        }
    }

    pub fn source_kind_str(&self) -> &'static str {
        match self.source {
            CoreSourceKind::Explicit => "explicit",
            CoreSourceKind::Selected => "selected",
            CoreSourceKind::Scanned | CoreSourceKind::Unspecified => "scanned",
        }
    }

    /// Returns the currently configured or discovered `herdr-core` socket paths.
    pub fn resolved_sockets(&self) -> Vec<PathBuf> {
        if self.source == CoreSourceKind::Scanned {
            discover_default_core_sockets()
        } else {
            self.sockets.clone()
        }
    }
}

/// Discovers candidate `herdr-core` Unix sockets in standard runtime directories without spawning processes.
fn discover_default_core_sockets() -> Vec<PathBuf> {
    let mut candidates = crate::core_manage::scan_local_core_sockets();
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

pub(crate) fn format_core_report_json(
    config: &CoreConfig,
    diag: &CoreDiagnostics,
) -> CoreReportJson {
    let state = match CoreHealthState::try_from(diag.state) {
        Ok(CoreHealthState::Reachable) => "reachable",
        Ok(CoreHealthState::NotFound) => "not_found",
        Ok(CoreHealthState::Unreachable) => "unreachable",
        _ => "unknown",
    };
    CoreReportJson {
        state,
        source: CoreSourceJson {
            kind: config.source_kind_str(),
            sockets: config
                .sockets
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
        },
    }
}

pub(crate) fn describe_core_human(config: &CoreConfig, diag: &CoreDiagnostics) -> String {
    let source_name = match config.source {
        CoreSourceKind::Explicit => "HC_SOCKET",
        CoreSourceKind::Selected => "saved desktop selection",
        _ => "local scan",
    };
    match CoreHealthState::try_from(diag.state) {
        Ok(CoreHealthState::Reachable) => format!("Connected to core ({source_name})."),
        Ok(CoreHealthState::NotFound) => {
            format!("No local core found ({source_name}). Will scan again on demand.")
        }
        _ => format!("Could not connect to core ({source_name}). Will retry on demand."),
    }
}
