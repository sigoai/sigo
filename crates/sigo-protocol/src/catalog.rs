//! Catalog conversion shared by the local and peer Workbench RPC adapters.

use crate::terminals::v1 as terminal;
use sigo_types::catalog::{
    CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal, EnvironmentCatalog,
    TerminalReference,
};
use sigo_types::id::IdError;

impl TryFrom<terminal::TerminalRef> for TerminalReference {
    type Error = IdError;

    fn try_from(value: terminal::TerminalRef) -> Result<Self, IdError> {
        Ok(Self {
            environment_id: value.environment_id.parse()?,
            core_id: value.core_id.parse()?,
            terminal_id: value.terminal_id.parse()?,
        })
    }
}

impl From<TerminalReference> for terminal::TerminalRef {
    fn from(value: TerminalReference) -> Self {
        Self {
            environment_id: value.environment_id.into_inner(),
            core_id: value.core_id.into_inner(),
            terminal_id: value.terminal_id.into_inner(),
        }
    }
}

impl From<EnvironmentCatalog> for terminal::EnvironmentCatalog {
    fn from(value: EnvironmentCatalog) -> Self {
        Self {
            environment_id: value.environment_id.into_inner(),
            name: value.name,
            targets: value.targets.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogTarget> for terminal::CatalogTarget {
    fn from(value: CatalogTarget) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            socket_path: value.socket_path,
            status: value.status,
            spaces: value.spaces.into_iter().map(Into::into).collect(),
            terminals: value.terminals.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogSpace> for terminal::CatalogSpace {
    fn from(value: CatalogSpace) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            checkout_directory: value.checkout_directory,
            tabs: value.tabs.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogTab> for terminal::CatalogTab {
    fn from(value: CatalogTab) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            panes: value.panes.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogPane> for terminal::CatalogPane {
    fn from(value: CatalogPane) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            terminal_id: value.terminal_id.into_inner(),
        }
    }
}
impl From<CatalogTerminal> for terminal::CatalogTerminal {
    fn from(value: CatalogTerminal) -> Self {
        Self {
            terminal_id: value.terminal_id.into_inner(),
            name: value.name,
            title: value.title,
            state: value.state,
        }
    }
}
