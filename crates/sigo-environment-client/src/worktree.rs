//! Pure domain types and private protobuf edge adapters for `sigo.terminals.v1.WorktreeService`
//! (`DP-078` worktree entry, `DP-091` / `DP-112` Scratch terminal lifecycle).

use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalId};
use std::time::Duration;

use sigo_protocol::terminals::v1::{
    AgentPresetAvailability, EnterWorktreeRequest, EnterWorktreeResponse,
    GetAgentAvailabilityRequest, GetAgentAvailabilityResponse, GetWorktreeCatalogRequest,
    GetWorktreeCatalogResponse, RemoveScratchRequest, RemoveWorktreeRequest,
    RemoveWorktreeResponse, ScratchFileTarget, ScratchSpaceTarget, ScratchTerminalTarget,
    SummonScratchRequest, SummonScratchResponse, TerminalRef, WorktreeBranchChoice,
    WorktreeBranchPlan, WorktreeBranchPlanKind, WorktreeCatalogKind, WorktreeIntentKind,
    WorktreeOpenChoice, WorktreeRemovalRefusal, WorktreeSource, enter_worktree_request,
    summon_scratch_request,
};

use crate::EnvironmentClient;
use crate::error::EnvironmentClientError;

/// Git writes a whole checkout and a shell starts, which takes long in a large repository.
const ENTER_WORKTREE_TIMEOUT: Duration = Duration::from_secs(60);

/// Git repository location anchoring worktree catalog and entry requests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeSourceInfo {
    pub common_dir: String,
    pub checkout: String,
}

/// Space already open on a worktree checkout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeSpaceRefInfo {
    pub id: SpaceId,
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

/// Planned intent classification returned by `WorktreeService/GetWorktreeCatalog` when a branch
/// query is supplied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorktreeIntentKindInfo {
    Unspecified,
    Invalid,
    Conflict,
    Open,
    ExistingBranch,
    NewBranch,
}

/// Planned intent returned by `WorktreeService/GetWorktreeCatalog`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeIntentInfo {
    pub kind: WorktreeIntentKindInfo,
    pub path: Option<String>,
}

/// Worktree catalog response for the active Space (`DP-078`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeCatalogInfo {
    pub kind: WorktreeCatalogKindInfo,
    pub source: Option<WorktreeSourceInfo>,
    pub main: String,
    pub checkouts: Vec<WorktreeCheckoutInfo>,
    pub intent: Option<WorktreeIntentInfo>,
}

/// Expected plan kind passed in `WorktreeBranchChoice` for `WorktreeService/EnterWorktree`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorktreeBranchPlanKindInfo {
    Open,
    ExistingBranch,
    NewBranch,
}

/// Expected branch worktree plan for `WorktreeService/EnterWorktree`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeBranchPlanInfo {
    pub kind: WorktreeBranchPlanKindInfo,
    pub path: String,
}

/// Choice passed to `WorktreeService/EnterWorktree` (open existing checkout or enter/create branch).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnterWorktreeChoice {
    Open {
        path: String,
    },
    Branch {
        branch: String,
        expected: WorktreeBranchPlanInfo,
    },
}

/// Availability of one coding-agent CLI preset on a core (`WorktreeService/GetAgentAvailability`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum AgentPresetAvailabilityInfo {
    #[default]
    Unspecified,
    Available,
    Missing,
}

/// Domain view of `WorktreeService/GetAgentAvailability`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AgentAvailabilityInfo {
    pub claude: AgentPresetAvailabilityInfo,
    pub codex: AgentPresetAvailabilityInfo,
    pub opencode: AgentPresetAvailabilityInfo,
    pub antigravity: AgentPresetAvailabilityInfo,
    pub pi: AgentPresetAvailabilityInfo,
}

/// Result of `WorktreeService/EnterWorktree` (`DP-078`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnterWorktreeInfo {
    pub space_id: SpaceId,
    pub checkout: String,
    pub snapshot_version: u64,
    pub snapshot_value_json: Option<String>,
}

/// Target passed to `WorktreeService/SummonScratch` (`DP-091`, `DP-112`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScratchSummonTarget {
    Terminal {
        environment_id: EnvironmentId,
        core_id: CoreId,
        terminal_id: TerminalId,
    },
    Space {
        environment_id: EnvironmentId,
        core_id: CoreId,
        space_id: SpaceId,
    },
    File {
        environment_id: EnvironmentId,
        core_id: CoreId,
        path: String,
    },
}

