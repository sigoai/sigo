//! Local CLI `sigo agent list/view/reply/stop/wait` and shared agent catalog loader (ADR-0063, ADR-0072).

use std::collections::HashMap;
use std::io::{self, IsTerminal, Write};
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use sigo_daemon::agents::inbox::{
    AgentState, InboxEntry, InboxGroup, InboxRequest, effective_agent_state_label, entry_from_proto,
};
use sigo_daemon::agents::projection::{
    MAX_AGENT_WAIT_MS, is_valid_quick_reply_key, is_valid_quick_reply_text,
};
use sigo_daemon::client::LocalDaemonClient;
use sigo_protocol::terminals::v1::{
    AgentRequest as ProtoAgentRequest, AgentTerminalRef, ReplyAgentRequest, ReplyInputKind,
    StopAgentRequest, WaitAgentEventKind, WaitAgentRequest, WaitAgentResponse,
};
use sigo_records::reference::{
    ReferenceComputer, ReferenceLocation, ReferencePane, ReferenceResolution, ReferenceSpace,
    ReferenceTab, ReferenceTarget, ResourceKind, is_reference_control_char, parse_reference,
    resolve_reference,
};

use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::table::format_table;
use crate::terminal::{
    ProjectedCatalog, TerminalRow, WorkbenchIssue, build_current_thread_runtime,
    map_daemon_connect_error, project_local_catalog, read_reference_context,
};

const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const AGENT_REQUEST_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRow {
    pub selector: String,
    pub computer_id: String,
    pub computer: String,
    pub target_id: String,
    pub target: Option<String>,
    pub address: String,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentActionRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    selector: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentStateRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    selector: &'a str,
    state: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentWaitRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    selector: &'a str,
    state: &'static str,
    until: &'static str,
}

struct SelectedAgent {
    entry: InboxEntry,
    row: AgentRow,
}

struct LoadedAgents {
    catalog: ProjectedCatalog,
    agent_catalog: Vec<ReferenceComputer>,
    selected_order: Vec<SelectedAgent>,
    workbench_origin: Option<String>,
}

/// Replaces control characters with spaces for safe terminal display.
pub fn sanitize_display(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if is_reference_control_char(ch) {
                ' '
            } else {
                ch
            }
        })
        .collect()
}

/// Maps daemon `AgentService` error codes to ADR-0063 `CliError`s (`apps/cli/src/agent-transport.ts`).
pub fn agent_failure(code: &str) -> CliError {
    match code {
        "core_unavailable" => CliError::new(
            ErrorCode::ComputerOffline,
            "The agent's core is unavailable.",
            "sigo status",
        ),
        "agent_gone" => CliError::new(
            ErrorCode::Failed,
            "The selected agent is no longer available.",
            "sigo agent list",
        ),
        "agent_changed" => CliError::new(
            ErrorCode::Failed,
            "The selected agent changed before it could be stopped.",
            "sigo agent list",
        ),
        "not_stopped" => CliError::new(
            ErrorCode::Failed,
            "The agent did not confirm that its turn stopped.",
            "sigo agent view",
        ),
        "outcome_unknown" => CliError::new(
            ErrorCode::Failed,
            "The Computer could not confirm the outcome.",
            "Check the agent before attempting another reply or stop.",
        ),
        "wait_timeout" => CliError::new(
            ErrorCode::WaitTimeout,
            "Timed out waiting for the agent to finish.",
            "sigo agent view",
        ),
        "invalid_input" => CliError::new(
            ErrorCode::Usage,
            "Provide one line of reply text or one supported key.",
            "sigo agent reply --help",
        ),
        _ => CliError::new(
            ErrorCode::Failed,
            "Could not complete the agent operation.",
            "sigo status",
        ),
    }
}

fn entry_key(computer_id: &str, target_id: &str, address: &str) -> String {
    format!("{computer_id}\0{target_id}\0{address}")
}

