//! Reconnecting and forgetting the remote machines of the local cores.

use super::{
    CoreError, CoreErrorKind, CoreSession, MachineState, MachineView, RECONNECT_TIMEOUT,
    ReconnectMachineRequest, ReconnectMachineResponse, RemoveMachineRequest, RemoveMachineResponse,
    StatusCode, TerminalDirectoryManager, Trailer, codes, core_unavailable_trailer,
    invalid_request_trailer, is_valid_ref_part,
};
use sigo_types::id::{CoreId, EnvironmentId};

impl TerminalDirectoryManager {
    /// Dials a remote machine now instead of at its next retry.
    pub async fn reconnect_machine(
        &self,
        req: ReconnectMachineRequest,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<ReconnectMachineResponse, Trailer> {
        let machine_id = req
            .machine_id
            .parse()
            .map_err(|_| invalid_request_trailer("Invalid machine reference."))?;
        check_machine_request(
            &req.environment_id
                .parse()
                .map_err(|_| invalid_request_trailer("Invalid machine reference."))?,
            &machine_id,
            environment_id,
            may_control,
        )?;
        let Some((session, name)) = self.find_machine(&machine_id).await? else {
            return Err(machine_gone());
        };
        let answer = session.machine_connect(&name, RECONNECT_TIMEOUT).await;
        self.refresh_machines().await;
        let machine = answer.map_err(|err| match err {
            CoreError::Rpc(rpc) if rpc.kind == CoreErrorKind::MachineUnknown => machine_gone(),
            CoreError::Rpc(rpc) => not_reached(rpc.to_string()),
            _ => not_reached("It did not answer in time. Check that it is on and in reach."),
        })?;
        match connect_failure(&machine, &machine_id) {
            Some(message) => Err(not_reached(message)),
            None => Ok(ReconnectMachineResponse {}),
        }
    }

    /// Forgets a remote machine. One that is gone already counts as removed.
    pub async fn remove_machine(
        &self,
        req: RemoveMachineRequest,
        environment_id: &EnvironmentId,
        may_control: bool,
    ) -> Result<RemoveMachineResponse, Trailer> {
        let machine_id = req
            .machine_id
            .parse()
            .map_err(|_| invalid_request_trailer("Invalid machine reference."))?;
        check_machine_request(
            &req.environment_id
                .parse()
                .map_err(|_| invalid_request_trailer("Invalid machine reference."))?,
            &machine_id,
            environment_id,
            may_control,
        )?;
        if let Some((session, name)) = self.find_machine(&machine_id).await? {
            match session.machine_rm(&name).await {
                Ok(_) => {}
                Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::MachineUnknown => {}
                Err(err) if err.is_write_outcome_unknown() => {
                    return Err(Trailer::error(
                        StatusCode::DeadlineExceeded,
                        codes::OUTCOME_UNKNOWN,
                        "It is not known whether the machine was removed.",
                    ));
                }
                Err(err) => {
                    return Err(Trailer::error(
                        StatusCode::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        err.to_string(),
                    ));
                }
            }
        }
        self.hub.unlock_removed_machine(&machine_id);
        self.refresh_machines().await;
        Ok(RemoveMachineResponse {})
    }

    /// The core that knows a machine, and the name it has there.
    async fn find_machine(
        &self,
        machine_id: &CoreId,
    ) -> Result<Option<(CoreSession, String)>, Trailer> {
        let cores = self.streams.live_core_sessions().await;
        let mut all_answered = !cores.is_empty();
        for (_, _, session) in &cores {
            let Ok(list) = session.machine_list().await else {
                all_answered = false;
                continue;
            };
            if let Some(machine) = crate::layout::select_machine_by_id(&list.machines, machine_id) {
                return Ok(Some((session.clone(), machine.name.clone())));
            }
        }
        // A machine whose identity changed is listed under its new id by the core.
        if let Some((host_core_id, name)) = self.hub.machine_route(machine_id)
            && let Some((_, _, session)) = cores.iter().find(|(id, _, _)| *id == host_core_id)
        {
            return Ok(Some((session.clone(), name)));
        }
        if all_answered {
            Ok(None)
        } else {
            Err(core_unavailable_trailer())
        }
    }

    /// The core sends no event for its machines, so everyone who watches gets a fresh list.
    async fn refresh_machines(&self) {
        if let Err(err) = self.list_directory(true).await {
            tracing::debug!(message = %err.message, "machine list refresh failed");
        }
    }
}

fn check_machine_request(
    environment_id: &EnvironmentId,
    machine_id: &CoreId,
    local_environment_id: &EnvironmentId,
    may_control: bool,
) -> Result<(), Trailer> {
    if !is_valid_ref_part(environment_id.as_str()) || !is_valid_ref_part(machine_id.as_str()) {
        return Err(invalid_request_trailer("Invalid machine reference."));
    }
    if !may_control {
        return Err(Trailer::error(
            StatusCode::PermissionDenied,
            codes::CONTROL_DENIED,
            "Control permission is required to change a machine.",
        ));
    }
    if environment_id != local_environment_id {
        return Err(machine_gone());
    }
    Ok(())
}

fn machine_gone() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::NOT_FOUND,
        "This machine is no longer in the list.",
    )
}

fn not_reached(message: impl Into<String>) -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        codes::UNAVAILABLE,
        message.into(),
    )
}

/// Why a machine is still not connected after a dial, in words for the person who asked.
pub(super) fn connect_failure(machine: &MachineView, expected_id: &CoreId) -> Option<String> {
    if machine.id != expected_id.as_str() {
        return Some("Another machine answers there now. Remove this one and add it again.".into());
    }
    let why = machine.why.as_deref().unwrap_or_default();
    let lower = why.to_ascii_lowercase();
    let message = match &machine.state {
        MachineState::Connected | MachineState::Connecting => return None,
        MachineState::NeedsLogin => {
            return Some(format!(
                "It needs a login. Run `hc machine login {}` in a terminal.",
                machine.name
            ));
        }
        _ if lower.contains("timed out") => {
            "It did not answer in time. Check that it is on and in reach."
        }
        _ if lower.contains("connection refused") => {
            "It refused the connection. Check that SSH is on there."
        }
        _ if lower.contains("could not resolve") => {
            "Its address was not found. Check its name in your SSH settings."
        }
        _ if why.is_empty() => "Check that it is on and in reach.",
        _ => why,
    };
    Some(message.chars().take(200).collect())
}
