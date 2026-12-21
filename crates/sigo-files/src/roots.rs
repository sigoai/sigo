//! Opaque Files root handles and canonical handle registry.

use std::collections::HashMap;
use std::path::Path;

use sigo_protocol::files::v1::FilesRootInfo;
use uuid::Uuid;

use crate::local_source::ResolvedLocalRoot;
use crate::paths::{remote_posix_relative, to_posix_relative};
use crate::remote_machine::RemotePlatform;

#[derive(Debug, Clone)]
pub struct ManagedFilesRoot {
    pub info: FilesRootInfo,
    pub resolved: ResolvedLocalRoot,
    pub is_remote_machine: bool,
    pub machine_id: Option<String>,
    pub remote_platform: Option<RemotePlatform>,
    pub scoped_file_path: Option<String>,
}

#[derive(Default)]
pub(crate) struct RootRegistry {
    pub(crate) roots_by_handle: HashMap<String, ManagedFilesRoot>,
    pub(crate) handles_by_canonical_key: HashMap<String, String>,
    pub(crate) scoped_handles_by_key: HashMap<String, String>,
}

impl RootRegistry {
    pub(crate) fn canonical_key(
        is_remote: bool,
        machine_id: Option<&str>,
        root_path: &Path,
    ) -> String {
        let p = root_path.to_string_lossy();
        if is_remote {
            format!("remote:{}:{p}", machine_id.unwrap_or(""))
        } else {
            format!("local:{p}")
        }
    }

    pub(crate) fn register_root(
        &mut self,
        resolved: ResolvedLocalRoot,
        is_remote_machine: bool,
        machine_id: Option<String>,
        remote_platform: Option<RemotePlatform>,
    ) -> FilesRootInfo {
        let key = Self::canonical_key(
            is_remote_machine,
            machine_id.as_deref(),
            &resolved.root_path,
        );
        if let Some(existing_handle) = self.handles_by_canonical_key.get(&key).cloned()
            && let Some(existing) = self.roots_by_handle.get_mut(&existing_handle)
        {
            let root_path_str = resolved.root_path.to_string_lossy().into_owned();
            existing.info.name.clone_from(&resolved.name);
            existing.info.kind = resolved.kind as i32;
            existing.info.has_branch = resolved.branch.is_some();
            existing.info.branch = resolved.branch.clone().unwrap_or_default();
            existing.info.is_machine_target = is_remote_machine;
            existing.info.has_root_path = !root_path_str.is_empty();
            existing.info.root_path = root_path_str;
            existing.resolved = resolved;
            existing.remote_platform = remote_platform;
            return existing.info.clone();
        }
        let handle = Uuid::new_v4().to_string();
        let root_path_str = resolved.root_path.to_string_lossy().into_owned();
        let info = FilesRootInfo {
            handle: handle.clone(),
            name: resolved.name.clone(),
            kind: resolved.kind as i32,
            branch: resolved.branch.clone().unwrap_or_default(),
            has_branch: resolved.branch.is_some(),
            is_machine_target: is_remote_machine,
            revision: 1,
            has_root_path: !root_path_str.is_empty(),
            root_path: root_path_str,
        };
        self.roots_by_handle.insert(
            handle.clone(),
            ManagedFilesRoot {
                info: info.clone(),
                resolved,
                is_remote_machine,
                machine_id,
                remote_platform,
                scoped_file_path: None,
            },
        );
        self.handles_by_canonical_key.insert(key, handle);
        info
    }

    pub(crate) fn register_scoped_file_root(
        &mut self,
        resolved: ResolvedLocalRoot,
        is_remote_machine: bool,
        machine_id: Option<String>,
        remote_platform: Option<RemotePlatform>,
        scoped_file_path: String,
    ) -> FilesRootInfo {
        let base_key = Self::canonical_key(
            is_remote_machine,
            machine_id.as_deref(),
            &resolved.root_path,
        );
        let scoped_key = format!("{base_key}\0{scoped_file_path}");
        if let Some(existing_handle) = self.scoped_handles_by_key.get(&scoped_key)
            && let Some(existing) = self.roots_by_handle.get(existing_handle)
        {
            return existing.info.clone();
        }
        let handle = Uuid::new_v4().to_string();
        let root_path_str = resolved.root_path.to_string_lossy().into_owned();
        let info = FilesRootInfo {
            handle: handle.clone(),
            name: resolved.name.clone(),
            kind: resolved.kind as i32,
            branch: resolved.branch.clone().unwrap_or_default(),
            has_branch: resolved.branch.is_some(),
            is_machine_target: is_remote_machine,
            revision: 1,
            has_root_path: !root_path_str.is_empty(),
            root_path: root_path_str,
        };
        self.roots_by_handle.insert(
            handle.clone(),
            ManagedFilesRoot {
                info: info.clone(),
                resolved,
                is_remote_machine,
                machine_id,
                remote_platform,
                scoped_file_path: Some(scoped_file_path),
            },
        );
        self.scoped_handles_by_key.insert(scoped_key, handle);
        info
    }

    pub(crate) fn find_open_root_containing_file(
        &self,
        is_remote: bool,
        machine_id: Option<&str>,
        file_path: &Path,
    ) -> Option<(FilesRootInfo, String)> {
        let mut best: Option<(FilesRootInfo, String, usize)> = None;
        for managed in self.roots_by_handle.values() {
            if managed.scoped_file_path.is_some() {
                continue;
            }
            if managed.is_remote_machine != is_remote {
                continue;
            }
            if is_remote && managed.machine_id.as_deref() != machine_id {
                continue;
            }
            let rel = if is_remote {
                remote_posix_relative(
                    &managed.resolved.root_path.to_string_lossy(),
                    &file_path.to_string_lossy(),
                )
            } else {
                to_posix_relative(&managed.resolved.root_path, file_path)
            };
            let Some(rel) = rel else {
                continue;
            };
            let root_len = managed.resolved.root_path.as_os_str().len();
            if best.as_ref().is_none_or(|(_, _, prev)| root_len > *prev) {
                best = Some((managed.info.clone(), rel, root_len));
            }
        }
        best.map(|(info, rel, _)| (info, rel))
    }
}
