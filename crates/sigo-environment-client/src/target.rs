//! A connection identifies a Computer and a core independently. A remote Computer can
//! expose both its own core and a Remote machine.

use crate::{CatalogTargetInfo, EnvironmentClient};
use sigo_types::id::{CoreId, EnvironmentId};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComputerOrigin {
    Local,
    Remote,
}

impl ComputerOrigin {
    #[must_use]
    pub const fn is_local(self) -> bool {
        matches!(self, Self::Local)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreLocation {
    Own,
    Machine { name: String },
}

impl CoreLocation {
    #[must_use]
    pub const fn is_machine(&self) -> bool {
        matches!(self, Self::Machine { .. })
    }
}

impl From<&CatalogTargetInfo> for CoreLocation {
    fn from(target: &CatalogTargetInfo) -> Self {
        if target.is_remote_machine() {
            Self::Machine {
                name: target.name.clone(),
            }
        } else {
            Self::Own
        }
    }
}

/// A Computer whose cores can be opened now.
pub struct ReachableComputer {
    pub env: EnvironmentClient,
    pub origin: ComputerOrigin,
    pub name: String,
}

/// The current core and the connection that owns its terminal streams.
#[derive(Clone)]
pub struct ConnectedCoreHandle {
    pub env: EnvironmentClient,
    pub environment_id: EnvironmentId,
    pub origin: ComputerOrigin,
    pub computer_name: String,
    pub core_id: CoreId,
    pub location: CoreLocation,
    pub state_dir: PathBuf,
    /// Changes whenever a new terminal session is installed.
    pub epoch: u64,
}
