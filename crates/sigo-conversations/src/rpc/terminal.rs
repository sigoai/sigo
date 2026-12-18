//! Caller-context attribution and terminal-facing helpers for the Conversations service.

use std::sync::Arc;

use sigo_protocol::conversations::v1::{CallerConversation, GetCallerContextResponse};
use sigo_protocol::terminals::v1::TerminalRef;

use crate::adapter::{ChatAdapterRegistry, ResolvedConversation, TerminalFacts};
use crate::ports::{
    ConversationCaller, Conversations, ConversationsConfig, NativeCallerInput, NativeCallerPane,
    TerminalInputPort,
};

pub(crate) const ANSWER_KEY_PAUSE_MS: u64 = 250;

pub(crate) async fn resolve_caller_context(
    config: &ConversationsConfig,
    terminal: &Arc<dyn TerminalInputPort>,
    chat_adapters: &Arc<ChatAdapterRegistry>,
    input: NativeCallerInput,
) -> (GetCallerContextResponse, Option<u64>) {
    let Some(environment_id) = input.environment_id else {
        return (GetCallerContextResponse::default(), None);
    };
    let mut response = GetCallerContextResponse {
        environment_id: environment_id.clone(),
        terminal: None,
        conversation: None,
        account_id: input.account_id,
        service_origin: input.service_origin,
    };
    let mut pane_created_at = None;
    if let Some(pane) = input.pane {
        let terminal_ref = TerminalRef {
            environment_id: environment_id.clone(),
            core_id: pane.core_id.as_str().to_owned(),
            terminal_id: pane.terminal_id.as_str().to_owned(),
        };
        response.conversation =
            caller_conversation(config, terminal, chat_adapters, &pane, &terminal_ref).await;
        response.terminal = Some(terminal_ref);
        pane_created_at = pane.created_at;
    }
    (response, pane_created_at)
}

pub(crate) async fn caller_conversation(
    config: &ConversationsConfig,
    terminal_port: &Arc<dyn TerminalInputPort>,
    chat_adapters: &Arc<ChatAdapterRegistry>,
    pane: &NativeCallerPane,
    terminal: &TerminalRef,
) -> Option<CallerConversation> {
    let facts = terminal_port.resolve_terminal_facts(terminal).await?;
    conversation_from_facts(config, pane, chat_adapters, &facts).await
}

pub(crate) async fn conversation_from_facts(
    config: &ConversationsConfig,
    pane: &NativeCallerPane,
    chat_adapters: &Arc<ChatAdapterRegistry>,
    facts: &TerminalFacts,
) -> Option<CallerConversation> {
    let agent = facts.app.clone()?;
    if facts.remote_machine
        || pane.agent.as_ref() != Some(&agent)
        || pane.foreground_pid != facts.pid
    {
        return None;
    }
    let paths = config.adapter_paths();
    match chat_adapters.resolve(facts, &paths).await {
        ResolvedConversation::Open(session) => Some(CallerConversation {
            agent,
            id: session.conversation_id,
        }),
        ResolvedConversation::NotStarted | ResolvedConversation::Unavailable(_) => None,
    }
}

pub(crate) fn caller_may_control(service: &Conversations, caller: &ConversationCaller) -> bool {
    service.access.may_control(caller.session_id())
}

pub(crate) async fn read_terminal_suggestion(
    terminal: &Arc<dyn TerminalInputPort>,
    reference: &TerminalRef,
    adapter: &Arc<dyn crate::ChatAdapter>,
) -> Option<String> {
    if !adapter.supports_suggestion() {
        return None;
    }
    let facts = terminal.resolve_terminal_facts(reference).await?;
    if facts.remote_machine {
        return None;
    }
    let text = terminal.read_terminal_text(reference).await?;
    adapter.suggestion(&text)
}
