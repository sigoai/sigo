use super::{
    AgentPresetAvailability, BranchIntent, Catalog, Choice, Config, CoreId, DomainError,
    EnvironmentId, ErrorKind, MAX_BRANCH_LEN, Removal, ScratchTarget, SpaceId, TerminalRef,
    WorktreeBranchPlanKind, WorktreeLocation, WorktreeManager, WorktreeRemovalRefusal, codes,
    invalid_req, is_valid_absolute_file_path, terminal_unavailable, validate_id, validate_path,
};
use proto::WorktreeService;
use sigo_protocol::terminals::v1 as proto;
use sigo_rpc::{RpcAuthorizer, Trailer, WorkbenchCall};

impl WorktreeManager {
    pub fn config(&self) -> &Config {
        &self.config
    }
}

/// Generated `sigo.terminals.v1.WorktreeService` implementation (ADR-0081).
pub struct WorktreeRpcService {
    worktree: WorktreeManager,
}

impl WorktreeRpcService {
    pub fn new(worktree: WorktreeManager) -> Self {
        Self { worktree }
    }
}

impl<A> WorktreeService<A> for WorktreeRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn get_worktree_catalog(
        &self,
        _caller: A::WorkbenchCtx,
        request: proto::GetWorktreeCatalogRequest,
    ) -> Result<proto::GetWorktreeCatalogResponse, Trailer> {
        let (core_id, space_id) = parse_space(&request.core_id, &request.space_id)?;
        let expected = request.source.map(parse_location).transpose()?;
        if let Some(branch) = &request.branch {
            validate_branch(branch)?;
        }
        Ok(catalog_response(
            self.worktree
                .get_worktree_catalog(core_id, space_id, expected, request.branch)
                .await?,
        ))
    }

    async fn enter_worktree(
        &self,
        caller: A::WorkbenchCtx,
        request: proto::EnterWorktreeRequest,
    ) -> Result<proto::EnterWorktreeResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        let (core_id, space_id) = parse_space(&request.core_id, &request.space_id)?;
        let source = parse_location(
            request
                .source
                .ok_or_else(|| invalid_req("Missing source."))?,
        )?;
        let choice = parse_choice(
            request
                .choice
                .ok_or_else(|| invalid_req("Missing choice."))?,
        )?;
        let entered = self
            .worktree
            .enter_worktree(core_id, space_id, source, choice, may_control)
            .await?;
        let snapshot_value_json = entered
            .snapshot
            .value
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| {
                DomainError::new(
                    ErrorKind::Internal,
                    codes::WORKTREE_OPEN_FAILED,
                    "Failed to serialize layout snapshot.",
                )
            })?;
        Ok(proto::EnterWorktreeResponse {
            space_id: entered.space_id.into_inner(),
            checkout: entered.checkout,
            snapshot_version: entered.snapshot.version,
            snapshot_value_json,
        })
    }

    async fn get_agent_availability(
        &self,
        caller: A::WorkbenchCtx,
        request: proto::GetAgentAvailabilityRequest,
    ) -> Result<proto::GetAgentAvailabilityResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        require_control(
            may_control,
            "Control permission is required to check agent availability.",
        )?;
        let core_id = parse_core(&request.core_id)?;
        let availability = self.worktree.get_agent_availability(core_id).await?;
        let status = |value| match value {
            AgentPresetAvailability::Available => proto::AgentPresetAvailability::Available as i32,
            AgentPresetAvailability::Missing => proto::AgentPresetAvailability::Missing as i32,
        };
        Ok(proto::GetAgentAvailabilityResponse {
            claude: status(availability.claude),
            codex: status(availability.codex),
            opencode: status(availability.opencode),
            antigravity: status(availability.antigravity),
            pi: status(availability.pi),
        })
    }

    async fn summon_scratch(
        &self,
        caller: A::WorkbenchCtx,
        request: proto::SummonScratchRequest,
    ) -> Result<proto::SummonScratchResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        let env_id = self
            .worktree
            .config
            .environment_scope
            .environment_id()
            .await;
        require_control(
            may_control,
            "Control permission is required to summon Scratch.",
        )?;
        let target = parse_scratch(request.target, &env_id)?;
        let scratch = self.worktree.summon_scratch(target).await?;
        Ok(proto::SummonScratchResponse {
            reference: Some(proto::TerminalRef {
                environment_id: env_id.into_inner(),
                core_id: scratch.terminal.core_id.into_inner(),
                terminal_id: scratch.terminal.terminal_id.into_inner(),
            }),
            root: scratch.root,
            name: scratch.name,
        })
    }

    async fn remove_scratch(
        &self,
        caller: A::WorkbenchCtx,
        request: proto::RemoveScratchRequest,
    ) -> Result<proto::RemoveScratchResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        let env_id = self
            .worktree
            .config
            .environment_scope
            .environment_id()
            .await;
        require_control(
            may_control,
            "Control permission is required to remove Scratch.",
        )?;
        let terminal = parse_terminal(request.reference, &env_id)?;
        self.worktree.remove_scratch(terminal).await?;
        Ok(proto::RemoveScratchResponse { removed: true })
    }

    async fn remove_worktree(
        &self,
        caller: A::WorkbenchCtx,
        request: proto::RemoveWorktreeRequest,
    ) -> Result<proto::RemoveWorktreeResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.worktree.config.allow_remote_writes;
        let (core_id, space_id) = parse_space(&request.core_id, &request.space_id)?;
        if let Some(path) = &request.expected_path {
            validate_path(path, "expected_path")?;
        }
        let result = self
            .worktree
            .remove_worktree(
                Removal {
                    core_id,
                    space_id,
                    expected_path: request.expected_path,
                    check_only: request.check_only,
                    discard_changes: request.discard_changes,
                },
                may_control,
            )
            .await?;
        Ok(proto::RemoveWorktreeResponse {
            removed: result.removed,
            path: result.path,
            branch: result.branch,
            changed_files: result.changed_files,
            refusal: match result.refusal {
                WorktreeRemovalRefusal::Unspecified => proto::WorktreeRemovalRefusal::Unspecified,
                WorktreeRemovalRefusal::RemoteMachine => {
                    proto::WorktreeRemovalRefusal::RemoteMachine
                }
                WorktreeRemovalRefusal::NoFolder => proto::WorktreeRemovalRefusal::NoFolder,
                WorktreeRemovalRefusal::NotWorktree => proto::WorktreeRemovalRefusal::NotWorktree,
                WorktreeRemovalRefusal::MainCheckout => proto::WorktreeRemovalRefusal::MainCheckout,
                WorktreeRemovalRefusal::Locked => proto::WorktreeRemovalRefusal::Locked,
                WorktreeRemovalRefusal::Shared => proto::WorktreeRemovalRefusal::Shared,
                WorktreeRemovalRefusal::ChangedFiles => proto::WorktreeRemovalRefusal::ChangedFiles,
            } as i32,
        })
    }
}