fn build_agent_catalog(
    catalog: &[ReferenceComputer],
    entries: &HashMap<String, InboxEntry>,
) -> Vec<ReferenceComputer> {
    catalog
        .iter()
        .map(|computer| ReferenceComputer {
            id: computer.id.clone(),
            name: computer.name.clone(),
            targets: computer
                .targets
                .iter()
                .map(|target| ReferenceTarget {
                    id: target.id.clone(),
                    name: target.name.clone(),
                    default: target.default,
                    socket_path: target.socket_path.clone(),
                    spaces: target
                        .spaces
                        .iter()
                        .map(|space| ReferenceSpace {
                            id: space.id.clone(),
                            name: space.name.clone(),
                            checkout_directory: space.checkout_directory.clone(),
                            tabs: space
                                .tabs
                                .iter()
                                .map(|tab| ReferenceTab {
                                    id: tab.id.clone(),
                                    name: tab.name.clone(),
                                    panes: tab
                                        .panes
                                        .iter()
                                        .filter_map(|pane| {
                                            let addr = pane.terminal_address.as_deref()?;
                                            let entry = entries.get(&entry_key(
                                                &computer.id,
                                                &target.id,
                                                addr,
                                            ))?;
                                            Some(ReferencePane {
                                                id: pane.id.clone(),
                                                name: Some(entry.title.clone()),
                                                terminal_address: pane.terminal_address.clone(),
                                            })
                                        })
                                        .collect(),
                                })
                                .collect(),
                        })
                        .collect(),
                })
                .collect(),
        })
        .collect()
}

async fn load_local_agents(
    state_dir: &Path,
    computer_filter: Option<&str>,
) -> Result<(LocalDaemonClient, LoadedAgents), CliError> {
    let client = LocalDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;

    let catalog_resp = client
        .list_catalog(AGENT_REQUEST_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;
    let projected = project_local_catalog(&catalog_resp, read_reference_context());

    if let Some(filter) = computer_filter {
        let resolved = resolve_reference(
            &projected.catalog,
            ResourceKind::Computer,
            Some(filter),
            None,
        );
        if !matches!(resolved, ReferenceResolution::Resolved { .. }) {
            client.close();
            return Err(CliError::new(
                ErrorCode::Failed,
                format!("No local Computer matches '{filter}'."),
                "sigo agent list",
            ));
        }
    }

    let list_resp = client
        .list_agents(AGENT_REQUEST_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;
    if !list_resp.error_code.is_empty() {
        client.close();
        return Err(agent_failure(&list_resp.error_code));
    }

    let live_terminals: HashMap<String, &TerminalRow> = projected
        .terminal_rows
        .iter()
        .filter(|row| row.state == "live")
        .map(|row| {
            (
                entry_key(&row.computer_id, &row.target_id, &row.address),
                row,
            )
        })
        .collect();

    let mut entries_by_key: HashMap<String, InboxEntry> = HashMap::new();
    let mut selected_order: Vec<SelectedAgent> = Vec::new();
    for proto_entry in list_resp.entries {
        let Some(entry) = entry_from_proto(proto_entry) else {
            continue;
        };
        let key = entry_key(
            &entry.reference.environment_id,
            &entry.reference.core_id,
            &entry.reference.address,
        );
        let Some(terminal) = live_terminals.get(&key) else {
            continue;
        };
        let row = AgentRow {
            selector: terminal.selector.clone(),
            computer_id: terminal.computer_id.clone(),
            computer: terminal.computer.clone(),
            target_id: terminal.target_id.clone(),
            target: terminal.target.clone(),
            address: terminal.address.clone(),
            name: entry.title.clone(),
            state: effective_agent_state_label(entry.state, entry.group),
            agent: entry.agent.clone(),
            message: entry.message.clone(),
            progress: entry.progress,
            request: entry.request.clone(),
            pinned: entry.mark.pinned,
        };
        entries_by_key.insert(key, entry.clone());
        selected_order.push(SelectedAgent { entry, row });
    }
    // Pinned live agents appear first while preserving canonical group/recency order within each half.
    selected_order.sort_by_key(|item| !item.row.pinned);

    let agent_catalog = build_agent_catalog(&projected.catalog, &entries_by_key);
    let workbench_origin = client
        .status(Duration::from_millis(1_500))
        .await
        .ok()
        .map(|s| s.workbench_origin)
        .filter(|s| !s.is_empty());

    Ok((
        client,
        LoadedAgents {
            catalog: projected,
            agent_catalog,
            selected_order,
            workbench_origin,
        },
    ))
}

fn choose_agent<'a>(
    loaded: &'a LoadedAgents,
    selector: Option<&str>,
    command: &str,
) -> Result<(&'a SelectedAgent, ReferenceLocation), CliError> {
    if let Some(sel) = selector
        && parse_reference(sel, ResourceKind::Pane).is_none()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Agent reference: {sel}. Use {}.",
                ResourceKind::Pane.usage()
            ),
            format!("{command} --help"),
        ));
    }

    let res = resolve_reference(
        &loaded.agent_catalog,
        ResourceKind::Pane,
        selector,
        Some(&loaded.catalog.context),
    );

    match res {
        ReferenceResolution::Resolved { location } => {
            let Some(target_id) = location.target_id.as_deref() else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "The selected agent is unavailable.",
                    "sigo agent list",
                ));
            };
            let Some(address) = location.terminal_address.as_deref() else {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "The selected agent is unavailable.",
                    "sigo agent list",
                ));
            };
            let found = loaded
                .selected_order
                .iter()
                .find(|item| {
                    item.row.computer_id == location.computer_id
                        && item.row.target_id == target_id
                        && item.row.address == address
                })
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "The selected agent is unavailable.",
                        "sigo agent list",
                    )
                })?;
            Ok((found, location))
        }
        ReferenceResolution::Invalid => Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Agent reference. Use {}.",
                ResourceKind::Pane.usage()
            ),
            format!("{command} --help"),
        )),
        ReferenceResolution::Missing { candidates } => {
            let next = candidates
                .first()
                .map(|c| format!("{command} {}", c.selector))
                .unwrap_or_else(|| "sigo agent list".to_owned());
            Err(CliError::new(
                ErrorCode::Usage,
                "Specify an Agent reference.",
                next,
            ))
        }
        ReferenceResolution::Ambiguous { candidates } => {
            let list: Vec<&str> = candidates.iter().map(|c| c.selector.as_str()).collect();
            let next = candidates
                .first()
                .map(|c| format!("{command} {}", c.selector))
                .unwrap_or_else(|| "sigo agent list".to_owned());
            Err(CliError::new(
                ErrorCode::Usage,
                format!("Ambiguous Agent reference. Matches: {}.", list.join(", ")),
                next,
            ))
        }
        ReferenceResolution::Unmatched { resource, value } => Err(CliError::new(
            ErrorCode::Failed,
            format!("No matching {resource:?} found for '{value}'."),
            "sigo agent list",
        )),
    }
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
pub fn run_agent_list_impl(
    computer_filter: Option<String>,
    inbox_only: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    let loaded = match rt.block_on(async {
        let (client, loaded) = load_local_agents(&state_dir, computer_filter.as_deref()).await?;
        client.close();
        Ok::<_, CliError>(loaded)
    }) {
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
        for issue in &loaded.catalog.issues {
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
            issues: &loaded.catalog.issues,
        },
        &human,
    );
    ExitCode::Success
}

