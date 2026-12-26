//! CLI workbench commands: `sigo terminal list/view`, `sigo space list/open`
//! across the local Computer (via `WorkbenchService`) and linked remote Computers
//! (via `PeerEnvironmentService`, ADR-0063, ADR-0072).

use sigo_types::id::{CoreId, EnvironmentId, SpaceId};
use sigo_types::id::{IdError, TerminalId};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use sigo_daemon_client::LocalDaemonClient;
use sigo_protocol::terminals::v1::{EnvironmentCatalog, ReadScreenRequest, TerminalRef};
use sigo_records::reference::{
    ReferenceComputer, ReferenceContext, ReferenceLocation, ReferencePane, ReferenceResolution,
    ReferenceSpace, ReferenceTab, ReferenceTarget, ResourceKind, is_reference_control_char,
    parse_reference, reference_selector, resolve_reference,
};
use sigo_rpc::RpcError;

use crate::codes::{ErrorCode, ExitCode};
use crate::computer::{CatalogEntry, ComputerCatalog, load_computer_catalog};
use crate::failure::{FailureContext, rpc_failure};
use crate::local_state::{cli_state_dir, read_active_account_link, read_environment_id_if_exists};
use crate::open_place::{OpenFlags, Opened, Place, open_place};
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{get_remote_workbench_catalog, read_remote_workbench_screen};
use crate::table::format_table;
use crate::terminal::{
    TerminalRow, WorkbenchIssue, map_daemon_connect_error, read_reference_context,
};

const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const CATALOG_TIMEOUT: Duration = Duration::from_secs(16);
const SCREEN_TIMEOUT: Duration = Duration::from_secs(16);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceRow {
    pub computer_id: EnvironmentId,
    pub target_id: CoreId,
    pub computer: String,
    pub target: Option<String>,
    pub selector: String,
    pub id: SpaceId,
    pub name: String,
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
struct TerminalViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    terminal: &'a TerminalRow,
    text: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SpaceListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    spaces: &'a [SpaceRow],
    issues: &'a [WorkbenchIssue],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SpaceOpenRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    space: &'a SpaceRow,
    url: &'a str,
}

pub struct ProjectedWorkbenchCatalog {
    pub catalog: Vec<ReferenceComputer>,
    pub terminal_rows: Vec<TerminalRow>,
    pub space_rows: Vec<SpaceRow>,
    pub issues: Vec<WorkbenchIssue>,
    pub context: ReferenceContext,
}

pub(crate) struct LoadedComputer {
    pub(crate) id: EnvironmentId,
    pub(crate) name: String,
    pub(crate) local: bool,
    pub(crate) entry: Option<CatalogEntry>,
    pub(crate) snapshot: Option<EnvironmentCatalog>,
}

pub(crate) struct MultiComputerWorkbench {
    pub(crate) projected: ProjectedWorkbenchCatalog,
    pub(crate) computers: Vec<LoadedComputer>,
    pub(crate) account: Option<ComputerCatalog>,
}

fn sanitize_text(text: &str) -> String {
    text.chars()
        .map(|ch| {
            if is_reference_control_char(ch) {
                ' '
            } else {
                ch
            }
        })
        .collect()
}

fn report_issues(output: &mut OutputWriter<'_>, issues: &[WorkbenchIssue]) {
    if output.is_json() {
        return;
    }
    for issue in issues {
        let mut parts = Vec::new();
        if let Some(ref name) = issue.computer_name
            && !name.is_empty()
        {
            parts.push(name.as_str());
        }
        if let Some(ref target) = issue.target_id {
            parts.push(target.as_str());
        }
        let label = parts.join(" / ");
        let msg = if label.is_empty() {
            format!("{} {}", issue.error.message, issue.error.next)
        } else {
            format!("{label}: {} {}", issue.error.message, issue.error.next)
        };
        output.progress(&sanitize_text(&msg));
    }
}

