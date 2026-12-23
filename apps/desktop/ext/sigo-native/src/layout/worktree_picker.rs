//! Worktree picker state and its `WorktreeService` actions (`DP-078`, `DU-012`, `SIGO-1205`).
//!
//! The picker resolves its core and Space once, when it opens. Confirming uses that target even
//! when the active Space changed in between, so a worktree never lands in another repository.

use std::sync::MutexGuard;
use std::time::Duration;

use sigo_environment_client::{
    EnterWorktreeChoice, WorktreeBranchPlanInfo, WorktreeBranchPlanKindInfo,
    WorktreeCatalogKindInfo, WorktreeSourceInfo,
};
use sigo_layout_client::LayoutClient;
use tokio::time::timeout;

use super::{LayoutController, LayoutShellSnapshot, WorktreeEntryVm, WorktreePickerVm};
use crate::state::ShellError;
use crate::workbench::ConnectedCoreHandle;

/// How long to wait for the layout to show a Space that the core has just created.
const SPACE_ARRIVAL: Duration = Duration::from_secs(5);
const NOT_A_GIT_REPOSITORY: &str = "This Space is not a Git repository.";

/// The core, Space and repository an open picker acts on.
#[derive(Clone)]
struct WorktreeTarget {
    core: ConnectedCoreHandle,
    space_id: String,
    source: WorktreeSourceInfo,
}

#[derive(Default, Clone, Copy, PartialEq, Eq, Debug)]
enum PickerMode {
    #[default]
    Open,
    New,
}

impl PickerMode {
    fn parse(mode: Option<&str>) -> Self {
        match mode {
            Some("new") => Self::New,
            _ => Self::Open,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::New => "new",
        }
    }
}

/// What the user confirmed in the picker.
pub(super) enum WorktreeEntry {
    /// An existing checkout, by path.
    Checkout(String),
    /// A new branch, checked out into its own worktree.
    NewBranch(String),
}

#[derive(Default)]
pub(super) struct WorktreePickerState {
    open: bool,
    mode: PickerMode,
    query: String,
    error: String,
    /// `None` while closed, and for a Space outside a Git repository.
    target: Option<WorktreeTarget>,
    all_entries: Vec<WorktreeEntryVm>,
}

impl WorktreePickerState {
    pub(super) fn set_mode(&mut self, mode: &str) {
        self.mode = PickerMode::parse(Some(mode));
        self.error.clear();
    }

    pub(super) fn set_query(&mut self, query: String) {
        self.query = query;
    }

    pub(super) fn close(&mut self) {
        *self = Self {
            mode: self.mode,
            ..Self::default()
        };
    }

    pub(super) fn to_vm(&self) -> WorktreePickerVm {
        let needle = self.query.trim().to_ascii_lowercase();
        let entries = self
            .all_entries
            .iter()
            .filter(|entry| {
                [&entry.path, &entry.branch, &entry.space_name]
                    .iter()
                    .any(|text| text.to_ascii_lowercase().contains(&needle))
            })
            .cloned()
            .collect();
        let source = self.target.as_ref().map(|target| &target.source);
        WorktreePickerVm {
            open: self.open,
            mode: self.mode.as_str().to_owned(),
            loading: false,
            query: self.query.clone(),
            error: self.error.clone(),
            source_common_dir: source.map(|s| s.common_dir.clone()).unwrap_or_default(),
            source_checkout: source.map(|s| s.checkout.clone()).unwrap_or_default(),
            entries,
        }
    }
}

fn worktree_branch_path(source_checkout: &str, branch: &str) -> String {
    format!(
        "{}.worktrees/{}",
        source_checkout.trim_end_matches('/'),
        branch.replace('/', "+")
    )
}

impl WorktreeEntry {
    fn into_choice(self, source: &WorktreeSourceInfo) -> Result<EnterWorktreeChoice, &'static str> {
        match self {
            Self::Checkout(path) => Ok(EnterWorktreeChoice::Open { path }),
            Self::NewBranch(branch) => {
                let branch = branch.trim().to_owned();
                if branch.is_empty() {
                    return Err("Branch name cannot be empty.");
                }
                let path = worktree_branch_path(&source.checkout, &branch);
                Ok(EnterWorktreeChoice::Branch {
                    branch,
                    expected: WorktreeBranchPlanInfo {
                        kind: WorktreeBranchPlanKindInfo::NewBranch,
                        path,
                    },
                })
            }
        }
    }
}

