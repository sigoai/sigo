//! Local CLI workbench commands: `sigo terminal list/view`, `sigo space list/open`
//! over `WorkbenchService` Protobuf RPCs (ADR-0063, ADR-0072).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use sigo_channel::error::RpcError;
use sigo_daemon::client::LocalDaemonClient;
use sigo_daemon::loopback::read_local_owner_info;
use sigo_daemon::workbench::{DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_TERMINAL_UNAVAILABLE};
use sigo_protocol::terminals::v1::{GetCatalogResponse, ReadScreenRequest, WorkbenchTerminalRef};
use sigo_records::reference::{
    ReferenceComputer, ReferenceContext, ReferenceLocation, ReferencePane, ReferenceResolution,
    ReferenceSpace, ReferenceTab, ReferenceTarget, ResourceKind, is_reference_control_char,
    parse_reference, reference_selector, resolve_reference,
};
use sigo_store::read_instance_holder;
use url::Url;

use crate::codes::{ErrorCode, ExitCode};
use crate::computer::{load_computer_catalog, select_computer};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{RemotePeerSession, connect_remote_peer};
use crate::table::format_table;
use crate::terminal::{
    TerminalRow, WorkbenchIssue, build_current_thread_runtime, map_daemon_connect_error,
    read_reference_context,
};

const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const CATALOG_TIMEOUT: Duration = Duration::from_secs(12);
const SCREEN_TIMEOUT: Duration = Duration::from_secs(12);
const BROWSER_LAUNCH_TIMEOUT: Duration = Duration::from_secs(5);
const LOCAL_OWNER_FRAGMENT_PARAM: &str = "local-owner";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceRow {
    pub computer_id: String,
    pub target_id: String,
    pub computer: String,
    pub target: Option<String>,
    pub selector: String,
    pub id: String,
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

#[derive(Serialize)]
struct WebOpenRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    url: &'a str,
}

pub struct ProjectedWorkbenchCatalog {
    pub catalog: Vec<ReferenceComputer>,
    pub terminal_rows: Vec<TerminalRow>,
    pub space_rows: Vec<SpaceRow>,
    pub issues: Vec<WorkbenchIssue>,
    pub context: ReferenceContext,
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
        if let Some(ref target) = issue.target_id
            && !target.is_empty()
        {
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

/// Projects a daemon `GetCatalogResponse` into ADR-0063 reference structures, `TerminalRow`s,
/// and `SpaceRow`s matching `apps/cli/src/workbench-projection.ts`.
pub fn project_workbench_catalog(
    resp: &GetCatalogResponse,
    kind: Option<ResourceKind>,
    context: ReferenceContext,
) -> ProjectedWorkbenchCatalog {
    let computer_id = resp.environment_id.clone();
    let computer_name = if resp.name.is_empty() {
        "This computer".to_owned()
    } else {
        resp.name.clone()
    };

    let default_target_idx = resp.targets.iter().position(|t| t.name.is_empty());
    let mut ref_targets = Vec::with_capacity(resp.targets.len());
    let mut terminal_rows = Vec::new();
    let mut space_rows = Vec::new();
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

            let space_name = if space.name.is_empty() {
                space.id.clone()
            } else {
                space.name.clone()
            };
            space_rows.push(SpaceRow {
                computer_id: computer_id.clone(),
                target_id: target.id.clone(),
                computer: computer_name.clone(),
                target: target_name.clone(),
                selector: reference_selector(&ReferenceLocation {
                    computer_id: computer_id.clone(),
                    target_id: Some(target.id.clone()),
                    space_id: Some(space.id.clone()),
                    tab_id: None,
                    pane_id: None,
                    terminal_address: None,
                }),
                id: space.id.clone(),
                name: space_name,
            });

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

        if kind != Some(ResourceKind::Space) && !unplaced_panes.is_empty() {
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

    ProjectedWorkbenchCatalog {
        catalog,
        terminal_rows,
        space_rows,
        issues,
        context,
    }
}

async fn fetch_workbench_catalog(
    state_dir: &Path,
    kind: Option<ResourceKind>,
) -> Result<(LocalDaemonClient, ProjectedWorkbenchCatalog), CliError> {
    let client = LocalDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;
    let resp = match client.get_workbench_catalog(CATALOG_TIMEOUT).await {
        Ok(resp) => resp,
        Err(err) => {
            client.close();
            return Err(map_daemon_connect_error(err));
        }
    };
    let projected = project_workbench_catalog(&resp, kind, read_reference_context());
    Ok((client, projected))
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

fn validate_computer_filter(
    catalog: &[ReferenceComputer],
    computer_filter: Option<&str>,
    command: &str,
) -> Result<(), CliError> {
    let Some(filter) = computer_filter else {
        return Ok(());
    };
    if parse_reference(filter, ResourceKind::Computer).is_none() {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("Invalid Computer reference {:?}.", filter),
            format!(
                "Run {command} --help for the {} reference format.",
                ResourceKind::Computer.usage()
            ),
        ));
    }
    match resolve_reference(catalog, ResourceKind::Computer, Some(filter), None) {
        ReferenceResolution::Resolved { .. } => Ok(()),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            format!("No Computer matches {:?}.", filter),
            format!(
                "Run {command} --help for the {} reference format.",
                ResourceKind::Computer.usage()
            ),
        )),
    }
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
                    if !c.label.is_empty() {
                        format!("  {} ({})", c.selector, c.label)
                    } else {
                        format!("  {}", c.selector)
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
    match err {
        RpcError::Status {
            domain_code,
            status,
            ..
        } => {
            if domain_code == DOMAIN_CODE_CORE_UNAVAILABLE
                || status == sigo_channel::rpc::StatusCode::Unavailable as i32
            {
                CliError::new(
                    ErrorCode::ComputerOffline,
                    "The selected core is unavailable.",
                    "sigo status",
                )
            } else if domain_code == DOMAIN_CODE_TERMINAL_UNAVAILABLE
                || status == sigo_channel::rpc::StatusCode::NotFound as i32
            {
                CliError::new(
                    ErrorCode::Failed,
                    "The selected Terminal is unavailable.",
                    "sigo terminal list",
                )
            } else {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not read the selected Terminal screen.",
                    "sigo terminal list",
                )
            }
        }
        _ => CliError::new(
            ErrorCode::ComputerOffline,
            "Could not reach the Computer service.",
            "sigo daemon run",
        ),
    }
}

