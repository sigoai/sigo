//! Typed error definitions for `sigo-shell-client`.

use sigo_environment_client::EnvironmentClientError;
use sigo_types::id::EnvironmentId;
use thiserror::Error;

/// Typed errors emitted by `sigo-shell-client` projection and stream ingestion.
#[derive(Debug, Error)]
pub enum ShellClientError {
    /// Underlying Environment stream or RPC operation failed.
    #[error("environment stream error: {0}")]
    Environment(#[from] EnvironmentClientError),

    /// Stream closed unexpectedly while ingesting updates.
    #[error("projection stream closed for environment '{environment_id}'")]
    StreamClosed { environment_id: EnvironmentId },
}
