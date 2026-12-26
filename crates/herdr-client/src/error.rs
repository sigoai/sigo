//! Structured error types for `herdr-core` transport, handshake, RPC, and stream operations.

use crate::types::CoreErrorKind;
use sigo_types::id::CoreId;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;

/// Stage at which a `CoreSessionError` occurred.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CoreSessionErrorStage {
    Connect,
    Handshake,
    Identity,
    Rpc,
    Stream,
    Heartbeat,
}

/// Stable failure classification for session/transport errors.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CoreSessionErrorCode {
    ConnectFailed,
    Timeout,
    Aborted,
    Closed,
    HandshakeFailed,
    FramedUnsupported,
    IdentityChanged,
    ProtocolError,
    Backpressure,
}

/// Protocol violation detected while parsing wire frames, NDJSON lines, or RPC envelopes.
#[derive(Clone, Debug)]
pub struct CoreProtocolError {
    pub message: String,
    source: Option<Arc<dyn std::error::Error + Send + Sync>>,
}

impl fmt::Display for CoreProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

// Expose the concrete cause through the shared pointer for downcasting.
impl std::error::Error for CoreProtocolError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        let cause = self.source.as_deref()?;
        Some(cause)
    }
}

// Shared causes are diagnostic context. Compare the stable error fields.
impl PartialEq for CoreProtocolError {
    fn eq(&self, other: &Self) -> bool {
        self.message == other.message
    }
}

impl Eq for CoreProtocolError {}

impl CoreProtocolError {
    pub(crate) fn with_source(
        mut self,
        source: impl std::error::Error + Send + Sync + 'static,
    ) -> Self {
        self.source = Some(Arc::new(source));
        self
    }

    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            source: None,
        }
    }
}

/// JSON-RPC error returned by `herdr-core`, carrying its stable `data.kind`.
#[derive(Clone, Debug, Error, PartialEq)]
#[error("core RPC error ({kind:?}): {message}")]
pub struct CoreRpcError {
    pub kind: CoreErrorKind,
    pub rpc_code: Option<i64>,
    pub message: String,
    pub data: Option<serde_json::Value>,
}

impl CoreRpcError {
    pub fn is_conflict(&self) -> bool {
        self.kind == CoreErrorKind::Conflict
    }

    pub fn is_not_found(&self) -> bool {
        self.kind == CoreErrorKind::NotFound
    }
}

/// Permanent core identity mismatch detected during handshake or active liveness probe.
#[derive(Clone, Debug, Error, PartialEq, Eq)]
#[error("core identity changed: expected `{expected_core_id}`, got `{actual_core_id}`")]
pub struct CoreIdentityChangedError {
    pub expected_core_id: CoreId,
    pub actual_core_id: CoreId,
}

/// Lifecycle/transport failure on a core session or stream.
#[derive(Clone, Debug)]
pub struct CoreSessionError {
    pub stage: CoreSessionErrorStage,
    pub code: CoreSessionErrorCode,
    pub method: Option<String>,
    pub duration: Option<Duration>,
    /// True when a write RPC (`write = true`) was dispatched before the connection dropped,
    /// so the caller cannot tell whether core committed it.
    pub outcome_unknown: bool,
    pub message: String,
    source: Option<Arc<dyn std::error::Error + Send + Sync>>,
}

impl fmt::Display for CoreSessionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "core session {:?}/{:?}: {}",
            self.stage, self.code, self.message
        )
    }
}

// Expose the concrete cause through the shared pointer for downcasting.
impl std::error::Error for CoreSessionError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        let cause = self.source.as_deref()?;
        Some(cause)
    }
}

// Shared causes are diagnostic context. Compare the stable error fields.
impl PartialEq for CoreSessionError {
    fn eq(&self, other: &Self) -> bool {
        self.stage == other.stage
            && self.code == other.code
            && self.method == other.method
            && self.duration == other.duration
            && self.outcome_unknown == other.outcome_unknown
            && self.message == other.message
    }
}

