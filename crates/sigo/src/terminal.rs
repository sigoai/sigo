//! Local CLI terminal catalog, reference resolution, `terminal list`, `terminal send`, and
//! `terminal exec` (ADR-0063, ADR-0072).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_protocol::terminal::v1::{
    ExecProgramRequest, ListCatalogResponse, SendInputRequest, TerminalRef,
};
use sigo_records::records::MAX_TERMINAL_INPUT_CHUNK_BYTES;
use sigo_records::reference::{
    ReferenceComputer, ReferenceContext, ReferenceContextPane, ReferenceLocation, ReferencePane,
    ReferenceResolution, ReferenceSpace, ReferenceTab, ReferenceTarget, ResourceKind,
    parse_reference, reference_selector, resolve_reference,
};

use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{exec_remote_terminal_program, send_remote_terminal_input};
use crate::table::format_table;
use crate::workbench::read_workbench_catalog;

const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const CATALOG_TIMEOUT: Duration = Duration::from_secs(10);
const SEND_TIMEOUT: Duration = Duration::from_secs(20);
const EXEC_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_EXEC_TIMEOUT_SECS: u32 = 10;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRow {
    pub computer_id: String,
    pub target_id: String,
    pub computer: String,
    pub target: Option<String>,
    pub selector: String,
    pub name: String,
    pub title: String,
    pub address: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchIssue {
    pub computer_id: Option<String>,
    pub computer_name: Option<String>,
    pub target_id: Option<String>,
    pub error: CliError,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    terminals: &'a [TerminalRow],
    issues: &'a [WorkbenchIssue],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalSendRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    terminal: &'a TerminalRow,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExecRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    terminal: &'a TerminalRow,
    stdout: String,
    stderr: String,
    exit_code: Option<i32>,
    timed_out: bool,
    truncated: bool,
}

pub struct ProjectedCatalog {
    pub catalog: Vec<ReferenceComputer>,
    pub terminal_rows: Vec<TerminalRow>,
    pub issues: Vec<WorkbenchIssue>,
    pub context: ReferenceContext,
}

pub fn build_current_thread_runtime() -> Result<tokio::runtime::Runtime, CliError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|err| {
            CliError::new(
                ErrorCode::Failed,
                format!("Could not start async runtime: {err}"),
                "sigo status",
            )
        })
}

pub fn map_daemon_connect_error(err: LocalClientError) -> CliError {
    match err {
        LocalClientError::Domain {
            code,
            message,
            request_id,
        } => {
            if let Some(mapped) = CliError::operation_approval_error(&code, request_id) {
                return mapped;
            }
            CliError::new(ErrorCode::Failed, message, "sigo status")
        }
        LocalClientError::UpdateClient { .. } => CliError::new(
            ErrorCode::Failed,
            "The local Computer service requires a newer Sigo CLI.",
            "sigo update",
        ),
        LocalClientError::UpdateDaemon { .. } => CliError::new(
            ErrorCode::Failed,
            "The local Computer service and this Sigo CLI could not negotiate Terminal access.",
            "Update Sigo and restart the local Computer service.",
        ),
        LocalClientError::PermissionDenied => CliError::new(
            ErrorCode::Failed,
            "Permission denied by the local Computer service.",
            "sigo doctor",
        ),
        _ => CliError::new(
            ErrorCode::ComputerOffline,
            "Could not reach the Computer service.",
            "sigo daemon run",
        ),
    }
}

pub fn read_reference_context() -> ReferenceContext {
    let pane = match (
        std::env::var("HC_TERMINAL_SOCKET")
            .ok()
            .filter(|s| !s.is_empty() && Path::new(s).is_absolute()),
        std::env::var("HC_TERMINAL_ID")
            .ok()
            .filter(|s| !s.is_empty()),
    ) {
        (Some(socket_path), Some(terminal_address)) => Some(ReferenceContextPane {
            socket_path,
            terminal_address,
        }),
        _ => None,
    };

    let checkout_directory = std::env::current_dir().ok().and_then(|cwd| {
        let out = Command::new("git")
            .args(["rev-parse", "--show-toplevel"])
            .current_dir(cwd)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8(out.stdout).ok()?;
        let trimmed = text.trim_end_matches(&['\n', '\r'][..]);
        (!trimmed.is_empty()).then(|| trimmed.to_owned())
    });

    ReferenceContext {
        pane,
        checkout_directory,
    }
}

