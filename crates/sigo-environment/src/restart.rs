use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use std::{io, sync::Arc};
use tokio::sync::oneshot;

#[derive(Clone, Copy)]
pub struct RestartReceipt {
    pub new_pid: u64,
    pub transferred_streams: u32,
    pub listener_inherited: bool,
}

/// Why a planned restart handoff failed. The waiting RPC caller and the supervisor both get it.
#[derive(Debug, Clone, thiserror::Error)]
pub enum RestartError {
    #[error("RPC listener already stopped.")]
    ListenerStopped,

    #[error("Failed to write handoff state: {0}")]
    WriteHandoff(#[source] Arc<io::Error>),

    #[error("Could not resolve current executable: {0}")]
    CurrentExecutable(#[source] Arc<io::Error>),

    #[error("Failed to spawn replacement daemon: {0}")]
    Spawn(#[source] Arc<io::Error>),
}

impl IntoDomainError for RestartError {
    fn into_domain_error(self) -> DomainError {
        // Clients have always received this failure without a domain code.
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

/// Request sent to the daemon supervisor to initiate a planned seamless restart handoff.
pub struct RestartRequest {
    pub next_executable: Option<String>,
    pub reply: oneshot::Sender<Result<RestartReceipt, RestartError>>,
}