/// Runs `sigo agent list [--computer <c>]`.
pub fn run_list(computer: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    run_agent_list_impl(computer, false, output)
}

/// Runs `sigo agent view [agent] [--computer <c>] [--web]`.
pub fn run_view(
    agent: Option<String>,
    computer: Option<String>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let res = rt.block_on(async {
        let (client, loaded) = load_local_agents(&state_dir, computer.as_deref()).await?;
        client.close();
        let (selected, _) = choose_agent(&loaded, agent.as_deref(), "sigo agent view")?;
        Ok::<_, CliError>((selected.row.clone(), loaded.workbench_origin))
    });

    match res {
        Ok((row, workbench_origin)) => {
            if web {
                let Some(origin) = workbench_origin else {
                    return output.failure(&CliError::new(
                        ErrorCode::ComputerOffline,
                        "Local workbench is not available.",
                        "sigo open",
                    ));
                };
                let url = format!("{origin}/");
                #[derive(Serialize)]
                struct WebOpen<'a> {
                    #[serde(rename = "type")]
                    record_type: &'static str,
                    url: &'a str,
                }
                output.result(
                    &WebOpen {
                        record_type: "web_open",
                        url: &url,
                    },
                    &url,
                );
                return ExitCode::Success;
            }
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

/// Runs `sigo agent reply [agent] [text] [--text <text>] [--key <key>] [--computer <c>]`.
pub fn run_reply(
    agent: Option<String>,
    text_arg: Option<String>,
    computer: Option<String>,
    text_flag: Option<String>,
    key_flag: Option<String>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo agent reply";
    let supplied_count = [text_arg.is_some(), text_flag.is_some(), key_flag.is_some()]
        .into_iter()
        .filter(|&b| b)
        .count();

    let (input_kind, input_value) = if supplied_count != 1 {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Provide one line of reply text or one supported key.",
            format!("{command} --help"),
        ));
    } else if let Some(key) = key_flag {
        if !is_valid_quick_reply_key(&key) {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                "Provide one line of reply text or one supported key.",
                format!("{command} --help"),
            ));
        }
        (ReplyInputKind::Key, key)
    } else {
        let text = text_flag.or(text_arg).unwrap_or_default();
        if !is_valid_quick_reply_text(&text) {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                "Provide one line of reply text or one supported key.",
                format!("{command} --help"),
            ));
        }
        (ReplyInputKind::Text, text)
    };

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let res = rt.block_on(async {
        let (client, loaded) = load_local_agents(&state_dir, computer.as_deref()).await?;
        let (selected, _) = match choose_agent(&loaded, agent.as_deref(), command) {
            Ok(pair) => pair,
            Err(err) => {
                client.close();
                return Err(err);
            }
        };
        let Some(request) = selected.entry.request.clone() else {
            client.close();
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected agent has no current Request to answer.",
                "sigo inbox",
            ));
        };
        let reply_req = ReplyAgentRequest {
            request: Some(ProtoAgentRequest {
                reference: Some(AgentTerminalRef {
                    environment_id: request.reference.environment_id,
                    core_id: request.reference.core_id,
                    address: request.reference.address,
                }),
                created_at: request.created_at,
                turn: request.turn,
                blocked_at: request.blocked_at,
            }),
            input_kind: input_kind as i32,
            input_value,
        };
        let resp = client
            .reply_agent(&reply_req, AGENT_REQUEST_TIMEOUT)
            .await
            .map_err(|_| agent_failure("outcome_unknown"))?;
        client.close();
        if !resp.error_code.is_empty() {
            return Err(agent_failure(&resp.error_code));
        }
        if resp.status != "sent" {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The Request is no longer available to answer.",
                "sigo inbox",
            ));
        }
        Ok(selected.row.clone())
    });

    match res {
        Ok(row) => {
            output.result(
                &AgentActionRecord {
                    record_type: "agent_reply",
                    selector: &row.selector,
                },
                &format!("Replied to {}.", sanitize_display(&row.name)),
            );
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}

fn confirm_change(yes: bool, message: &str, command: &str) -> Result<(), CliError> {
    if yes {
        return Ok(());
    }
    let next = format!("{command} --yes");
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "This operation requires confirmation.",
            next,
        ));
    }
    let mut stderr = io::stderr().lock();
    let _ = write!(stderr, "{message} [y/N] ");
    let _ = stderr.flush();
    drop(stderr);
    let mut line = String::new();
    if io::stdin().read_line(&mut line).is_err() {
        return Err(CliError::new(
            ErrorCode::Failed,
            "No changes made.",
            command,
        ));
    }
    let trimmed = line.trim().to_ascii_lowercase();
    if trimmed == "y" || trimmed == "yes" {
        Ok(())
    } else {
        Err(CliError::new(
            ErrorCode::Failed,
            "No changes made.",
            command,
        ))
    }
}

