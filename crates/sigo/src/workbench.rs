//! CLI workbench commands: `sigo terminal list/view`, `sigo space list/open`
//! across the local Computer (via `WorkbenchService`) and linked remote Computers
//! (via `RemoteComputerService`, ADR-0063, ADR-0072).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;
use sigo_channel::error::RpcError;
use sigo_daemon::client::LocalDaemonClient;
use sigo_daemon::loopback::{issue_local_owner_token, now_unix_ms, read_local_owner_info};
use sigo_daemon::workbench::{DOMAIN_CODE_CORE_UNAVAILABLE, DOMAIN_CODE_TERMINAL_UNAVAILABLE};
use sigo_protocol::terminals::v1::{GetCatalogResponse, ReadScreenRequest, WorkbenchTerminalRef};
use sigo_records::reference::{
    ReferenceComputer, ReferenceContext, ReferenceLocation, ReferencePane, ReferenceResolution,
    ReferenceSpace, ReferenceTab, ReferenceTarget, ResourceKind, is_reference_control_char,
    parse_reference, reference_selector, resolve_reference,
};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::read_instance_holder;
use url::Url;

use crate::codes::{ErrorCode, ExitCode};
use crate::computer::{CatalogEntry, ComputerCatalog, load_computer_catalog};
use crate::local_state::{cli_state_dir, read_active_account_link, read_environment_id_if_exists};
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{get_remote_workbench_catalog, read_remote_workbench_screen};
use crate::table::format_table;
use crate::terminal::{
    TerminalRow, WorkbenchIssue, build_current_thread_runtime, map_daemon_connect_error,
    read_reference_context,
};

const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const CATALOG_TIMEOUT: Duration = Duration::from_secs(16);
const SCREEN_TIMEOUT: Duration = Duration::from_secs(16);
const BROWSER_LAUNCH_TIMEOUT: Duration = Duration::from_secs(5);
const SERVICE_WEB_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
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

pub(crate) struct LoadedComputer {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) local: bool,
    pub(crate) entry: Option<CatalogEntry>,
    pub(crate) snapshot: Option<GetCatalogResponse>,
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

/// Projects a single daemon `GetCatalogResponse` into ADR-0063 reference structures, `TerminalRow`s,
/// and `SpaceRow`s matching `apps/cli/src/workbench-projection.ts`.
pub fn project_workbench_catalog(
    resp: &GetCatalogResponse,
    kind: Option<ResourceKind>,
    context: ReferenceContext,
) -> ProjectedWorkbenchCatalog {
    let mut projected = ProjectedWorkbenchCatalog {
        catalog: Vec::new(),
        terminal_rows: Vec::new(),
        space_rows: Vec::new(),
        issues: Vec::new(),
        context,
    };
    append_projected_computer(&mut projected, resp, kind);
    projected
}

