//! Caller-context attribution and terminal-facing helpers for the Conversations service.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use sigo_protocol::conversations::v1::{
    AnswerFailureReason, CallerConversation, ConversationEntry, GetCallerContextResponse,
    MessageKind, SendFailureReason, StopFailureReason, conversation_entry,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::sync::MutexExt;

use crate::claude::{claude_suggestion, resolve_claude_conversation};
use crate::codex::{codex_report_path, resolve_codex_conversation};
use crate::ports::{
    ChatHandlerHolder, ConversationCaller, Conversations, ConversationsConfig, NativeCallerInput,
    NativeCallerPane, TerminalFacts, TerminalInputPort,
};
use crate::time::parse_iso_unix_ms;
use crate::{CLAUDE_CODE_APP, CODEX_APP};

pub(crate) const ANSWER_KEY_PAUSE_MS: u64 = 250;

pub(crate) async fn resolve_caller_context(
    config: &ConversationsConfig,
    terminal: &Arc<dyn TerminalInputPort>,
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
        response.conversation = caller_conversation(config, terminal, &pane, &terminal_ref).await;
        response.terminal = Some(terminal_ref);
        pane_created_at = pane.created_at;
    }
    (response, pane_created_at)
}

pub(crate) async fn caller_conversation(
    config: &ConversationsConfig,
    terminal_port: &Arc<dyn TerminalInputPort>,
    pane: &NativeCallerPane,
    terminal: &TerminalRef,
) -> Option<CallerConversation> {
    let facts = terminal_port.resolve_terminal_facts(terminal).await?;
    conversation_from_facts(config, pane, &facts).await
}

pub(crate) async fn conversation_from_facts(
    config: &ConversationsConfig,
    pane: &NativeCallerPane,
    facts: &TerminalFacts,
) -> Option<CallerConversation> {
    let agent = facts.app.clone()?;
    if facts.remote_machine
        || pane.agent.as_ref() != Some(&agent)
        || pane.foreground_pid != facts.pid
    {
        return None;
    }
    let id = match agent.as_str() {
        CLAUDE_CODE_APP => {
            let pid = facts.pid?;
            let claude_home = config.claude_home.clone();
            tokio::task::spawn_blocking(move || {
                resolve_claude_conversation(&claude_home, Some(pid))
            })
            .await
            .ok()?
            .ok()?
            .session_id
        }
        CODEX_APP => {
            let path = codex_report_path(&config.codex_reports_dir, facts.codex_chat.as_deref()?)?;
            tokio::task::spawn_blocking(move || resolve_codex_conversation(&path))
                .await
                .ok()?
                .ok()?
                .session_id
        }
        _ => return None,
    };
    Some(CallerConversation { agent, id })
}

pub(crate) fn caller_may_control(service: &Conversations, caller: &ConversationCaller) -> bool {
    service.access.may_control(caller.session_id())
}

pub(crate) async fn send_chat_message(
    service: &Conversations,
    caller: &ConversationCaller,
    reference: &TerminalRef,
    text: String,
) -> Result<(), SendFailureReason> {
    if !caller_may_control(service, caller) {
        return Err(SendFailureReason::Forbidden);
    }
    let result = service.terminal.send_chat_message(reference, text).await;
    if result.is_ok() {
        service
            .inbox
            .credit_chat_handler(reference, service.access.holder(caller.session_id()));
    }
    result
}

pub(crate) async fn stop_agent_turn(
    service: &Conversations,
    caller: &ConversationCaller,
    reference: &TerminalRef,
) -> Result<(), StopFailureReason> {
    if !caller_may_control(service, caller) {
        return Err(StopFailureReason::Forbidden);
    }
    service.terminal.stop_turn(reference).await
}

pub(crate) async fn read_terminal_suggestion(
    terminal: &Arc<dyn TerminalInputPort>,
    reference: &TerminalRef,
) -> Option<String> {
    let facts = terminal.resolve_terminal_facts(reference).await?;
    if facts.remote_machine || facts.app.as_deref() != Some(CLAUDE_CODE_APP) {
        return None;
    }
    let text = terminal.read_terminal_text(reference).await?;
    claude_suggestion(&text)
}

#[derive(Debug, Clone)]
pub(crate) struct AskedQuestion {
    pub(crate) entry: String,
    pub(crate) at_ms: Option<u64>,
}

pub(crate) fn update_open_question(
    mut current: Option<AskedQuestion>,
    entries: &[ConversationEntry],
) -> Option<AskedQuestion> {
    for entry in entries {
        if let Some(conversation_entry::Kind::Message(m)) = entry.kind.as_ref() {
            if m.kind == MessageKind::Assistant as i32 && m.ask.is_some() {
                let at_ms =
                    m.at.as_deref()
                        .and_then(parse_iso_unix_ms)
                        .and_then(|ms| u64::try_from(ms).ok());
                current = Some(AskedQuestion {
                    entry: m.id.clone(),
                    at_ms,
                });
            } else if m.kind == MessageKind::User as i32
                || m.kind == MessageKind::NewConversation as i32
            {
                current = None;
            }
        }
    }
    current
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn answer_open_question(
    service: &Conversations,
    caller: &ConversationCaller,
    sub_id: u64,
    reference: &TerminalRef,
    entry: &str,
    keys: &[String],
    since_ms: Option<u64>,
    asked_by_sub: &Arc<StdMutex<HashMap<u64, AskedQuestion>>>,
) -> Result<(), AnswerFailureReason> {
    if !caller_may_control(service, caller) {
        return Err(AnswerFailureReason::Forbidden);
    }
    if reference.environment_id != service.terminal.environment_id() {
        return Err(AnswerFailureReason::Unavailable);
    }
    let holder: ChatHandlerHolder = service.access.holder(caller.session_id());
    let Ok(claim) = service.inbox.claim_answer_handler(
        reference,
        holder.clone(),
        since_ms.map(|ms| sigo_types::time::UnixMs(ms as i64)),
    ) else {
        return Err(AnswerFailureReason::Stale);
    };

    let mut pressed = 0usize;
    let result = async {
        for key in keys {
            if pressed > 0 {
                tokio::time::sleep(Duration::from_millis(ANSWER_KEY_PAUSE_MS)).await;
            }
            let still_asked = asked_by_sub
                .lock_unpoisoned()
                .get(&sub_id)
                .is_some_and(|a| a.entry == entry);
            let still_working = still_asked
                && service
                    .terminal
                    .resolve_terminal_facts(reference)
                    .await
                    .is_some_and(|f| f.working);
            if !still_working {
                return Err(AnswerFailureReason::Stale);
            }
            match service.terminal.press_answer_key(reference, key).await {
                Ok(()) => pressed += 1,
                Err(crate::ports::AnswerKeyFailure::Unknown) => {
                    return Err(AnswerFailureReason::Unknown);
                }
                Err(crate::ports::AnswerKeyFailure::Unavailable) => {
                    return Err(AnswerFailureReason::Unavailable);
                }
            }
        }
        Ok(())
    }
    .await;

    if pressed > 0 {
        service.inbox.credit_chat_handler(reference, holder);
    } else {
        service.inbox.restore_answer_handler(reference, claim);
    }
    result
}
