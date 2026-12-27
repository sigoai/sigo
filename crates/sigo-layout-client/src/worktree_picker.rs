//! A picker remains bound to one repository even if the active Space changes while it is open.

use sigo_environment_client::{
    ConnectedCoreHandle, EnterWorktreeChoice, EnvironmentClientError, WorktreeBranchPlanInfo,
    WorktreeBranchPlanKindInfo, WorktreeCatalogInfo, WorktreeCatalogKindInfo, WorktreeSourceInfo,
};
use sigo_types::id::SpaceId;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PickerMode {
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
}

#[derive(Debug, thiserror::Error)]
pub enum PickerError {
    #[error("This Space is not a Git repository.")]
    NotRepository,
    #[error("Branch name cannot be empty.")]
    EmptyBranch,
}

/// What the user confirmed in the picker.
pub enum WorktreeEntry {
    /// An existing checkout, by path.
    Checkout(String),
    /// A new branch, checked out into its own worktree.
    NewBranch(String),
}

fn worktree_branch_path(source_checkout: &str, branch: &str) -> String {
    format!(
        "{}.worktrees/{}",
        source_checkout.trim_end_matches('/'),
        branch.replace('/', "+")
    )
}

impl WorktreeEntry {
    fn into_choice(self, source: &WorktreeSourceInfo) -> Result<EnterWorktreeChoice, PickerError> {
        match self {
            Self::Checkout(path) => Ok(EnterWorktreeChoice::Open { path }),
            Self::NewBranch(branch) => {
                let branch = branch.trim().to_owned();
                if branch.is_empty() {
                    return Err(PickerError::EmptyBranch);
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

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorktreeCheckout {
    pub path: String,
    pub branch: String,
    pub head: String,
    pub space_id: Option<SpaceId>,
    pub space_name: String,
    pub is_main: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorktreePickerSnapshot {
    pub open: bool,
    pub mode: PickerMode,
    pub query: String,
    pub error: String,
    pub source_common_dir: String,
    pub source_checkout: String,
    pub entries: Vec<WorktreeCheckout>,
}

struct Repository {
    core: ConnectedCoreHandle,
    space_id: SpaceId,
    source: WorktreeSourceInfo,
    entries: Vec<WorktreeCheckout>,
}

#[derive(Default)]
enum PickerStage {
    #[default]
    Closed,
    NotRepository,
    Repository(Box<Repository>),
}

#[derive(Default)]
pub struct WorktreePicker {
    stage: PickerStage,
    mode: PickerMode,
    query: String,
    error: String,
}

impl WorktreePicker {
    #[must_use]
    pub fn open(
        core: ConnectedCoreHandle,
        space_id: SpaceId,
        mode: Option<&str>,
        catalog: WorktreeCatalogInfo,
    ) -> Self {
        let mut state = Self {
            mode: PickerMode::parse(mode),
            ..Self::default()
        };
        let Some(source) = catalog
            .source
            .filter(|_| catalog.kind == WorktreeCatalogKindInfo::Repository)
        else {
            state.stage = PickerStage::NotRepository;
            state.error = PickerError::NotRepository.to_string();
            return state;
        };
        let entries = catalog
            .checkouts
            .into_iter()
            .map(|entry| WorktreeCheckout {
                is_main: entry.path == catalog.main,
                path: entry.path,
                branch: entry.branch.unwrap_or_default(),
                head: entry.head.unwrap_or_default(),
                space_id: entry.space.as_ref().map(|space| space.id.clone()),
                space_name: entry.space.map(|space| space.name).unwrap_or_default(),
            })
            .collect();
        state.stage = PickerStage::Repository(Box::new(Repository {
            core,
            space_id,
            source,
            entries,
        }));
        state
    }

    pub fn set_mode(&mut self, mode: &str) {
        self.mode = PickerMode::parse(Some(mode));
        self.error.clear();
    }

    pub fn set_query(&mut self, query: String) {
        self.query = query;
    }

    pub fn close(&mut self) {
        *self = Self {
            mode: self.mode,
            ..Self::default()
        };
    }

    pub fn show_error(&mut self, message: String) {
        self.error = message;
    }

    #[must_use]
    pub fn snapshot(&self) -> WorktreePickerSnapshot {
        let mut view = WorktreePickerSnapshot {
            open: !matches!(self.stage, PickerStage::Closed),
            mode: self.mode,
            query: self.query.clone(),
            error: self.error.clone(),
            ..WorktreePickerSnapshot::default()
        };
        if let PickerStage::Repository(repository) = &self.stage {
            view.source_common_dir
                .clone_from(&repository.source.common_dir);
            view.source_checkout.clone_from(&repository.source.checkout);
            view.entries = visible_entries(&repository.entries, &self.query);
        }
        view
    }

    /// Capture the original target before awaiting the Host. Never retarget a choice.
    pub fn prepare_entry(&self, entry: WorktreeEntry) -> Result<WorktreeAction, PickerError> {
        let PickerStage::Repository(repository) = &self.stage else {
            return Err(PickerError::NotRepository);
        };
        Ok(WorktreeAction {
            core: repository.core.clone(),
            space_id: repository.space_id.clone(),
            source: repository.source.clone(),
            choice: entry.into_choice(&repository.source)?,
        })
    }
}

fn visible_entries(entries: &[WorktreeCheckout], query: &str) -> Vec<WorktreeCheckout> {
    let needle = query.trim().to_ascii_lowercase();
    entries
        .iter()
        .filter(|entry| {
            [&entry.path, &entry.branch, &entry.space_name]
                .iter()
                .any(|text| text.to_ascii_lowercase().contains(&needle))
        })
        .cloned()
        .collect()
}

pub struct WorktreeAction {
    pub core: ConnectedCoreHandle,
    space_id: SpaceId,
    source: WorktreeSourceInfo,
    choice: EnterWorktreeChoice,
}

impl WorktreeAction {
    pub async fn enter(&self) -> Result<SpaceId, EnvironmentClientError> {
        self.core
            .env
            .enter_worktree(
                &self.core.core_id,
                &self.space_id,
                &self.source,
                &self.choice,
            )
            .await
            .map(|entered| entered.space_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(checkout: &str) -> WorktreeSourceInfo {
        WorktreeSourceInfo {
            common_dir: format!("{checkout}/.git"),
            checkout: checkout.to_owned(),
        }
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
        let entry = |path: &str, branch: &str| WorktreeCheckout {
            path: path.into(),
            branch: branch.into(),
            ..WorktreeCheckout::default()
        };
        let entries = [entry("/repo", "main"), entry("/repo-idle", "feat/Idle")];
        assert_eq!(visible_entries(&entries, "").len(), 2);
        assert_eq!(
            visible_entries(&entries, " IDLE "),
            vec![entry("/repo-idle", "feat/Idle")]
        );
        let mut state = WorktreePicker {
            stage: PickerStage::NotRepository,
            ..WorktreePicker::default()
        };
        state.set_query(" IDLE ".into());
        assert!(
            state
                .prepare_entry(WorktreeEntry::Checkout("/repo".into()))
                .is_err()
        );
        state.close();
        let view = state.snapshot();
        assert!(!view.open && view.entries.is_empty() && view.query.is_empty());
    }
}