/// Projects a single daemon `EnvironmentCatalog` into ADR-0063 reference structures, `TerminalRow`s,
/// and `SpaceRow`s matching `apps/cli/src/workbench-projection.ts`.
pub fn project_workbench_catalog(
    resp: &EnvironmentCatalog,
    kind: Option<ResourceKind>,
    context: ReferenceContext,
) -> Result<ProjectedWorkbenchCatalog, CliError> {
    let mut projected = ProjectedWorkbenchCatalog {
        catalog: Vec::new(),
        terminal_rows: Vec::new(),
        space_rows: Vec::new(),
        issues: Vec::new(),
        context,
    };
    append_projected_computer(&mut projected, resp, kind)?;
    Ok(projected)
}

fn append_projected_computer(
    projected: &mut ProjectedWorkbenchCatalog,
    resp: &EnvironmentCatalog,
    kind: Option<ResourceKind>,
) -> Result<(), CliError> {
    let computer_id: EnvironmentId = resp.environment_id.parse().map_err(invalid_catalog_id)?;
    let computer_name = if resp.name.is_empty() {
        "This computer".to_owned()
    } else {
        resp.name.clone()
    };

    let default_target_idx = resp.targets.iter().position(|t| t.name.is_empty());
    let mut ref_targets = Vec::with_capacity(resp.targets.len());

    for (idx, target) in resp.targets.iter().enumerate() {
        let target_id: CoreId = target.id.parse().map_err(invalid_catalog_id)?;
        let target_name = (!target.name.is_empty()).then(|| target.name.clone());
        let mut placement: HashMap<TerminalId, String> = HashMap::new();
        let mut ref_spaces = Vec::with_capacity(target.spaces.len());

        for space in &target.spaces {
            let space_id: SpaceId = space.id.parse().map_err(invalid_catalog_id)?;
            let mut ref_tabs = Vec::with_capacity(space.tabs.len());
            for tab in &space.tabs {
                let mut ref_panes = Vec::with_capacity(tab.panes.len());
                for pane in &tab.panes {
                    let address: TerminalId =
                        pane.terminal_id.parse().map_err(invalid_catalog_id)?;
                    placement.entry(address).or_insert_with(|| {
                        reference_selector(&ReferenceLocation {
                            computer_id: resp.environment_id.clone().into(),
                            target_id: Some(target.id.clone().into()),
                            space_id: Some(space.id.clone().into()),
                            tab_id: Some(tab.id.clone().into()),
                            pane_id: Some(pane.id.clone().into()),
                            terminal_address: Some(pane.terminal_id.clone().into()),
                        })
                    });
                    ref_panes.push(ReferencePane {
                        id: pane.id.clone().into(),
                        name: (!pane.name.is_empty()).then(|| pane.name.clone()),
                        terminal_address: Some(pane.terminal_id.clone().into()),
                    });
                }
                ref_tabs.push(ReferenceTab {
                    id: tab.id.clone().into(),
                    name: (!tab.name.is_empty()).then(|| tab.name.clone()),
                    panes: ref_panes,
                });
            }

            let space_name = if space.name.is_empty() {
                space.id.clone()
            } else {
                space.name.clone()
            };
            projected.space_rows.push(SpaceRow {
                computer_id: computer_id.clone(),
                target_id: target_id.clone(),
                computer: computer_name.clone(),
                target: target_name.clone(),
                selector: reference_selector(&ReferenceLocation {
                    computer_id: resp.environment_id.clone().into(),
                    target_id: Some(target.id.clone().into()),
                    space_id: Some(space.id.clone().into()),
                    tab_id: None,
                    pane_id: None,
                    terminal_address: None,
                }),
                id: space_id,
                name: space_name,
            });

            ref_spaces.push(ReferenceSpace {
                id: space.id.clone().into(),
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
            let address: TerminalId = term.terminal_id.parse().map_err(invalid_catalog_id)?;
            let selector = if let Some(sel) = placement.get(&address) {
                sel.clone()
            } else {
                unplaced_panes.push(ReferencePane {
                    id: term.terminal_id.clone().into(),
                    name: Some(term.name.clone()),
                    terminal_address: Some(term.terminal_id.clone().into()),
                });
                reference_selector(&ReferenceLocation {
                    computer_id: resp.environment_id.clone().into(),
                    target_id: Some(target.id.clone().into()),
                    space_id: Some(unplaced_id.clone().into()),
                    tab_id: Some("terminals".to_owned().into()),
                    pane_id: Some(term.terminal_id.clone().into()),
                    terminal_address: Some(term.terminal_id.clone().into()),
                })
            };
            projected.terminal_rows.push(TerminalRow {
                computer_id: computer_id.clone(),
                target_id: target_id.clone(),
                computer: computer_name.clone(),
                target: target_name.clone(),
                selector,
                name: term.name.clone(),
                title: term.title.clone(),
                address,
                state: term.state.clone(),
            });
        }

        if kind != Some(ResourceKind::Space) && !unplaced_panes.is_empty() {
            ref_spaces.push(ReferenceSpace {
                id: unplaced_id.into(),
                name: Some("Unplaced Terminals".to_owned()),
                checkout_directory: None,
                tabs: vec![ReferenceTab {
                    id: "terminals".to_owned().into(),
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
            projected.issues.push(WorkbenchIssue {
                computer_id: Some(computer_id.clone()),
                computer_name: Some(computer_name.clone()),
                target_id: Some(target_id),
                error: err,
            });
        }

        ref_targets.push(ReferenceTarget {
            id: target.id.clone().into(),
            name: target_name,
            default: default_target_idx == Some(idx),
            socket_path: (!target.socket_path.is_empty()).then(|| target.socket_path.clone()),
            spaces: ref_spaces,
        });
    }

    projected.catalog.push(ReferenceComputer {
        id: resp.environment_id.clone().into(),
        name: Some(computer_name),
        targets: ref_targets,
    });
    Ok(())
}

fn invalid_catalog_id(_: IdError) -> CliError {
    CliError::new(
        ErrorCode::Failed,
        "Unexpected Computer catalog reply.",
        "sigo terminal list",
    )
}

async fn fetch_local_catalog_raw(state_dir: &Path) -> Result<EnvironmentCatalog, CliError> {
    let client = LocalDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;
    let resp = client.get_workbench_catalog(CATALOG_TIMEOUT).await;
    client.close();
    Ok(resp
        .map_err(map_daemon_connect_error)?
        .catalog
        .unwrap_or_default())
}

fn validate_selector_syntax(
    selector: Option<&str>,
    kind: ResourceKind,
    command: &str,
) -> Result<(), CliError> {
    if let Some(sel) = selector
        && parse_reference(sel, kind).is_none()
    {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("Invalid {} reference {:?}.", subject_label(kind), sel),
            format!(
                "Run {command} --help for the {} reference format.",
                kind.usage()
            ),
        ));
    }
    Ok(())
}

fn resolve_workbench_reference(
    projected: &ProjectedWorkbenchCatalog,
    kind: ResourceKind,
    selector: Option<&str>,
    command: &str,
) -> Result<ReferenceLocation, CliError> {
    validate_selector_syntax(selector, kind, command)?;
    let next = format!(
        "Run {command} --help for the {} reference format.",
        kind.usage()
    );
    let subject = subject_label(kind);

    match resolve_reference(&projected.catalog, kind, selector, Some(&projected.context)) {
        ReferenceResolution::Resolved { location } => Ok(location),
        ReferenceResolution::Invalid => Err(CliError::new(
            ErrorCode::Usage,
            format!("Invalid {subject} reference {:?}.", selector.unwrap_or("")),
            next,
        )),
        ReferenceResolution::Missing { .. } => Err(CliError::new(
            ErrorCode::Usage,
            format!("Specify a {subject} reference."),
            next,
        )),
        ReferenceResolution::Ambiguous { candidates } => {
            let lines: Vec<String> = candidates
                .iter()
                .map(|c| {
                    if c.label.is_empty() {
                        format!("  {}", c.selector)
                    } else {
                        format!("  {} ({})", c.selector, c.label)
                    }
                })
                .collect();
            Err(CliError::new(
                ErrorCode::Usage,
                format!(
                    "Reference {:?} is ambiguous. Matching candidates:\n{}",
                    selector.unwrap_or(""),
                    lines.join("\n")
                ),
                format!("Use a more specific reference. {next}"),
            ))
        }
        ReferenceResolution::Unmatched { resource, value } => Err(CliError::new(
            ErrorCode::Failed,
            format!("No {} matches {:?}.", subject_label(resource), value),
            next,
        )),
    }
}

fn subject_label(kind: ResourceKind) -> &'static str {
    match kind {
        ResourceKind::Computer => "Computer",
        ResourceKind::Target => "Remote machine",
        ResourceKind::Space => "space",
        ResourceKind::Tab => "tab",
        ResourceKind::Pane => "pane",
    }
}

fn map_screen_rpc_error(err: RpcError) -> CliError {
    CliError::from_domain(rpc_failure(err), FailureContext::TerminalScreen)
}

fn encode_computer_selector(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if matches!(byte, b'%' | b':' | b'/') {
            let _ = write!(out, "%{byte:02X}");
        } else {
            out.push(byte as char);
        }
    }
    out
}

/// Loads local and (when linked or referenced) remote Computer workbench catalogs,
/// mirroring `apps/cli/src/workbench-catalog.ts#readWorkbenchCatalog`.
pub(crate) async fn read_workbench_catalog(
    state_dir: &Path,
    computer_filter: Option<&str>,
    selector: Option<&str>,
    kind: Option<ResourceKind>,
    command: &str,
) -> Result<MultiComputerWorkbench, CliError> {
    let grammar = if computer_filter.is_some() {
        Some(ResourceKind::Computer)
    } else {
        kind
    };
    let raw_ref = computer_filter.or(selector);
    let parsed_parts = match (grammar, raw_ref) {
        (Some(g), Some(r)) => {
            if let Some(parts) = parse_reference(r, g) {
                Some(parts)
            } else {
                validate_selector_syntax(Some(r), g, command)?;
                None
            }
        }
        _ => None,
    };
    let computer_part = parsed_parts.and_then(|p| p.computer);

    let local_id = read_environment_id_if_exists(state_dir).await;
    let active_link = read_active_account_link(state_dir).await;
    let need_account = computer_part.is_some() || active_link.is_some();

    let local_res = fetch_local_catalog_raw(state_dir).await;
    let account_res = if need_account {
        Some(load_computer_catalog(state_dir).await)
    } else {
        None
    };

    let mut computers: Vec<LoadedComputer> = Vec::new();
    match &local_res {
        Ok(snap) => {
            computers.push(LoadedComputer {
                id: snap.environment_id.parse().map_err(invalid_catalog_id)?,
                name: if snap.name.is_empty() {
                    "This computer".to_owned()
                } else {
                    snap.name.clone()
                },
                local: true,
                entry: None,
                snapshot: Some(snap.clone()),
            });
        }
        Err(_) => {
            if let Some(id) = local_id {
                computers.push(LoadedComputer {
                    id,
                    name: "This computer".to_owned(),
                    local: true,
                    entry: None,
                    snapshot: None,
                });
            }
        }
    }

    let (account_data, account_err) = match account_res {
        Some(Ok(cat)) => (Some(cat), None),
        Some(Err(err)) => (None, Some(err)),
        None => (None, None),
    };

    if let Some(ref acct) = account_data {
        for entry in &acct.entries {
            if let Some(known) = computers.iter_mut().find(|c| c.id == entry.computer.id) {
                if !entry.computer.name.is_empty() {
                    known.name.clone_from(&entry.computer.name);
                }
                known.entry = Some(entry.clone());
            } else {
                computers.push(LoadedComputer {
                    id: entry.computer.id.clone(),
                    name: entry.computer.name.clone(),
                    local: entry.computer.local,
                    entry: Some(entry.clone()),
                    snapshot: None,
                });
            }
        }
    }

    let mut issues: Vec<WorkbenchIssue> = Vec::new();

    if let Some(ref comp) = computer_part {
        let ref_selector =
            computer_filter.map_or_else(|| encode_computer_selector(comp), str::to_owned);
        let ref_catalog: Vec<ReferenceComputer> = computers
            .iter()
            .map(|c| ReferenceComputer {
                id: c.id.to_string().into(),
                name: Some(c.name.clone()),
                targets: Vec::new(),
            })
            .collect();
        let resolution = resolve_reference(
            &ref_catalog,
            ResourceKind::Computer,
            Some(&ref_selector),
            None,
        );
        if matches!(resolution, ReferenceResolution::Unmatched { .. })
            && let Some(err) = account_err
        {
            return Err(err);
        }
        let temp_proj = ProjectedWorkbenchCatalog {
            catalog: ref_catalog,
            terminal_rows: Vec::new(),
            space_rows: Vec::new(),
            issues: Vec::new(),
            context: ReferenceContext::default(),
        };
        let loc = resolve_workbench_reference(
            &temp_proj,
            ResourceKind::Computer,
            Some(&ref_selector),
            command,
        )?;
        computers.retain(|c| c.id.as_str() == loc.computer_id.as_str());
    } else if let Some(err) = account_err
        && (active_link.is_some() || err.code != ErrorCode::SignInRequired)
    {
        issues.push(WorkbenchIssue {
            computer_id: None,
            computer_name: None,
            target_id: None,
            error: err,
        });
    }

    // Fetch missing snapshots (local failure if selected, or remote Computers over Relay).
    let single_explicit = computer_part.is_some();
    for comp in &mut computers {
        if comp.local {
            if let Some(ref mut snap) = comp.snapshot {
                snap.name.clone_from(&comp.name);
                continue;
            }
            let err = match &local_res {
                Err(e) => e.clone(),
                Ok(_) => CliError::new(
                    ErrorCode::Failed,
                    "Could not read the selected Computer.",
                    "sigo status",
                ),
            };
            if single_explicit {
                return Err(err);
            }
            issues.push(WorkbenchIssue {
                computer_id: Some(comp.id.clone()),
                computer_name: Some(comp.name.clone()),
                target_id: None,
                error: err,
            });
            continue;
        }

        let remote_res: Result<EnvironmentCatalog, CliError> = match (&account_data, &comp.entry) {
            (Some(acct), Some(entry)) => {
                if entry.computer.online {
                    match get_remote_workbench_catalog(state_dir, acct, entry, CATALOG_TIMEOUT)
                        .await
                    {
                        Ok(mut snap) => {
                            if snap.environment_id == comp.id.as_str() {
                                if !comp.name.is_empty() {
                                    snap.name.clone_from(&comp.name);
                                }
                                Ok(snap)
                            } else {
                                Err(CliError::new(
                                    ErrorCode::Failed,
                                    "Unexpected Computer catalog reply.",
                                    "sigo terminal list",
                                ))
                            }
                        }
                        Err(err) => Err(err.into_cli_error()),
                    }
                } else {
                    Err(CliError::new(
                        ErrorCode::ComputerOffline,
                        "The selected Computer is offline.",
                        "sigo computer list",
                    ))
                }
            }
            _ => Err(CliError::new(
                ErrorCode::SignInRequired,
                "Sign in to reach another Computer.",
                "sigo login",
            )),
        };

        match remote_res {
            Ok(snap) => comp.snapshot = Some(snap),
            Err(err) => {
                if single_explicit {
                    return Err(err);
                }
                issues.push(WorkbenchIssue {
                    computer_id: Some(comp.id.clone()),
                    computer_name: Some(comp.name.clone()),
                    target_id: None,
                    error: err,
                });
            }
        }
    }

    if !computers.iter().any(|c| c.snapshot.is_some()) {
        if let Some(first) = issues.into_iter().next() {
            return Err(first.error);
        }
        local_res?;
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not read the selected Computer.",
            "sigo status",
        ));
    }

    let mut projected = ProjectedWorkbenchCatalog {
        catalog: Vec::new(),
        terminal_rows: Vec::new(),
        space_rows: Vec::new(),
        issues,
        context: read_reference_context(),
    };
    for comp in &computers {
        if let Some(ref snap) = comp.snapshot {
            append_projected_computer(&mut projected, snap, kind)?;
        }
    }

    Ok(MultiComputerWorkbench {
        projected,
        computers,
        account: account_data,
    })
}