/// Projects a daemon `ListCatalogResponse` into ADR-0063 `ReferenceComputer`s and `TerminalRow`s,
/// matching `apps/cli/src/workbench-projection.ts`.
pub fn project_local_catalog(
    resp: &ListCatalogResponse,
    context: ReferenceContext,
) -> ProjectedCatalog {
    let computer_id = resp.environment_id.clone();
    let computer_name = if resp.name.is_empty() {
        "This computer".to_owned()
    } else {
        resp.name.clone()
    };

    let default_target_idx = resp.targets.iter().position(|t| t.name.is_empty());
    let mut ref_targets = Vec::with_capacity(resp.targets.len());
    let mut terminal_rows = Vec::new();
    let mut issues = Vec::new();

    for (idx, target) in resp.targets.iter().enumerate() {
        let target_name = (!target.name.is_empty()).then(|| target.name.clone());
        let mut placement: HashMap<String, String> = HashMap::new();
        let mut ref_spaces = Vec::with_capacity(target.spaces.len());

        for space in &target.spaces {
            let mut ref_tabs = Vec::with_capacity(space.tabs.len());
            for tab in &space.tabs {
                let mut ref_panes = Vec::with_capacity(tab.panes.len());
                for pane in &tab.panes {
                    placement
                        .entry(pane.terminal_address.clone())
                        .or_insert_with(|| {
                            reference_selector(&ReferenceLocation {
                                computer_id: computer_id.clone(),
                                target_id: Some(target.id.clone()),
                                space_id: Some(space.id.clone()),
                                tab_id: Some(tab.id.clone()),
                                pane_id: Some(pane.id.clone()),
                                terminal_address: Some(pane.terminal_address.clone()),
                            })
                        });
                    ref_panes.push(ReferencePane {
                        id: pane.id.clone(),
                        name: (!pane.name.is_empty()).then(|| pane.name.clone()),
                        terminal_address: Some(pane.terminal_address.clone()),
                    });
                }
                ref_tabs.push(ReferenceTab {
                    id: tab.id.clone(),
                    name: (!tab.name.is_empty()).then(|| tab.name.clone()),
                    panes: ref_panes,
                });
            }
            ref_spaces.push(ReferenceSpace {
                id: space.id.clone(),
                name: (!space.name.is_empty()).then(|| space.name.clone()),
                checkout_directory: (!space.checkout_directory.is_empty())
                    .then(|| space.checkout_directory.clone()),
                tabs: ref_tabs,
            });
        }

        let space_ids: HashSet<&str> = ref_spaces.iter().map(|s| s.id.as_str()).collect();
        let mut unplaced_id = "unplaced".to_owned();
        while space_ids.contains(unplaced_id.as_str()) {
            unplaced_id.push('-');
        }

        let mut unplaced_panes = Vec::new();
        for term in &target.terminals {
            let selector = match placement.get(&term.address) {
                Some(sel) => sel.clone(),
                None => {
                    unplaced_panes.push(ReferencePane {
                        id: term.address.clone(),
                        name: Some(term.name.clone()),
                        terminal_address: Some(term.address.clone()),
                    });
                    reference_selector(&ReferenceLocation {
                        computer_id: computer_id.clone(),
                        target_id: Some(target.id.clone()),
                        space_id: Some(unplaced_id.clone()),
                        tab_id: Some("terminals".to_owned()),
                        pane_id: Some(term.address.clone()),
                        terminal_address: Some(term.address.clone()),
                    })
                }
            };
            terminal_rows.push(TerminalRow {
                computer_id: computer_id.clone(),
                target_id: target.id.clone(),
                computer: computer_name.clone(),
                target: target_name.clone(),
                selector,
                name: term.name.clone(),
                title: term.title.clone(),
                address: term.address.clone(),
                state: term.state.clone(),
            });
        }

        if !unplaced_panes.is_empty() {
            ref_spaces.push(ReferenceSpace {
                id: unplaced_id,
                name: Some("Unplaced Terminals".to_owned()),
                checkout_directory: None,
                tabs: vec![ReferenceTab {
                    id: "terminals".to_owned(),
                    name: None,
                    panes: unplaced_panes,
                }],
            });
        }

        if target.status != "ready" {
            let err = if target.status == "offline" {
                CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected core is offline.",
                    "sigo status",
                )
            } else {
                CliError::new(
                    ErrorCode::Failed,
                    "The selected core's Space layout is unavailable.",
                    "sigo space list",
                )
            };
            issues.push(WorkbenchIssue {
                computer_id: Some(computer_id.clone()),
                computer_name: Some(computer_name.clone()),
                target_id: Some(target.id.clone()),
                error: err,
            });
        }

        ref_targets.push(ReferenceTarget {
            id: target.id.clone(),
            name: target_name,
            default: default_target_idx == Some(idx),
            socket_path: (!target.socket_path.is_empty()).then(|| target.socket_path.clone()),
            spaces: ref_spaces,
        });
    }

    let catalog = vec![ReferenceComputer {
        id: computer_id,
        name: Some(computer_name),
        targets: ref_targets,
    }];

    ProjectedCatalog {
        catalog,
        terminal_rows,
        issues,
        context,
    }
}

