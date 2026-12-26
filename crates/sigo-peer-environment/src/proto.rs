//! Peer protocol conversions shared by both directions of the RPC boundary.

use sigo_protocol::environment::v1 as env;
use sigo_protocol::terminals::v1 as terminal;
use sigo_types::id::IdError;

use crate::model::{
    AgentEntry, AgentEvent, AgentEventKind, AgentReply, AgentRequest, AgentState, AgentStopped,
    CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal, EnvironmentCatalog,
    ExecProgram, InboxGroup, InputSent, ProgramOutput, RemoteResult, RemoteStatus, ReplyAgent,
    ReplyInput, SendInput, StopAgent, Target, TerminalReference, WaitAgent,
};

impl TryFrom<env::PeerEnvironmentTarget> for Target {
    type Error = IdError;

    fn try_from(value: env::PeerEnvironmentTarget) -> Result<Self, IdError> {
        Ok(Self {
            service_origin: value.service_origin,
            environment_id: value.environment_id.parse()?,
            generation: value.generation,
            bearer: value.bearer,
        })
    }
}

impl TryFrom<terminal::TerminalRef> for TerminalReference {
    type Error = IdError;

    fn try_from(value: terminal::TerminalRef) -> Result<Self, IdError> {
        Ok(Self {
            environment_id: value.environment_id.parse()?,
            core_id: value.core_id.parse()?,
            terminal_id: value.terminal_id.parse()?,
        })
    }
}

impl From<TerminalReference> for terminal::TerminalRef {
    fn from(value: TerminalReference) -> Self {
        Self {
            environment_id: value.environment_id.into_inner(),
            core_id: value.core_id.into_inner(),
            terminal_id: value.terminal_id.into_inner(),
        }
    }
}

impl From<env::GetRemoteStatusResponse> for RemoteStatus {
    fn from(value: env::GetRemoteStatusResponse) -> Self {
        Self {
            protocol_version: value.protocol_version,
            app_version: value.app_version,
            features: value.features,
            allow_remote_writes: value.allow_remote_writes,
        }
    }
}

