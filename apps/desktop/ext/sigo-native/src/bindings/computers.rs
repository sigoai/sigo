use super::run;
pub(crate) mod snapshot;

use super::signals::latest;
use crate::binding_id::{JsId, OptionalJsId};
use crate::composition::root;
use crate::{ComputersSnapshot, ShellError, TakePlaceResult};
use nsh_core::prelude::{ModuleCx, Signal, module};
use sigo_types::id::{CoreId, EnvironmentId};

/// Native multi-computer bridge exposed to TSX via `import { SigoComputers } from "sigo-native"`.
#[module]
pub struct SigoComputers;

#[module]
impl SigoComputers {
    /// Returns a read-only reactive signal of the multi-computer view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ComputersSnapshot> {
        latest(
            |active| active.computers.subscribe(),
            ComputersSnapshot::default(),
        )
    }

    /// Triggers an asynchronous refresh of `My computers` and remote Relay connections.
    pub fn refresh(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        Ok(root()?.refresh_computers())
    }

    /// Retries a refused or offline remote computer (`DP-032`).
    pub fn retry_computer(
        environment_id: JsId<EnvironmentId>,
        _cx: &mut ModuleCx,
    ) -> Result<ComputersSnapshot, ShellError> {
        Ok(root()?.retry_computer(environment_id.into_inner()))
    }

    /// Gives this computer its place in the Account. `replaces` is the `conflict.otherGeneration`
    /// that the person agreed to replace.
    pub async fn take_account_place(replaces: String) -> Result<TakePlaceResult, ShellError> {
        run(|active| async move { active.computers.take_account_place(&replaces).await }).await
    }

    /// Opens the confirmation prompt to remove an offline non-self computer (`DP-045`).
    #[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
    pub fn request_remove_computer(
        environment_id: JsId<EnvironmentId>,
        _cx: &mut ModuleCx,
    ) -> Result<ComputersSnapshot, ShellError> {
        root()?
            .computers
            .request_remove_computer(environment_id.as_ref())
    }

    /// Cancels a pending offline computer removal prompt.
    pub fn cancel_remove_computer(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        Ok(root()?.computers.cancel_remove_computer())
    }

    /// Confirms removal of an offline computer from `My computers` (`DP-045`).
    pub fn confirm_remove_computer(
        environment_id: OptionalJsId<EnvironmentId>,
        _cx: &mut ModuleCx,
    ) -> Result<ComputersSnapshot, ShellError> {
        Ok(root()?.confirm_remove_computer(environment_id.into_inner()))
    }

    /// Dials a machine of a computer again. Rejects with the reason when it stays away.
    pub async fn reconnect_machine(
        environment_id: JsId<EnvironmentId>,
        machine_id: JsId<CoreId>,
    ) -> Result<(), ShellError> {
        run(|active| async move {
            let computer = active
                .layout
                .reachable_computer(environment_id.as_ref())
                .await?;
            computer
                .env
                .reconnect_machine(environment_id.as_ref(), machine_id.as_ref())
                .await
                .map_err(|error| ShellError::from_environment(&computer.name, error))
        })
        .await?
    }

    /// Forgets a machine of a computer. Its programs keep running there.
    pub async fn remove_machine(
        environment_id: JsId<EnvironmentId>,
        machine_id: JsId<CoreId>,
    ) -> Result<(), ShellError> {
        run(|active| async move {
            let computer = active
                .layout
                .reachable_computer(environment_id.as_ref())
                .await?;
            computer
                .env
                .remove_machine(environment_id.as_ref(), machine_id.as_ref())
                .await
                .map_err(|error| ShellError::from_environment(&computer.name, error))
        })
        .await?
    }

    /// Navigates back in cross-computer history (`DP-036`).
    pub fn history_back(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        root()?.computers.history_back()
    }

    /// Navigates forward in cross-computer history (`DP-036`).
    pub fn history_forward(_cx: &mut ModuleCx) -> Result<ComputersSnapshot, ShellError> {
        root()?.computers.history_forward()
    }
}