pub async fn fetch_local_catalog(state_dir: &Path) -> Result<ProjectedCatalog, CliError> {
    let client = LocalDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;
    let resp = client
        .list_catalog(CATALOG_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;
    client.close();
    Ok(project_local_catalog(&resp, read_reference_context()))
}

pub fn resolve_pane_or_fail<'a>(
    projected: &'a ProjectedCatalog,
    selector: Option<&str>,
    command: &str,
    missing_is_unavailable: bool,
) -> Result<(&'a TerminalRow, ReferenceLocation), CliError> {
    resolve_pane_in_catalog(
        &projected.catalog,
        &projected.terminal_rows,
        &projected.context,
        selector,
        command,
        missing_is_unavailable,
    )
}

fn resolve_pane_in_catalog<'a>(
    catalog: &[ReferenceComputer],
    terminal_rows: &'a [TerminalRow],
    context: &ReferenceContext,
    selector: Option<&str>,
    command: &str,
    missing_is_unavailable: bool,
) -> Result<(&'a TerminalRow, ReferenceLocation), CliError> {
    if let Some(sel) = selector
        && parse_reference(sel, ResourceKind::Pane).is_none()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Terminal reference: {sel}. Use {}.",
                ResourceKind::Pane.usage()
            ),
            format!("{command} --help"),
        ));
    }

    let res = resolve_reference(catalog, ResourceKind::Pane, selector, Some(context));
    match res {
        ReferenceResolution::Resolved { location } => {
            let Some(target_id) = location.target_id.as_deref() else {
                return Err(terminal_write_error("terminal_unavailable"));
            };
            let Some(address) = location.terminal_address.as_deref() else {
                return Err(terminal_write_error("terminal_unavailable"));
            };
            let row = terminal_rows
                .iter()
                .find(|r| {
                    r.computer_id == location.computer_id
                        && r.target_id == target_id
                        && r.address == address
                })
                .ok_or_else(|| terminal_write_error("terminal_unavailable"))?;
            Ok((row, location))
        }
        ReferenceResolution::Invalid => Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Invalid Terminal reference. Use {}.",
                ResourceKind::Pane.usage()
            ),
            format!("{command} --help"),
        )),
        ReferenceResolution::Missing { candidates } => {
            let next = candidates
                .first()
                .map(|c| format!("{command} {}", c.selector))
                .unwrap_or_else(|| "sigo terminal list".to_owned());
            Err(CliError::new(
                ErrorCode::Usage,
                "Specify a Terminal reference.",
                next,
            ))
        }
        ReferenceResolution::Ambiguous { candidates } => {
            let list: Vec<&str> = candidates.iter().map(|c| c.selector.as_str()).collect();
            let next = candidates
                .first()
                .map(|c| format!("{command} {}", c.selector))
                .unwrap_or_else(|| "sigo terminal list".to_owned());
            Err(CliError::new(
                ErrorCode::Usage,
                format!(
                    "Ambiguous Terminal reference. Matches: {}.",
                    list.join(", ")
                ),
                next,
            ))
        }
        ReferenceResolution::Unmatched { resource, value } => {
            if missing_is_unavailable && resource != ResourceKind::Computer {
                return Err(terminal_write_error("terminal_unavailable"));
            }
            Err(CliError::new(
                ErrorCode::Failed,
                format!("No matching {resource:?} found for '{value}'."),
                "sigo terminal list",
            ))
        }
    }
}