impl From<EnvironmentCatalog> for terminal::EnvironmentCatalog {
    fn from(value: EnvironmentCatalog) -> Self {
        Self {
            environment_id: value.environment_id.into_inner(),
            name: value.name,
            targets: value.targets.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogTarget> for terminal::CatalogTarget {
    fn from(value: CatalogTarget) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            socket_path: value.socket_path,
            status: value.status,
            spaces: value.spaces.into_iter().map(Into::into).collect(),
            terminals: value.terminals.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogSpace> for terminal::CatalogSpace {
    fn from(value: CatalogSpace) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            checkout_directory: value.checkout_directory,
            tabs: value.tabs.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogTab> for terminal::CatalogTab {
    fn from(value: CatalogTab) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            panes: value.panes.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<CatalogPane> for terminal::CatalogPane {
    fn from(value: CatalogPane) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            terminal_id: value.terminal_id.into_inner(),
        }
    }
}
impl From<CatalogTerminal> for terminal::CatalogTerminal {
    fn from(value: CatalogTerminal) -> Self {
        Self {
            terminal_id: value.terminal_id.into_inner(),
            name: value.name,
            title: value.title,
            state: value.state,
        }
    }
}
impl From<i32> for AgentState {
    fn from(value: i32) -> Self {
        match terminal::AgentState::try_from(value) {
            Ok(terminal::AgentState::NeedsYou) => Self::Blocked,
            Ok(terminal::AgentState::InProgress) => Self::Working,
            Ok(terminal::AgentState::Done) => Self::Done,
            Ok(terminal::AgentState::Idle) => Self::Idle,
            Ok(terminal::AgentState::Error) => Self::Error,
            _ => Self::Unknown(value),
        }
    }
}
impl From<AgentState> for i32 {
    fn from(value: AgentState) -> Self {
        match value {
            AgentState::Blocked => terminal::AgentState::NeedsYou as i32,
            AgentState::Working => terminal::AgentState::InProgress as i32,
            AgentState::Done => terminal::AgentState::Done as i32,
            AgentState::Idle => terminal::AgentState::Idle as i32,
            AgentState::Error => terminal::AgentState::Error as i32,
            AgentState::Unknown(raw) => raw,
        }
    }
}
impl From<i32> for InboxGroup {
    fn from(value: i32) -> Self {
        match terminal::InboxGroup::try_from(value) {
            Ok(terminal::InboxGroup::NeedsYou) => Self::Attention,
            Ok(terminal::InboxGroup::Done) => Self::Done,
            Ok(terminal::InboxGroup::InProgress) => Self::Active,
            Ok(terminal::InboxGroup::Idle) => Self::Idle,
            _ => Self::Unknown(value),
        }
    }
}
impl From<InboxGroup> for i32 {
    fn from(value: InboxGroup) -> Self {
        match value {
            InboxGroup::Attention => terminal::InboxGroup::NeedsYou as i32,
            InboxGroup::Done => terminal::InboxGroup::Done as i32,
            InboxGroup::Active => terminal::InboxGroup::InProgress as i32,
            InboxGroup::Idle => terminal::InboxGroup::Idle as i32,
            InboxGroup::Unknown(raw) => raw,
        }
    }
}
impl From<i32> for AgentEventKind {
    fn from(value: i32) -> Self {
        match terminal::WaitAgentEventKind::try_from(value) {
            Ok(terminal::WaitAgentEventKind::Agent) => Self::Agent,
            Ok(terminal::WaitAgentEventKind::Done) => Self::Done,
            Ok(terminal::WaitAgentEventKind::Error) => Self::Error,
            _ => Self::Unknown(value),
        }
    }
}
impl From<AgentEventKind> for i32 {
    fn from(value: AgentEventKind) -> Self {
        match value {
            AgentEventKind::Agent => terminal::WaitAgentEventKind::Agent as i32,
            AgentEventKind::Done => terminal::WaitAgentEventKind::Done as i32,
            AgentEventKind::Error => terminal::WaitAgentEventKind::Error as i32,
            AgentEventKind::Unknown(raw) => raw,
        }
    }
}

impl ReplyInput {
    pub(crate) fn from_fields(kind: i32, value: String) -> Self {
        match terminal::ReplyInputKind::try_from(kind) {
            Ok(terminal::ReplyInputKind::Key) => Self::Key(value),
            Ok(terminal::ReplyInputKind::Text) => Self::Text(value),
            _ => Self::Unknown(kind, value),
        }
    }

    pub(crate) fn into_fields(self) -> (i32, String) {
        match self {
            Self::Key(value) => (terminal::ReplyInputKind::Key as i32, value),
            Self::Text(value) => (terminal::ReplyInputKind::Text as i32, value),
            Self::Unknown(kind, value) => (kind, value),
        }
    }
}

impl From<terminal::AgentRequest> for AgentRequest {
    fn from(value: terminal::AgentRequest) -> Self {
        Self {
            reference: value.reference.and_then(|r| r.try_into().ok()),
            created_at: value.created_at,
            turn: value.turn,
            blocked_at: value.blocked_at,
        }
    }
}

impl From<AgentRequest> for terminal::AgentRequest {
    fn from(value: AgentRequest) -> Self {
        Self {
            reference: value.reference.map(Into::into),
            created_at: value.created_at,
            turn: value.turn,
            blocked_at: value.blocked_at,
        }
    }
}

impl From<terminal::AgentEntry> for AgentEntry {
    fn from(value: terminal::AgentEntry) -> Self {
        Self {
            reference: value.reference.and_then(|r| r.try_into().ok()),
            created_at: value.has_created_at.then_some(value.created_at),
            group: value.group.into(),
            state: value.state.into(),
            title: value.title,
            agent: value.agent,
            kind: value.kind,
            message: value.has_message.then_some(value.message),
            progress: value.has_progress.then_some(value.progress),
            since: value.has_since.then_some(value.since),
            turn: value.turn,
            parent: value.parent.and_then(|r| r.try_into().ok()),
            detached: value.detached,
            cwd: value.cwd,
            request: value.request.map(Into::into),
            pinned: value.pinned,
        }
    }
}

impl From<AgentEntry> for terminal::AgentEntry {
    fn from(value: AgentEntry) -> Self {
        Self {
            reference: value.reference.map(Into::into),
            has_created_at: value.created_at.is_some(),
            created_at: value.created_at.unwrap_or_default(),
            group: value.group.into(),
            state: value.state.into(),
            title: value.title,
            agent: value.agent,
            kind: value.kind,
            has_message: value.message.is_some(),
            message: value.message.unwrap_or_default(),
            has_progress: value.progress.is_some(),
            progress: value.progress.unwrap_or_default(),
            has_since: value.since.is_some(),
            since: value.since.unwrap_or_default(),
            turn: value.turn,
            parent: value.parent.map(Into::into),
            detached: value.detached,
            cwd: value.cwd,
            request: value.request.map(Into::into),
            pinned: value.pinned,
        }
    }
}

impl From<AgentEvent> for env::WaitTargetAgentResponse {
    fn from(value: AgentEvent) -> Self {
        Self {
            kind: value.kind.into(),
            entry: value.entry.map(Into::into),
            error_code: value.error_code,
        }
    }
}
impl From<env::WaitTargetAgentRequest> for WaitAgent {
    fn from(value: env::WaitTargetAgentRequest) -> Self {
        Self {
            reference: value.reference.and_then(|r| r.try_into().ok()),
            created_at: value.has_created_at.then_some(value.created_at),
            timeout_ms: value.timeout_ms,
        }
    }
}
impl From<WaitAgent> for env::WaitTargetAgentRequest {
    fn from(value: WaitAgent) -> Self {
        Self {
            reference: value.reference.map(Into::into),
            has_created_at: value.created_at.is_some(),
            created_at: value.created_at.unwrap_or_default(),
            timeout_ms: value.timeout_ms,
        }
    }
}
impl From<env::StopTargetAgentRequest> for StopAgent {
    fn from(value: env::StopTargetAgentRequest) -> Self {
        Self {
            reference: value.reference.and_then(|r| r.try_into().ok()),
            created_at: value.has_created_at.then_some(value.created_at),
            turn: value.turn,
            state: value.state.into(),
            since: value.has_since.then_some(value.since),
        }
    }
}
impl From<StopAgent> for env::StopTargetAgentRequest {
    fn from(value: StopAgent) -> Self {
        Self {
            reference: value.reference.map(Into::into),
            has_created_at: value.created_at.is_some(),
            created_at: value.created_at.unwrap_or_default(),
            turn: value.turn,
            state: value.state.into(),
            has_since: value.since.is_some(),
            since: value.since.unwrap_or_default(),
        }
    }
}
impl From<env::SendTargetTerminalInputRequest> for SendInput {
    fn from(value: env::SendTargetTerminalInputRequest) -> Self {
        Self {
            reference: value.reference.and_then(|r| r.try_into().ok()),
            data: value.data,
        }
    }
}
impl From<SendInput> for env::SendTargetTerminalInputRequest {
    fn from(value: SendInput) -> Self {
        Self {
            reference: value.reference.map(Into::into),
            data: value.data,
        }
    }
}
impl From<env::ExecTargetTerminalProgramRequest> for ExecProgram {
    fn from(value: env::ExecTargetTerminalProgramRequest) -> Self {
        Self {
            reference: value.reference.and_then(|r| r.try_into().ok()),
            argv: value.argv,
            timeout_seconds: value.timeout_seconds,
        }
    }
}
impl From<ExecProgram> for env::ExecTargetTerminalProgramRequest {
    fn from(value: ExecProgram) -> Self {
        Self {
            reference: value.reference.map(Into::into),
            argv: value.argv,
            timeout_seconds: value.timeout_seconds,
        }
    }
}
impl From<env::ExecTargetTerminalProgramResponse> for ProgramOutput {
    fn from(value: env::ExecTargetTerminalProgramResponse) -> Self {
        Self {
            stdout: value.stdout,
            stderr: value.stderr,
            exit_code: value.has_exit_code.then_some(value.exit_code),
            timed_out: value.timed_out,
            truncated: value.truncated,
            error_code: value.error_code,
        }
    }
}
impl From<ProgramOutput> for env::ExecTargetTerminalProgramResponse {
    fn from(value: ProgramOutput) -> Self {
        Self {
            stdout: value.stdout,
            stderr: value.stderr,
            has_exit_code: value.exit_code.is_some(),
            exit_code: value.exit_code.unwrap_or_default(),
            timed_out: value.timed_out,
            truncated: value.truncated,
            error_code: value.error_code,
        }
    }
}
impl From<env::StopTargetAgentResponse> for AgentStopped {
    fn from(value: env::StopTargetAgentResponse) -> Self {
        Self {
            stopped: value.stopped,
            error_code: value.error_code,
        }
    }
}
impl From<AgentStopped> for env::StopTargetAgentResponse {
    fn from(value: AgentStopped) -> Self {
        Self {
            stopped: value.stopped,
            error_code: value.error_code,
        }
    }
}
impl From<env::SendTargetTerminalInputResponse> for InputSent {
    fn from(value: env::SendTargetTerminalInputResponse) -> Self {
        Self {
            accepted: value.accepted,
            error_code: value.error_code,
        }
    }
}
impl From<InputSent> for env::SendTargetTerminalInputResponse {
    fn from(value: InputSent) -> Self {
        Self {
            accepted: value.accepted,
            error_code: value.error_code,
        }
    }
}
impl From<env::ReplyTargetAgentResponse> for AgentReply {
    fn from(value: env::ReplyTargetAgentResponse) -> Self {
        Self {
            status: value.status,
            agent: value.agent.map(Into::into),
            error_code: value.error_code,
        }
    }
}
impl From<AgentReply> for env::ReplyTargetAgentResponse {
    fn from(value: AgentReply) -> Self {
        Self {
            status: value.status,
            agent: value.agent.map(Into::into),
            error_code: value.error_code,
        }
    }
}

impl From<ReplyAgent> for env::ReplyTargetAgentRequest {
    fn from(value: ReplyAgent) -> Self {
        let (input_kind, input_value) = value.input.into_fields();
        Self {
            request: value.request.map(Into::into),
            input_kind,
            input_value,
        }
    }
}

impl From<env::ReplyTargetAgentRequest> for ReplyAgent {
    fn from(value: env::ReplyTargetAgentRequest) -> Self {
        Self {
            request: value.request.map(Into::into),
            input: ReplyInput::from_fields(value.input_kind, value.input_value),
        }
    }
}
impl From<RemoteResult<AgentReply>> for env::ReplyRemoteAgentResponse {
    fn from(result: RemoteResult<AgentReply>) -> Self {
        match result {
            RemoteResult::Ready(value) => Self {
                outcome: env::PeerEnvironmentOutcome::AgentReply as i32,
                status: value.status,
                agent: value.agent.map(Into::into),
                agent_error_code: value.error_code,
                ..Default::default()
            },
            RemoteResult::Pending {
                code,
                expires_at_ms,
            } => Self {
                outcome: env::PeerEnvironmentOutcome::Pending as i32,
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                ..Default::default()
            },
            RemoteResult::Error(code) => Self {
                outcome: env::PeerEnvironmentOutcome::Error as i32,
                error_code: code.into_owned(),
                ..Default::default()
            },
        }
    }
}
impl From<RemoteResult<AgentStopped>> for env::StopRemoteAgentResponse {
    fn from(result: RemoteResult<AgentStopped>) -> Self {
        match result {
            RemoteResult::Ready(value) => Self {
                outcome: env::PeerEnvironmentOutcome::AgentStopped as i32,
                stopped: value.stopped,
                agent_error_code: value.error_code,
                ..Default::default()
            },
            RemoteResult::Pending {
                code,
                expires_at_ms,
            } => Self {
                outcome: env::PeerEnvironmentOutcome::Pending as i32,
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                ..Default::default()
            },
            RemoteResult::Error(code) => Self {
                outcome: env::PeerEnvironmentOutcome::Error as i32,
                error_code: code.into_owned(),
                ..Default::default()
            },
        }
    }
}
impl From<RemoteResult<InputSent>> for env::SendRemoteTerminalInputResponse {
    fn from(result: RemoteResult<InputSent>) -> Self {
        match result {
            RemoteResult::Ready(value) => Self {
                outcome: env::PeerEnvironmentOutcome::TerminalSent as i32,
                accepted: value.accepted,
                terminal_error_code: value.error_code,
                ..Default::default()
            },
            RemoteResult::Pending {
                code,
                expires_at_ms,
            } => Self {
                outcome: env::PeerEnvironmentOutcome::Pending as i32,
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                ..Default::default()
            },
            RemoteResult::Error(code) => Self {
                outcome: env::PeerEnvironmentOutcome::Error as i32,
                error_code: code.into_owned(),
                ..Default::default()
            },
        }
    }
}
impl From<RemoteResult<ProgramOutput>> for env::ExecRemoteTerminalProgramResponse {
    fn from(result: RemoteResult<ProgramOutput>) -> Self {
        match result {
            RemoteResult::Ready(value) => Self {
                outcome: env::PeerEnvironmentOutcome::TerminalExecuted as i32,
                stdout: value.stdout,
                stderr: value.stderr,
                has_exit_code: value.exit_code.is_some(),
                exit_code: value.exit_code.unwrap_or_default(),
                timed_out: value.timed_out,
                truncated: value.truncated,
                terminal_error_code: value.error_code,
                ..Default::default()
            },
            RemoteResult::Pending {
                code,
                expires_at_ms,
            } => Self {
                outcome: env::PeerEnvironmentOutcome::Pending as i32,
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                ..Default::default()
            },
            RemoteResult::Error(code) => Self {
                outcome: env::PeerEnvironmentOutcome::Error as i32,
                error_code: code.into_owned(),
                ..Default::default()
            },
        }
    }
}
impl From<RemoteResult<()>> for env::UpdatePeerEnvironmentResponse {
    fn from(result: RemoteResult<()>) -> Self {
        match result {
            RemoteResult::Ready(()) => Self {
                outcome: env::PeerEnvironmentOutcome::UpdateStarted as i32,
                ..Default::default()
            },
            RemoteResult::Pending {
                code,
                expires_at_ms,
            } => Self {
                outcome: env::PeerEnvironmentOutcome::Pending as i32,
                verification_code: code,
                pending_expires_at_ms: expires_at_ms,
                ..Default::default()
            },
            RemoteResult::Error(code) => Self {
                outcome: env::PeerEnvironmentOutcome::Error as i32,
                error_code: code.into_owned(),
                ..Default::default()
            },
        }
    }
}