/// Summoned Scratch terminal reference and resolved Git root (`DP-091`, `DP-112`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScratchTerminalInfo {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub root: String,
    pub name: String,
}

pub(crate) fn build_get_worktree_catalog_request(
    core_id: &CoreId,
    space_id: &SpaceId,
    source: Option<&WorktreeSourceInfo>,
    branch: Option<&str>,
) -> GetWorktreeCatalogRequest {
    GetWorktreeCatalogRequest {
        core_id: core_id.to_string(),
        space_id: space_id.to_string(),
        source: source.map(|s| WorktreeSource {
            common_dir: s.common_dir.clone(),
            checkout: s.checkout.clone(),
        }),
        branch: branch.map(ToOwned::to_owned),
    }
}

pub(crate) fn map_get_worktree_catalog_response(
    resp: GetWorktreeCatalogResponse,
) -> Result<WorktreeCatalogInfo, EnvironmentClientError> {
    let kind = match WorktreeCatalogKind::try_from(resp.kind) {
        Ok(WorktreeCatalogKind::NotGit) => WorktreeCatalogKindInfo::NotGit,
        Ok(WorktreeCatalogKind::Repository) => WorktreeCatalogKindInfo::Repository,
        _ => WorktreeCatalogKindInfo::Unspecified,
    };
    let intent = resp.intent.map(|i| {
        let intent_kind = match WorktreeIntentKind::try_from(i.kind) {
            Ok(WorktreeIntentKind::Invalid) => WorktreeIntentKindInfo::Invalid,
            Ok(WorktreeIntentKind::Conflict) => WorktreeIntentKindInfo::Conflict,
            Ok(WorktreeIntentKind::Open) => WorktreeIntentKindInfo::Open,
            Ok(WorktreeIntentKind::ExistingBranch) => WorktreeIntentKindInfo::ExistingBranch,
            Ok(WorktreeIntentKind::NewBranch) => WorktreeIntentKindInfo::NewBranch,
            _ => WorktreeIntentKindInfo::Unspecified,
        };
        WorktreeIntentInfo {
            kind: intent_kind,
            path: i.path,
        }
    });
    Ok(WorktreeCatalogInfo {
        kind,
        source: resp.source.map(|s| WorktreeSourceInfo {
            common_dir: s.common_dir,
            checkout: s.checkout,
        }),
        main: resp.main,
        checkouts: resp
            .checkouts
            .into_iter()
            .map(|c| {
                Ok(WorktreeCheckoutInfo {
                    path: c.path,
                    branch: c.branch,
                    head: c.head,
                    space: c
                        .space
                        .map(|sp| {
                            Ok::<_, EnvironmentClientError>(WorktreeSpaceRefInfo {
                                id: sp.id.parse()?,
                                name: sp.name,
                            })
                        })
                        .transpose()?,
                })
            })
            .collect::<Result<_, EnvironmentClientError>>()?,
        intent,
    })
}

pub(crate) fn build_enter_worktree_request(
    core_id: &CoreId,
    space_id: &SpaceId,
    source: &WorktreeSourceInfo,
    choice: &EnterWorktreeChoice,
) -> EnterWorktreeRequest {
    let proto_choice = match choice {
        EnterWorktreeChoice::Open { path } => {
            enter_worktree_request::Choice::Open(WorktreeOpenChoice { path: path.clone() })
        }
        EnterWorktreeChoice::Branch { branch, expected } => {
            let plan_kind = match expected.kind {
                WorktreeBranchPlanKindInfo::Open => WorktreeBranchPlanKind::Open,
                WorktreeBranchPlanKindInfo::ExistingBranch => {
                    WorktreeBranchPlanKind::ExistingBranch
                }
                WorktreeBranchPlanKindInfo::NewBranch => WorktreeBranchPlanKind::NewBranch,
            };
            enter_worktree_request::Choice::Branch(WorktreeBranchChoice {
                branch: branch.clone(),
                expected: Some(WorktreeBranchPlan {
                    kind: plan_kind as i32,
                    path: expected.path.clone(),
                }),
            })
        }
    };
    EnterWorktreeRequest {
        core_id: core_id.to_string(),
        space_id: space_id.to_string(),
        source: Some(WorktreeSource {
            common_dir: source.common_dir.clone(),
            checkout: source.checkout.clone(),
        }),
        choice: Some(proto_choice),
    }
}

pub(crate) fn build_get_agent_availability_request(
    core_id: &CoreId,
) -> GetAgentAvailabilityRequest {
    GetAgentAvailabilityRequest {
        core_id: core_id.to_string(),
    }
}

