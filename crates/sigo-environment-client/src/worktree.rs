//! Pure domain types and private protobuf edge adapters for `sigo.terminals.v1.WorktreeService`
//! (`DP-078` worktree entry, `DP-091` / `DP-112` Scratch terminal lifecycle).

use sigo_protocol::terminals::v1::{
    EnterWorktreeRequest, EnterWorktreeResponse, GetWorktreeCatalogRequest,
    GetWorktreeCatalogResponse, RemoveScratchRequest, ScratchFileTarget, ScratchSpaceTarget,
    ScratchTerminalTarget, SummonScratchRequest, SummonScratchResponse, TerminalRef,
    WorktreeCatalogKind, WorktreeOpenChoice, WorktreeSource, enter_worktree_request,
    summon_scratch_request,
};

/// Git repository location anchoring worktree catalog and entry requests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeSourceInfo {
    pub common_dir: String,
    pub checkout: String,
}

/// Space already open on a worktree checkout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeSpaceRefInfo {
    pub id: String,
    pub name: String,
}

/// One Git worktree checkout returned by `WorktreeService/GetWorktreeCatalog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeCheckoutInfo {
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub space: Option<WorktreeSpaceRefInfo>,
}

/// Coarse repository classification for a worktree catalog query.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorktreeCatalogKindInfo {
    Unspecified,
    NotGit,
    Repository,
}

/// Worktree catalog response for the active Space (`DP-078`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeCatalogInfo {
    pub kind: WorktreeCatalogKindInfo,
    pub source: Option<WorktreeSourceInfo>,
    pub main: String,
    pub checkouts: Vec<WorktreeCheckoutInfo>,
}

/// Result of `WorktreeService/EnterWorktree` (`DP-078`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnterWorktreeInfo {
    pub space_id: String,
    pub checkout: String,
    pub snapshot_version: u64,
    pub snapshot_value_json: Option<String>,
}

/// Target passed to `WorktreeService/SummonScratch` (`DP-091`, `DP-112`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScratchSummonTarget {
    Terminal {
        environment_id: String,
        core_id: String,
        terminal_id: String,
    },
    Space {
        environment_id: String,
        core_id: String,
        space_id: String,
    },
    File {
        environment_id: String,
        core_id: String,
        path: String,
    },
}

/// Summoned Scratch terminal reference and resolved Git root (`DP-091`, `DP-112`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScratchTerminalInfo {
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub root: String,
    pub name: String,
}

pub(crate) fn build_get_worktree_catalog_request(
    core_id: &str,
    space_id: &str,
    source: Option<&WorktreeSourceInfo>,
    branch: Option<&str>,
) -> GetWorktreeCatalogRequest {
    GetWorktreeCatalogRequest {
        core_id: core_id.to_owned(),
        space_id: space_id.to_owned(),
        source: source.map(|s| WorktreeSource {
            common_dir: s.common_dir.clone(),
            checkout: s.checkout.clone(),
        }),
        branch: branch.map(ToOwned::to_owned),
    }
}

pub(crate) fn map_get_worktree_catalog_response(
    resp: GetWorktreeCatalogResponse,
) -> WorktreeCatalogInfo {
    let kind = match WorktreeCatalogKind::try_from(resp.kind) {
        Ok(WorktreeCatalogKind::NotGit) => WorktreeCatalogKindInfo::NotGit,
        Ok(WorktreeCatalogKind::Repository) => WorktreeCatalogKindInfo::Repository,
        _ => WorktreeCatalogKindInfo::Unspecified,
    };
    WorktreeCatalogInfo {
        kind,
        source: resp.source.map(|s| WorktreeSourceInfo {
            common_dir: s.common_dir,
            checkout: s.checkout,
        }),
        main: resp.main,
        checkouts: resp
            .checkouts
            .into_iter()
            .map(|c| WorktreeCheckoutInfo {
                path: c.path,
                branch: c.branch,
                head: c.head,
                space: c.space.map(|sp| WorktreeSpaceRefInfo {
                    id: sp.id,
                    name: sp.name,
                }),
            })
            .collect(),
    }
}

pub(crate) fn build_enter_worktree_open_request(
    core_id: &str,
    space_id: &str,
    source: &WorktreeSourceInfo,
    path: &str,
) -> EnterWorktreeRequest {
    EnterWorktreeRequest {
        core_id: core_id.to_owned(),
        space_id: space_id.to_owned(),
        source: Some(WorktreeSource {
            common_dir: source.common_dir.clone(),
            checkout: source.checkout.clone(),
        }),
        choice: Some(enter_worktree_request::Choice::Open(WorktreeOpenChoice {
            path: path.to_owned(),
        })),
    }
}

pub(crate) fn map_enter_worktree_response(resp: EnterWorktreeResponse) -> EnterWorktreeInfo {
    EnterWorktreeInfo {
        space_id: resp.space_id,
        checkout: resp.checkout,
        snapshot_version: resp.snapshot_version,
        snapshot_value_json: resp.snapshot_value_json,
    }
}

pub(crate) fn build_summon_scratch_request(target: ScratchSummonTarget) -> SummonScratchRequest {
    let proto_target = match target {
        ScratchSummonTarget::Terminal {
            environment_id,
            core_id,
            terminal_id,
        } => summon_scratch_request::Target::Terminal(ScratchTerminalTarget {
            reference: Some(TerminalRef {
                environment_id,
                core_id,
                terminal_id,
            }),
        }),
        ScratchSummonTarget::Space {
            environment_id,
            core_id,
            space_id,
        } => summon_scratch_request::Target::Space(ScratchSpaceTarget {
            environment_id,
            core_id,
            space_id,
        }),
        ScratchSummonTarget::File {
            environment_id,
            core_id,
            path,
        } => summon_scratch_request::Target::File(ScratchFileTarget {
            environment_id,
            core_id,
            path,
        }),
    };
    SummonScratchRequest {
        target: Some(proto_target),
    }
}

pub(crate) fn map_summon_scratch_response(resp: SummonScratchResponse) -> ScratchTerminalInfo {
    let reference = resp.reference.unwrap_or(TerminalRef {
        environment_id: String::new(),
        core_id: String::new(),
        terminal_id: String::new(),
    });
    ScratchTerminalInfo {
        environment_id: reference.environment_id,
        core_id: reference.core_id,
        terminal_id: reference.terminal_id,
        root: resp.root,
        name: resp.name,
    }
}

pub(crate) fn build_remove_scratch_request(
    environment_id: &str,
    core_id: &str,
    terminal_id: &str,
) -> RemoveScratchRequest {
    RemoveScratchRequest {
        reference: Some(TerminalRef {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            terminal_id: terminal_id.to_owned(),
        }),
    }
}
