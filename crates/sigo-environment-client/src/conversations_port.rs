//! Dedicated raw transport port hooks for `sigo-conversation-client` (ADR-0086, ADR-0087).
//!
//! Exposes split bidirectional `ConversationsService/Channel` byte streams and raw `InboxService`
//! quick-reply/stream hooks on [`EnvironmentClient`] without leaking any generated `sigo-protocol`
//! types in the public API.

use std::sync::Mutex;
use std::time::Duration;

use prost::Message as _;
use sigo_rpc::{BidiReceiver, BidiSender, RpcCallOptions, RpcClient};

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};
use crate::proto_edge::map_rpc_error;
use crate::transport::{BoxFuture, RpcResponseStreamPort};

/// Reading Antigravity's limits runs its command line tool, which the Host daemon gives 30 s.
const AGENT_LIMITS_TIMEOUT: Duration = Duration::from_secs(40);

/// Write half of a split bidirectional `ConversationsService/Channel` stream carrying raw
/// `ChannelRequest` protobuf bytes.
pub trait ConversationsChannelSenderPort: Send + Sync {
    /// Sends one encoded `ChannelRequest` frame on the channel.
    fn send_request_bytes(
        &self,
        bytes: Vec<u8>,
    ) -> BoxFuture<'_, Result<(), EnvironmentClientError>>;

    /// Half-closes the client request direction cleanly.
    fn close_requests(&self);
}

/// Read half of a split bidirectional `ConversationsService/Channel` stream carrying raw
/// `ChannelResponse` protobuf bytes.
pub trait ConversationsChannelReceiverPort: Send {
    /// Receives the next encoded `ChannelResponse` frame, or `None` after an `OK` trailer.
    fn recv_response_bytes(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Cancels the bidirectional call cleanly.
    fn cancel(&self);
}

/// Split bidirectional `ConversationsService/Channel` stream handle.
pub struct ConversationsChannelStream {
    pub sender: Box<dyn ConversationsChannelSenderPort>,
    pub receiver: Box<dyn ConversationsChannelReceiverPort>,
}

struct RpcConversationsSender {
    sender: BidiSender<sigo_protocol::conversations::v1::ChannelRequest>,
}

impl ConversationsChannelSenderPort for RpcConversationsSender {
    fn send_request_bytes(
        &self,
        bytes: Vec<u8>,
    ) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async move {
            let req = sigo_protocol::conversations::v1::ChannelRequest::decode(bytes.as_slice())
                .map_err(|err| {
                    EnvironmentClientError::Call(CallError::invalid_response(format!(
                        "encode/decode ConversationsService ChannelRequest: {err}"
                    )))
                })?;
            self.sender.send(&req).await.map_err(map_rpc_error)
        })
    }

    fn close_requests(&self) {
        self.sender.close();
    }
}

struct RpcConversationsReceiver {
    receiver: Mutex<Option<BidiReceiver<sigo_protocol::conversations::v1::ChannelResponse>>>,
    cancelled: std::sync::atomic::AtomicBool,
}

impl ConversationsChannelReceiverPort for RpcConversationsReceiver {
    fn recv_response_bytes(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move {
            if self.cancelled.load(std::sync::atomic::Ordering::Acquire) {
                return Ok(None);
            }
            let mut active = self
                .receiver
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take();
            let Some(ref mut rx) = active else {
                return Ok(None);
            };
            let next = rx.recv().await.map_err(map_rpc_error);
            if !self.cancelled.load(std::sync::atomic::Ordering::Acquire) {
                *self
                    .receiver
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = active;
            }
            match next {
                Ok(Some(resp)) => Ok(Some(resp.encode_to_vec())),
                Ok(None) => Ok(None),
                Err(err) => Err(err),
            }
        })
    }

    fn cancel(&self) {
        self.cancelled
            .store(true, std::sync::atomic::Ordering::Release);
        let _ = self
            .receiver
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
    }
}

/// Opens a split `ConversationsService/Channel` bidirectional stream over `rpc`.
pub(crate) fn open_conversations_channel_on_rpc(
    rpc: &RpcClient,
) -> Result<ConversationsChannelStream, EnvironmentClientError> {
    let client = sigo_protocol::conversations::v1::ConversationsServiceClient::new(rpc.clone());
    let call = client
        .channel(RpcCallOptions::default())
        .map_err(map_rpc_error)?;
    let (sender, receiver) = call.split();
    Ok(ConversationsChannelStream {
        sender: Box::new(RpcConversationsSender { sender }),
        receiver: Box::new(RpcConversationsReceiver {
            receiver: Mutex::new(Some(receiver)),
            cancelled: std::sync::atomic::AtomicBool::new(false),
        }),
    })
}

impl EnvironmentClient {
    /// Opens a split bidirectional `ConversationsService/Channel` stream on the active
    /// Environment connection, retrying once on the next generation if its Secure channel closed.
    pub async fn open_conversations_channel(
        &self,
    ) -> Result<ConversationsChannelStream, EnvironmentClientError> {
        self.call_replayable(|conn, _options| {
            Box::pin(async move { conn.open_conversations_channel() })
        })
        .await
    }

    /// Executes `InboxService/ReplyInbox` with raw protobuf request/response bytes.
    ///
    /// Never auto-replayed on ambiguous disconnect because permission replies write live keys to
    /// the agent's terminal.
    pub async fn reply_inbox(
        &self,
        request_bytes: Vec<u8>,
    ) -> Result<Vec<u8>, EnvironmentClientError> {
        self.unary_rpc_bytes(
            sigo_protocol::terminals::v1::inbox_service::methods::REPLY_INBOX,
            request_bytes,
            false,
        )
        .await
    }

    /// Executes `InboxService/PreviewInbox` with raw protobuf request/response bytes (idempotent).
    pub async fn preview_inbox(
        &self,
        request_bytes: Vec<u8>,
    ) -> Result<Vec<u8>, EnvironmentClientError> {
        self.unary_rpc_bytes(
            sigo_protocol::terminals::v1::inbox_service::methods::PREVIEW_INBOX,
            request_bytes,
            true,
        )
        .await
    }

    /// Executes `WorktreeService/GetAgentLimits` with raw protobuf request/response bytes
    /// (idempotent).
    pub async fn get_agent_limits(
        &self,
        request_bytes: Vec<u8>,
    ) -> Result<Vec<u8>, EnvironmentClientError> {
        self.call_replayable(move |conn, _options| {
            let request = request_bytes.clone();
            Box::pin(async move {
                conn.unary_rpc_bytes(
                    sigo_protocol::terminals::v1::worktree_service::methods::GET_AGENT_LIMITS,
                    request,
                    AGENT_LIMITS_TIMEOUT,
                )
                .await
            })
        })
        .await
    }

    /// Opens an `InboxService/StreamInbox` server stream carrying raw `StreamInboxResponse` frames.
    pub async fn open_inbox_stream(
        &self,
        request_bytes: Vec<u8>,
    ) -> Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError> {
        self.open_server_stream_bytes(
            sigo_protocol::terminals::v1::inbox_service::methods::STREAM_INBOX,
            request_bytes,
        )
        .await
    }
}
