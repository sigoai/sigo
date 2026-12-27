//! Transport ports for `sigo-environment-client` (local Unix mux and Relay v2 + Noise NK).

pub(crate) mod local;
mod records;
pub(crate) mod relay;

mod mux;
pub(crate) mod rpc;
use std::time::Duration;

pub(super) use sigo_types::BoxFuture;

use crate::error::{CallError, ChannelError, EnvironmentClientError};
use crate::types::{CarrierStreamPriority, TerminalStreamPriority, TransportTarget};

/// Transport and test fixtures supply different record sources across a channel generation.
/// Bidirectional binary stream port carrying rev-7 terminal records (`sigo-records`).
pub trait RecordsStreamPort: Send + Sync {
    /// Sends one encoded record frame on the stream.
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>>;

    /// Receives the next chunk of raw stream bytes, or `None` on clean EOF.
    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Closes/resets the stream cleanly.
    fn close(&self);
}

/// The raw RPC reader also accepts scripted replies from test transports.
/// Server-streaming RPC response port carrying raw protobuf message frames (`sigo-rpc`).
pub trait RpcResponseStreamPort: Send {
    /// Receives the next response payload frame, or `None` after an `OK` trailer.
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Cancels the server-streaming RPC cleanly.
    fn cancel(&self);
}

/// Desktop bridges and test transports supply different raw frame sources.
/// Bidirectional raw mux stream port used by the Web surface Environment carrier (`ADR-0087 §5`).
pub trait CarrierStreamPort: Send + Sync {
    /// Sends one raw RPC request frame onto the Host daemon mux stream.
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>>;

    /// Receives the next raw RPC response frame (`0x00 || msg` or `0x01 || trailer`), or `None` on EOF.
    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Half-closes the sending direction (`CLOSE`) so the Host daemon sees end-of-requests.
    fn close(&self);

    /// Resets both directions immediately (`RESET`).
    fn reset(&self);
}

/// Transport seam for the current channel. Typed RPCs belong to the connection, so a test
/// transport can return only the wire replies it exercises.
pub trait EnvironmentConnectionPort: Send + Sync {
    /// Opens a policy-approved raw mux stream on this Environment channel for the Web surface carrier.
    fn open_raw_mux_stream(
        &self,
        _priority: CarrierStreamPriority,
        _compressible: bool,
        _open_header: Vec<u8>,
    ) -> Result<Box<dyn CarrierStreamPort>, EnvironmentClientError> {
        Err(CallError::unsupported("raw mux carrier stream").into())
    }

    /// Opens a rev-7 binary `TerminalService/Records` stream on this Environment channel.
    fn open_terminal_records_stream(
        &self,
        _priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        Err(CallError::unsupported("terminal records stream").into())
    }

    /// Executes a unary protobuf RPC on the active Environment channel (`sigo-rpc`).
    fn unary_rpc_bytes<'a>(
        &'a self,
        _method: &'a str,
        _request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        Box::pin(async { Err(CallError::unsupported("raw unary RPC").into()) })
    }

    /// Opens a server-streaming protobuf RPC on the active Environment channel (`sigo-rpc`).
    fn open_server_stream_bytes<'a>(
        &'a self,
        _method: &'a str,
        _request: Vec<u8>,
        _timeout: Option<Duration>,
    ) -> BoxFuture<'a, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        Box::pin(async { Err(CallError::unsupported("server-streaming RPC").into()) })
    }

    /// Closes the underlying transport session.
    fn close(&self);

    /// Resolves with what ended the channel when the underlying transport session closes unexpectedly.
    ///
    /// Default implementation stays pending forever so fake ports that drive disconnects via RPC
    /// errors do not close spuriously.
    fn wait_closed(&self) -> BoxFuture<'_, Option<ChannelClose>> {
        Box::pin(std::future::pending())
    }
}

/// What ended a channel. The transport that knows the wording of its peer decides, once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChannelClose {
    /// The computer refused or revoked this device.
    DeviceRevoked,
    Lost(String),
}

/// Connector port opening a new [`EnvironmentConnectionPort`] for a [`TransportTarget`].
pub trait EnvironmentConnector: Send + Sync {
    /// Connects to `target` within `timeout`.
    fn connect<'a>(
        &'a self,
        target: &'a TransportTarget,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>>;
}