fn map_preset_availability(raw: i32) -> AgentPresetAvailabilityInfo {
    match AgentPresetAvailability::try_from(raw) {
        Ok(AgentPresetAvailability::Available) => AgentPresetAvailabilityInfo::Available,
        Ok(AgentPresetAvailability::Missing) => AgentPresetAvailabilityInfo::Missing,
        _ => AgentPresetAvailabilityInfo::Unspecified,
    }
}

pub(crate) fn map_get_agent_availability_response(
    resp: GetAgentAvailabilityResponse,
) -> AgentAvailabilityInfo {
    AgentAvailabilityInfo {
        claude: map_preset_availability(resp.claude),
        codex: map_preset_availability(resp.codex),
        opencode: map_preset_availability(resp.opencode),
        antigravity: map_preset_availability(resp.antigravity),
        pi: map_preset_availability(resp.pi),
    }
}

pub(crate) fn map_enter_worktree_response(
    resp: EnterWorktreeResponse,
) -> Result<EnterWorktreeInfo, EnvironmentClientError> {
    Ok(EnterWorktreeInfo {
        space_id: resp.space_id.parse()?,
        checkout: resp.checkout,
        snapshot_version: resp.snapshot_version,
        snapshot_value_json: resp.snapshot_value_json,
    })
}

pub(crate) fn build_summon_scratch_request(target: ScratchSummonTarget) -> SummonScratchRequest {
    let proto_target = match target {
        ScratchSummonTarget::Terminal {
            environment_id,
            core_id,
            terminal_id,
        } => summon_scratch_request::Target::Terminal(ScratchTerminalTarget {
            reference: Some(TerminalRef {
                environment_id: environment_id.into_inner(),
                core_id: core_id.into_inner(),
                terminal_id: terminal_id.into_inner(),
            }),
        }),
        ScratchSummonTarget::Space {
            environment_id,
            core_id,
            space_id,
        } => summon_scratch_request::Target::Space(ScratchSpaceTarget {
            environment_id: environment_id.into_inner(),
            core_id: core_id.into_inner(),
            space_id: space_id.into_inner(),
        }),
        ScratchSummonTarget::File {
            environment_id,
            core_id,
            path,
        } => summon_scratch_request::Target::File(ScratchFileTarget {
            environment_id: environment_id.into_inner(),
            core_id: core_id.into_inner(),
            path,
        }),
    };
    SummonScratchRequest {
        target: Some(proto_target),
    }
}

pub(crate) fn map_summon_scratch_response(
    resp: SummonScratchResponse,
) -> Result<ScratchTerminalInfo, EnvironmentClientError> {
    let reference = resp.reference.ok_or_else(|| {
        crate::error::CallError::invalid_response("Missing scratch terminal reference")
    })?;
    Ok(ScratchTerminalInfo {
        environment_id: reference.environment_id.parse()?,
        core_id: reference.core_id.parse()?,
        terminal_id: reference.terminal_id.parse()?,
        root: resp.root,
        name: resp.name,
    })
}

/// How long Git may need to look for changes in a large checkout.
const CHECK_WORKTREE_TIMEOUT: Duration = Duration::from_secs(30);
/// The daemon gives Git a minute to delete the folder.
const REMOVE_WORKTREE_TIMEOUT: Duration = Duration::from_secs(90);

/// One step of removing the worktree of a Space.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorktreeRemovalStep {
    /// Changes nothing.
    Check,
    Remove {
        /// The checkout the person was asked about.
        expected_path: String,
        discard_changes: bool,
    },
}

/// Why the worktree of a Space stays.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorktreeRemovalRefusalInfo {
    RemoteMachine,
    NoFolder,
    NotWorktree,
    MainCheckout,
    Locked,
    /// Another Space works in the same checkout.
    Shared,
    ChangedFiles,
}

/// What removing the worktree of a Space means, or meant.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorktreeRemovalInfo {
    pub removed: bool,
    pub path: String,
    /// Empty when no branch is checked out.
    pub branch: String,
    pub changed_files: u32,
    /// Why the worktree stays. `None` when it was removed or can be.
    pub refusal: Option<WorktreeRemovalRefusalInfo>,
}

