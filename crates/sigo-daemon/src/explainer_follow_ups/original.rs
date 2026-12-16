//! Live verification and non-destructive delivery to the original publishing conversation.

use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    AgentStatusState, CoreErrorKind, IdleOrWorking, METHOD_TERMINAL_SEND, SendResult,
    TerminalReadParams, TerminalSendParams, TerminalState,
};

use super::CORE_TIMEOUT;
use crate::agents::inbox::BOT_OWNED_TERMINAL_LABEL;
use crate::conversations::claude::resolve_claude_conversation;
use crate::conversations::codex::{codex_report_path, resolve_codex_conversation};
use crate::conversations::rpc::resolve_claude_home;
use crate::conversations::{CLAUDE_CODE_APP, CODEX_APP, CODEX_CHAT_LABEL};
use crate::rpc_server::DaemonRpcState;

const SEND_TIMEOUT: Duration = Duration::from_secs(15);

pub(super) struct LiveOriginalTerminal {
    pub session: CoreSession,
    pub created_ms: u64,
    pub status_state: Option<AgentStatusState>,
}

pub(super) enum OriginalDeliveryState {
    Ready {
        session: CoreSession,
        created_ms: u64,
        status_state: AgentStatusState,
    },
    Busy {
        created_ms: u64,
    },
    Unavailable,
}

pub(super) enum SendOriginalOutcome {
    Sent,
    RetryBusy,
    Gone,
    Ambiguous,
}

pub(super) async fn verify_live_original_conversation(
    state: &DaemonRpcState,
    core_id: &str,
    address: &str,
    expected_created_at: Option<u64>,
    expected_agent: &str,
    expected_conversation_id: &str,
) -> Option<LiveOriginalTerminal> {
    if core_id.is_empty()
        || address.is_empty()
        || address.contains('/')
        || expected_conversation_id.is_empty()
    {
        return None;
    }
    let (_, session) = state.streams.find_core_session(core_id).await?;
    let term = tokio::time::timeout(CORE_TIMEOUT, session.terminal_get(address))
        .await
        .ok()?
        .ok()?;
    if term.state != TerminalState::Live || term.created_ms == 0 {
        return None;
    }
    if expected_created_at.is_some_and(|expected| term.created_ms != expected) {
        return None;
    }
    if term.labels.contains_key(BOT_OWNED_TERMINAL_LABEL)
        || term.labels.contains_key("sigo.bot_task")
        || term.labels.contains_key("sigo.bot_run")
    {
        return None;
    }
    let app = term
        .status
        .as_ref()
        .and_then(|s| s.app.as_deref())
        .filter(|s| !s.is_empty())?;
    if app != expected_agent {
        return None;
    }
    let live_id = match app {
        CLAUDE_CODE_APP => {
            let pid = term
                .foreground
                .as_ref()
                .and_then(|fg| u32::try_from(fg.pid).ok())
                .filter(|&p| p > 0)
                .or_else(|| {
                    term.foreground
                        .is_none()
                        .then_some(term.pid)
                        .flatten()
                        .filter(|&p| p > 0)
                })?;
            tokio::task::spawn_blocking(move || {
                resolve_claude_conversation(&resolve_claude_home(), Some(pid))
            })
            .await
            .ok()?
            .ok()?
            .session_id
        }
        CODEX_APP => {
            let token = term
                .labels
                .get(CODEX_CHAT_LABEL)
                .filter(|s| !s.is_empty())?;
            let path = codex_report_path(&state.state_dir.join("codex-chat"), token)?;
            tokio::task::spawn_blocking(move || resolve_codex_conversation(&path))
                .await
                .ok()?
                .ok()?
                .session_id
        }
        _ => return None,
    };
    if live_id != expected_conversation_id {
        return None;
    }
    Some(LiveOriginalTerminal {
        session,
        created_ms: term.created_ms,
        status_state: term.status.as_ref().map(|s| s.state.clone()),
    })
}

