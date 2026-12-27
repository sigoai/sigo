//! Local CLI `sigo agent list/view/reply/stop/wait` and shared agent catalog loader (ADR-0063, ADR-0072).

use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use std::collections::{HashMap, HashSet};
use std::io::{self, IsTerminal, Write};
use std::path::Path;
use std::time::Duration;

use crate::daemon_rpc::CliDaemonClient;
use serde::Serialize;
use sigo_daemon_client::LocalClientError;
use sigo_host_state::now_ms_u64;
use sigo_inbox::{
    AgentState, InboxEntry, InboxGroup, InboxRequest, effective_agent_state_label, entry_from_proto,
};
use sigo_inbox::{MAX_AGENT_WAIT_MS, is_valid_quick_reply_key, is_valid_quick_reply_text};
use sigo_protocol::environment::v1::PeerEnvironmentOutcome;
use sigo_protocol::terminals::v1::{
    AgentRequest as ProtoAgentRequest, ReplyAgentRequest, ReplyInputKind, StopAgentRequest,
    TerminalRef, WaitAgentEventKind, WaitAgentRequest,
};
use sigo_records::reference::{
    ReferenceComputer, ReferenceLocation, ReferenceResolution, ResourceKind, parse_reference,
    resolve_reference,
};

use crate::codes::{ErrorCode, ExitCode};
use crate::completion::{CachedRemoteAgent, save_remote_agent_names};
use crate::failure::{FailureContext, local_client_failure, reported_failure};
use crate::local_state::cli_state_dir;
use crate::open_place::{OpenFlags, Opened, Place, open_place};
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{
    list_remote_agents, open_remote_agent_wait, pending_remote_approval_error, reply_remote_agent,
    report_remote_failure, stop_remote_agent,
};
use crate::table::format_table;
use crate::terminal::{TerminalRow, WorkbenchIssue, map_daemon_connect_error};
use crate::workbench::{MultiComputerWorkbench, read_workbench_catalog};

mod actions;
mod selection;
mod wait;
pub use actions::{run_reply, run_stop};
use selection::{choose_agent, load_agents};
pub use wait::run_wait;
mod catalog;
use catalog::{EntryKey, build_agent_catalog, entry_key};

const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const AGENT_REQUEST_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRow {
    pub selector: String,
    pub computer_id: EnvironmentId,
    pub computer: String,
    pub target_id: CoreId,
    pub target: Option<String>,
    pub address: TerminalId,
    pub name: String,
    pub state: &'static str,
    pub agent: Option<String>,
    pub message: Option<String>,
    pub progress: Option<u32>,
    pub request: Option<InboxRequest>,
    pub pinned: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    agents: &'a [AgentRow],
    issues: &'a [WorkbenchIssue],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    agent: &'a AgentRow,
}

pub use crate::workspace::sanitize_display;

/// Maps daemon `AgentService` error codes to ADR-0063 `CliError`s (`apps/cli/src/agent-transport.ts`).
pub fn agent_failure(code: &str) -> CliError {
    CliError::from_domain(reported_failure(code), FailureContext::Agent)
}

/// Maps a failed reply or stop call. Only the daemon's approval answers prove that nothing was sent.
pub(crate) fn agent_write_failure(err: LocalClientError) -> CliError {
    CliError::from_domain(local_client_failure(err), FailureContext::AgentWrite)
}

/// Formats agent rows into a Unicode-width-aligned table matching `apps/cli/src/agent-command.ts`.
pub fn format_agent_table(agents: &[AgentRow]) -> String {
    if agents.iter().any(|row| row.pinned) {
        let rows: Vec<[String; 5]> = agents
            .iter()
            .map(|row| {
                [
                    sanitize_display(&row.computer),
                    sanitize_display(&row.name),
                    row.state.to_owned(),
                    row.selector.clone(),
                    if row.pinned {
                        "pinned".to_owned()
                    } else {
                        String::new()
                    },
                ]
            })
            .collect();
        return format_table(&rows).join("\n");
    }
    let rows: Vec<[String; 4]> = agents
        .iter()
        .map(|row| {
            [
                sanitize_display(&row.computer),
                sanitize_display(&row.name),
                row.state.to_owned(),
                row.selector.clone(),
            ]
        })
        .collect();
    format_table(&rows).join("\n")
}