pub fn terminal_write_error(code: &str) -> CliError {
    match code {
        "core_unavailable" => CliError::new(
            ErrorCode::ComputerOffline,
            "The selected core is unavailable.",
            "sigo status",
        ),
        "terminal_unavailable" => CliError::new(
            ErrorCode::Failed,
            "The selected Terminal is unavailable.",
            "sigo terminal list",
        ),
        "unsupported" => CliError::new(
            ErrorCode::Failed,
            "The selected Terminal does not support this operation.",
            "sigo terminal list",
        ),
        "control_conflict" => CliError::new(
            ErrorCode::Failed,
            "The selected Terminal's input control changed.",
            "Inspect the selected Terminal before sending input.",
        ),
        "outcome_unknown" => CliError::new(
            ErrorCode::Failed,
            "The Terminal write could not be confirmed.",
            "Inspect the selected Terminal before issuing another write.",
        ),
        "exec_failed" => CliError::new(
            ErrorCode::Failed,
            "The selected Computer could not start the program.",
            "Check the executable and the Terminal's working directory.",
        ),
        _ => CliError::new(
            ErrorCode::Failed,
            "Could not complete the Terminal write.",
            "sigo terminal list",
        ),
    }
}

/// Runs `sigo terminal list [--computer <c>]`.
pub fn run_list(computer_filter: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    let projected = match rt.block_on(fetch_local_catalog(&state_dir)) {
        Ok(p) => p,
        Err(err) => return output.failure(&err),
    };

    if let Some(ref filter) = computer_filter {
        let resolved = resolve_reference(
            &projected.catalog,
            ResourceKind::Computer,
            Some(filter),
            None,
        );
        if !matches!(resolved, ReferenceResolution::Resolved { .. }) {
            return output.failure(&CliError::new(
                ErrorCode::Failed,
                format!("No local Computer matches '{filter}'."),
                "sigo terminal list",
            ));
        }
    }

    let human = if projected.terminal_rows.is_empty() {
        "No Terminals found.".to_owned()
    } else {
        let mut rows: Vec<Vec<String>> = Vec::with_capacity(projected.terminal_rows.len() + 1);
        rows.push(vec![
            "SELECTOR".to_owned(),
            "NAME".to_owned(),
            "STATE".to_owned(),
            "TITLE".to_owned(),
        ]);
        for r in &projected.terminal_rows {
            rows.push(vec![
                r.selector.clone(),
                r.name.clone(),
                r.state.clone(),
                r.title.clone(),
            ]);
        }
        format_table(&rows).join("\n")
    };

    output.result(
        &TerminalListRecord {
            record_type: "terminal_list",
            terminals: &projected.terminal_rows,
            issues: &projected.issues,
        },
        &human,
    );
    ExitCode::Success
}

