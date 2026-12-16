//! Live verification and non-destructive delivery to the original publishing conversation.

use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    AgentStatusState, CoreErrorKind, IdleOrWorking, METHOD_TERMINAL_SEND, SendResult, Terminal,
    TerminalListParams, TerminalReadParams, TerminalSendParams, TerminalState,
};

use super::CORE_TIMEOUT;
use crate::agent_context::is_bot_owned_terminal;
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

pub(super) enum LiveOriginalLookup {
    Live(LiveOriginalTerminal),
    Unavailable,
    TransientError,
}

pub(super) enum OriginalDeliveryState {
    Ready {
        session: CoreSession,
        created_ms: u64,
        status_state: AgentStatusState,
    },
    Busy,
    Unavailable,
    TransientError,
}

pub(super) enum SendOriginalOutcome {
    Sent,
    RetryBusy,
    Gone,
    Ambiguous,
}

pub(super) fn is_bot_lineage(address: &str, terminals: &[Terminal]) -> bool {
    let by_address: HashMap<&str, (&BTreeMap<String, String>, Option<&str>)> = terminals
        .iter()
        .map(|term| {
            (
                term.address.as_str(),
                (&term.labels, term.parent.as_deref()),
            )
        })
        .collect();
    is_bot_owned_terminal(address, &by_address)
}

pub(super) async fn verify_live_original_conversation(
    state: &DaemonRpcState,
    core_id: &str,
    address: &str,
    expected_created_at: Option<u64>,
    expected_agent: &str,
    expected_conversation_id: &str,
) -> LiveOriginalLookup {
    if core_id.is_empty()
        || address.is_empty()
        || address.contains('/')
        || expected_conversation_id.is_empty()
    {
        return LiveOriginalLookup::Unavailable;
    }
    let Some((_, session)) = state.streams.find_core_session(core_id).await else {
        return LiveOriginalLookup::TransientError;
    };
    let list = match tokio::time::timeout(
        CORE_TIMEOUT,
        session.terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        }),
    )
    .await
    {
        Ok(Ok(list)) => list,
        Ok(Err(CoreError::Rpc(_))) => return LiveOriginalLookup::Unavailable,
        Ok(Err(_)) | Err(_) => return LiveOriginalLookup::TransientError,
    };
    let Some(term) = list.terminals.iter().find(|t| t.address == address) else {
        return LiveOriginalLookup::Unavailable;
    };
    if term.state != TerminalState::Live || term.created_ms == 0 {
        return LiveOriginalLookup::Unavailable;
    }
    if expected_created_at.is_some_and(|expected| term.created_ms != expected) {
        return LiveOriginalLookup::Unavailable;
    }
    if is_bot_lineage(address, &list.terminals) {
        return LiveOriginalLookup::Unavailable;
    }
    let Some(app) = term
        .status
        .as_ref()
        .and_then(|s| s.app.as_deref())
        .filter(|s| !s.is_empty())
    else {
        return LiveOriginalLookup::Unavailable;
    };
    if app != expected_agent {
        return LiveOriginalLookup::Unavailable;
    }
    let live_id = match app {
        CLAUDE_CODE_APP => {
            let Some(pid) = term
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
                })
            else {
                return LiveOriginalLookup::Unavailable;
            };
            let Ok(Ok(conversation)) = tokio::task::spawn_blocking(move || {
                resolve_claude_conversation(&resolve_claude_home(), Some(pid))
            })
            .await
            else {
                return LiveOriginalLookup::Unavailable;
            };
            conversation.session_id
        }
        CODEX_APP => {
            let Some(token) = term.labels.get(CODEX_CHAT_LABEL).filter(|s| !s.is_empty()) else {
                return LiveOriginalLookup::Unavailable;
            };
            let Some(path) = codex_report_path(&state.state_dir.join("codex-chat"), token) else {
                return LiveOriginalLookup::Unavailable;
            };
            let Ok(Ok(conversation)) =
                tokio::task::spawn_blocking(move || resolve_codex_conversation(&path)).await
            else {
                return LiveOriginalLookup::Unavailable;
            };
            conversation.session_id
        }
        _ => return LiveOriginalLookup::Unavailable,
    };
    if live_id != expected_conversation_id {
        return LiveOriginalLookup::Unavailable;
    }
    LiveOriginalLookup::Live(LiveOriginalTerminal {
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
    let live = match verify_live_original_conversation(
        state,
        core_id,
        address,
        expected_created_at,
        expected_agent,
        expected_conversation_id,
    )
    .await
    {
        LiveOriginalLookup::Live(live) => live,
        LiveOriginalLookup::Unavailable => return OriginalDeliveryState::Unavailable,
        LiveOriginalLookup::TransientError => return OriginalDeliveryState::TransientError,
    };
    if has_active_on_pane {
        return OriginalDeliveryState::Busy;
    }
    match live.status_state {
        Some(AgentStatusState::Working) | Some(AgentStatusState::Blocked) => {
            OriginalDeliveryState::Busy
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
            match read {
                Ok(Ok(screen)) => {
                    if prompt_has_unsent_draft(expected_agent, &screen.text) {
                        return OriginalDeliveryState::Busy;
                    }
                    OriginalDeliveryState::Ready {
                        session: live.session,
                        created_ms: live.created_ms,
                        status_state,
                    }
                }
                // Fail closed when screen inspection fails or times out so we never inject over an unreadable prompt.
                Ok(Err(_)) | Err(_) => OriginalDeliveryState::Busy,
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
    use crate::agents::inbox::BOT_OWNED_TERMINAL_LABEL;

    fn sample_terminal(
        address: &str,
        parent: Option<&str>,
        state: TerminalState,
        labels: BTreeMap<String, String>,
    ) -> Terminal {
        serde_json::from_value(serde_json::json!({
            "address": address,
            "command": "claude",
            "created_ms": 1000,
            "cwd": "/repo",
            "labels": labels,
            "parent": parent,
            "state": state,
        }))
        .unwrap()
    }

    #[test]
    fn detects_bot_lineage_including_exited_ancestors() {
        let terminals = vec![
            sample_terminal(
                "t1",
                None,
                TerminalState::Unknown("done".to_owned()),
                BTreeMap::from([(BOT_OWNED_TERMINAL_LABEL.to_owned(), "bot-1".to_owned())]),
            ),
            sample_terminal("t2", Some("t1"), TerminalState::Live, BTreeMap::new()),
            sample_terminal("t3", Some("t2"), TerminalState::Live, BTreeMap::new()),
            sample_terminal("t4", None, TerminalState::Live, BTreeMap::new()),
            sample_terminal(
                "t5",
                Some("t4"),
                TerminalState::Live,
                BTreeMap::from([("sigo.bot_task".to_owned(), "task-1".to_owned())]),
            ),
            sample_terminal("t6", Some("t5"), TerminalState::Live, BTreeMap::new()),
        ];

        assert!(is_bot_lineage("t1", &terminals));
        assert!(is_bot_lineage("t2", &terminals));
        assert!(is_bot_lineage("t3", &terminals));
        assert!(!is_bot_lineage("t4", &terminals));
        assert!(is_bot_lineage("t5", &terminals));
        assert!(is_bot_lineage("t6", &terminals));
    }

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