impl LayoutController {
    pub(super) fn worktree_picker(&self) -> MutexGuard<'_, WorktreePickerState> {
        self.inner
            .worktree_picker
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Opens the picker on `space_id`, or on the active Space when it is `None`.
    pub(super) async fn open_worktree_picker(
        &self,
        client: &LayoutClient,
        mode: Option<&str>,
        space_id: Option<String>,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let core = self
            .inner
            .workbench
            .connected_core()
            .ok_or_else(|| ShellError::Workbench("local core is not connected".into()))?;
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
        let catalog = core
            .env
            .get_worktree_catalog(&core.core_id, &space_id, None, None)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;

        let mut next = WorktreePickerState {
            open: true,
            mode: PickerMode::parse(mode),
            ..WorktreePickerState::default()
        };
        match catalog.source {
            Some(source) if catalog.kind == WorktreeCatalogKindInfo::Repository => {
                next.target = Some(WorktreeTarget {
                    core,
                    space_id,
                    source,
                });
                next.all_entries = catalog
                    .checkouts
                    .into_iter()
                    .map(|c| WorktreeEntryVm {
                        is_main: c.path == catalog.main,
                        path: c.path,
                        branch: c.branch.unwrap_or_default(),
                        head: c.head.unwrap_or_default(),
                        space_id: c.space.as_ref().map(|s| s.id.clone()).unwrap_or_default(),
                        space_name: c.space.map(|s| s.name).unwrap_or_default(),
                    })
                    .collect();
            }
            _ => next.error = String::from(NOT_A_GIT_REPOSITORY),
        }
        *self.worktree_picker() = next;
        Ok(self.publish_from_view(&client.snapshot()))
    }

    /// Confirms the picker on the target it opened with. A failure stays visible in the picker.
    pub(super) async fn enter_worktree(
        &self,
        client: &LayoutClient,
        entry: WorktreeEntry,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let target = self.worktree_picker().target.clone();
        let entered = match target {
            None => Err(String::from(NOT_A_GIT_REPOSITORY)),
            Some(target) => match entry.into_choice(&target.source) {
                Err(message) => Err(String::from(message)),
                Ok(choice) => target
                    .core
                    .env
                    .enter_worktree(
                        &target.core.core_id,
                        &target.space_id,
                        &target.source,
                        &choice,
                    )
                    .await
                    .map(|entered| (target.core.core_id, entered.space_id))
                    .map_err(|err| err.to_string()),
            },
        };
        let (core_id, space_id) = match entered {
            Ok(entered) => entered,
            Err(message) => {
                self.worktree_picker().error = message;
                return Ok(self.publish_from_view(&client.snapshot()));
            }
        };
        self.worktree_picker().close();
        client
            .refresh()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        if client.core_id() == core_id {
            // The layout read can be older than the Space; selecting an unknown Space does nothing.
            let mut views = client.subscribe();
            let _ = timeout(
                SPACE_ARRIVAL,
                views.wait_for(|view| view.model.space(&space_id).is_some()),
            )
            .await;
            client.select_space(&space_id);
        }
        Ok(self.reconcile_and_publish().await)
    }
}

#[cfg(test)]
mod tests {
    use super::super::LayoutShellIntent;
    use super::*;

    fn source(checkout: &str) -> WorktreeSourceInfo {
        WorktreeSourceInfo {
            common_dir: format!("{checkout}/.git"),
            checkout: checkout.to_owned(),
        }
    }

    #[test]
    fn open_intent_carries_an_optional_space() {
        let parse = |json: &str| serde_json::from_str::<LayoutShellIntent>(json).expect("intent");
        assert_eq!(
            parse(r#"{"type":"openWorktreePicker"}"#),
            LayoutShellIntent::OpenWorktreePicker {
                mode: None,
                space_id: None,
            }
        );
        assert_eq!(
            parse(r#"{"type":"openWorktreePicker","mode":"new","spaceId":"sp-b"}"#),
            LayoutShellIntent::OpenWorktreePicker {
                mode: Some(String::from("new")),
                space_id: Some(String::from("sp-b")),
            }
        );
    }

    #[test]
    fn a_new_branch_is_planned_beside_the_source_checkout() {
        let planned = |checkout: &str, branch: &str| match WorktreeEntry::NewBranch(branch.into())
            .into_choice(&source(checkout))
        {
            Ok(EnterWorktreeChoice::Branch { branch, expected }) => (branch, expected.path),
            other => panic!("expected a branch choice, got {other:?}"),
        };
        assert_eq!(
            planned("/Users/dev/Code/sigo", "feature/worktree-menu"),
            (
                "feature/worktree-menu".into(),
                "/Users/dev/Code/sigo.worktrees/feature+worktree-menu".into()
            )
        );
        assert_eq!(
            planned("/Users/dev/Code/sigo/", "  fix/auth/login  "),
            (
                "fix/auth/login".into(),
                "/Users/dev/Code/sigo.worktrees/fix+auth+login".into()
            )
        );
        assert!(
            WorktreeEntry::NewBranch("  ".into())
                .into_choice(&source("/repo"))
                .is_err()
        );
    }

    #[test]
    fn filtering_matches_any_field_and_closing_forgets_the_repository() {
        let entry = |path: &str, branch: &str| WorktreeEntryVm {
            path: path.into(),
            branch: branch.into(),
            ..WorktreeEntryVm::default()
        };
        let mut state = WorktreePickerState {
            open: true,
            all_entries: vec![entry("/repo", "main"), entry("/repo-idle", "feat/Idle")],
            ..WorktreePickerState::default()
        };
        assert_eq!(state.to_vm().entries.len(), 2);
        state.set_query(" IDLE ".into());
        assert_eq!(
            state.to_vm().entries,
            vec![entry("/repo-idle", "feat/Idle")]
        );
        state.close();
        let vm = state.to_vm();
        assert!(!vm.open && vm.entries.is_empty() && vm.query.is_empty());
    }
}
