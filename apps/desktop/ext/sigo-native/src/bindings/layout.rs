use super::run;
mod command;
mod drop_zone;
pub(crate) mod snapshot;
use command::LayoutCommand;
use drop_zone::{DropQuery, DropResult};

use super::signals::latest;
use crate::binding_id::JsId;
use crate::composition::dispatch_desktop_layout_intent;
use crate::layout::LayoutTarget;
use crate::{AgentAvailabilityVm, LayoutShellSnapshot, ShellError, WorktreeStateVm};
use nsh_core::prelude::{ModuleCx, Signal, module};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId};

/// Native desktop layout bridge exposed to TSX via `import { SigoLayout } from "sigo-native"`.
///
/// Exposes acyclic plain view-model snapshots (`LayoutShellSnapshot`) and typed layout intents
/// (`SIGO-1053`, ADR-0087).
#[module]
pub struct SigoLayout;

#[module]
impl SigoLayout {
    /// Returns a read-only reactive signal of the desktop layout view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<LayoutShellSnapshot> {
        latest(
            |active| active.layout.subscribe(),
            LayoutShellSnapshot::default(),
        )
    }

    /// Dispatches a typed `LayoutShellIntent` and returns the updated snapshot.
    pub async fn dispatch(command: LayoutCommand) -> Result<LayoutShellSnapshot, ShellError> {
        let intent = command.try_into()?;
        run(|active| async move {
            dispatch_desktop_layout_intent(&active.layout, &active.web_surface, intent).await
        })
        .await?
    }

    /// Synchronously resolves a pane drag drop zone with 8px hysteresis via `sigo-layout-machine`
    /// (`SIGO-1110`, Decision 0082).
    pub fn resolve_drop_zone(query: DropQuery) -> Option<DropResult> {
        query.resolve()
    }

    /// Queries coding-agent CLI installation availability on the connected local core (`DP-063`).
    pub async fn agent_availability() -> Result<AgentAvailabilityVm, ShellError> {
        run(|active| async move { active.layout.agent_availability().await }).await?
    }

    /// Reads what removing the worktree of a Space would mean. Changes nothing.
    pub async fn worktree_state(
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        space_id: JsId<SpaceId>,
    ) -> Result<WorktreeStateVm, ShellError> {
        let target = LayoutTarget {
            environment_id: environment_id.into_inner(),
            core_id: core_id.into_inner(),
        };
        run(|active| async move {
            active
                .layout
                .worktree_state(target, space_id.into_inner())
                .await
        })
        .await?
    }

    /// Deletes the worktree of a Space and closes the Space. Its branch stays.
    pub async fn remove_worktree(
        environment_id: JsId<EnvironmentId>,
        core_id: JsId<CoreId>,
        space_id: JsId<SpaceId>,
        discard_changes: bool,
    ) -> Result<(), ShellError> {
        let target = LayoutTarget {
            environment_id: environment_id.into_inner(),
            core_id: core_id.into_inner(),
        };
        run(|active| async move {
            active
                .layout
                .remove_worktree(target, space_id.into_inner(), discard_changes)
                .await
        })
        .await?
    }
}
