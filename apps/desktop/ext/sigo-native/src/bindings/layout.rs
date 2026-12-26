use super::run;
pub(crate) mod snapshot;

use super::signals::root_signal;
use crate::binding_id::JsId;
use crate::composition::{dispatch_desktop_layout_intent, root};
use crate::layout::LayoutTarget;
use crate::{
    AgentAvailabilityVm, LayoutShellIntent, LayoutShellSnapshot, ShellError, WorktreeStateVm,
};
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
        root_signal(|active| (active.layout.snapshot(), active.layout.subscribe()))
    }

    /// Dispatches a JSON-encoded typed `LayoutShellIntent` and returns the updated snapshot.
    pub async fn dispatch(intent_json: String) -> Result<LayoutShellSnapshot, ShellError> {
        let active = root()?;
        let intent: LayoutShellIntent = serde_json::from_str(&intent_json).map_err(|err| {
            // Callers ignore a failed dispatch, so an intent nobody handles shows up here.
            tracing::error!(error = %err, "rejected a layout intent");
            ShellError::InvalidIntent(err.to_string())
        })?;
        active
            .runtime
            .run_tracked(dispatch_desktop_layout_intent(
                &active.layout,
                &active.web_surface,
                intent,
            ))
            .await?
    }

    /// Synchronously resolves a pane drag drop zone with 8px hysteresis via `sigo-layout-machine`
    /// (`SIGO-1110`, Decision 0082).
    #[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
    pub fn resolve_drop_zone(query_json: String) -> String {
        let Ok(query) = serde_json::from_str::<sigo_layout_client::PaneDropQuery>(&query_json)
        else {
            return String::from("null");
        };
        let resolved = sigo_layout_client::resolve_pane_drop_zone(
            &query.geometry,
            &query.source_pane_id,
            query.root_child_count,
            query.x,
            query.y,
            query.previous.as_ref(),
        );
        serde_json::to_string(&resolved).unwrap_or_else(|_| String::from("null"))
    }

    /// Queries coding-agent CLI installation availability on the connected local core (`DP-063`).
    pub async fn agent_availability() -> Result<AgentAvailabilityVm, ShellError> {
        run(|active| active.layout.agent_availability()).await?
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
        run(|active| active.layout.worktree_state(target, space_id.into_inner())).await?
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
        run(|active| {
            active
                .layout
                .remove_worktree(target, space_id.into_inner(), discard_changes)
        })
        .await?
    }
}