fn append_projected_computer(
    projected: &mut ProjectedWorkbenchCatalog,
    resp: &GetCatalogResponse,
    kind: Option<ResourceKind>,
) {
    let computer_id = resp.environment_id.clone();
    let computer_name = if resp.name.is_empty() {
        "This computer".to_owned()
    } else {
        resp.name.clone()
    };

    let default_target_idx = resp.targets.iter().position(|t| t.name.is_empty());
    let mut ref_targets = Vec::with_capacity(resp.targets.len());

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
            projected.space_rows.push(SpaceRow {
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
            projected.terminal_rows.push(TerminalRow {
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
            projected.issues.push(WorkbenchIssue {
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

    projected.catalog.push(ReferenceComputer {
        id: computer_id,
        name: Some(computer_name),
        targets: ref_targets,
    });
}

async fn fetch_local_catalog_raw(state_dir: &Path) -> Result<GetCatalogResponse, CliError> {
    let client = LocalDaemonClient::connect(state_dir, LOCAL_CONNECT_TIMEOUT)
        .await
        .map_err(map_daemon_connect_error)?;
    let resp = client.get_workbench_catalog(CATALOG_TIMEOUT).await;
    client.close();
    resp.map_err(map_daemon_connect_error)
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

pub(crate) fn encode_path_segment(segment: &str) -> String {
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

fn official_web_origin_for_service(service_origin: &str) -> Option<&'static str> {
    match service_origin {
        "https://api.sigo.sh" => Some("https://sigo.sh"),
        "https://api.staging.sigo.sh" => Some("https://staging.sigo.sh"),
        _ => None,
    }
}

async fn resolve_service_web_origin(service: &ServiceOrigin) -> Option<String> {
    if let Some(official) = official_web_origin_for_service(service.as_str()) {
        return Some(official.to_owned());
    }
    let client = ServiceClient::with_timeout(service.clone(), SERVICE_WEB_PROBE_TIMEOUT).ok()?;
    let meta = client.discover().await.ok()?;
    let raw = meta.web?;
    let parsed = Url::parse(&raw).ok()?;
    if matches!(parsed.scheme(), "http" | "https") && parsed.origin().ascii_serialization() == raw {
        Some(raw)
    } else {
        None
    }
}

fn read_running_local_owner_info(
    state_dir: &Path,
) -> Option<sigo_daemon::loopback::LocalOwnerInfo> {
    let holder = read_instance_holder(state_dir, false).ok().flatten();
    holder.and_then(|_| read_local_owner_info(state_dir))
}

fn build_local_owner_urls(
    state_dir: &Path,
    path: &str,
    query: &[(&str, &str)],
    include_query_token: bool,
) -> Result<(String, String), CliError> {
    let Some(info) = read_running_local_owner_info(state_dir) else {
        return Err(CliError::new(
            ErrorCode::ComputerOffline,
            "Computer service is not running.",
            "sigo daemon run",
        ));
    };

    let signed_token = (!info.secret.expose_secret().is_empty())
        .then(|| issue_local_owner_token(info.secret.expose_secret(), now_unix_ms()));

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
        if include_query_token && let Some(ref token) = signed_token {
            pairs.append_pair("token", token.expose_secret());
        }
        for (k, v) in query {
            pairs.append_pair(k, v);
        }
    }
    let printed = base.to_string();

    let mut launch = base;
    if !include_query_token && let Some(ref token) = signed_token {
        let mut frag = Url::parse("http://localhost/").expect("static base URL");
        frag.query_pairs_mut()
            .append_pair(LOCAL_OWNER_FRAGMENT_PARAM, token.expose_secret());
        if let Some(encoded) = frag.query() {
            launch.set_fragment(Some(encoded));
        }
    }
    Ok((printed, launch.to_string()))
}

pub(crate) async fn build_resource_urls(
    state_dir: &Path,
    service: Option<&ServiceOrigin>,
    local_owner: bool,
    path: &str,
    query: &[(&str, &str)],
    web_mode: bool,
) -> Result<(String, String), CliError> {
    if local_owner {
        return build_local_owner_urls(state_dir, path, query, !web_mode);
    }

    let origin = if let Some(svc) = service {
        if web_mode {
            resolve_service_web_origin(svc).await
        } else {
            official_web_origin_for_service(svc.as_str()).map(str::to_owned)
        }
    } else {
        None
    };

    let resolved_origin = match origin {
        Some(o) => o,
        None => read_running_local_owner_info(state_dir)
            .map(|info| info.origin)
            .ok_or_else(|| {
                CliError::new(
                    ErrorCode::Failed,
                    "No trusted Web origin is available for the resource.",
                    "Check the Service configuration or start the local Computer service.",
                )
            })?,
    };

    let mut url = Url::parse(&resolved_origin).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "No trusted Web origin is available for the resource.",
            "Check the Service configuration or start the local Computer service.",
        )
    })?;
    url.set_path(path);
    {
        let mut pairs = url.query_pairs_mut();
        for (k, v) in query {
            pairs.append_pair(k, v);
        }
        if let Some(svc) = service {
            pairs.append_pair("service", svc.as_str());
        }
    }
    let href = url.to_string();
    Ok((href.clone(), href))
}

/// Launches the OS browser and waits up to 5 s for the launcher command to exit (matching
/// `apps/cli/src/browser-launcher.ts`).
pub(crate) fn launch_browser_checked(url: &str) -> bool {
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
        (Some(g), Some(r)) => match parse_reference(r, g) {
            Some(parts) => Some(parts),
            None => {
                validate_selector_syntax(Some(r), g, command)?;
                None
            }
        },
        _ => None,
    };
    let computer_part = parsed_parts.and_then(|p| p.computer);

    let local_id = read_environment_id_if_exists(state_dir);
    let active_link = read_active_account_link(state_dir);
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
                id: snap.environment_id.clone(),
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
                    known.name = entry.computer.name.clone();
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
        let ref_selector = computer_filter
            .map(str::to_owned)
            .unwrap_or_else(|| encode_computer_selector(comp));
        let ref_catalog: Vec<ReferenceComputer> = computers
            .iter()
            .map(|c| ReferenceComputer {
                id: c.id.clone(),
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
        computers.retain(|c| c.id == loc.computer_id);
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
                snap.name = comp.name.clone();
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

        let remote_res: Result<GetCatalogResponse, CliError> = match (&account_data, &comp.entry) {
            (Some(acct), Some(entry)) => {
                if !entry.computer.online {
                    Err(CliError::new(
                        ErrorCode::ComputerOffline,
                        "The selected Computer is offline.",
                        "sigo computer list",
                    ))
                } else {
                    match get_remote_workbench_catalog(state_dir, acct, entry, CATALOG_TIMEOUT)
                        .await
                    {
                        Ok(mut snap) => {
                            if snap.environment_id != comp.id {
                                Err(CliError::new(
                                    ErrorCode::Failed,
                                    "Unexpected Computer catalog reply.",
                                    "sigo terminal list",
                                ))
                            } else {
                                if !comp.name.is_empty() {
                                    snap.name = comp.name.clone();
                                }
                                Ok(snap)
                            }
                        }
                        Err(err) => Err(err.into_cli_error()),
                    }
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
            append_projected_computer(&mut projected, snap, kind);
        }
    }

    Ok(MultiComputerWorkbench {
        projected,
        computers,
        account: account_data,
    })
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
    if let Err(err) = crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output)
    {
        return output.failure(&err);
    }
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let multi = match rt.block_on(read_workbench_catalog(
        &state_dir,
        computer.as_deref(),
        None,
        None,
        command,
    )) {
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
    if let Err(err) = crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output)
    {
        return output.failure(&err);
    }
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    enum ViewOutcome {
        Web { url: String, launch_url: String },
        Screen { terminal: TerminalRow, text: String },
    }

    let result = rt.block_on(async {
        let multi = read_workbench_catalog(
            &state_dir,
            None,
            reference.as_deref(),
            Some(ResourceKind::Pane),
            command,
        )
        .await?;

        let loc = resolve_workbench_reference(
            &multi.projected,
            ResourceKind::Pane,
            reference.as_deref(),
            command,
        )?;
        let Some(target_id) = loc.target_id.as_deref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };
        let Some(address) = loc.terminal_address.as_deref() else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };
        let Some(terminal) = multi.projected.terminal_rows.iter().find(|row| {
            row.computer_id == loc.computer_id
                && row.target_id == target_id
                && row.address == address
        }) else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Terminal is unavailable.",
                "sigo terminal list",
            ));
        };

        let comp = multi.computers.iter().find(|c| c.id == loc.computer_id);
        let is_local = comp.is_some_and(|c| c.local);

        if web {
            let path = format!(
                "/computers/{}/terminals/{}/{}",
                encode_path_segment(&loc.computer_id),
                encode_path_segment(target_id),
                encode_path_segment(address),
            );
            let service = multi.account.as_ref().map(|a| &a.service);
            let (url, launch_url) =
                build_resource_urls(&state_dir, service, is_local, &path, &[], true).await?;
            return Ok(ViewOutcome::Web { url, launch_url });
        }

        let req = ReadScreenRequest {
            reference: Some(WorkbenchTerminalRef {
                environment_id: loc.computer_id.clone(),
                core_id: target_id.to_owned(),
                address: address.to_owned(),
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
                .map_err(|err| err.into_cli_error())?
                .text
        };

        Ok(ViewOutcome::Screen {
            terminal: terminal.clone(),
            text,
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
    if let Err(err) = crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output)
    {
        return output.failure(&err);
    }
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let multi = match rt.block_on(read_workbench_catalog(
        &state_dir,
        computer.as_deref(),
        None,
        Some(ResourceKind::Space),
        command,
    )) {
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
    if let Err(err) = crate::update::maybe_update_older_local_daemon_if_running(&state_dir, output)
    {
        return output.failure(&err);
    }
    let rt = match build_current_thread_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let res = rt.block_on(async {
        let multi = read_workbench_catalog(
            &state_dir,
            None,
            reference.as_deref(),
            Some(ResourceKind::Space),
            command,
        )
        .await?;

        let loc = resolve_workbench_reference(
            &multi.projected,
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
        let Some(space) = multi.projected.space_rows.iter().find(|row| {
            row.computer_id == loc.computer_id && row.target_id == target_id && row.id == space_id
        }) else {
            return Err(CliError::new(
                ErrorCode::Failed,
                "The selected Space is unavailable.",
                "sigo space list",
            ));
        };

        let is_local = multi
            .computers
            .iter()
            .any(|c| c.id == loc.computer_id && c.local);
        let service = multi.account.as_ref().map(|a| &a.service);
        let path = format!("/computers/{}", encode_path_segment(&loc.computer_id));
        let query = [("core", target_id), ("space", space_id)];
        let (url, launch_url) =
            build_resource_urls(&state_dir, service, is_local, &path, &query, web).await?;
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

    #[test]
    fn official_web_origin_maps_production_and_staging_services() {
        assert_eq!(
            official_web_origin_for_service("https://api.sigo.sh"),
            Some("https://sigo.sh")
        );
        assert_eq!(
            official_web_origin_for_service("https://api.staging.sigo.sh"),
            Some("https://staging.sigo.sh")
        );
        assert_eq!(
            official_web_origin_for_service("http://127.0.0.1:8787"),
            None
        );
    }
}
