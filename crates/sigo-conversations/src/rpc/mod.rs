//! Generated `sigo.conversations.v1.ConversationsService` implementation (ADR-0081, ADR-0082).

pub(crate) mod channel;
pub(crate) mod open;
pub(crate) mod terminal;

use std::path::PathBuf;

use sigo_protocol::conversations::v1::{
    ChannelRequest, ChannelResponse, ConversationsService, GetCallerContextRequest,
    GetCallerContextResponse,
};
use sigo_rpc::{
    RequestStream, ResponseSink, RpcAuthorizer, StatusCode, TerminalOwnerCall, Trailer,
    WorkbenchCall,
};
use sigo_types::error::codes;

use crate::ports::{ConversationCaller, Conversations};

/// Resolves the Claude home directory (`SIGO_CLAUDE_HOME` override or `$HOME/.claude`).
pub fn resolve_claude_home() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("SIGO_CLAUDE_HOME")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        return PathBuf::from(home).join(".claude");
    }
    PathBuf::from(".claude")
}

impl<A> ConversationsService<A> for Conversations
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
    A::LocalOwnerCtx: TerminalOwnerCall,
{
    async fn channel(
        &self,
        caller: A::WorkbenchCtx,
        requests: RequestStream<ChannelRequest>,
        responses: ResponseSink<ChannelResponse>,
    ) -> Result<(), Trailer> {
        let ctx = caller.rpc_context().clone();
        let session_caller = ConversationCaller::new(caller.session_id());
        channel::handle_conversations_channel(
            self.clone(),
            requests,
            responses,
            ctx,
            session_caller,
        )
        .await
    }

    async fn get_caller_context(
        &self,
        caller: A::LocalOwnerCtx,
        _request: GetCallerContextRequest,
    ) -> Result<GetCallerContextResponse, Trailer> {
        let input = self
            .context
            .native_caller_input(caller.terminal_peer())
            .await;
        if !input.is_native_unix {
            return Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::PERMISSION_DENIED,
                "Caller context requires a native Unix socket.",
            ));
        }
        Ok(terminal::resolve_caller_context(
            &self.config,
            &self.terminal,
            &self.chat_adapters,
            input,
        )
        .await
        .0)
    }
}