fn require_control(may_control: bool, message: &'static str) -> Result<(), DomainError> {
    if !may_control {
        return Err(DomainError::new(
            ErrorKind::PermissionDenied,
            codes::CONTROL_DENIED,
            message,
        ));
    }
    Ok(())
}

fn parse_core(value: &str) -> Result<CoreId, DomainError> {
    validate_id(value, "core_id")?;
    value.parse().map_err(|_| invalid_req("Invalid core_id."))
}

fn parse_space(core: &str, space: &str) -> Result<(CoreId, SpaceId), DomainError> {
    let core_id = parse_core(core)?;
    validate_id(space, "space_id")?;
    Ok((
        core_id,
        space
            .parse()
            .map_err(|_| invalid_req("Invalid space_id."))?,
    ))
}

fn parse_location(source: proto::WorktreeSource) -> Result<WorktreeLocation, DomainError> {
    validate_path(&source.common_dir, "source.common_dir")?;
    validate_path(&source.checkout, "source.checkout")?;
    Ok(WorktreeLocation {
        common_dir: source.common_dir,
        checkout: source.checkout,
    })
}

fn validate_branch(branch: &str) -> Result<(), DomainError> {
    if branch.is_empty() || branch.len() > MAX_BRANCH_LEN {
        return Err(invalid_req("Invalid branch."));
    }
    Ok(())
}