fn encode_path_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        let unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if unreserved {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn build_local_owner_urls(
    state_dir: &Path,
    path: &str,
    query: &[(&str, &str)],
    include_query_token: bool,
) -> Result<(String, String), CliError> {
    let holder = read_instance_holder(state_dir, false).ok().flatten();
    let owner = holder.and_then(|_| read_local_owner_info(state_dir));
    let Some(info) = owner else {
        return Err(CliError::new(
            ErrorCode::ComputerOffline,
            "Computer service is not running.",
            "sigo daemon run",
        ));
    };

    let mut base = Url::parse(&info.origin).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "No trusted Web origin is available for the resource.",
            "Check the Service configuration or start the local Computer service.",
        )
    })?;
    base.set_path(path);
    {
        let mut pairs = base.query_pairs_mut();
        if include_query_token && !info.secret.is_empty() {
            pairs.append_pair("token", &info.secret);
        }
        for (k, v) in query {
            pairs.append_pair(k, v);
        }
    }
    let printed = base.to_string();

    let mut launch = base;
    if !include_query_token && !info.secret.is_empty() {
        let mut frag = Url::parse("http://localhost/").expect("static base URL");
        frag.query_pairs_mut()
            .append_pair(LOCAL_OWNER_FRAGMENT_PARAM, &info.secret);
        if let Some(encoded) = frag.query() {
            launch.set_fragment(Some(encoded));
        }
    }
    Ok((printed, launch.to_string()))
}

/// Launches the OS browser and waits up to 5 s for the launcher command to exit (matching
/// `apps/cli/src/browser-launcher.ts`).
fn launch_browser_checked(url: &str) -> bool {
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = url;
        return false;
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let Ok(mut child) = Command::new(program)
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        let deadline = Instant::now() + BROWSER_LAUNCH_TIMEOUT;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return false;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(_) => return false,
            }
        }
    }
}