pub(crate) fn build_remove_worktree_request(
    core_id: &CoreId,
    space_id: &SpaceId,
    step: &WorktreeRemovalStep,
) -> RemoveWorktreeRequest {
    let (check_only, discard_changes, expected_path) = match step {
        WorktreeRemovalStep::Check => (true, false, None),
        WorktreeRemovalStep::Remove {
            expected_path,
            discard_changes,
        } => (false, *discard_changes, Some(expected_path.clone())),
    };
    RemoveWorktreeRequest {
        core_id: core_id.to_string(),
        space_id: space_id.to_string(),
        check_only,
        discard_changes,
        expected_path,
    }
}

pub(crate) fn map_remove_worktree_response(resp: RemoveWorktreeResponse) -> WorktreeRemovalInfo {
    let refusal = match resp.refusal() {
        WorktreeRemovalRefusal::Unspecified => None,
        WorktreeRemovalRefusal::RemoteMachine => Some(WorktreeRemovalRefusalInfo::RemoteMachine),
        WorktreeRemovalRefusal::NoFolder => Some(WorktreeRemovalRefusalInfo::NoFolder),
        WorktreeRemovalRefusal::NotWorktree => Some(WorktreeRemovalRefusalInfo::NotWorktree),
        WorktreeRemovalRefusal::MainCheckout => Some(WorktreeRemovalRefusalInfo::MainCheckout),
        WorktreeRemovalRefusal::Locked => Some(WorktreeRemovalRefusalInfo::Locked),
        WorktreeRemovalRefusal::Shared => Some(WorktreeRemovalRefusalInfo::Shared),
        WorktreeRemovalRefusal::ChangedFiles => Some(WorktreeRemovalRefusalInfo::ChangedFiles),
    };
    WorktreeRemovalInfo {
        removed: resp.removed,
        refusal,
        path: resp.path,
        branch: resp.branch,
        changed_files: resp.changed_files,
    }
}

pub(crate) fn build_remove_scratch_request(
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    terminal_id: &TerminalId,
) -> RemoveScratchRequest {
    RemoveScratchRequest {
        reference: Some(TerminalRef {
            environment_id: environment_id.to_string(),
            core_id: core_id.to_string(),
            terminal_id: terminal_id.to_string(),
        }),
    }
}

impl EnvironmentClient {
    /// Executes `WorktreeService/GetWorktreeCatalog` (`DP-078`).
    pub async fn get_worktree_catalog(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
        source: Option<WorktreeSourceInfo>,
        branch: Option<String>,
    ) -> Result<WorktreeCatalogInfo, EnvironmentClientError> {
        let core_id = core_id.clone();
        let space_id = space_id.clone();
        self.call_replayable(move |conn, opts| {
            let core_id = core_id.clone();
            let space_id = space_id.clone();
            let source = source.clone();
            let branch = branch.clone();
            Box::pin(async move {
                conn.get_worktree_catalog(
                    &core_id,
                    &space_id,
                    source.as_ref(),
                    branch.as_deref(),
                    opts.rpc_timeout,
                )
                .await
            })
        })
        .await
    }

    /// Executes `WorktreeService/EnterWorktree` with either an existing checkout (`Open`) or a
    /// branch plan (`Branch`, including creating a new branch).
    pub async fn enter_worktree(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
        source: &WorktreeSourceInfo,
        choice: &EnterWorktreeChoice,
    ) -> Result<EnterWorktreeInfo, EnvironmentClientError> {
        let timeout = self.rpc_timeout().max(ENTER_WORKTREE_TIMEOUT);
        self.call_once(|conn| async move {
            conn.enter_worktree(core_id, space_id, source, choice, timeout)
                .await
        })
        .await
    }

    /// Executes `WorktreeService/EnterWorktree` with `WorktreeOpenChoice` (`DP-078`).
    pub async fn enter_worktree_open(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
        source: &WorktreeSourceInfo,
        path: &str,
    ) -> Result<EnterWorktreeInfo, EnvironmentClientError> {
        let choice = EnterWorktreeChoice::Open {
            path: path.to_owned(),
        };
        self.enter_worktree(core_id, space_id, source, &choice)
            .await
    }

    /// Executes `WorktreeService/GetAgentAvailability`.
    pub async fn get_agent_availability(
        &self,
        core_id: &CoreId,
    ) -> Result<AgentAvailabilityInfo, EnvironmentClientError> {
        let core_id = core_id.clone();
        self.call_replayable(move |conn, opts| {
            let core_id = core_id.clone();
            Box::pin(async move {
                conn.get_agent_availability(&core_id, opts.rpc_timeout)
                    .await
            })
        })
        .await
    }

