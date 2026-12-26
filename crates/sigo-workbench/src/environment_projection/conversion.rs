use super::model::{
    DirectoryFreshness, EnvironmentDelta, EnvironmentDirectory, EnvironmentEvent,
    EnvironmentExplainerReady, EnvironmentSnapshot, EnvironmentSnapshotReason,
    EnvironmentStatusUpdate, EnvironmentTopicCursor, LocalCoreConnectionState, LocalCoreStatus,
    MachineTargetConnectionState, MachineTargetStatus, ProjectedCoreDirectory,
    ProjectedMachineTarget, ProjectedShellCompletion, ProjectedTerminal, ProjectedTerminalProgram,
    ProjectedTerminalScratch, TerminalLifecycle,
};
use sigo_protocol::{environment::v1 as env, terminals::v1 as term};

impl From<EnvironmentEvent> for env::StreamEnvironmentResponse {
    fn from(event: EnvironmentEvent) -> Self {
        use env::stream_environment_response::Event;
        Self {
            event: Some(match event {
                EnvironmentEvent::Snapshot(snapshot) => Event::Snapshot(snapshot.into()),
                EnvironmentEvent::Delta(delta) => Event::Delta(delta.into()),
                EnvironmentEvent::Status(status) => Event::Status(status.into()),
                EnvironmentEvent::CaughtUp(cursor) => Event::CaughtUp(env::EnvironmentCaughtUp {
                    cursor: Some(cursor.into()),
                }),
                EnvironmentEvent::ExplainerReady(ready) => Event::ExplainerReady(ready.into()),
            }),
        }
    }
}

