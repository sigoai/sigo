//! What the menus of the sidebar and the tab strip do to a whole Space, its worktree, or a
//! terminal that no visible tab shows.

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{EnvironmentClient, WorktreeRemovalRefusalInfo};
use sigo_layout_client::{CloseDisposition, LayoutClient, LayoutEditResult};
use sigo_shell_client::{SidebarInboxSlice, SidebarSpacesSlice, SliceReceiver};

use super::{LayoutController, LayoutShellSnapshot};
use crate::state::ShellError;

/// What removing the worktree of a Space would mean, read before the question is asked.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStateVm {
    pub path: String,
    /// Empty when no branch is checked out.
    pub branch: String,
    pub changed_files: u32,
    pub removable: bool,
    /// Why it cannot be removed, as a sentence. Empty when it can.
    pub reason: String,
}

const fn refusal_text(refusal: WorktreeRemovalRefusalInfo) -> &'static str {
    match refusal {
        WorktreeRemovalRefusalInfo::RemoteMachine => {
            "This Space runs on another machine. Remove the worktree there."
        }
        WorktreeRemovalRefusalInfo::NoFolder => "Its folder is not on this disk.",
        WorktreeRemovalRefusalInfo::NotWorktree => "Its folder is not a Git worktree.",
        WorktreeRemovalRefusalInfo::MainCheckout => "This is the main checkout of its repository.",
        WorktreeRemovalRefusalInfo::Locked => {
            "Git keeps this worktree locked. Run `git worktree unlock` first."
        }
        WorktreeRemovalRefusalInfo::Shared => "Another Space works in this folder too.",
        WorktreeRemovalRefusalInfo::ChangedFiles => "It has files that are not committed.",
    }
}

impl LayoutController {
    /// Tells the closes which terminals are agents, and which of those are busy.
    pub(crate) fn attach_sidebar(
        &self,
        sidebar: SliceReceiver<SidebarSpacesSlice>,
        inbox: SliceReceiver<SidebarInboxSlice>,
    ) {
        let _ = self.inner.sidebar.set(sidebar);
        let _ = self.inner.sidebar_inbox.set(inbox);
    }

    /// What the sidebar calls a terminal: the name it was given, else the title of its agent, else
    /// its own title.
    pub(super) fn title_on_screen(&self, core_id: &str, terminal_id: &str) -> Option<String> {
        let sidebar = self.inner.sidebar.get()?.borrow_clone();
        let row = sidebar
            .computers
            .iter()
            .flat_map(|computer| &computer.spaces)
            .flat_map(|space| &space.terminals)
            .find(|row| row.terminal_id == terminal_id && row.core_id == core_id)?;
        if let Some(name) = &row.given_name {
            return Some(name.clone());
        }
        let agents = self.inner.sidebar_inbox.get()?.borrow_clone().entries;
        agents
            .into_iter()
            .find(|agent| agent.terminal_id == terminal_id && agent.core_id == core_id)
            .map(|agent| agent.title)
            .filter(|title| !title.is_empty())
            .or_else(|| (row.title != terminal_id).then(|| row.title.clone()))
    }

    pub(super) async fn close_space(
        &self,
        client: &LayoutClient,
        space_id: String,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let sidebar = self
            .inner
            .sidebar
            .get()
            .map(SliceReceiver::borrow_clone)
            .unwrap_or_default();
        let is_agent = |terminal_id: &str| {
            sidebar
                .computers
                .iter()
                .flat_map(|computer| &computer.spaces)
                .flat_map(|space| &space.terminals)
                .any(|terminal| {
                    terminal.is_agent
                        && terminal.terminal_id == terminal_id
                        && terminal.core_id == client.core_id()
                })
        };
        let closed = client.close_space(space_id, is_agent).await;
        // Also after a failure: some of its tabs may be closed.
        let snapshot = self.reconcile_and_publish().await;
        closed.map_err(ShellError::from_layout)?;
        Ok(snapshot)
    }

    /// Ends a program that a tab of the attached core shows. `false` when none does.
    pub(crate) async fn end_placed_terminal(
        &self,
        core_id: &str,
        terminal_id: &str,
    ) -> Result<bool, ShellError> {
        let Some(client) = self.current_client().filter(|c| c.core_id() == core_id) else {
            return Ok(false);
        };
        let ended = client.end_terminal(terminal_id).await;
        self.reconcile_and_publish().await;
        ended.map_err(ShellError::from_layout)
    }

    pub(super) fn active_layout(&self) -> Result<(EnvironmentClient, LayoutClient), ShellError> {
        self.inner
            .client
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(|active| (active.handle.env.clone(), active.client.clone()))
            .ok_or_else(ShellError::not_connected)
    }

    /// Reads what removing the worktree of a Space would mean. Changes nothing.
    pub async fn worktree_state(&self, space_id: &str) -> Result<WorktreeStateVm, ShellError> {
        let (env, client) = self.active_layout()?;
        let info = env
            .check_worktree_removal(client.core_id(), space_id)
            .await
            .map_err(ShellError::from_environment)?;
        self.worktree_paths()
            .insert(space_id.to_owned(), info.path.clone());
        Ok(WorktreeStateVm {
            path: info.path,
            branch: info.branch,
            changed_files: info.changed_files,
            removable: info.refusal.is_none(),
            reason: info
                .refusal
                .map(refusal_text)
                .unwrap_or_default()
                .to_owned(),
        })
    }

    /// Deletes the folder of the worktree that `worktree_state` showed, then ends the programs of
    /// the Space and closes it. Its branch stays.
    pub async fn remove_worktree(
        &self,
        space_id: &str,
        discard_changes: bool,
    ) -> Result<(), ShellError> {
        let (env, client) = self.active_layout()?;
        let shown = self.worktree_paths().remove(space_id);
        let path = match shown {
            Some(path) => path,
            None => self.worktree_state(space_id).await?.path,
        };
        let info = env
            .remove_worktree(client.core_id(), space_id, &path, discard_changes)
            .await
            .map_err(ShellError::from_environment)?;
        if !info.removed {
            let reason = info.refusal.map_or("Git did not remove it.", refusal_text);
            return Err(ShellError::Notice(reason.to_owned()));
        }
        let ended = end_space(&client, space_id).await;
        self.reconcile_and_publish().await;
        ended
    }

    /// The folder each question showed, so an answer never removes another one.
    fn worktree_paths(
        &self,
    ) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<String, String>> {
        self.inner
            .worktree_paths
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

async fn end_space(client: &LayoutClient, space_id: &str) -> Result<(), ShellError> {
    let tabs: Vec<String> = client.with_current_view(|view| {
        let space = view.model.space(space_id);
        space.map_or_else(Vec::new, |space| {
            space.tabs.iter().map(|tab| tab.id.clone()).collect()
        })
    });
    let mut all_ended = true;
    for tab in tabs {
        let outcome = client
            .close_tab(space_id.to_owned(), tab, CloseDisposition::End)
            .await;
        all_ended &= matches!(
            outcome,
            Ok(LayoutEditResult::Settled { release_failures, .. }) if release_failures.is_empty()
        );
    }
    if all_ended {
        Ok(())
    } else {
        Err(ShellError::Notice(String::from(
            "The worktree is gone, but a program in this Space did not end.",
        )))
    }
}