fn parse_choice(choice: proto::enter_worktree_request::Choice) -> Result<Choice, DomainError> {
    match choice {
        proto::enter_worktree_request::Choice::Open(open) => {
            validate_path(&open.path, "choice.open.path")?;
            Ok(Choice::Open(open.path))
        }
        proto::enter_worktree_request::Choice::Branch(branch) => {
            validate_branch(&branch.branch)?;
            let expected = branch
                .expected
                .ok_or_else(|| invalid_req("Missing choice.branch.expected."))?;
            validate_path(&expected.path, "choice.branch.expected.path")?;
            let kind = match proto::WorktreeBranchPlanKind::try_from(expected.kind) {
                Ok(proto::WorktreeBranchPlanKind::Open) => WorktreeBranchPlanKind::Open,
                Ok(proto::WorktreeBranchPlanKind::ExistingBranch) => {
                    WorktreeBranchPlanKind::ExistingBranch
                }
                Ok(proto::WorktreeBranchPlanKind::NewBranch) => WorktreeBranchPlanKind::NewBranch,
                _ => return Err(invalid_req("Invalid choice.branch.expected.kind.")),
            };
            Ok(Choice::Branch {
                branch: branch.branch,
                kind,
                path: expected.path,
            })
        }
    }
}

fn parse_terminal(
    reference: Option<proto::TerminalRef>,
    environment: &EnvironmentId,
) -> Result<TerminalRef, DomainError> {
    let reference = reference.ok_or_else(|| invalid_req("Missing terminal reference."))?;
    validate_id(&reference.environment_id, "reference.environment_id")?;
    validate_id(&reference.core_id, "reference.core_id")?;
    validate_id(&reference.terminal_id, "reference.terminal_id")?;
    let terminal = TerminalRef {
        core_id: reference
            .core_id
            .parse()
            .map_err(|_| invalid_req("Invalid core_id."))?,
        terminal_id: reference
            .terminal_id
            .parse()
            .map_err(|_| invalid_req("Invalid terminal_id."))?,
    };
    if reference.environment_id != environment.as_str() {
        return Err(terminal_unavailable());
    }
    Ok(terminal)
}

fn parse_scratch(
    target: Option<proto::summon_scratch_request::Target>,
    environment: &EnvironmentId,
) -> Result<ScratchTarget, DomainError> {
    use proto::summon_scratch_request::Target;
    match target.ok_or_else(|| invalid_req("Missing Scratch summon target."))? {
        Target::Terminal(target) => Ok(ScratchTarget::Terminal(parse_terminal(
            target.reference,
            environment,
        )?)),
        Target::File(target) => {
            validate_id(&target.environment_id, "environment_id")?;
            validate_id(&target.core_id, "core_id")?;
            if !is_valid_absolute_file_path(&target.path) {
                return Err(invalid_req("Invalid absolute file path."));
            }
            let core_id = parse_core(&target.core_id)?;
            if target.environment_id != environment.as_str() {
                return Err(terminal_unavailable());
            }
            Ok(ScratchTarget::File {
                core_id,
                path: target.path,
            })
        }
        Target::Space(target) => {
            validate_id(&target.environment_id, "environment_id")?;
            let (core_id, space_id) = parse_space(&target.core_id, &target.space_id)?;
            if target.environment_id != environment.as_str() {
                return Err(terminal_unavailable());
            }
            Ok(ScratchTarget::Space { core_id, space_id })
        }
    }
}

fn catalog_response(catalog: Catalog) -> proto::GetWorktreeCatalogResponse {
    match catalog {
        Catalog::NotGit => proto::GetWorktreeCatalogResponse {
            kind: proto::WorktreeCatalogKind::NotGit as i32,
            ..Default::default()
        },
        Catalog::Repository {
            source,
            main,
            checkouts,
            intent,
        } => proto::GetWorktreeCatalogResponse {
            kind: proto::WorktreeCatalogKind::Repository as i32,
            source: Some(proto::WorktreeSource {
                common_dir: source.common_dir,
                checkout: source.checkout,
            }),
            main,
            checkouts: checkouts
                .into_iter()
                .map(|entry| proto::WorktreeCatalogCheckout {
                    path: entry.path,
                    branch: entry.branch,
                    head: entry.head,
                    space: entry.space.map(|(id, name)| proto::WorktreeSpaceRef {
                        id: id.into_inner(),
                        name,
                    }),
                })
                .collect(),
            intent: intent.map(|intent| {
                use proto::WorktreeIntentKind as Kind;
                let (kind, path) = match intent {
                    BranchIntent::Invalid => (Kind::Invalid, None),
                    BranchIntent::Open(path) => (Kind::Open, Some(path)),
                    BranchIntent::ExistingBranch(path) => (Kind::ExistingBranch, Some(path)),
                    BranchIntent::NewBranch(path) => (Kind::NewBranch, Some(path)),
                    BranchIntent::Conflict(path) => (Kind::Conflict, Some(path)),
                };
                proto::WorktreeIntent {
                    kind: kind as i32,
                    path,
                }
            }),
        },
    }
}