/// Runs `sigo terminal send <reference> <text>`.
pub fn run_send(reference: String, text: String, output: &mut OutputWriter<'_>) -> ExitCode {
    if text.is_empty() || text.len() > MAX_TERMINAL_INPUT_CHUNK_BYTES {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Enter nonempty input within the Terminal write limit.",
            "sigo terminal send --help",
        ));
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let result = rt.block_on(async {
        let multi = read_workbench_catalog(
            &state_dir,
            None,
            Some(&reference),
            Some(ResourceKind::Pane),
            "sigo terminal send",
        )
        .await?;
        let (row, _loc) = resolve_pane_in_catalog(
            &multi.projected.catalog,
            &multi.projected.terminal_rows,
            &multi.projected.context,
            Some(&reference),
            "sigo terminal send",
            true,
        )?;
        if row.state != "live" {
            return Err(terminal_write_error("terminal_unavailable"));
        }
        let send_req = SendInputRequest {
            reference: Some(TerminalRef {
                environment_id: row.computer_id.clone(),
                core_id: row.target_id.clone(),
                address: row.address.clone(),
            }),
            data: text.into_bytes(),
        };
        let comp = multi.computers.iter().find(|c| c.id == row.computer_id);
        let resp = if comp.is_some_and(|c| c.local) {
            let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                .await
                .map_err(map_daemon_connect_error)?;
            let r = client
                .send_terminal_input(&send_req, SEND_TIMEOUT)
                .await
                .map_err(map_daemon_connect_error);
            client.close();
            r?
        } else {
            let (Some(acct), Some(entry)) =
                (multi.account.as_ref(), comp.and_then(|c| c.entry.as_ref()))
            else {
                return Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to reach another Computer.",
                    "sigo login",
                ));
            };
            send_remote_terminal_input(&state_dir, acct, entry, &send_req, SEND_TIMEOUT)
                .await
                .map_err(|err| err.into_cli_error())?
        };
        if !resp.accepted {
            return Err(terminal_write_error(&resp.error_code));
        }
        Ok(row.clone())
    });

    match result {
        Ok(row) => {
            output.result(
                &TerminalSendRecord {
                    record_type: "terminal_send",
                    terminal: &row,
                },
                &format!("Sent input to {}.", row.selector),
            );
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}

/// Runs `sigo terminal exec <reference> -- <argv...>`.
pub fn run_exec(args: Vec<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    let Some((selector, rest)) = args.split_first() else {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Specify a Terminal reference and program to execute.",
            "sigo terminal exec --help",
        ));
    };
    let argv = if rest.first().map(String::as_str) == Some("--") {
        &rest[1..]
    } else {
        rest
    };
    if argv.is_empty() {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Specify a program to execute after the Terminal reference.",
            "sigo terminal exec --help",
        ));
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let result = rt.block_on(async {
        let multi = read_workbench_catalog(
            &state_dir,
            None,
            Some(selector),
            Some(ResourceKind::Pane),
            "sigo terminal exec",
        )
        .await?;
        let (row, _loc) = resolve_pane_in_catalog(
            &multi.projected.catalog,
            &multi.projected.terminal_rows,
            &multi.projected.context,
            Some(selector),
            "sigo terminal exec",
            true,
        )?;
        if row.state != "live" {
            return Err(terminal_write_error("terminal_unavailable"));
        }
        let exec_req = ExecProgramRequest {
            reference: Some(TerminalRef {
                environment_id: row.computer_id.clone(),
                core_id: row.target_id.clone(),
                address: row.address.clone(),
            }),
            argv: argv.to_vec(),
            timeout_seconds: DEFAULT_EXEC_TIMEOUT_SECS,
        };
        let comp = multi.computers.iter().find(|c| c.id == row.computer_id);
        let resp = if comp.is_some_and(|c| c.local) {
            let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                .await
                .map_err(map_daemon_connect_error)?;
            let r = client
                .exec_terminal_program(&exec_req, EXEC_TIMEOUT)
                .await
                .map_err(map_daemon_connect_error);
            client.close();
            r?
        } else {
            let (Some(acct), Some(entry)) =
                (multi.account.as_ref(), comp.and_then(|c| c.entry.as_ref()))
            else {
                return Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "Sign in to reach another Computer.",
                    "sigo login",
                ));
            };
            exec_remote_terminal_program(&state_dir, acct, entry, &exec_req, EXEC_TIMEOUT)
                .await
                .map_err(|err| err.into_cli_error())?
        };
        if !resp.error_code.is_empty() {
            return Err(terminal_write_error(&resp.error_code));
        }
        Ok((row.clone(), resp))
    });

    match result {
        Ok((row, resp)) => {
            let exit_code = resp.has_exit_code.then_some(resp.exit_code);
            if output.is_json() {
                output.record(&TerminalExecRecord {
                    record_type: "terminal_exec",
                    terminal: &row,
                    stdout: String::from_utf8_lossy(&resp.stdout).into_owned(),
                    stderr: String::from_utf8_lossy(&resp.stderr).into_owned(),
                    exit_code,
                    timed_out: resp.timed_out,
                    truncated: resp.truncated,
                });
            } else {
                let _ = output.write_raw_stdout(&resp.stdout);
                let _ = output.write_raw_stderr(&resp.stderr);
                if resp.truncated {
                    output.progress("Terminal command output was truncated.");
                }
                if resp.timed_out {
                    output.progress("The Terminal command timed out.");
                }
            }
            if resp.timed_out {
                ExitCode::Custom(124)
            } else {
                ExitCode::Custom(exit_code.unwrap_or(1))
            }
        }
        Err(err) => output.failure(&err),
    }
}
