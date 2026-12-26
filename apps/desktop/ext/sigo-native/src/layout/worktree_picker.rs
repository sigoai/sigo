//! Worktree picker state and its `WorktreeService` actions (`DP-078`, `DU-012`, `SIGO-1205`).
//!
//! The picker resolves its core and Space once, when it opens. Confirming uses that target even
//! when the active Space changed in between, so a worktree never lands in another repository.

use sigo_types::id::SpaceId;
use std::sync::MutexGuard;

use sigo_environment_client::EnvironmentClientError;
use sigo_layout_client::{
    LayoutClient, PickerMode, WorktreeEntry, WorktreePicker, WorktreePickerSnapshot,
};

use super::targets::{refusal, select_new_space};
use super::{
    LayoutController, LayoutShellSnapshot, LayoutTarget, WorktreeEntryVm, WorktreePickerVm,
};
use crate::state::ShellError;
use crate::workbench::{ConnectedCoreHandle, computer_offline};

impl From<WorktreePickerSnapshot> for WorktreePickerVm {
    fn from(view: WorktreePickerSnapshot) -> Self {
        Self {
            open: view.open,
            mode: match view.mode {
                PickerMode::Open => crate::bindings::layout::snapshot::WorktreeMode::Open,
                PickerMode::New => crate::bindings::layout::snapshot::WorktreeMode::New,
            },
            query: view.query,
            error: view.error,
            source_common_dir: view.source_common_dir,
            source_checkout: view.source_checkout,
            entries: view
                .entries
                .into_iter()
                .map(|entry| WorktreeEntryVm {
                    path: entry.path,
                    branch: entry.branch,
                    head: entry.head,
                    space_id: entry.space_id.into(),
                    space_name: entry.space_name,
                    is_main: entry.is_main,
                })
                .collect(),
        }
    }
}

impl LayoutController {
    pub(super) fn worktree_picker(&self) -> MutexGuard<'_, WorktreePicker> {
        self.inner
            .worktree_picker
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Opens the picker on `space_id`, or on the active Space when it is `None`. A Space of
    /// another target stays in the background.
    pub(super) async fn open_worktree_picker(
        &self,
        client: &LayoutClient,
        mode: Option<&str>,
        target: Option<LayoutTarget>,
        space_id: Option<SpaceId>,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let (core, space_id) = match (target, space_id) {
            (Some(target), Some(space_id)) => (self.target_core(&target).await?, space_id),
            (_, space_id) => {
                let core =
                    self.inner.workbench.connected_core().ok_or_else(|| {
                        ShellError::Workbench("local core is not connected".into())
                    })?;
                let view = client.snapshot();
                let space_id = space_id
                    .or(view.active_space_id)
                    .ok_or_else(|| ShellError::Workbench("no active Space".into()))?;
                // A Space of another core must not resolve against this one.
                if view.core_id != core.core_id || view.model.space(&space_id).is_none() {
                    return Err(ShellError::Workbench(
                        "The Space is not open in the connected core.".into(),
                    ));
                }
                (core, space_id)
            }
        };
        let catalog = core
            .env
            .get_worktree_catalog(&core.core_id, &space_id, None, None)
            .await
            .map_err(|err| ShellError::Notice(worktree_failure(&core, &err)))?;

        *self.worktree_picker() = WorktreePicker::open(core, space_id, mode, catalog);
        Ok(self.publish_from_view(&client.snapshot()))
    }

    /// Confirms the picker on the target it opened with. A failure stays visible in the picker.
    pub(super) async fn enter_worktree(
        &self,
        client: &LayoutClient,
        entry: WorktreeEntry,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let action = self.worktree_picker().prepare_entry(entry);
        let entered = match action {
            Err(error) => Err(error.to_string()),
            Ok(action) => action
                .enter()
                .await
                .map_err(|err| worktree_failure(&action.core, &err))
                .map(|space| (action.core, space)),
        };
        let (core, space_id) = match entered {
            Ok(entered) => entered,
            Err(message) => {
                self.worktree_picker().show_error(message);
                return Ok(self.publish_from_view(&client.snapshot()));
            }
        };
        self.worktree_picker().close();
        let target = LayoutTarget {
            environment_id: core.environment_id,
            core_id: core.core_id,
        };
        let client = self.open_target(Some(&target)).await?;
        client
            .refresh()
            .await
            .map_err(|err| self.front_error(&err))?;
        select_new_space(&client, &space_id).await;
        Ok(self.reconcile_and_publish().await)
    }
}

fn worktree_failure(core: &ConnectedCoreHandle, error: &EnvironmentClientError) -> String {
    let computer = &core.computer_name;
    match error {
        EnvironmentClientError::Call(call) if !call.is_unanswered() => {
            refusal(computer, call.code(), &call.domain.message)
        }
        _ => computer_offline(computer),
    }
}

#[cfg(test)]
mod tests {
    use super::super::LayoutShellIntent;
    #[test]
    fn open_intent_carries_an_optional_space() {
        let parse = |json: &str| serde_json::from_str::<LayoutShellIntent>(json).expect("intent");
        assert_eq!(
            parse(r#"{"type":"openWorktreePicker"}"#),
            LayoutShellIntent::OpenWorktreePicker {
                target: None,
                mode: None,
                space_id: None,
            }
        );
        assert_eq!(
            parse(r#"{"type":"openWorktreePicker","mode":"new","spaceId":"sp-b"}"#),
            LayoutShellIntent::OpenWorktreePicker {
                target: None,
                mode: Some(String::from("new")),
                space_id: Some("sp-b".parse().unwrap()),
            }
        );
    }
}
