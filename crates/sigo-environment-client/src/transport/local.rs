//! Local Unix socket transport adapter reusing `sigo_host_core::LocalDaemonClient`,
//! `sigo_channel::MuxSession::open_local_unix`, and `sigo_rpc::RpcClient` (ADR-0087 section 3).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use sigo_channel::mux_frames::StreamPriority;
use sigo_channel::session::MuxStream;
use sigo_host_core::{
    LocalDaemonClient, SocketEndpoint, default_state_dir, resolve_socket_endpoint,
};
use sigo_protocol::layout::v1::{LayoutServiceClient, ReadLayoutRequest};
use sigo_rpc::{RpcCallOptions, RpcCallStream};

use crate::proto_edge::{
    build_create_terminal_request, map_catalog, map_diagnostics, map_edit_layout, map_hello,
    map_local_error, map_read_layout, map_rpc_error, map_status,
};
use crate::transport::{
    BoxFuture, EnvironmentConnectionPort, EnvironmentConnector, RecordsStreamPort,
    RpcResponseStreamPort,
};
use crate::types::{
    CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentClientError, HelloInfo, LayoutEditOutcome, LayoutSnapshot, TerminalStreamPriority,
    TransportTarget,
};

/// Resolves the canonical local Host daemon state directory (`SIGO_STATE_DIR` or `~/.sigo-host`).
#[must_use]
pub fn default_local_state_dir() -> PathBuf {
    default_state_dir()
}

/// Resolves the Unix socket endpoint for `state_dir`, automatically using the short private
/// fallback socket when `state_dir` exceeds the OS `sun_path` ceiling (`sigo-host-core`).
pub fn resolve_local_socket_endpoint(
    state_dir: &Path,
) -> Result<SocketEndpoint, EnvironmentClientError> {
    resolve_socket_endpoint(state_dir)
        .map_err(|err| EnvironmentClientError::Transport(err.to_string()))
}

/// Production connector opening local Host daemon sessions over `LocalDaemonClient`.
#[derive(Debug, Default, Clone, Copy)]
pub struct LocalUnixConnector;

impl EnvironmentConnector for LocalUnixConnector {
    fn connect<'a>(
        &'a self,
        target: &'a TransportTarget,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>> {
        Box::pin(async move {
            let TransportTarget::Local { state_dir } = target;
            let client = LocalDaemonClient::connect(state_dir, timeout)
                .await
                .map_err(map_local_error)?;
            Ok(Box::new(LocalUnixConnection {
                client: Mutex::new(Some(client)),
            }) as Box<dyn EnvironmentConnectionPort>)
        })
    }
}

struct LocalUnixConnection {
    client: Mutex<Option<LocalDaemonClient>>,
}

impl LocalUnixConnection {
    fn with_rpc<T>(
        &self,
        f: impl FnOnce(&LocalDaemonClient) -> Result<T, EnvironmentClientError>,
    ) -> Result<T, EnvironmentClientError> {
        let guard = self
            .client
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let client = guard.as_ref().ok_or(EnvironmentClientError::Closed)?;
        f(client)
    }
}

fn rpc_options(timeout: Duration) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
        ..Default::default()
    }
}

impl EnvironmentConnectionPort for LocalUnixConnection {
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        features: &'a [String],
        timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let app_version = app_version.to_owned();
        let features = features.to_vec();
        Box::pin(async move {
            let rpc = rpc?;
            let req = sigo_protocol::environment::v1::HelloRequest {
                protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                app_version,
                features,
            };
            let resp: sigo_protocol::environment::v1::HelloResponse = rpc
                .unary(
                    sigo_protocol::environment::v1::environment_service::methods::HELLO,
                    &req,
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_hello(resp))
        })
    }

    fn status(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp: sigo_protocol::environment::v1::StatusResponse = rpc
                .unary(
                    sigo_protocol::environment::v1::environment_service::methods::STATUS,
                    &sigo_protocol::environment::v1::StatusRequest {},
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_status(resp))
        })
    }

    fn diagnostics(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp: sigo_protocol::environment::v1::DiagnosticsResponse = rpc
                .unary(
                    sigo_protocol::environment::v1::environment_service::methods::DIAGNOSTICS,
                    &sigo_protocol::environment::v1::DiagnosticsRequest {},
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_diagnostics(resp))
        })
    }

    fn get_catalog(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = sigo_protocol::terminals::v1::WorkbenchServiceClient::new(rpc)
                .get_catalog(
                    &sigo_protocol::terminals::v1::GetCatalogRequest {},
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            map_catalog(resp)
        })
    }

    fn read_layout<'a>(
        &'a self,
        core_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let core_id = core_id.to_owned();
        Box::pin(async move {
            let rpc = rpc?;
            let resp = LayoutServiceClient::new(rpc)
                .read_layout(&ReadLayoutRequest { core_id }, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_read_layout(resp))
        })
    }

    fn create_terminal<'a>(
        &'a self,
        core_id: &'a str,
        version: u64,
        spec: CreateTerminalSpec,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_create_terminal_request(core_id, version, spec);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = LayoutServiceClient::new(rpc)
                .edit_layout(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            map_edit_layout(resp)
        })
    }

    fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        let mux_priority = match priority {
            TerminalStreamPriority::Interactive => StreamPriority::InteractiveTerminal,
            TerminalStreamPriority::Background => StreamPriority::BackgroundTerminal,
        };
        let stream = self.with_rpc(|client| {
            client
                .open_terminal_records_stream_with_priority(mux_priority)
                .map_err(map_local_error)
        })?;
        Ok(Box::new(MuxRecordsStream { stream }))
    }

    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let method = method.to_owned();
        Box::pin(async move {
            let rpc = rpc?;
            rpc.unary_bytes(method, request, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)
        })
    }

    fn open_server_stream_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
    ) -> BoxFuture<'a, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let method = method.to_owned();
        Box::pin(async move {
            let rpc = rpc?;
            let call = rpc
                .open_call(method, RpcCallOptions::default())
                .map_err(map_rpc_error)?;
            call.send_request_bytes(request)
                .await
                .map_err(map_rpc_error)?;
            call.close_requests();
            Ok(Box::new(MuxRpcResponseStream { call }) as Box<dyn RpcResponseStreamPort>)
        })
    }

    fn close(&self) {
        let client = self
            .client
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(client) = client {
            client.close();
        }
    }
}

struct MuxRecordsStream {
    stream: MuxStream,
}

impl RecordsStreamPort for MuxRecordsStream {
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async move {
            self.stream
                .send(bytes)
                .await
                .map_err(|err| EnvironmentClientError::Transport(err.to_string()))
        })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move {
            self.stream
                .recv()
                .await
                .map_err(|err| EnvironmentClientError::Transport(err.to_string()))
        })
    }

    fn close(&self) {
        self.stream.reset();
    }
}

struct MuxRpcResponseStream {
    call: RpcCallStream,
}

impl RpcResponseStreamPort for MuxRpcResponseStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move { self.call.recv_response_bytes().await.map_err(map_rpc_error) })
    }

    fn cancel(&self) {
        self.call.cancel();
    }
}
