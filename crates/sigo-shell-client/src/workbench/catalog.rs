use super::{Workbench, WorkbenchError};
use sigo_environment_client::{
    ConnectedCoreHandle, CoreLocation, EnvironmentCatalog, ReachableComputer,
};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

#[derive(Clone)]
pub struct ActiveCatalog {
    pub(super) environment_id: EnvironmentId,
    pub(super) core_id: CoreId,
    /// `(terminal_id, display_name, state_label, is_live)` tuples from the active core catalog.
    pub(super) terminals: Vec<(TerminalId, String, String, bool)>,
}

impl ActiveCatalog {
    pub(super) fn fallback(&self) -> Option<TerminalId> {
        self.terminals
            .iter()
            .find(|(_, _, _, live)| *live)
            .or_else(|| self.terminals.first())
            .map(|(id, ..)| id.clone())
    }

    pub(super) fn from_target(
        environment_id: EnvironmentId,
        target: &sigo_environment_client::CatalogTargetInfo,
    ) -> Self {
        Self {
            environment_id,
            core_id: target.id.clone(),
            terminals: target
                .terminals
                .iter()
                .map(|terminal| {
                    (
                        terminal.terminal_id.clone(),
                        terminal.name.clone(),
                        terminal.state.clone(),
                        terminal.state == "live",
                    )
                })
                .collect(),
        }
    }
}

impl Workbench {
    /// Finds a core of `env` that a layout can open now: `core_id`, or its own core when `None`.
    pub async fn layout_target(
        &self,
        ReachableComputer { env, origin, name }: ReachableComputer,
        core_id: Option<&CoreId>,
    ) -> Result<(ConnectedCoreHandle, ActiveCatalog), WorkbenchError> {
        let catalog =
            env.get_catalog()
                .await
                .map_err(|source| WorkbenchError::ComputerOffline {
                    message: computer_offline(&name),
                    source: Box::new(source),
                })?;
        let target = catalog
            .targets
            .iter()
            .find(|target| match core_id {
                Some(core_id) => &target.id == core_id,
                None => !target.is_remote_machine() && target.status == "ready",
            })
            .filter(|target| target.status == "ready")
            .ok_or_else(|| WorkbenchError::Notice(target_offline(&catalog, core_id)))?;
        Ok((
            ConnectedCoreHandle {
                env,
                environment_id: catalog.environment_id.clone(),
                origin,
                computer_name: catalog.name.clone(),
                core_id: target.id.clone(),
                location: CoreLocation::from(target),
                state_dir: self.state_dir(),
                epoch: self.next_epoch(),
            },
            ActiveCatalog::from_target(catalog.environment_id.clone(), target),
        ))
    }

    pub fn activate_layout_target(
        &self,
        handle: ConnectedCoreHandle,
        catalog: Option<ActiveCatalog>,
    ) {
        let mut front = self.front();
        front.catalog = catalog;
        self.inner.connected_core_tx.send_replace(Some(handle));
    }

    /// Leaves the target in front without another one, until this Computer connects.
    pub fn release_front(&self) {
        let mut front = self.front();
        front.catalog = None;
        self.inner.connected_core_tx.send_replace(None);
    }
}

/// Name of a Computer in a message; this one can still be without a name.
pub const fn computer_label(name: &str) -> &str {
    if name.is_empty() {
        "This computer"
    } else {
        name
    }
}

/// Why a Computer cannot be reached, and what to do next.
pub fn computer_offline(name: &str) -> String {
    let name = computer_label(name);
    format!("{name} is offline. Check that it is on and connected, then try again.")
}

fn target_offline(catalog: &EnvironmentCatalog, core_id: Option<&CoreId>) -> String {
    match core_id.and_then(|id| catalog.targets.iter().find(|target| &target.id == id)) {
        Some(target) if target.is_remote_machine() => format!(
            "{} is offline. Check that {} can reach it, then try again.",
            target.name, catalog.name
        ),
        None if core_id.is_some() => format!(
            "This remote machine is no longer reachable from {}. Reconnect it, then try again.",
            catalog.name
        ),
        _ => format!(
            "herdr-core is not running on {}. Start it there, then try again.",
            catalog.name
        ),
    }
}