impl From<LocalCoreConnectionState> for term::LocalCoreConnectionState {
    fn from(value: LocalCoreConnectionState) -> Self {
        match value {
            LocalCoreConnectionState::Unspecified => Self::Unspecified,
            LocalCoreConnectionState::Connecting => Self::Connecting,
            LocalCoreConnectionState::Connected => Self::Connected,
            LocalCoreConnectionState::Reconnecting => Self::Reconnecting,
            LocalCoreConnectionState::Unreachable => Self::Unreachable,
        }
    }
}
impl From<DirectoryFreshness> for term::DirectoryFreshness {
    fn from(value: DirectoryFreshness) -> Self {
        match value {
            DirectoryFreshness::Unspecified => Self::Unspecified,
            DirectoryFreshness::Fresh => Self::Fresh,
            DirectoryFreshness::Stale => Self::Stale,
            DirectoryFreshness::Syncing => Self::Syncing,
        }
    }
}
impl From<ProjectedTerminalProgram> for term::ProjectedTerminalProgram {
    fn from(value: ProjectedTerminalProgram) -> Self {
        Self {
            key: value.key,
            name: value.name,
            agent: value.agent,
        }
    }
}
impl From<ProjectedTerminalScratch> for term::ProjectedTerminalScratch {
    fn from(value: ProjectedTerminalScratch) -> Self {
        Self {
            root: value.root,
            foreground_busy: value.foreground_busy,
        }
    }
}
impl From<ProjectedShellCompletion> for term::ProjectedShellCompletion {
    fn from(value: ProjectedShellCompletion) -> Self {
        Self {
            pane_id: value.pane_id.into_inner(),
            created_ms: value.created_ms,
        }
    }
}
impl From<ProjectedTerminal> for term::ProjectedTerminal {
    fn from(value: ProjectedTerminal) -> Self {
        Self {
            terminal_id: value.terminal_id.into_inner(),
            name: value.name,
            title: value.title,
            state: match value.state {
                TerminalLifecycle::Live => "live",
                TerminalLifecycle::Finished => "finished",
            }
            .to_owned(),
            cwd: value.cwd,
            exit_code: value.exit_code,
            finished_at_ms: value.finished_at_ms,
            program: value.program.map(Into::into),
            chat_hook: value.chat_hook,
            scratch: value.scratch.map(Into::into),
            shell_completion: value.shell_completion.map(Into::into),
        }
    }
}
impl From<ProjectedMachineTarget> for term::ProjectedMachineTarget {
    fn from(value: ProjectedMachineTarget) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            state: value.state,
            raw_state: value.raw_state,
            since_ms: value.since_ms,
            why: value.why,
            host: value.host,
            version: value.version,
            generation: value.generation,
            last_synced_at_ms: value.last_synced_at_ms,
            expected_id: value.expected_id.map(sigo_types::id::CoreId::into_inner),
            actual_id: value.actual_id.map(sigo_types::id::CoreId::into_inner),
        }
    }
}
impl From<ProjectedCoreDirectory> for term::ProjectedCoreDirectory {
    fn from(value: ProjectedCoreDirectory) -> Self {
        Self {
            core_id: value.core_id.into_inner(),
            name: value.name,
            machine: value.machine.map(Into::into),
            freshness: term::DirectoryFreshness::from(value.freshness) as i32,
            terminals: value.terminals.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<LocalCoreStatus> for term::LocalCoreStatus {
    fn from(value: LocalCoreStatus) -> Self {
        Self {
            state: term::LocalCoreConnectionState::from(value.state) as i32,
            generation: value.generation,
            freshness: term::DirectoryFreshness::from(value.freshness) as i32,
            last_synced_at_ms: value.last_synced_at_ms,
            last_error_stage: value.last_error_stage,
            last_error_code: value.last_error_code,
            attempt: value.attempt,
            next_retry_at_ms: value.next_retry_at_ms,
            suspended: value.suspended,
            last_recovered_at_ms: value.last_recovered_at_ms,
        }
    }
}
impl From<EnvironmentDirectory> for term::EnvironmentDirectory {
    fn from(value: EnvironmentDirectory) -> Self {
        Self {
            environment_id: value.environment_id.into_inner(),
            name: value.name,
            freshness: term::DirectoryFreshness::from(value.freshness) as i32,
            core_status: value.core_status.map(Into::into),
            cores: value.cores.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<EnvironmentTopicCursor> for env::EnvironmentTopicCursor {
    fn from(value: EnvironmentTopicCursor) -> Self {
        Self {
            generation: value.generation,
            seq: value.seq,
        }
    }
}
impl From<EnvironmentSnapshotReason> for env::EnvironmentSnapshotReason {
    fn from(value: EnvironmentSnapshotReason) -> Self {
        match value {
            EnvironmentSnapshotReason::Unspecified => Self::Unspecified,
            EnvironmentSnapshotReason::Initial => Self::Initial,
            EnvironmentSnapshotReason::Resync => Self::Resync,
            EnvironmentSnapshotReason::Lagged => Self::Lagged,
            EnvironmentSnapshotReason::Reconnect => Self::Reconnect,
            EnvironmentSnapshotReason::Missed => Self::Missed,
        }
    }
}
impl From<MachineTargetConnectionState> for env::MachineTargetConnectionState {
    fn from(value: MachineTargetConnectionState) -> Self {
        match value {
            MachineTargetConnectionState::Unspecified => Self::Unspecified,
            MachineTargetConnectionState::Connected => Self::Connected,
            MachineTargetConnectionState::Reconnecting => Self::Reconnecting,
            MachineTargetConnectionState::Unreachable => Self::Unreachable,
            MachineTargetConnectionState::IdentityMismatch => Self::IdentityMismatch,
        }
    }
}
impl From<MachineTargetStatus> for env::MachineTargetStatus {
    fn from(value: MachineTargetStatus) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            source_core_id: value.source_core_id.into_inner(),
            state: env::MachineTargetConnectionState::from(value.state) as i32,
            raw_state: value.raw_state,
            freshness: term::DirectoryFreshness::from(value.freshness) as i32,
            since_ms: value.since_ms,
            why: value.why,
            host: value.host,
            version: value.version,
            generation: value.generation,
            last_synced_at_ms: value.last_synced_at_ms,
            expected_id: value.expected_id.map(sigo_types::id::CoreId::into_inner),
            actual_id: value.actual_id.map(sigo_types::id::CoreId::into_inner),
        }
    }
}
impl From<EnvironmentSnapshot> for env::EnvironmentSnapshot {
    fn from(value: EnvironmentSnapshot) -> Self {
        Self {
            revision: value.revision,
            generation: value.generation,
            reason: env::EnvironmentSnapshotReason::from(value.reason) as i32,
            incarnation: value.incarnation,
            directory: value.directory.map(Into::into),
            local_core: value.local_core.map(Into::into),
            machines: value.machines.into_iter().map(Into::into).collect(),
        }
    }
}
impl From<EnvironmentDelta> for env::EnvironmentDelta {
    fn from(value: EnvironmentDelta) -> Self {
        Self {
            revision: value.revision,
            generation: value.generation,
            core_id: value.core_id.into_inner(),
            upserts: value.upserts.into_iter().map(Into::into).collect(),
            removes: value.removes,
            core: value.core.map(Into::into),
            remove_core: value.remove_core,
            freshness: term::DirectoryFreshness::from(value.freshness) as i32,
        }
    }
}
impl From<EnvironmentStatusUpdate> for env::EnvironmentStatusUpdate {
    fn from(value: EnvironmentStatusUpdate) -> Self {
        Self {
            revision: value.revision,
            generation: value.generation,
            local_core: value.local_core.map(Into::into),
            freshness: term::DirectoryFreshness::from(value.freshness) as i32,
            machines: value.machines.into_iter().map(Into::into).collect(),
            has_machines: value.has_machines,
        }
    }
}
impl From<EnvironmentExplainerReady> for env::EnvironmentExplainerReady {
    fn from(value: EnvironmentExplainerReady) -> Self {
        Self {
            explainer_id: value.explainer_id.into_inner(),
            version: value.version,
            title: value.title,
            core_id: value.core_id.into_inner(),
            terminal_id: value.terminal_id.into_inner(),
            published_at_ms: value.published_at_ms,
            has_thumbnail: value.has_thumbnail,
        }
    }
}
impl From<env::EnvironmentTopicCursor> for EnvironmentTopicCursor {
    fn from(cursor: env::EnvironmentTopicCursor) -> Self {
        Self {
            generation: cursor.generation,
            seq: cursor.seq,
        }
    }
}

impl From<crate::LocalEnvironment> for env::GetLocalEnvironmentResponse {
    fn from(local: crate::LocalEnvironment) -> Self {
        Self {
            id: local.id.into_inner(),
            name: local.name,
        }
    }
}
