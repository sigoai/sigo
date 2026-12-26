use super::TrackedMachine;
use sigo_protocol::environment::v1::{GetLocalEnvironmentResponse, MachineTargetStatus};
use sigo_protocol::terminals::v1::ProjectedMachineTarget;
use sigo_types::id::CoreId;

impl TrackedMachine {
    pub(super) fn to_projected_machine(&self) -> ProjectedMachineTarget {
        let state_str = if self.identity_locked {
            "identity_mismatch".to_owned()
        } else {
            self.raw_state.clone()
        };
        ProjectedMachineTarget {
            id: self.id.to_string(),
            name: self.name.clone(),
            state: state_str,
            raw_state: Some(self.raw_state.clone()),
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.as_ref().map(ToString::to_string),
            actual_id: self.actual_id.as_ref().map(ToString::to_string),
        }
    }

    pub(super) fn to_machine_status(&self, source_core_id: &CoreId) -> MachineTargetStatus {
        MachineTargetStatus {
            id: self.id.to_string(),
            name: self.name.clone(),
            source_core_id: source_core_id.to_string(),
            state: self.state as i32,
            raw_state: Some(self.raw_state.clone()),
            freshness: self.freshness as i32,
            since_ms: self.since_ms,
            why: self.why.clone(),
            host: self.host.clone(),
            version: self.version.clone(),
            generation: Some(self.generation),
            last_synced_at_ms: self.last_synced_at_ms,
            expected_id: self.expected_id.as_ref().map(ToString::to_string),
            actual_id: self.actual_id.as_ref().map(ToString::to_string),
        }
    }
}

impl From<crate::LocalEnvironment> for GetLocalEnvironmentResponse {
    fn from(local: crate::LocalEnvironment) -> Self {
        Self {
            id: local.id.into_inner(),
            name: local.name,
        }
    }
}