fn open_in_browser_detached(url: &str) {
    #[cfg(target_os = "macos")]
    let _ = Command::new("open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(target_os = "linux")]
    let _ = Command::new("xdg-open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = url;
}

fn encode_computer_selector(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if matches!(byte, b'%' | b':' | b'/') {
            out.push_str(&format!("%{byte:02X}"));
        } else {
            out.push(byte as char);
        }
    }
    out
}

async fn fetch_remote_workbench_catalog(
    state_dir: &Path,
    computer_selector: &str,
    kind: Option<ResourceKind>,
    command: &str,
) -> Result<(RemotePeerSession, ProjectedWorkbenchCatalog), CliError> {
    let account_catalog = load_computer_catalog(state_dir).await?;
    let encoded = encode_computer_selector(computer_selector);
    let selected = select_computer(&account_catalog, Some(&encoded), command)?;
    if !selected.computer.online {
        return Err(CliError::new(
            ErrorCode::ComputerOffline,
            "The selected Computer is offline.",
            "sigo computer list",
        ));
    }
    let peer = connect_remote_peer(state_dir, &account_catalog, selected, CATALOG_TIMEOUT)
        .await
        .map_err(|err| err.into_cli_error())?;
    let mut resp = match peer.get_workbench_catalog(CATALOG_TIMEOUT).await {
        Ok(resp) => resp,
        Err(_) => {
            peer.close();
            return Err(CliError::new(
                ErrorCode::ComputerOffline,
                "The selected Computer is offline.",
                "sigo computer list",
            ));
        }
    };
    if !selected.computer.name.is_empty() {
        resp.name = selected.computer.name.clone();
    }
    let projected = project_workbench_catalog(&resp, kind, read_reference_context());
    Ok((peer, projected))
}

/// Runs `sigo terminal list [--computer <c>]`.
pub fn run_terminal_list(computer: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    let command = "sigo terminal list";
    if let Some(ref c) = computer
        && let Err(err) = validate_selector_syntax(Some(c), ResourceKind::Computer, command)
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let projected = match rt.block_on(async {
        let local_res = fetch_workbench_catalog(&state_dir, None).await;
        if let Some(ref filter) = computer {
            if let Ok((client, local_proj)) = local_res {
                client.close();
                if validate_computer_filter(&local_proj.catalog, Some(filter), command).is_ok() {
                    return Ok(local_proj);
                }
            }
            let decoded = parse_reference(filter, ResourceKind::Computer)
                .and_then(|p| p.computer)
                .unwrap_or_else(|| filter.clone());
            let (peer, remote_proj) =
                fetch_remote_workbench_catalog(&state_dir, &decoded, None, command).await?;
            peer.close();
            return Ok(remote_proj);
        }
        let (client, projected) = local_res?;
        client.close();
        Ok::<_, CliError>(projected)
    }) {
        Ok(p) => p,
        Err(err) => return output.failure(&err),
    };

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

/// Runs `sigo terminal view [reference] [--web]`.
pub fn run_terminal_view(
    reference: Option<String>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo terminal view";
    if let Err(err) = validate_selector_syntax(reference.as_deref(), ResourceKind::Pane, command) {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    enum ViewOutcome {
        Web { url: String, launch_url: String },
        Screen { terminal: TerminalRow, text: String },
    }

    let result = rt.block_on(async {
        enum CatalogClient {
            Local(LocalDaemonClient),
            Remote(RemotePeerSession),
        }
        impl CatalogClient {
            async fn read_screen(
                &self,
                req: &ReadScreenRequest,
            ) -> Result<sigo_protocol::terminals::v1::ReadScreenResponse, RpcError> {
                match self {
                    Self::Local(c) => c.read_workbench_screen(req, SCREEN_TIMEOUT).await,
                    Self::Remote(p) => p.read_workbench_screen(req, SCREEN_TIMEOUT).await,
                }
            }
            fn close(self) {
                match self {
                    Self::Local(c) => c.close(),
                    Self::Remote(p) => p.close(),
                }
            }
        }

        let computer_part = reference
            .as_deref()
            .and_then(|sel| parse_reference(sel, ResourceKind::Pane))
            .and_then(|parts| parts.computer);

        let (client, projected) = if let Some(comp) = computer_part {
            let local_res = fetch_workbench_catalog(&state_dir, Some(ResourceKind::Pane)).await;
            let encoded = encode_computer_selector(&comp);
            match local_res {
                Ok((local_client, local_proj))
                    if validate_computer_filter(&local_proj.catalog, Some(&encoded), command)
                        .is_ok() =>
                {
                    (CatalogClient::Local(local_client), local_proj)
                }
                Ok((local_client, _)) => {
                    local_client.close();
                    let (peer, remote_proj) = fetch_remote_workbench_catalog(
                        &state_dir,
                        &comp,
                        Some(ResourceKind::Pane),
                        command,
                    )
                    .await?;
                    (CatalogClient::Remote(peer), remote_proj)
                }
                Err(local_err) => {
                    if let Ok((peer, remote_proj)) = fetch_remote_workbench_catalog(
                        &state_dir,
                        &comp,
                        Some(ResourceKind::Pane),
                        command,
                    )
                    .await
                    {
                        (CatalogClient::Remote(peer), remote_proj)
                    } else {
                        return Err(local_err);
                    }
                }
            }
        } else {
            let (local_client, local_proj) =
                fetch_workbench_catalog(&state_dir, Some(ResourceKind::Pane)).await?;
            (CatalogClient::Local(local_client), local_proj)
        };

        let loc = match resolve_workbench_reference(
            &projected,
            ResourceKind::Pane,
            reference.as_deref(),
            command,
        ) {
            Ok(loc) => loc,
            Err(err) => {
                client.close();
                return Err(err);
            }
        };

        let Some(target_id) = loc.target_id.as_deref() else {
            client.close();
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };
        let Some(address) = loc.terminal_address.as_deref() else {
            client.close();
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };
        let Some(terminal) = projected.terminal_rows.iter().find(|row| {
            row.computer_id == loc.computer_id
                && row.target_id == target_id
                && row.address == address
        }) else {
            client.close();
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };

        if web {
            client.close();
            let path = format!(
                "/computers/{}/terminals/{}/{}",
                encode_path_segment(&loc.computer_id),
                encode_path_segment(target_id),
                encode_path_segment(address),
            );
            let (url, launch_url) = build_local_owner_urls(&state_dir, &path, &[], false)?;
            return Ok(ViewOutcome::Web { url, launch_url });
        }

        let resp = client
            .read_screen(&ReadScreenRequest {
                reference: Some(WorkbenchTerminalRef {
                    environment_id: loc.computer_id.clone(),
                    core_id: target_id.to_owned(),
                    address: address.to_owned(),
                }),
                lines: 0,
            })
            .await
            .map_err(map_screen_rpc_error)?;
        client.close();

        Ok(ViewOutcome::Screen {
            terminal: terminal.clone(),
            text: resp.text,
        })
    });

    match result {
        Ok(ViewOutcome::Web { url, launch_url }) => {
            if !launch_browser_checked(&launch_url) {
                return output.failure(&CliError::new(
                    ErrorCode::Failed,
                    "Could not start a browser.",
                    format!("Open this address in your browser: {url}"),
                ));
            }
            output.result(
                &WebOpenRecord {
                    record_type: "web_open",
                    url: &url,
                },
                &url,
            );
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
pub fn run_space_list(computer: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    let command = "sigo space list";
    if let Some(ref c) = computer
        && let Err(err) = validate_selector_syntax(Some(c), ResourceKind::Computer, command)
    {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let projected = match rt.block_on(async {
        let (client, projected) =
            fetch_workbench_catalog(&state_dir, Some(ResourceKind::Space)).await?;
        client.close();
        validate_computer_filter(&projected.catalog, computer.as_deref(), command)?;
        Ok::<_, CliError>(projected)
    }) {
        Ok(p) => p,
        Err(err) => return output.failure(&err),
    };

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

/// Runs `sigo space open [reference] [--print] [--web]`.
pub fn run_space_open(
    reference: Option<String>,
    print: bool,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let command = "sigo space open";
    if web && print {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "Choose either --web or --print.",
            "sigo space open --help",
        ));
    }
    if let Err(err) = validate_selector_syntax(reference.as_deref(), ResourceKind::Space, command) {
        return output.failure(&err);
    }

    let state_dir = cli_state_dir();
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let res = rt.block_on(async {
        let (client, projected) =
            fetch_workbench_catalog(&state_dir, Some(ResourceKind::Space)).await?;
        client.close();

        let loc = resolve_workbench_reference(
            &projected,
            ResourceKind::Space,
            reference.as_deref(),
            command,
        )?;
        let Some(target_id) = loc.target_id.as_deref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Space is unavailable.",
                "sigo space list",
            ));
        };
        let Some(space_id) = loc.space_id.as_deref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Space is unavailable.",
                "sigo space list",
            ));
        };
        let Some(space) = projected.space_rows.iter().find(|row| {
            row.computer_id == loc.computer_id && row.target_id == target_id && row.id == space_id
        }) else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Space is unavailable.",
                "sigo space list",
            ));
        };

        let path = format!("/computers/{}", encode_path_segment(&loc.computer_id));
        let query = [("core", target_id), ("space", space_id)];
        let (url, launch_url) = build_local_owner_urls(&state_dir, &path, &query, !web)?;
        Ok::<_, CliError>((space.clone(), url, launch_url))
    });

    match res {
        Ok((space, url, launch_url)) => {
            if web {
                if !launch_browser_checked(&launch_url) {
                    return output.failure(&CliError::new(
                        ErrorCode::Failed,
                        "Could not start a browser.",
                        format!("Open this address in your browser: {url}"),
                    ));
                }
                output.result(
                    &WebOpenRecord {
                        record_type: "web_open",
                        url: &url,
                    },
                    &url,
                );
            } else {
                output.result(
                    &SpaceOpenRecord {
                        record_type: "space_open",
                        space: &space,
                        url: &url,
                    },
                    &url,
                );
                if !print {
                    open_in_browser_detached(&url);
                }
            }
            ExitCode::Success
        }
        Err(err) => output.failure(&err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_protocol::terminals::v1::{
        WorkbenchPane, WorkbenchSpace, WorkbenchTab, WorkbenchTarget, WorkbenchTerminal,
    };

    #[test]
    fn projects_local_and_remote_machine_catalog_and_omits_unplaced_for_space_kind() {
        let resp = GetCatalogResponse {
            environment_id: "env-1".to_owned(),
            name: "This computer".to_owned(),
            targets: vec![
                WorkbenchTarget {
                    id: "core-local".to_owned(),
                    name: String::new(),
                    socket_path: "/tmp/local.sock".to_owned(),
                    status: "ready".to_owned(),
                    spaces: vec![WorkbenchSpace {
                        id: "chosen".to_owned(),
                        name: "chosen".to_owned(),
                        checkout_directory: "/tmp/repo/linked".to_owned(),
                        tabs: vec![WorkbenchTab {
                            id: "tab".to_owned(),
                            name: "Shell".to_owned(),
                            panes: vec![WorkbenchPane {
                                id: "pane".to_owned(),
                                name: "local-width".to_owned(),
                                terminal_address: "t1".to_owned(),
                            }],
                        }],
                    }],
                    terminals: vec![
                        WorkbenchTerminal {
                            address: "t1".to_owned(),
                            name: "local-width".to_owned(),
                            title: "ABCD".to_owned(),
                            state: "live".to_owned(),
                        },
                        WorkbenchTerminal {
                            address: "t2".to_owned(),
                            name: "unplaced-term".to_owned(),
                            title: "Unplaced".to_owned(),
                            state: "finished".to_owned(),
                        },
                    ],
                },
                WorkbenchTarget {
                    id: "core-box".to_owned(),
                    name: "box".to_owned(),
                    socket_path: String::new(),
                    status: "ready".to_owned(),
                    spaces: vec![WorkbenchSpace {
                        id: "remote-space".to_owned(),
                        name: "remote-space".to_owned(),
                        checkout_directory: String::new(),
                        tabs: vec![WorkbenchTab {
                            id: "tab".to_owned(),
                            name: "Shell".to_owned(),
                            panes: vec![WorkbenchPane {
                                id: "pane".to_owned(),
                                name: "machine-width".to_owned(),
                                terminal_address: "t9".to_owned(),
                            }],
                        }],
                    }],
                    terminals: vec![WorkbenchTerminal {
                        address: "t9".to_owned(),
                        name: "machine-width".to_owned(),
                        title: "界界".to_owned(),
                        state: "live".to_owned(),
                    }],
                },
            ],
        };

        let pane_proj = project_workbench_catalog(&resp, None, ReferenceContext::default());
        assert_eq!(pane_proj.terminal_rows.len(), 3);
        assert_eq!(pane_proj.terminal_rows[2].target.as_deref(), Some("box"));
        assert_eq!(pane_proj.terminal_rows[2].address, "t9");
        // Unplaced Terminals synthetic space is added for pane resolution.
        assert_eq!(pane_proj.catalog[0].targets[0].spaces.len(), 2);

        let space_proj = project_workbench_catalog(
            &resp,
            Some(ResourceKind::Space),
            ReferenceContext::default(),
        );
        assert_eq!(space_proj.space_rows.len(), 2);
        // Synthetic unplaced space is excluded when resolving spaces.
        assert_eq!(space_proj.catalog[0].targets[0].spaces.len(), 1);
    }

    #[test]
    fn encodes_path_segments_safely() {
        assert_eq!(encode_path_segment("abc-123_4.5~6"), "abc-123_4.5~6");
        assert_eq!(encode_path_segment("a/b c%d"), "a%2Fb%20c%25d");
    }
}