/// Runs `sigo terminal list [--computer <c>]`.
pub async fn run_terminal_list(computer: Option<&str>, output: &mut OutputWriter<'_>) -> ExitCode {
    let command = "sigo terminal list";
    if let Some(c) = computer
        && let Err(err) = validate_selector_syntax(Some(c), ResourceKind::Computer, command)
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    if let Err(err) =
        crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output).await
    {
        return output.failure(&err);
    }
    let multi = match read_workbench_catalog(&state_dir, computer, None, None, command).await {
        Ok(m) => m,
        Err(err) => return output.failure(&err),
    };
    let projected = multi.projected;

    report_issues(output, &projected.issues);

    let human = if projected.terminal_rows.is_empty() {
        "No Terminals found.".to_owned()
    } else {
        let mut rows: Vec<[String; 5]> = Vec::with_capacity(projected.terminal_rows.len() + 1);
        rows.push([
            "Title".to_owned(),
            "Computer".to_owned(),
            "Remote machine".to_owned(),
            "State".to_owned(),
            "Reference".to_owned(),
        ]);
        for row in &projected.terminal_rows {
            rows.push([
                sanitize_text(&row.title),
                sanitize_text(&row.computer),
                sanitize_text(row.target.as_deref().unwrap_or("")),
                if row.state == "live" {
                    "Live".to_owned()
                } else {
                    "Exited".to_owned()
                },
                row.selector.clone(),
            ]);
        }
        let mut lines = format_table(&rows);
        lines.push(String::new());
        lines.push("Use sigo terminal view <reference> to read a screen.".to_owned());
        lines.join("\n")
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

/// Runs `sigo terminal view [reference] [--open] [--web]`.
pub async fn run_terminal_view(
    reference: Option<&str>,
    open: Option<OpenFlags>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    enum ViewOutcome {
        Opened(Opened),
        Screen {
            terminal: Box<TerminalRow>,
            text: String,
        },
    }

    let command = "sigo terminal view";
    if let Err(err) = validate_selector_syntax(reference, ResourceKind::Pane, command) {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    if let Err(err) =
        crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output).await
    {
        return output.failure(&err);
    }
    let result = async {
        let multi = read_workbench_catalog(
            &state_dir,
            None,
            reference,
            Some(ResourceKind::Pane),
            command,
        )
        .await?;

        let loc =
            resolve_workbench_reference(&multi.projected, ResourceKind::Pane, reference, command)?;
        let Some(target_id) = loc.target_id.as_ref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };
        let Some(address) = loc.terminal_address.as_ref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };
        let Some(terminal) = multi.projected.terminal_rows.iter().find(|row| {
            row.computer_id.as_str() == loc.computer_id.as_str()
                && row.target_id.as_str() == target_id.as_str()
                && row.address.as_str() == address.as_str()
        }) else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };

        let comp = multi
            .computers
            .iter()
            .find(|c| c.id.as_str() == loc.computer_id.as_str());
        let is_local = comp.is_some_and(|c| c.local);

        if let Some(flags) = open {
            let place = Place::Terminal {
                environment_id: terminal.computer_id.clone(),
                core_id: terminal.target_id.clone(),
                terminal_id: terminal.address.clone(),
            };
            let account = multi.account.as_ref();
            return open_place(&place, &state_dir, account.map(|a| &a.service), flags)
                .await
                .map(ViewOutcome::Opened);
        }

        let req = ReadScreenRequest {
            reference: Some(TerminalRef {
                environment_id: terminal.computer_id.to_string(),
                core_id: terminal.target_id.to_string(),
                terminal_id: terminal.address.to_string(),
            }),
            lines: 0,
        };

        let text = if is_local {
            let client = LocalDaemonClient::connect(&state_dir, LOCAL_CONNECT_TIMEOUT)
                .await
                .map_err(map_daemon_connect_error)?;
            let resp = client.read_workbench_screen(&req, SCREEN_TIMEOUT).await;
            client.close();
            resp.map_err(map_screen_rpc_error)?.text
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
            read_remote_workbench_screen(&state_dir, acct, entry, &req, SCREEN_TIMEOUT)
                .await
                .map_err(super::remote_computer::RemoteConnectError::into_cli_error)?
                .text
        };

        Ok(ViewOutcome::Screen {
            terminal: Box::new(terminal.clone()),
            text,
        })
    }
    .await;

    match result {
        Ok(ViewOutcome::Opened(opened)) => {
            opened.report(output);
            ExitCode::Success
        }
        Ok(ViewOutcome::Screen { terminal, text }) => {
            output.exact(
                &TerminalViewRecord {
                    record_type: "terminal_view",
                    terminal: &terminal,
                    text: &text,
                },
                &text,
            );
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}

/// Runs `sigo space list [--computer <c>]`.
pub async fn run_space_list(computer: Option<&str>, output: &mut OutputWriter<'_>) -> ExitCode {
    let command = "sigo space list";
    if let Some(c) = computer
        && let Err(err) = validate_selector_syntax(Some(c), ResourceKind::Computer, command)
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    if let Err(err) =
        crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output).await
    {
        return output.failure(&err);
    }
    let multi = match read_workbench_catalog(
        &state_dir,
        computer,
        None,
        Some(ResourceKind::Space),
        command,
    )
    .await
    {
        Ok(m) => m,
        Err(err) => return output.failure(&err),
    };
    let projected = multi.projected;

    report_issues(output, &projected.issues);

    let human = if projected.space_rows.is_empty() {
        "No Spaces found.".to_owned()
    } else {
        let mut rows: Vec<[String; 4]> = Vec::with_capacity(projected.space_rows.len() + 1);
        rows.push([
            "Space".to_owned(),
            "Computer".to_owned(),
            "Remote machine".to_owned(),
            "Reference".to_owned(),
        ]);
        for row in &projected.space_rows {
            rows.push([
                sanitize_text(&row.name),
                sanitize_text(&row.computer),
                sanitize_text(row.target.as_deref().unwrap_or("")),
                row.selector.clone(),
            ]);
        }
        let mut lines = format_table(&rows);
        lines.push(String::new());
        lines.push("Use sigo space open <reference> to open a Space.".to_owned());
        lines.join("\n")
    };

    output.result(
        &SpaceListRecord {
            record_type: "space_list",
            spaces: &projected.space_rows,
            issues: &projected.issues,
        },
        &human,
    );
    ExitCode::Success
}

