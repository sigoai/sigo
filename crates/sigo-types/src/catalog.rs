//! Native catalog and screen requests exchanged by Workbench and PeerEnvironment.

use crate::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};

#[derive(Debug, Clone)]
pub struct TerminalReference {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

pub struct EnvironmentCatalog {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub targets: Vec<CatalogTarget>,
}

pub struct CatalogTarget {
    pub id: CoreId,
    pub name: String,
    pub socket_path: String,
    pub status: String,
    pub spaces: Vec<CatalogSpace>,
    pub terminals: Vec<CatalogTerminal>,
}

pub struct CatalogSpace {
    pub id: SpaceId,
    pub name: String,
    pub checkout_directory: String,
    pub tabs: Vec<CatalogTab>,
}

pub struct CatalogTab {
    pub id: TabId,
    pub name: String,
    pub panes: Vec<CatalogPane>,
}

pub struct CatalogPane {
    pub id: PaneId,
    pub name: String,
    pub terminal_id: TerminalId,
}

pub struct CatalogTerminal {
    pub terminal_id: TerminalId,
    pub name: String,
    pub title: String,
    pub state: String,
}

pub struct ReadScreen {
    pub reference: Option<TerminalReference>,
    pub lines: u32,
}
