//! Files root opening, terminal location and terminal path resolution.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    DocGetParams, DocGetResult, METHOD_DOC_GET, MachineState, TerminalListParams, TerminalState,
};
use serde_json::Value;
use sigo_protocol::files::v1::{
    FilesRootInfo, FilesRootKind, FilesTerminalPathTarget, FilesTerminalResolveMode,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::error::codes;
use tokio::sync::watch as sync_watch;

use sigo_types::sync::MutexExt;

use crate::local_source::ResolvedLocalRoot;

use super::{
    CoreLookup, FILES_ROOT_OPEN_DEADLINE, FILES_TERMINAL_RESOLVE_DEADLINE, FilePaneAuth,
    FilesManager, TerminalLocation, TerminalResolveOutput, collect_layout_file_paths,
    collect_space_terminals, terminal_effective_cwd,
};
use crate::error::FilesError;
use crate::local_source::resolve_local_root;
use crate::paths::{
    canonical_local_file_path, is_inside_root, is_valid_absolute_path, remote_posix_relative,
    split_parent_dir, to_posix_relative, validate_relative_path,
};
use crate::remote_machine::{
    ConnectedRemoteMachine, DEFAULT_REMOTE_EXEC_TIMEOUT_SECS, RemotePlatform, resolve_remote_root,
};
use crate::terminal_resolve::{resolve_local_terminal_path, resolve_remote_terminal_path};

impl FilesManager {
    pub(super) async fn find_core(&self, core_id: &str) -> Option<CoreLookup> {
        let cores = self.terminal_root.list_core_sessions().await;
        if let Some(entry) = cores.iter().find(|entry| entry.core_id == core_id) {
            return Some(CoreLookup::Local(entry.session.clone()));
        }
        for entry in cores {
            let session = entry.session;
            if let Ok(machines) = session.machine_list().await
                && let Some(machine) = machines
                    .machines
                    .into_iter()
                    .find(|m| m.id == core_id && !m.name.is_empty())
            {
                return Some(CoreLookup::Remote {
                    session,
                    machine_id: machine.id,
                    machine_name: machine.name,
                    connected: machine.state == MachineState::Connected,
                });
            }
        }
        None
    }

    async fn read_layout_value(session: &CoreSession, machine_name: Option<&str>) -> Option<Value> {
        for doc_name in ["herdr-app", "herdr.layout"] {
            let params = DocGetParams {
                name: doc_name.to_owned(),
                on: machine_name.map(ToOwned::to_owned),
            };
            let res: Result<DocGetResult, _> = session
                .call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
                .await;
            if let Ok(doc) = res {
                return Some(doc.value);
            }
        }
        None
    }

    async fn resolve_terminal_location(
        &self,
        environment_id: &str,
        reference: &TerminalRef,
    ) -> Option<TerminalLocation> {
        if reference.environment_id != environment_id
            || reference.core_id.is_empty()
            || reference.terminal_id.is_empty()
        {
            return None;
        }
        let lookup = self.find_core(&reference.core_id).await?;
        let (session, is_remote, machine_id, machine_name, connected, routed_addr) = match lookup {
            CoreLookup::Local(session) => (
                session,
                false,
                None,
                None,
                true,
                reference.terminal_id.clone(),
            ),
            CoreLookup::Remote {
                session,
                machine_id,
                machine_name,
                connected,
            } => {
                let routed = format!("{}/{}", machine_name, reference.terminal_id);
                (
                    session,
                    true,
                    Some(machine_id),
                    Some(machine_name),
                    connected,
                    routed,
                )
            }
        };

        if let Ok(term) = session.terminal_get(&routed_addr).await
            && let Some(cwd) = terminal_effective_cwd(&term)
        {
            return Some(TerminalLocation {
                cwd,
                is_remote_machine: is_remote,
                machine_id,
                machine_name,
                session,
                connected,
            });
        }

        // Fallback to terminal_list directory snapshot (matches `files-channel-location.ts`).
        if let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
            && let Some(term) = list.terminals.iter().find(|t| t.address == routed_addr)
            && let Some(cwd) = terminal_effective_cwd(term)
        {
            return Some(TerminalLocation {
                cwd,
                is_remote_machine: is_remote,
                machine_id,
                machine_name,
                session,
                connected,
            });
        }

        None
    }

    pub async fn open_root(
        &self,
        environment_id: &str,
        reference: &TerminalRef,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<FilesRootInfo, FilesError> {
        let location = self
            .resolve_terminal_location(environment_id, reference)
            .await
            .ok_or_else(|| FilesError::terminal_not_found("Terminal could not be found."))?;
        if location.is_remote_machine {
            if !location.connected {
                return Err(FilesError::unavailable("Remote machine is disconnected."));
            }
            let (Some(machine_id), Some(machine_name)) =
                (location.machine_id.clone(), location.machine_name.clone())
            else {
                return Err(FilesError::unavailable("Remote machine is disconnected."));
            };
            let machine = ConnectedRemoteMachine {
                session: location.session,
                machine_name,
            };
            let (resolved, platform) = resolve_remote_root(
                &machine,
                &location.cwd,
                DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                cancel,
            )
            .await?;
            let mut reg = self.registry.lock_unpoisoned();
            return Ok(reg.register_root(resolved, true, Some(machine_id), Some(platform)));
        }
        let resolved = resolve_local_root(&location.cwd, FILES_ROOT_OPEN_DEADLINE, cancel).await?;
        let mut reg = self.registry.lock_unpoisoned();
        Ok(reg.register_root(resolved, false, None, None))
    }

    pub async fn open_root_for_file(
        &self,
        environment_id: &str,
        core_id: &str,
        file_path: &str,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<(FilesRootInfo, String), FilesError> {
        if !is_valid_absolute_path(file_path) {
            return Err(FilesError::invalid_path("Expected an absolute file path."));
        }
        if environment_id.is_empty() || core_id.is_empty() {
            return Err(FilesError::root_not_found(
                "Target core could not be found.",
            ));
        }
        let lookup = self
            .find_core(core_id)
            .await
            .ok_or_else(|| FilesError::root_not_found("Target core could not be found."))?;

        match lookup {
            CoreLookup::Local(session) => {
                let (parent_dir, _) = split_parent_dir(file_path, false);
                let canonical_target = canonical_local_file_path(Path::new(file_path));

                if let Some(ref canonical) = canonical_target {
                    let reg = self.registry.lock_unpoisoned();
                    if let Some(found) = reg.find_open_root_containing_file(false, None, canonical)
                    {
                        return Ok(found);
                    }
                }

                let auth = Self::authorize_local_file_pane_path(
                    &session,
                    file_path,
                    canonical_target.as_deref(),
                    cancel,
                )
                .await?
                .ok_or_else(|| {
                    FilesError::outside_root(
                        "File path is not inside an authorized Files root or layout File pane.",
                    )
                })?;

                let resolved =
                    resolve_local_root(&parent_dir, FILES_ROOT_OPEN_DEADLINE, cancel).await?;
                let relative_path = canonical_target
                    .as_deref()
                    .and_then(|p| to_posix_relative(&resolved.root_path, p))
                    .ok_or_else(|| {
                        FilesError::outside_root("File path is outside the resolved root.")
                    })?;

                let mut reg = self.registry.lock_unpoisoned();
                let root =
                    if resolved.kind == FilesRootKind::Directory && auth == FilePaneAuth::Layout {
                        reg.register_scoped_file_root(
                            resolved,
                            false,
                            None,
                            None,
                            relative_path.clone(),
                        )
                    } else {
                        reg.register_root(resolved, false, None, None)
                    };
                Ok((root, relative_path))
            }
            CoreLookup::Remote {
                session,
                machine_id,
                machine_name,
                connected,
            } => {
                if !connected {
                    return Err(FilesError::unavailable("Remote machine is disconnected."));
                }
                {
                    let reg = self.registry.lock_unpoisoned();
                    if let Some(found) = reg.find_open_root_containing_file(
                        true,
                        Some(&machine_id),
                        Path::new(file_path),
                    ) {
                        return Ok(found);
                    }
                }
                let mut authorized = false;
                if let Some(layout) = Self::read_layout_value(&session, Some(&machine_name)).await {
                    let mut pinned = Vec::new();
                    collect_layout_file_paths(&layout, &mut pinned);
                    if pinned.iter().any(|p| p == file_path) {
                        authorized = true;
                    }
                }
                if !authorized {
                    return Err(FilesError::outside_root(
                        "File path is not inside an authorized Files root or layout File pane.",
                    ));
                }
                let (parent_dir, _) = split_parent_dir(file_path, true);
                let machine = ConnectedRemoteMachine {
                    session,
                    machine_name,
                };
                let (resolved, platform) = resolve_remote_root(
                    &machine,
                    &parent_dir,
                    DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                    cancel,
                )
                .await?;
                let relative_path =
                    remote_posix_relative(&resolved.root_path.to_string_lossy(), file_path)
                        .ok_or_else(|| {
                            FilesError::outside_root("File path is outside the resolved root.")
                        })?;
                let mut reg = self.registry.lock_unpoisoned();
                let root = reg.register_root(resolved, true, Some(machine_id), Some(platform));
                Ok((root, relative_path))
            }
        }
    }

    async fn authorize_local_file_pane_path(
        session: &CoreSession,
        raw_path: &str,
        canonical_target: Option<&Path>,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<Option<FilePaneAuth>, FilesError> {
        // 1. Check active `herdr-app` LayoutSnapshot `{ file: { path } }` blocks.
        if let Some(layout) = Self::read_layout_value(session, None).await {
            let mut pinned_paths = Vec::new();
            collect_layout_file_paths(&layout, &mut pinned_paths);
            for pinned in pinned_paths {
                if pinned == raw_path {
                    return Ok(Some(FilePaneAuth::Layout));
                }
                if let Some(target_real) = canonical_target
                    && let Some(pinned_real) = canonical_local_file_path(Path::new(&pinned))
                    && pinned_real == target_real
                {
                    return Ok(Some(FilePaneAuth::Layout));
                }
            }
        }

        // 2. Check whether the path lies inside any live terminal's Files root on this core.
        let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
        else {
            return Ok(None);
        };
        let target_check = canonical_target
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from(raw_path));
        let mut seen_cwds = HashSet::new();
        for term in list.terminals {
            if *cancel.borrow() {
                return Err(FilesError::cancelled());
            }
            if term.address.contains('/') || term.state != TerminalState::Live {
                continue;
            }
            let Some(cwd) = terminal_effective_cwd(&term) else {
                continue;
            };
            if !seen_cwds.insert(cwd.clone()) {
                continue;
            }
            if let Ok(resolved) = resolve_local_root(&cwd, FILES_ROOT_OPEN_DEADLINE, cancel).await
                && is_inside_root(&resolved.root_path, &target_check)
                && resolved.root_path != target_check
            {
                return Ok(Some(FilePaneAuth::TerminalRoot));
            }
        }
        Ok(None)
    }

    pub async fn open_root_for_space(
        &self,
        environment_id: &str,
        core_id: &str,
        space_id: &str,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<FilesRootInfo, FilesError> {
        if environment_id.is_empty() || core_id.is_empty() || space_id.is_empty() {
            return Err(FilesError::root_not_found(
                "Space folder could not be found.",
            ));
        }
        let lookup = self
            .find_core(core_id)
            .await
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;
        let (session, remote_info) = match lookup {
            CoreLookup::Local(session) => (session, None),
            CoreLookup::Remote {
                session,
                machine_id,
                machine_name,
                connected,
            } => {
                if !connected {
                    return Err(FilesError::unavailable("Remote machine is disconnected."));
                }
                (session, Some((machine_id, machine_name)))
            }
        };

        let remote_name = remote_info.as_ref().map(|(_, name)| name.as_str());
        let layout = Self::read_layout_value(&session, remote_name)
            .await
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;
        let space = layout
            .get("spaces")
            .and_then(Value::as_array)
            .and_then(|spaces| {
                spaces
                    .iter()
                    .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id))
            })
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;

        let mut cwds: HashMap<String, String> = HashMap::new();
        let remote_prefix = remote_name.map(|n| format!("{n}/"));
        if let Ok(list) = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await
        {
            for term in list.terminals {
                if term.state != TerminalState::Live {
                    continue;
                }
                let local_addr = match &remote_prefix {
                    Some(prefix) => match term.address.strip_prefix(prefix) {
                        Some(stripped) => stripped.to_owned(),
                        None => continue,
                    },
                    None => {
                        if term.address.contains('/') {
                            continue;
                        }
                        term.address.clone()
                    }
                };
                if let Some(cwd) = terminal_effective_cwd(&term) {
                    cwds.entry(local_addr).or_insert(cwd);
                }
            }
        }

        let mut terminals_in_space = Vec::new();
        collect_space_terminals(space, &mut terminals_in_space);
        let mut space_cwd = terminals_in_space
            .iter()
            .find_map(|addr| cwds.get(addr).cloned())
            .or_else(|| {
                space
                    .get("folder")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            });

        if space_cwd.is_none() {
            for addr in terminals_in_space {
                if *cancel.borrow() {
                    return Err(FilesError::cancelled());
                }
                let routed = match remote_name {
                    Some(name) => format!("{name}/{addr}"),
                    None => addr,
                };
                if let Ok(term) = session.terminal_get(&routed).await
                    && let Some(cwd) = terminal_effective_cwd(&term)
                {
                    space_cwd = Some(cwd);
                    break;
                }
            }
        }

        let cwd = space_cwd
            .ok_or_else(|| FilesError::root_not_found("Space folder could not be found."))?;

        if let Some((machine_id, machine_name)) = remote_info {
            let machine = ConnectedRemoteMachine {
                session,
                machine_name,
            };
            let (resolved, platform) =
                resolve_remote_root(&machine, &cwd, DEFAULT_REMOTE_EXEC_TIMEOUT_SECS, cancel)
                    .await?;
            let mut reg = self.registry.lock_unpoisoned();
            return Ok(reg.register_root(resolved, true, Some(machine_id), Some(platform)));
        }

        let resolved = resolve_local_root(&cwd, FILES_ROOT_OPEN_DEADLINE, cancel).await?;
        let mut reg = self.registry.lock_unpoisoned();
        Ok(reg.register_root(resolved, false, None, None))
    }

    pub async fn resolve_terminal_path(
        &self,
        environment_id: &str,
        reference: &TerminalRef,
        target: &FilesTerminalPathTarget,
        mode: FilesTerminalResolveMode,
        cancel: &mut sync_watch::Receiver<bool>,
    ) -> Result<TerminalResolveOutput, FilesError> {
        let location = self
            .resolve_terminal_location(environment_id, reference)
            .await
            .ok_or_else(|| FilesError::terminal_not_found("Terminal could not be found."))?;

        let resolved_entry = if location.is_remote_machine {
            if !location.connected {
                return Err(FilesError::unavailable("Remote machine is disconnected."));
            }
            let machine_name = location
                .machine_name
                .as_deref()
                .ok_or_else(|| FilesError::unavailable("Remote machine is disconnected."))?;
            resolve_remote_terminal_path(
                &location.session,
                machine_name,
                &location.cwd,
                target,
                FILES_TERMINAL_RESOLVE_DEADLINE,
                cancel,
            )
            .await?
        } else {
            resolve_local_terminal_path(target, cancel).await?
        };

        let Some(entry) = resolved_entry else {
            return Ok(TerminalResolveOutput {
                found: false,
                root: None,
                relative_path: None,
                matched_literal: false,
            });
        };

        if mode == FilesTerminalResolveMode::Check {
            return Ok(TerminalResolveOutput {
                found: true,
                root: None,
                relative_path: None,
                matched_literal: entry.matched_literal,
            });
        }

        // Prefer an existing authorized non-scoped root containing this file.
        {
            let reg = self.registry.lock_unpoisoned();
            if let Some((root, rel)) = reg.find_open_root_containing_file(
                location.is_remote_machine,
                location.machine_id.as_deref(),
                Path::new(&entry.path),
            ) {
                return Ok(TerminalResolveOutput {
                    found: true,
                    root: Some(root),
                    relative_path: Some(rel),
                    matched_literal: entry.matched_literal,
                });
            }
        }

        // Next check whether the file lies inside this terminal's own Files root.
        if location.is_remote_machine {
            if let (Some(machine_id), Some(machine_name)) =
                (location.machine_id.clone(), location.machine_name.clone())
            {
                let machine = ConnectedRemoteMachine {
                    session: location.session.clone(),
                    machine_name,
                };
                match resolve_remote_root(
                    &machine,
                    &location.cwd,
                    DEFAULT_REMOTE_EXEC_TIMEOUT_SECS,
                    cancel,
                )
                .await
                {
                    Ok((term_root, platform)) => {
                        if let Some(rel) = remote_posix_relative(
                            &term_root.root_path.to_string_lossy(),
                            &entry.path,
                        ) {
                            let mut reg = self.registry.lock_unpoisoned();
                            let root = reg.register_root(
                                term_root,
                                true,
                                Some(machine_id),
                                Some(platform),
                            );
                            return Ok(TerminalResolveOutput {
                                found: true,
                                root: Some(root),
                                relative_path: Some(rel),
                                matched_literal: entry.matched_literal,
                            });
                        }
                    }
                    Err(err) if err.code == codes::CANCELLED || err.code == codes::TIMEOUT => {
                        return Err(err);
                    }
                    Err(_) => {}
                }
            }
        } else {
            match resolve_local_root(&location.cwd, FILES_TERMINAL_RESOLVE_DEADLINE, cancel).await {
                Ok(term_root) => {
                    if let Some(rel) =
                        to_posix_relative(&term_root.root_path, Path::new(&entry.path))
                    {
                        let mut reg = self.registry.lock_unpoisoned();
                        let root = reg.register_root(term_root, false, None, None);
                        return Ok(TerminalResolveOutput {
                            found: true,
                            root: Some(root),
                            relative_path: Some(rel),
                            matched_literal: entry.matched_literal,
                        });
                    }
                }
                Err(err) if err.code == codes::CANCELLED || err.code == codes::TIMEOUT => {
                    return Err(err);
                }
                Err(_) => {}
            }
        }

        // Outside every Files root: issue a strictly single-file scoped handle.
        let (parent_dir, file_name) = split_parent_dir(&entry.path, location.is_remote_machine);
        let Ok(checked_name) = validate_relative_path(&file_name) else {
            return Ok(TerminalResolveOutput {
                found: false,
                root: None,
                relative_path: None,
                matched_literal: false,
            });
        };
        if checked_name.is_empty() {
            return Ok(TerminalResolveOutput {
                found: false,
                root: None,
                relative_path: None,
                matched_literal: false,
            });
        }
        let scoped_platform = if location.is_remote_machine {
            Some(
                if crate::remote_machine::is_windows_remote_path(&parent_dir) {
                    RemotePlatform::Windows
                } else {
                    RemotePlatform::Posix
                },
            )
        } else {
            None
        };
        let scoped_resolved = ResolvedLocalRoot {
            root_path: PathBuf::from(&parent_dir),
            name: parent_dir,
            kind: FilesRootKind::Directory,
            branch: None,
        };
        let mut reg = self.registry.lock_unpoisoned();
        let root = reg.register_scoped_file_root(
            scoped_resolved,
            location.is_remote_machine,
            location.machine_id,
            scoped_platform,
            checked_name.to_owned(),
        );
        Ok(TerminalResolveOutput {
            found: true,
            root: Some(root),
            relative_path: Some(checked_name.to_owned()),
            matched_literal: entry.matched_literal,
        })
    }
}
