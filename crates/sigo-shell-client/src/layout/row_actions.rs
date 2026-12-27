//! The worktree shown in a confirmation belongs to one Space on one core.

use super::LayoutTarget;
use sigo_environment_client::{
    ConnectedCoreHandle, EnvironmentClientError, WorktreeRemovalInfo, WorktreeRemovalRefusalInfo,
};
use sigo_types::id::SpaceId;
use std::collections::BTreeMap;
use std::sync::Mutex;

#[derive(Default)]
pub struct WorktreeRemoval {
    shown: Mutex<BTreeMap<(LayoutTarget, SpaceId), String>>,
}

#[derive(Debug, thiserror::Error)]
pub enum RemovalError {
    #[error(transparent)]
    Environment(#[from] EnvironmentClientError),
    #[error("{0}")]
    Refused(&'static str),
}

impl WorktreeRemoval {
    pub async fn check(
        &self,
        handle: &ConnectedCoreHandle,
        space_id: SpaceId,
    ) -> Result<WorktreeRemovalInfo, EnvironmentClientError> {
        let info = handle
            .env
            .check_worktree_removal(&handle.core_id, &space_id)
            .await?;
        self.shown
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert((LayoutTarget::from(handle), space_id), info.path.clone());
        Ok(info)
    }

    pub async fn remove(
        &self,
        handle: &ConnectedCoreHandle,
        space_id: &SpaceId,
        discard_changes: bool,
    ) -> Result<(), RemovalError> {
        let key = (LayoutTarget::from(handle), space_id.clone());
        let shown = self
            .shown
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&key);
        let path = match shown {
            Some(path) => path,
            None => {
                handle
                    .env
                    .check_worktree_removal(&handle.core_id, space_id)
                    .await?
                    .path
            }
        };
        let info = handle
            .env
            .remove_worktree(&handle.core_id, space_id, &path, discard_changes)
            .await?;
        if info.removed {
            Ok(())
        } else {
            Err(RemovalError::Refused(
                info.refusal.map_or("Git did not remove it.", refusal_text),
            ))
        }
    }
}

pub const fn refusal_text(refusal: WorktreeRemovalRefusalInfo) -> &'static str {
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
