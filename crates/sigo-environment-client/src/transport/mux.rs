//! A single owner for the live mux session and its RPC client.

use std::sync::Mutex;
use std::time::Duration;

use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream};
use sigo_daemon_client::LocalDaemonClient;
use sigo_protocol::{METHOD_TERMINAL_RECORDS, environment::v1::environment_service};
use sigo_rpc::{
    OpenHeader, RpcCallOptions, RpcCallStream, RpcClient, encode_open_header, new_trace_id,
};

use super::records::MuxRecordsStream;
use super::{
    BoxFuture, CarrierStreamPort, ChannelClose, EnvironmentConnectionPort, RecordsStreamPort,
    RpcResponseStreamPort,
};
use crate::error::EnvironmentClientError;
use crate::proto_edge::{map_hello_error, map_mux_error, map_rpc_error};
use crate::types::{CarrierStreamPriority, TerminalStreamPriority};

enum Session {
    Local(LocalDaemonClient),
    Relay { session: MuxSession, rpc: RpcClient },
}

pub(super) struct MuxConnection {
    session: Mutex<Option<Session>>,
}

impl MuxConnection {
    pub(super) fn local(client: LocalDaemonClient) -> Self {
        Self {
            session: Mutex::new(Some(Session::Local(client))),
        }
    }

    pub(super) fn relay(session: MuxSession) -> Self {
        let rpc = RpcClient::new(session.clone());
        Self {
            session: Mutex::new(Some(Session::Relay { session, rpc })),
        }
    }

    fn with_session<T>(
        &self,
        access: impl FnOnce(&Session) -> T,
    ) -> Result<T, EnvironmentClientError> {
        let guard = self
            .session
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .as_ref()
            .map(access)
            .ok_or(EnvironmentClientError::Closed)
    }

    fn rpc(&self) -> Result<RpcClient, EnvironmentClientError> {
        self.with_session(|session| match session {
            Session::Local(client) => client.rpc().clone(),
            Session::Relay { rpc, .. } => rpc.clone(),
        })
    }
}

fn rpc_options(timeout: Duration) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms: u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
        ..Default::default()
    }
}

impl EnvironmentConnectionPort for MuxConnection {
    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        let rpc = self.rpc();
        Box::pin(async move {
            let result = rpc?
                .unary_bytes(method, request, rpc_options(timeout))
                .await;
            if method == environment_service::methods::HELLO {
                result.map_err(map_hello_error)
            } else {
                result.map_err(map_rpc_error)
            }
        })
    }

    fn open_server_stream_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        timeout: Option<Duration>,
    ) -> BoxFuture<'a, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        let rpc = self.rpc();
        Box::pin(async move {
            let options = timeout.map_or_else(RpcCallOptions::default, rpc_options);
            let call = rpc?.open_call(method, options).map_err(map_rpc_error)?;
            call.send_request_bytes(request)
                .await
                .map_err(map_rpc_error)?;
            call.close_requests();
            Ok::<Box<dyn RpcResponseStreamPort>, _>(Box::new(MuxRpcResponseStream { call }))
        })
    }

    fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        let priority = match priority {
            TerminalStreamPriority::Interactive => StreamPriority::InteractiveTerminal,
            TerminalStreamPriority::Background => StreamPriority::BackgroundTerminal,
        };
        let stream = self
            .with_session(|session| match session {
                Session::Local(client) => {
                    client.open_terminal_records_stream_with_priority(priority)
                }
                Session::Relay { session, .. } => {
                    let metadata = encode_open_header(&OpenHeader {
                        method: METHOD_TERMINAL_RECORDS.to_owned(),
                        deadline_ms: 0,
                        trace_id: new_trace_id().to_string(),
                    });
                    session.open_stream(
                        &StreamOptions::new(priority)
                            .with_compressible(false)
                            .with_metadata(metadata),
                    )
                }
            })?
            .map_err(|err| map_mux_error(&err))?;
        Ok(Box::new(MuxRecordsStream::new(stream)))
    }

    fn open_raw_mux_stream(
        &self,
        priority: CarrierStreamPriority,
        compressible: bool,
        open_header: Vec<u8>,
    ) -> Result<Box<dyn CarrierStreamPort>, EnvironmentClientError> {
        let priority = carrier_to_mux_priority(priority);
        let compressible = compressible
            && !matches!(
                priority,
                StreamPriority::InteractiveTerminal | StreamPriority::BackgroundTerminal
            );
        let options = StreamOptions::new(priority)
            .with_compressible(compressible)
            .with_metadata(open_header);
        let stream = self
            .with_session(|session| match session {
                Session::Local(client) => client.open_raw_stream(&options),
                Session::Relay { session, .. } => session.open_stream(&options),
            })?
            .map_err(|err| map_mux_error(&err))?;
        Ok(Box::new(MuxCarrierStream { stream }))
    }

    fn close(&self) {
        let session = self
            .session
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        match session {
            Some(Session::Local(client)) => client.close(),
            Some(Session::Relay { session, .. }) => session.close("environment client closed"),
            None => {}
        }
    }

    fn wait_closed(&self) -> BoxFuture<'_, Option<ChannelClose>> {
        let wait = self.with_session(|session| -> BoxFuture<'static, ChannelClose> {
            match session {
                Session::Local(client) => {
                    let wait = client.wait_closed();
                    Box::pin(async move { ChannelClose::Lost(wait.await) })
                }
                Session::Relay { session, .. } => {
                    let session = session.clone();
                    Box::pin(async move { channel_close(&session.closed().await.to_string()) })
                }
            }
        });
        Box::pin(async move { Some(wait.ok()?.await) })
    }
}
/// The Relay passes on only words when a computer ends a channel.
fn channel_close(reason: &str) -> ChannelClose {
    let lower = reason.to_lowercase();
    if lower.contains("revoked") || lower.contains("permission_denied") {
        ChannelClose::DeviceRevoked
    } else {
        ChannelClose::Lost(reason.to_owned())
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

fn carrier_to_mux_priority(priority: CarrierStreamPriority) -> StreamPriority {
    match priority {
        CarrierStreamPriority::Control => StreamPriority::Control,
        CarrierStreamPriority::InteractiveTerminal => StreamPriority::InteractiveTerminal,
        CarrierStreamPriority::Metadata => StreamPriority::Metadata,
        CarrierStreamPriority::BackgroundTerminal => StreamPriority::BackgroundTerminal,
        CarrierStreamPriority::Bulk => StreamPriority::Bulk,
    }
}

struct MuxCarrierStream {
    stream: MuxStream,
}

impl CarrierStreamPort for MuxCarrierStream {
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async move {
            self.stream
                .send(bytes)
                .await
                .map_err(|err| map_mux_error(&err))
        })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move { self.stream.recv().await.map_err(|err| map_mux_error(&err)) })
    }

    fn close(&self) {
        self.stream.close();
    }

    fn reset(&self) {
        self.stream.reset();
    }
}