/// Runs `sigo space open [reference] [--web] [--print]`.
pub async fn run_space_open(
    reference: Option<&str>,
    flags: OpenFlags,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo space open";
    if let Err(err) = validate_selector_syntax(reference, ResourceKind::Space, command) {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    if let Err(err) =
        crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output).await
    {
        return output.failure(&err);
    }
    let res = async {
        let multi = read_workbench_catalog(
            &state_dir,
            None,
            reference,
            Some(ResourceKind::Space),
            command,
        )
        .await?;

        let loc =
            resolve_workbench_reference(&multi.projected, ResourceKind::Space, reference, command)?;
        let Some(target_id) = loc.target_id.as_ref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Space is unavailable.",
                "sigo space list",
            ));
        };
        let Some(space_id) = loc.space_id.as_ref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Space is unavailable.",
                "sigo space list",
            ));
        };
        let Some(space) = multi.projected.space_rows.iter().find(|row| {
            row.computer_id.as_str() == loc.computer_id.as_str()
                && row.target_id.as_str() == target_id.as_str()
                && row.id.as_str() == space_id.as_str()
        }) else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Space is unavailable.",
                "sigo space list",
            ));
        };

        let place = Place::Space {
            environment_id: space.computer_id.clone(),
            core_id: space.target_id.clone(),
            space_id: space.id.clone(),
        };
        let account = multi.account.as_ref();
        let opened = open_place(&place, &state_dir, account.map(|a| &a.service), flags).await?;
        Ok::<_, CliError>((space.clone(), opened))
    }
    .await;

    match res {
        Ok((space, Opened::Desktop(url))) => {
            output.result(
                &SpaceOpenRecord {
                    record_type: "space_open",
                    space: &space,
                    url: &url,
                },
                &url,
            );
            ExitCode::Success
        }
        Ok((_, opened)) => {
            opened.report(output);
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_protocol::terminals::v1::{
        CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal,
    };

    #[test]
    fn projects_local_and_remote_machine_catalog_and_omits_unplaced_for_space_kind() {
        let resp = EnvironmentCatalog {
            environment_id: "env-1".to_owned(),
            name: "This computer".to_owned(),
            targets: vec![
                CatalogTarget {
                    id: "core-local".to_owned(),
                    name: String::new(),
                    socket_path: "/tmp/local.sock".to_owned(),
                    status: "ready".to_owned(),
                    spaces: vec![CatalogSpace {
                        id: "chosen".to_owned(),
                        name: "chosen".to_owned(),
                        checkout_directory: "/tmp/repo/linked".to_owned(),
                        tabs: vec![CatalogTab {
                            id: "tab".to_owned(),
                            name: "Shell".to_owned(),
                            panes: vec![CatalogPane {
                                id: "pane".to_owned(),
                                name: "local-width".to_owned(),
                                terminal_id: "t1".to_owned(),
                            }],
                        }],
                    }],
                    terminals: vec![
                        CatalogTerminal {
                            terminal_id: "t1".to_owned(),
                            name: "local-width".to_owned(),
                            title: "ABCD".to_owned(),
                            state: "live".to_owned(),
                        },
                        CatalogTerminal {
                            terminal_id: "t2".to_owned(),
                            name: "unplaced-term".to_owned(),
                            title: "Unplaced".to_owned(),
                            state: "finished".to_owned(),
                        },
                    ],
                },
                CatalogTarget {
                    id: "core-box".to_owned(),
                    name: "box".to_owned(),
                    socket_path: String::new(),
                    status: "ready".to_owned(),
                    spaces: vec![CatalogSpace {
                        id: "remote-space".to_owned(),
                        name: "remote-space".to_owned(),
                        checkout_directory: String::new(),
                        tabs: vec![CatalogTab {
                            id: "tab".to_owned(),
                            name: "Shell".to_owned(),
                            panes: vec![CatalogPane {
                                id: "pane".to_owned(),
                                name: "machine-width".to_owned(),
                                terminal_id: "t9".to_owned(),
                            }],
                        }],
                    }],
                    terminals: vec![CatalogTerminal {
                        terminal_id: "t9".to_owned(),
                        name: "machine-width".to_owned(),
                        title: "界界".to_owned(),
                        state: "live".to_owned(),
                    }],
                },
            ],
        };

        let pane_proj =
            project_workbench_catalog(&resp, None, ReferenceContext::default()).unwrap();
        assert_eq!(pane_proj.terminal_rows.len(), 3);
        assert_eq!(
            pane_proj.terminal_rows.last().unwrap().target.as_deref(),
            Some("box")
        );
        assert_eq!(
            pane_proj.terminal_rows.last().unwrap().address.as_str(),
            "t9"
        );
        // Unplaced Terminals synthetic space is added for pane resolution.
        assert_eq!(
            pane_proj
                .catalog
                .first()
                .unwrap()
                .targets
                .first()
                .unwrap()
                .spaces
                .len(),
            2
        );

        let space_proj = project_workbench_catalog(
            &resp,
            Some(ResourceKind::Space),
            ReferenceContext::default(),
        )
        .unwrap();
        assert_eq!(space_proj.space_rows.len(), 2);
        // Synthetic unplaced space is excluded when resolving spaces.
        assert_eq!(
            space_proj
                .catalog
                .first()
                .unwrap()
                .targets
                .first()
                .unwrap()
                .spaces
                .len(),
            1
        );
    }
}
