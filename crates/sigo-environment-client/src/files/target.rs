//! Addressing a Files request on a Computer or Remote machine.

use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

use crate::error::{ChannelError, EnvironmentClientError};

/// Environment and core of the surface that starts a Files request.
///
/// Host refuses blank ids, and a Remote machine shares its Environment with the computer it is
/// reached through, so only `core_id` tells the two apart. The typed IDs have already been checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilesTarget {
    environment_id: EnvironmentId,
    core_id: CoreId,
}

impl FilesTarget {
    /// Rejects the local alias before addressing any Files surface.
    pub fn new(
        environment_id: EnvironmentId,
        core_id: CoreId,
    ) -> Result<Self, EnvironmentClientError> {
        if environment_id.as_str() == "local" {
            return Err(EnvironmentClientError::Channel(ChannelError::NotConnected));
        }
        Ok(Self {
            environment_id,
            core_id,
        })
    }

    #[must_use]
    pub const fn environment_id(&self) -> &EnvironmentId {
        &self.environment_id
    }

    #[must_use]
    pub const fn core_id(&self) -> &CoreId {
        &self.core_id
    }
}

/// Terminal whose output holds a clicked path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilesTerminalSource {
    target: FilesTarget,
    terminal_id: TerminalId,
}

impl FilesTerminalSource {
    #[must_use]
    pub const fn new(target: FilesTarget, terminal_id: TerminalId) -> Self {
        Self {
            target,
            terminal_id,
        }
    }

    #[must_use]
    pub const fn target(&self) -> &FilesTarget {
        &self.target
    }

    #[must_use]
    pub const fn terminal_id(&self) -> &TerminalId {
        &self.terminal_id
    }
}
