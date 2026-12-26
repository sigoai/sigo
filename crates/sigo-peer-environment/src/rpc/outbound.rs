//! Generated outbound calls on a cached peer connection.

use std::time::Duration;

use sigo_channel::error::MuxError;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::MuxStream;
use sigo_protocol::environment::v1::{
    ApplyRemoteUpdateRequest, EnvironmentServiceClient, GetRemoteStatusRequest,
    PeerEnvironmentTargetServiceClient, PingRequest,
};
use sigo_protocol::{SUPPORTED_PROTOCOL_VERSIONS, negotiate_hello};
use sigo_rpc::{OpenHeader, RpcCallOptions, RpcError, encode_open_header, new_trace_id};

use crate::model::{
    AgentReply, AgentStopped, ExecProgram, InputSent, ProgramOutput, RemoteStatus, ReplyAgent,
    SendInput, StopAgent,
};
use crate::peer::{CachedRemotePeer, ReadyRemotePeer};

const PING_TIMEOUT_MS: u64 = 5_000;

pub(crate) fn newest_protocol() -> u32 {
    SUPPORTED_PROTOCOL_VERSIONS
        .iter()
        .copied()
        .max()
        .unwrap_or(0)
}

pub(crate) fn check_protocol(protocol_version: u32) -> Result<(), &'static str> {
    negotiate_hello(SUPPORTED_PROTOCOL_VERSIONS, &[], &[protocol_version], &[]).map(|_| ())
}

impl CachedRemotePeer {
    /// Whether the other Computer still answers on this channel. An error is an answer too.
    pub(crate) async fn answers(&self) -> bool {
        let opts = RpcCallOptions {
            deadline_ms: PING_TIMEOUT_MS,
            ..Default::default()
        };
        !matches!(
            EnvironmentServiceClient::new(self.rpc.clone())
                .ping(&PingRequest {}, opts)
                .await,
            Err(RpcError::DeadlineExceeded | RpcError::Mux(_))
        )
    }

    pub(crate) async fn remote_status(&self, timeout: Duration) -> Result<RemoteStatus, RpcError> {
        let opts = RpcCallOptions {
            deadline_ms: u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
            ..Default::default()
        };
        PeerEnvironmentTargetServiceClient::new(self.rpc.clone())
            .get_remote_status(
                &GetRemoteStatusRequest {
                    protocol_version: newest_protocol(),
                },
                opts,
            )
            .await
            .map(Into::into)
    }

    pub(crate) fn open_target_terminal_records_stream(&self) -> Result<MuxStream, MuxError> {
        let header = OpenHeader {
            method: sigo_protocol::METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS.to_owned(),
            deadline_ms: 0,
            trace_id: new_trace_id().to_string(),
        };
        let metadata = encode_open_header(&header);
        self.session.open_stream(
            &StreamOptions::new(StreamPriority::InteractiveTerminal)
                .with_compressible(false)
                .with_metadata(metadata),
        )
    }
}

fn options(deadline_ms: u64) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms,
        ..Default::default()
    }
}

impl ReadyRemotePeer {
    fn client(&self) -> PeerEnvironmentTargetServiceClient {
        PeerEnvironmentTargetServiceClient::new(self.peer.rpc.clone())
    }

    pub(crate) async fn update(&self) -> Result<bool, RpcError> {
        let request = ApplyRemoteUpdateRequest {
            target_generation: self.target_generation.clone(),
            source_environment_id: self.source_id.to_string(),
            source_generation: self.source_generation.clone(),
            admission: 1,
        };
        self.client()
            .apply_remote_update(&request, options(crate::config::RPC_TIMEOUT_MS))
            .await
            .map(|reply| reply.started)
    }
    pub(crate) async fn reply_target_agent(
        &self,
        request: ReplyAgent,
    ) -> Result<AgentReply, RpcError> {
        self.client()
            .reply_target_agent(&request.into(), options(20_000))
            .await
            .map(Into::into)
    }
    pub(crate) async fn stop_target_agent(
        &self,
        request: StopAgent,
    ) -> Result<AgentStopped, RpcError> {
        self.client()
            .stop_target_agent(&request.into(), options(20_000))
            .await
            .map(Into::into)
    }
    pub(crate) async fn send_target_terminal_input(
        &self,
        request: SendInput,
    ) -> Result<InputSent, RpcError> {
        self.client()
            .send_target_terminal_input(&request.into(), options(15_000))
            .await
            .map(Into::into)
    }
    pub(crate) async fn exec_target_terminal_program(
        &self,
        request: ExecProgram,
        deadline_ms: u64,
    ) -> Result<ProgramOutput, RpcError> {
        self.client()
            .exec_target_terminal_program(&request.into(), options(deadline_ms))
            .await
            .map(Into::into)
    }
}