impl Eq for CoreSessionError {}

impl CoreSessionError {
    pub(crate) fn with_source(
        mut self,
        source: impl std::error::Error + Send + Sync + 'static,
    ) -> Self {
        self.source = Some(Arc::new(source));
        self
    }

    pub fn new(
        stage: CoreSessionErrorStage,
        code: CoreSessionErrorCode,
        message: impl Into<String>,
    ) -> Self {
        Self {
            stage,
            code,
            method: None,
            duration: None,
            outcome_unknown: false,
            source: None,
            message: message.into(),
        }
    }

    pub fn with_method(mut self, method: impl Into<String>) -> Self {
        self.method = Some(method.into());
        self
    }

    pub fn with_duration(mut self, duration: Duration) -> Self {
        self.duration = Some(duration);
        self
    }

    pub fn with_outcome_unknown(mut self, outcome_unknown: bool) -> Self {
        self.outcome_unknown = outcome_unknown;
        self
    }
}

/// Top-level error returned by `herdr-client` operations.
#[derive(Clone, Debug)]
pub enum CoreError {
    Rpc(Box<CoreRpcError>),
    Session(Box<CoreSessionError>),
    Protocol(CoreProtocolError),
    IdentityChanged(Box<CoreIdentityChangedError>),
    Codec(Arc<serde_json::Error>),
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Rpc(err) => err.fmt(f),
            Self::Session(err) => err.fmt(f),
            Self::Protocol(err) => err.fmt(f),
            Self::IdentityChanged(err) => err.fmt(f),
            Self::Codec(err) => write!(f, "serialization error: {err}"),
        }
    }
}

impl std::error::Error for CoreError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Session(err) => err.source(),
            Self::Protocol(err) => err.source(),
            Self::Codec(err) => Some(err.as_ref()),
            Self::Rpc(_) | Self::IdentityChanged(_) => None,
        }
    }
}

impl From<CoreProtocolError> for CoreError {
    fn from(err: CoreProtocolError) -> Self {
        Self::Protocol(err)
    }
}

impl PartialEq for CoreError {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Rpc(a), Self::Rpc(b)) => a == b,
            (Self::Session(a), Self::Session(b)) => a == b,
            (Self::Protocol(a), Self::Protocol(b)) => a == b,
            (Self::IdentityChanged(a), Self::IdentityChanged(b)) => a == b,
            (Self::Codec(a), Self::Codec(b)) => a.to_string() == b.to_string(),
            _ => false,
        }
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(err: serde_json::Error) -> Self {
        Self::Codec(Arc::new(err))
    }
}

impl From<CoreRpcError> for CoreError {
    fn from(err: CoreRpcError) -> Self {
        Self::Rpc(Box::new(err))
    }
}

impl From<CoreSessionError> for CoreError {
    fn from(err: CoreSessionError) -> Self {
        Self::Session(Box::new(err))
    }
}

impl From<CoreIdentityChangedError> for CoreError {
    fn from(err: CoreIdentityChangedError) -> Self {
        Self::IdentityChanged(Box::new(err))
    }
}

impl CoreError {
    pub fn session(err: CoreSessionError) -> Self {
        Self::Session(Box::new(err))
    }

    pub fn rpc(err: CoreRpcError) -> Self {
        Self::Rpc(Box::new(err))
    }

    pub fn identity_changed(err: CoreIdentityChangedError) -> Self {
        Self::IdentityChanged(Box::new(err))
    }

    /// True when a write RPC's connection dropped after dispatch so its outcome is unknown.
    pub fn is_write_outcome_unknown(&self) -> bool {
        matches!(self, Self::Session(err) if err.outcome_unknown)
    }

    /// True when `doc.set` failed with a CAS version conflict.
    pub fn is_conflict(&self) -> bool {
        matches!(self, Self::Rpc(err) if err.is_conflict())
    }
}