pub(super) async fn inspect_original_delivery(
    state: &DaemonRpcState,
    core_id: &str,
    address: &str,
    expected_created_at: Option<u64>,
    expected_agent: &str,
    expected_conversation_id: &str,
    has_active_on_pane: bool,
) -> OriginalDeliveryState {
    let Some(live) = verify_live_original_conversation(
        state,
        core_id,
        address,
        expected_created_at,
        expected_agent,
        expected_conversation_id,
    )
    .await
    else {
        return OriginalDeliveryState::Unavailable;
    };
    if has_active_on_pane {
        return OriginalDeliveryState::Busy {
            created_ms: live.created_ms,
        };
    }
    match live.status_state {
        Some(AgentStatusState::Working) | Some(AgentStatusState::Blocked) => {
            OriginalDeliveryState::Busy {
                created_ms: live.created_ms,
            }
        }
        Some(status_state @ (AgentStatusState::Idle | AgentStatusState::Done)) => {
            let read = tokio::time::timeout(
                CORE_TIMEOUT,
                live.session.terminal_read(TerminalReadParams {
                    caller: None,
                    lines: Some(0),
                    terminal: address.to_owned(),
                }),
            )
            .await;
            if let Ok(Ok(screen)) = read
                && prompt_has_unsent_draft(expected_agent, &screen.text)
            {
                return OriginalDeliveryState::Busy {
                    created_ms: live.created_ms,
                };
            }
            OriginalDeliveryState::Ready {
                session: live.session,
                created_ms: live.created_ms,
                status_state,
            }
        }
        _ => OriginalDeliveryState::Unavailable,
    }
}

pub(super) async fn send_to_original_terminal(
    session: &CoreSession,
    address: &str,
    status_state: AgentStatusState,
    text: String,
) -> SendOriginalOutcome {
    // Never send Ctrl+U or destructive editing keys to the original terminal: preserve any human draft.
    let opts = CoreRpcCallOptions {
        timeout: Some(SEND_TIMEOUT),
        write: true,
    };
    let condition = (status_state == AgentStatusState::Idle).then_some(IdleOrWorking::Idle);
    match session
        .call_typed::<_, SendResult>(
            METHOD_TERMINAL_SEND,
            &TerminalSendParams {
                caller: None,
                condition,
                force: Some(false),
                terminal: address.to_owned(),
                text,
                timeout: None,
                wait: Some(false),
            },
            opts,
        )
        .await
    {
        Ok(_) => SendOriginalOutcome::Sent,
        Err(err) if err.is_write_outcome_unknown() => SendOriginalOutcome::Ambiguous,
        Err(CoreError::Rpc(rpc))
            if matches!(
                rpc.kind,
                CoreErrorKind::StatusMismatch | CoreErrorKind::Blocked
            ) =>
        {
            SendOriginalOutcome::RetryBusy
        }
        Err(_) => SendOriginalOutcome::Gone,
    }
}

/// Detects unsent human text typed into the agent's prompt line without touching the terminal.
pub(super) fn prompt_has_unsent_draft(agent: &str, screen: &str) -> bool {
    let lines: Vec<&str> = screen.lines().collect();
    let prompt_markers: &[char] = match agent {
        CLAUDE_CODE_APP => &['❯', '>'],
        CODEX_APP => &['›', '❯', '>'],
        _ => &['❯', '›', '>'],
    };
    for &marker in prompt_markers {
        if let Some(line) = lines
            .iter()
            .rev()
            .find(|line| line.trim_start().starts_with(marker))
        {
            let Some(rest) = line.trim_start().strip_prefix(marker) else {
                continue;
            };
            let trimmed = rest.trim();
            if trimmed.is_empty() {
                return false;
            }
            if is_known_placeholder(agent, trimmed) {
                return false;
            }
            return true;
        }
    }
    false
}

fn is_known_placeholder(agent: &str, text: &str) -> bool {
    match agent {
        CLAUDE_CODE_APP => text.starts_with("Try \"") && text.ends_with('"'),
        CODEX_APP => matches!(
            text,
            "Ask Codex to do anything"
                | "Improve documentation in @filename"
                | "Summarize recent commits"
                | "Write tests for @filename"
                | "Explain this codebase"
                | "Find and fix a bug in @filename"
                | "Use /skills to list available skills"
        ),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_unsent_human_draft_for_claude_and_codex_without_flagging_placeholders() {
        assert!(!prompt_has_unsent_draft(
            CLAUDE_CODE_APP,
            "────────────\n❯ \n────────────"
        ));
        assert!(!prompt_has_unsent_draft(
            CLAUDE_CODE_APP,
            "────────────\n❯ Try \"refactor auth.rs\"\n────────────"
        ));
        assert!(prompt_has_unsent_draft(
            CLAUDE_CODE_APP,
            "────────────\n❯ wait, let me check\n────────────"
        ));

        assert!(!prompt_has_unsent_draft(CODEX_APP, "› \n? for shortcuts"));
        assert!(!prompt_has_unsent_draft(
            CODEX_APP,
            "› Ask Codex to do anything\n? for shortcuts"
        ));
        assert!(prompt_has_unsent_draft(
            CODEX_APP,
            "› hold on I am typing\n? for shortcuts"
        ));

        assert!(!prompt_has_unsent_draft(CLAUDE_CODE_APP, "> "));
        assert!(prompt_has_unsent_draft(CLAUDE_CODE_APP, "> half typed"));
    }
}