/// Runs `sigo agent stop [agent] [--yes] [--computer <c>]`.
pub fn run_stop(
    agent: Option<String>,
    computer: Option<String>,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo agent stop";
    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let res = rt.block_on(async {
        let (client, loaded) = load_local_agents(&state_dir, computer.as_deref()).await?;
        let (selected, _) = match choose_agent(&loaded, agent.as_deref(), command) {
            Ok(pair) => pair,
            Err(err) => {
                client.close();
                return Err(err);
            }
        };
        if let Err(err) = confirm_change(
            yes,
            &format!(
                "Stop the turn for {}?",
                sanitize_display(&selected.row.name)
            ),
            command,
        ) {
            client.close();
            return Err(err);
        }
        let stop_req = StopAgentRequest {
            reference: Some(AgentTerminalRef {
                environment_id: selected.entry.reference.environment_id.clone(),
                core_id: selected.entry.reference.core_id.clone(),
                address: selected.entry.reference.address.clone(),
            }),
            has_created_at: selected.entry.created_at.is_some(),
            created_at: selected.entry.created_at.unwrap_or(0),
            turn: selected.entry.turn,
            state: selected.entry.state.map_or(0, AgentState::to_proto),
            has_since: selected.entry.since.is_some(),
            since: selected.entry.since.unwrap_or(0),
        };
        let resp = client
            .stop_agent(&stop_req, AGENT_REQUEST_TIMEOUT)
            .await
            .map_err(|_| agent_failure("outcome_unknown"))?;
        client.close();
        if !resp.error_code.is_empty() {
            return Err(agent_failure(&resp.error_code));
        }
        if !resp.stopped {
            return Err(agent_failure("not_stopped"));
        }
        Ok(selected.row.clone())
    });

    match res {
        Ok(row) => {
            output.result(
                &AgentActionRecord {
                    record_type: "agent_stop",
                    selector: &row.selector,
                },
                &format!("Stopped {}.", sanitize_display(&row.name)),
            );
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}

/// Runs `sigo agent wait [agent] --until done [--timeout <secs>] [--computer <c>]`.
pub fn run_wait(
    agent: Option<String>,
    computer: Option<String>,
    until: String,
    timeout: String,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo agent wait";
    if until != "done" {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Only --until done is supported.",
            format!("{command} --help"),
        ));
    }
    let seconds: u64 = if !timeout.is_empty() && timeout.bytes().all(|b| b.is_ascii_digit()) {
        timeout.parse().unwrap_or(0)
    } else {
        0
    };
    let timeout_ms = seconds.saturating_mul(1_000);
    if seconds < 1 || timeout_ms > MAX_AGENT_WAIT_MS {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Enter a timeout from 1 to 3600 seconds.",
            format!("{command} --help"),
        ));
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    rt.block_on(async {
        let (client, loaded) = match load_local_agents(&state_dir, computer.as_deref()).await {
            Ok(pair) => pair,
            Err(err) => return output.failure(&err),
        };
        let (selected, _) = match choose_agent(&loaded, agent.as_deref(), command) {
            Ok(pair) => pair,
            Err(err) => {
                client.close();
                return output.failure(&err);
            }
        };
        let row = selected.row.clone();
        let wait_req = WaitAgentRequest {
            reference: Some(AgentTerminalRef {
                environment_id: selected.entry.reference.environment_id.clone(),
                core_id: selected.entry.reference.core_id.clone(),
                address: selected.entry.reference.address.clone(),
            }),
            has_created_at: selected.entry.created_at.is_some(),
            created_at: selected.entry.created_at.unwrap_or(0),
            timeout_ms,
        };
        let call_timeout = AGENT_REQUEST_TIMEOUT + Duration::from_millis(timeout_ms);
        let mut stream = match client.wait_agent(&wait_req, call_timeout).await {
            Ok(stream) => stream,
            Err(err) => {
                client.close();
                return output.failure(&map_daemon_connect_error(err));
            }
        };

        let mut final_exit: Option<ExitCode> = None;
        loop {
            let next = tokio::select! {
                msg = stream.recv_response::<WaitAgentResponse>() => msg,
                _ = tokio::signal::ctrl_c() => {
                    stream.cancel();
                    client.close();
                    return output.failure(&CliError::new(
                        ErrorCode::Failed,
                        "Agent wait canceled.",
                        "sigo agent view",
                    ));
                }
            };

            match next {
                Ok(Some(resp)) => {
                    let kind = WaitAgentEventKind::try_from(resp.kind)
                        .unwrap_or(WaitAgentEventKind::Unspecified);
                    match kind {
                        WaitAgentEventKind::Agent => {
                            if let Some(entry) = resp.entry.and_then(entry_from_proto) {
                                let state = effective_agent_state_label(entry.state, entry.group);
                                if output.is_json() {
                                    output.record(&AgentStateRecord {
                                        record_type: "agent_state",
                                        selector: &row.selector,
                                        state,
                                    });
                                } else {
                                    output.progress(&format!(
                                        "{} · {state}",
                                        sanitize_display(&entry.title)
                                    ));
                                }
                            }
                        }
                        WaitAgentEventKind::Done => {
                            let title = resp
                                .entry
                                .and_then(entry_from_proto)
                                .map(|e| e.title)
                                .unwrap_or_else(|| row.name.clone());
                            output.result(
                                &AgentWaitRecord {
                                    record_type: "agent_wait",
                                    selector: &row.selector,
                                    state: "Done",
                                    until: "done",
                                },
                                &format!("{} · Done", sanitize_display(&title)),
                            );
                            final_exit = Some(ExitCode::Success);
                            break;
                        }
                        WaitAgentEventKind::Error => {
                            final_exit = Some(output.failure(&agent_failure(&resp.error_code)));
                            break;
                        }
                        WaitAgentEventKind::Unspecified => {}
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    final_exit = Some(output.failure(&CliError::new(
                        ErrorCode::Failed,
                        "The Agent stream ended before the result arrived.",
                        "sigo status",
                    )));
                    break;
                }
            }
        }

        client.close();
        final_exit.unwrap_or_else(|| {
            output.failure(&CliError::new(
                ErrorCode::Failed,
                "The Agent stream ended before the result arrived.",
                "sigo status",
            ))
        })
    })
}