    /// Executes `WorktreeService/SummonScratch` (`DP-091`, `DP-112`).
    pub async fn summon_scratch(
        &self,
        target: ScratchSummonTarget,
    ) -> Result<ScratchTerminalInfo, EnvironmentClientError> {
        self.call_once(|conn| async move { conn.summon_scratch(target, self.rpc_timeout()).await })
            .await
    }

    /// Executes `WorktreeService/RemoveScratch`.
    pub async fn remove_scratch(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> Result<bool, EnvironmentClientError> {
        self.call_once(|conn| async move {
            conn.remove_scratch(environment_id, core_id, terminal_id, self.rpc_timeout())
                .await
        })
        .await
    }

    /// Asks `WorktreeService/RemoveWorktree` what removing the worktree of a Space would lose.
    /// Changes nothing.
    pub async fn check_worktree_removal(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
    ) -> Result<WorktreeRemovalInfo, EnvironmentClientError> {
        let ids = (core_id.clone(), space_id.clone());
        self.call_replayable(move |conn, _| {
            let (core_id, space_id) = ids.clone();
            Box::pin(async move {
                conn.remove_worktree(
                    &core_id,
                    &space_id,
                    &WorktreeRemovalStep::Check,
                    CHECK_WORKTREE_TIMEOUT,
                )
                .await
            })
        })
        .await
    }

    /// Executes `WorktreeService/RemoveWorktree` for the checkout at `expected_path`. Never
    /// auto-replayed.
    pub async fn remove_worktree(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
        expected_path: &str,
        discard_changes: bool,
    ) -> Result<WorktreeRemovalInfo, EnvironmentClientError> {
        let step = WorktreeRemovalStep::Remove {
            expected_path: expected_path.to_owned(),
            discard_changes,
        };
        self.call_once(|conn| async move {
            conn.remove_worktree(core_id, space_id, &step, REMOVE_WORKTREE_TIMEOUT)
                .await
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use sigo_protocol::terminals::v1::WorktreeIntent;

    use super::*;

    #[test]
    fn encodes_enter_worktree_new_branch_and_decodes_agent_availability_and_intent() {
        let source = WorktreeSourceInfo {
            common_dir: String::from("/repo/.git"),
            checkout: String::from("/repo"),
        };
        let req = build_enter_worktree_request(
            &CoreId::from_static("core-1"),
            &SpaceId::from_static("sp-1"),
            &source,
            &EnterWorktreeChoice::Branch {
                branch: String::from("feat/new"),
                expected: WorktreeBranchPlanInfo {
                    kind: WorktreeBranchPlanKindInfo::NewBranch,
                    path: String::from("/repo/.worktrees/feat-new"),
                },
            },
        );
        match req.choice {
            Some(enter_worktree_request::Choice::Branch(b)) => {
                assert_eq!(b.branch, "feat/new");
                let plan = b.expected.expect("branch plan present");
                assert_eq!(plan.kind, WorktreeBranchPlanKind::NewBranch as i32);
                assert_eq!(plan.path, "/repo/.worktrees/feat-new");
            }
            other => panic!("expected Branch choice, got {other:?}"),
        }

        let catalog = map_get_worktree_catalog_response(GetWorktreeCatalogResponse {
            kind: WorktreeCatalogKind::Repository as i32,
            source: None,
            main: String::from("/repo"),
            checkouts: vec![],
            intent: Some(WorktreeIntent {
                kind: WorktreeIntentKind::NewBranch as i32,
                path: Some(String::from("/repo/.worktrees/feat-new")),
            }),
        });
        let intent = catalog.unwrap().intent.expect("intent mapped");
        assert_eq!(intent.kind, WorktreeIntentKindInfo::NewBranch);
        assert_eq!(intent.path.as_deref(), Some("/repo/.worktrees/feat-new"));

        let avail = map_get_agent_availability_response(GetAgentAvailabilityResponse {
            claude: AgentPresetAvailability::Available as i32,
            codex: AgentPresetAvailability::Missing as i32,
            opencode: AgentPresetAvailability::Available as i32,
            antigravity: AgentPresetAvailability::Unspecified as i32,
            pi: AgentPresetAvailability::Available as i32,
        });
        assert_eq!(avail.claude, AgentPresetAvailabilityInfo::Available);
        assert_eq!(avail.codex, AgentPresetAvailabilityInfo::Missing);
        assert_eq!(avail.opencode, AgentPresetAvailabilityInfo::Available);
        assert_eq!(avail.antigravity, AgentPresetAvailabilityInfo::Unspecified);
        assert_eq!(avail.pi, AgentPresetAvailabilityInfo::Available);
    }
}
