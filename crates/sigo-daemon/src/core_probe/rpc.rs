//! Public startup configuration and diagnostics for the daemon and CLI.

use std::path::PathBuf;

use sigo_protocol::environment::v1::{
    CoreDiagnostics as WireDiagnostics, CoreHealthState, CoreSourceKind as WireSourceKind,
};

use super::{
    CoreDiagnostics, CoreHealth, CoreReportJson, CoreSourceJson, CoreSourceKind,
    discover_default_core_sockets,
};

/// Resolved `herdr-core` socket configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreConfig {
    pub source: WireSourceKind,
    pub sockets: Vec<PathBuf>,
}

impl CoreConfig {
    /// Resolves configured core sockets from `HC_SOCKET` / `SIGO_CORE_SOCKETS` or local discovery.
    pub fn from_env(explicit_sockets: Option<Vec<PathBuf>>) -> Self {
        if let Some(sockets) = explicit_sockets {
            return Self {
                source: WireSourceKind::Explicit,
                sockets,
            };
        }
        if let Ok(hc_socket) = std::env::var("HC_SOCKET")
            && !hc_socket.is_empty()
        {
            return Self {
                source: WireSourceKind::Explicit,
                sockets: vec![PathBuf::from(hc_socket)],
            };
        }
        Self {
            source: WireSourceKind::Scanned,
            sockets: discover_default_core_sockets(),
        }
    }

    pub(crate) fn source_kind(&self) -> CoreSourceKind {
        match self.source {
            WireSourceKind::Explicit => CoreSourceKind::Explicit,
            WireSourceKind::Selected => CoreSourceKind::Selected,
            WireSourceKind::Scanned | WireSourceKind::Unspecified => CoreSourceKind::Scanned,
        }
    }

    pub fn source_kind_str(&self) -> &'static str {
        self.source_kind().as_str()
    }

    /// Returns the currently configured or discovered `herdr-core` socket paths.
    pub fn resolved_sockets(&self) -> Vec<PathBuf> {
        if self.source == WireSourceKind::Scanned {
            discover_default_core_sockets()
        } else {
            self.sockets.clone()
        }
    }
}

impl From<CoreDiagnostics> for WireDiagnostics {
    fn from(diag: CoreDiagnostics) -> Self {
        let state = match diag.state {
            CoreHealth::Reachable => CoreHealthState::Reachable,
            CoreHealth::NotFound => CoreHealthState::NotFound,
            CoreHealth::Unreachable => CoreHealthState::Unreachable,
        };
        let source = match diag.source {
            CoreSourceKind::Explicit => WireSourceKind::Explicit,
            CoreSourceKind::Selected => WireSourceKind::Selected,
            CoreSourceKind::Scanned => WireSourceKind::Scanned,
        };
        Self {
            state: state as i32,
            source: source as i32,
        }
    }
}

pub(crate) fn format_core_report_json(
    config: &CoreConfig,
    diag: WireDiagnostics,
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

pub(crate) fn describe_core_human(config: &CoreConfig, diag: WireDiagnostics) -> String {
    let source_name = match config.source {
        WireSourceKind::Explicit => "HC_SOCKET",
        WireSourceKind::Selected => "saved desktop selection",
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