/// Shared implementation for `sigo agent list` (`inbox_only = false`) and `sigo inbox` (`inbox_only = true`).
pub async fn run_agent_list_impl(
    computer_filter: Option<&str>,
    inbox_only: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let state_dir = cli_state_dir();
    let command = if inbox_only {
        "sigo inbox"
    } else {
        "sigo agent list"
    };
    let loaded = match load_agents(&state_dir, computer_filter, None, command).await {
        Ok(loaded) => loaded,
        Err(err) => return output.failure(&err),
    };

    let agents: Vec<AgentRow> = loaded
        .selected_order
        .into_iter()
        .filter(|item| !inbox_only || item.entry.group == InboxGroup::Attention || item.row.pinned)
        .map(|item| item.row)
        .collect();

    if !output.is_json() {
        for issue in &loaded.workbench.projected.issues {
            let prefix = issue
                .computer_name
                .as_deref()
                .map(|name| format!("{}: ", sanitize_display(name)))
                .unwrap_or_default();
            output.progress(&format!(
                "{prefix}{}\nNext: {}",
                issue.error.message, issue.error.next
            ));
        }
    }

    let human = if agents.is_empty() {
        if inbox_only {
            "No agents need you.".to_owned()
        } else {
            "No agents found.".to_owned()
        }
    } else {
        format_agent_table(&agents)
    };

    output.result(
        &AgentListRecord {
            record_type: if inbox_only { "inbox" } else { "agent_list" },
            agents: &agents,
            issues: &loaded.workbench.projected.issues,
        },
        &human,
    );
    ExitCode::Success
}

/// Runs `sigo agent list [--computer <c>]`.
pub async fn run_list(computer: Option<&str>, output: &mut OutputWriter<'_>) -> ExitCode {
    run_agent_list_impl(computer, false, output).await
}

/// Runs `sigo agent view [agent] [--computer <c>] [--open] [--web]`.
pub async fn run_view(
    agent: Option<&str>,
    computer: Option<&str>,
    open: Option<OpenFlags>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    enum ViewOutcome {
        Opened(Opened),
        Agent(Box<AgentRow>),
    }

    let state_dir = cli_state_dir();
    let res = async {
        let loaded = load_agents(&state_dir, computer, agent, "sigo agent view").await?;
        let (selected, _) = choose_agent(&loaded, agent, "sigo agent view")?;
        if let Some(flags) = open {
            let reference = &selected.entry.reference;
            let place = Place::Terminal {
                environment_id: reference.environment_id.clone(),
                core_id: reference.core_id.clone(),
                terminal_id: reference.address.clone(),
            };
            let account = loaded.workbench.account.as_ref();
            return open_place(&place, &state_dir, account.map(|a| &a.service), flags)
                .await
                .map(ViewOutcome::Opened);
        }
        Ok(ViewOutcome::Agent(Box::new(selected.row.clone())))
    }
    .await;

    match res {
        Ok(ViewOutcome::Opened(opened)) => {
            opened.report(output);
            ExitCode::Success
        }
        Ok(ViewOutcome::Agent(row)) => {
            let mut lines = vec![
                format!("{} · {}", sanitize_display(&row.name), row.state),
                format!("  Computer: {}", sanitize_display(&row.computer)),
                format!("  Reference: {}", row.selector),
            ];
            if row.pinned {
                lines.push("  Pinned: yes".to_owned());
            }
            if let Some(ref message) = row.message {
                lines.push(format!("  Message: {}", sanitize_display(message)));
            }
            output.result(
                &AgentViewRecord {
                    record_type: "agent_view",
                    agent: &row,
                },
                &lines.join("\n"),
            );
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}
