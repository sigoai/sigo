//! CLI Computer commands (`sigo computer list/view/link/rename/unlink`), `sigo unlink`,
//! and Computer-scoped routing for `sigo device *` (ADR-0063, ADR-0072).

use sigo_types::secret::SecretString;
use std::io::{BufRead, IsTerminal};
use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;
use sigo_host_core::{
    EndedLink, EnvironmentStore, LinkEnd, LocalClientError, LocalDaemonClient,
    default_environment_name, resolve_environment_origin,
};
use sigo_protocol::access::v1::ListOwnerDevicesResponse;
use sigo_protocol::environment::v1::{
    EnvironmentMutationAction, EnvironmentMutationOutcome, MutateEnvironmentRequest,
};
use sigo_service_client::account::{AccountUser, DeviceCode, DeviceTokenPoll, format_user_code};
use sigo_service_client::environment_origin::environment_link_message;
use sigo_service_client::environments::{
    AccountEnvironment, ActiveComputer, EnvironmentLinkOutcome, EnvironmentLinkRequest,
    EnvironmentLinkStatusRequest, EnvironmentTakenReason,
};
use sigo_service_client::pat::{
    PersonalAccessTokenError, parse_personal_access_token, personal_access_token_expiry_warning,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::{AcquireOutcome, InstanceLock};
use sigo_types::time::{Clock, SystemClock};

use crate::account::{
    AccountSummary, ActiveCredential, CredentialSource, build_runtime, check_local_account,
    read_service_origin, read_token_input, release_session_best_effort, resolve_account,
};
use crate::codes::{ErrorCode, ExitCode};
use crate::completion::{CachedComputer, CompletionScope, save_completion_computers};
use crate::credential_store::CredentialKind;
use crate::failure::{FailureContext, local_client_failure, reported_failure, service_failure};
use crate::local_state::{
    LocalAccountLink, acquire_account_link_lock, cli_state_dir, format_iso_utc_ms,
    load_or_create_channel_key_certificate, load_or_create_environment_id,
    load_or_create_relay_identity, mark_local_account_link_ended, read_active_account_link,
    read_environment_id_if_exists, read_local_account_link, save_local_account_link,
};
use crate::open_place::{OpenFlags, Place, open_place};
use crate::output::{CliError, OutputWriter};
use crate::remote_computer::{RemoteConnectError, RemoteConnectInfo, connect_remote_computer};
use crate::table::format_table;
use crate::update::current_app_version;

const LOCAL_RPC_TIMEOUT: Duration = Duration::from_secs(16);
const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(16);
/// Each poll also checks the account link with the Service.
const APPROVAL_POLL_INTERVAL: Duration = Duration::from_secs(3);
const REFRESH_LINK_TIMEOUT: Duration = Duration::from_millis(800);
const MAX_COMPUTER_NAME_CHARS: usize = 64;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ComputerView {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) local: bool,
    pub(crate) online: bool,
    pub(crate) latency_ms: Option<u64>,
    pub(crate) linked_at: String,
    pub(crate) last_seen_at: Option<String>,
    /// A `pnpm dev` instance or any other state directory than the default one.
    pub(crate) development: bool,
}

/// What a list row says about the computer itself, after its connection.
const fn format_marks(computer: &ComputerView) -> &'static str {
    match (computer.local, computer.development) {
        (true, true) => "This computer, Development",
        (true, false) => "This computer",
        (false, true) => "Development",
        (false, false) => "",
    }
}

#[derive(Clone)]
pub(crate) struct CatalogEntry {
    pub(crate) generation: Option<String>,
    pub(crate) computer: ComputerView,
}

#[derive(Clone)]
pub(crate) struct ComputerCatalog {
    pub(crate) service: ServiceOrigin,
    pub(crate) bearer: SecretString,
    pub(crate) completion_scope: Option<CompletionScope>,
    pub(crate) link: Option<LocalAccountLink>,
    pub(crate) quota: u64,
    pub(crate) entries: Vec<CatalogEntry>,
}

#[derive(Serialize)]
struct ComputerListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    computers: &'a [ComputerView],
    quota: u64,
}

#[derive(Serialize)]
struct ComputerViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    computer: &'a ComputerView,
}

#[derive(Serialize)]
struct ComputerRenameRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a str,
    name: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ComputerConnectRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a str,
    version: &'a str,
    update_available: bool,
}

#[derive(Serialize)]
struct ComputerUpdateRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a str,
}

#[derive(Serialize)]
struct ComputerUnlinkRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a str,
}

#[derive(Serialize)]
struct ComputerLinkRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    account: AccountSummary<'a>,
}

#[derive(Serialize)]
struct UnlinkRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    policy: &'a str,
    devices: Vec<DeviceJson>,
    pending: Vec<PendingJson>,
    revoked: Vec<RevokedJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceJson {
    id: String,
    name: Option<String>,
    kind: Option<String>,
    added_via: String,
    added_at: Option<i64>,
    last_active_at: Option<i64>,
    confirmed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PendingJson {
    device_id: String,
    name: Option<String>,
    kind: Option<String>,
    code: String,
    expires_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RevokedJson {
    id: String,
    revoked_at: i64,
}

pub fn run_list(output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(list_async(output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_view(
    computer: Option<&str>,
    open: Option<OpenFlags>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(view_async(computer, open, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_connect(computer: &str, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(connect_async(computer, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_update_remote(computer: &str, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(update_remote_async(computer, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_rename(
    computer_or_name: &str,
    name: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(rename_async(computer_or_name, name, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_computer_unlink(
    computer: Option<&str>,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(computer_unlink_async(computer, yes, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_link(
    token: Option<SecretString>,
    token_stdin: bool,
    device_code: bool,
    replace: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(link_async(token, token_stdin, device_code, replace, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_unlink(yes: bool, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(unlink_async(yes, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_device_list(computer: Option<&str>, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(device_list_async(computer, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

pub fn run_device_change(
    action: &str,
    computer: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(device_change_async(action, computer)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

fn sanitize_computer_name(name: &str) -> String {
    name.chars()
        .map(|c| if is_control_char(c) { ' ' } else { c })
        .collect()
}

fn is_control_char(c: char) -> bool {
    ('\u{0000}'..='\u{001f}').contains(&c) || ('\u{007f}'..='\u{009f}').contains(&c)
}

fn validate_rename_input(raw: &str) -> Result<String, CliError> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_COMPUTER_NAME_CHARS || trimmed.chars().any(is_control_char) {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Enter a name of 1 to 64 characters on a single line.",
            "sigo computer rename --help",
        ));
    }
    Ok(trimmed.to_owned())
}

fn format_timestamp_value(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Number(n) => n.as_i64().map_or_else(|| n.to_string(), format_iso_utc_ms),
        _ => String::new(),
    }
}

fn format_optional_timestamp(value: Option<&serde_json::Value>) -> Option<String> {
    match value {
        None | Some(serde_json::Value::Null) => None,
        Some(v) => {
            let formatted = format_timestamp_value(v);
            (!formatted.is_empty()).then_some(formatted)
        }
    }
}

fn format_connection(computer: &ComputerView) -> String {
    if computer.online {
        match computer.latency_ms {
            Some(ms) => format!("Online ({ms} ms)"),
            None => "Online".to_owned(),
        }
    } else if let Some(last) = &computer.last_seen_at {
        format!("Offline (last online {last})")
    } else {
        "Offline".to_owned()
    }
}

fn map_account_api_error(err: ServiceError) -> CliError {
    CliError::from_domain(service_failure(err), FailureContext::ComputerCatalog)
}

fn convert_environment(env: AccountEnvironment, local_id: Option<&str>) -> CatalogEntry {
    let local = local_id.is_some_and(|id| id == env.id);
    let development = env.is_development();
    CatalogEntry {
        generation: env.generation,
        computer: ComputerView {
            id: env.id,
            name: env.name,
            local,
            online: env.online,
            latency_ms: env.latency_ms,
            linked_at: format_timestamp_value(&env.linked_at),
            last_seen_at: format_optional_timestamp(env.last_seen_at.as_ref()),
            development,
        },
    }
}

fn write_catalog_completion_cache(
    state_dir: &Path,
    scope: Option<&CompletionScope>,
    entries: &[CatalogEntry],
) {
    let Some(scope) = scope else {
        return;
    };
    let cached: Vec<CachedComputer> = entries
        .iter()
        .map(|entry| CachedComputer {
            id: entry.computer.id.clone(),
            name: entry.computer.name.clone(),
            generation: entry.generation.clone(),
            local: entry.computer.local,
        })
        .collect();
    save_completion_computers(
        state_dir,
        scope,
        &cached,
        u64::try_from(SystemClock.now().0).unwrap_or(0),
    );
}

pub(crate) async fn load_computer_catalog(state_dir: &Path) -> Result<ComputerCatalog, CliError> {
    let resolved = resolve_account(state_dir, false).await?;
    let link = check_local_account(state_dir, &resolved.service, &resolved.account.id)?;
    let local_id = if link.is_some() {
        read_environment_id_if_exists(state_dir)
    } else {
        None
    };

    let client = ServiceClient::new(resolved.service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "The Service could not complete the Computer request.",
            "sigo computer list",
        )
    })?;
    let envs = client
        .list_environments(resolved.credential.bearer.expose_secret())
        .await
        .map_err(map_account_api_error)?;

    let completion_scope = if resolved.source == CredentialSource::Stored {
        resolved.receipt_id.map(|receipt_id| CompletionScope {
            service: resolved.service.as_str().to_owned(),
            account_id: resolved.account.id.clone(),
            receipt_id,
            local_link_at: link.as_ref().map(|l| l.linked_at),
        })
    } else {
        None
    };

    let entries: Vec<CatalogEntry> = envs
        .environments
        .into_iter()
        .map(|env| convert_environment(env, local_id.as_deref()))
        .collect();

    write_catalog_completion_cache(state_dir, completion_scope.as_ref(), &entries);

    Ok(ComputerCatalog {
        service: resolved.service,
        bearer: resolved.credential.bearer,
        completion_scope,
        link,
        quota: envs.quota,
        entries,
    })
}

fn decode_computer_selector(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.contains('/') || raw.contains(':') {
        return None;
    }
    if raw.chars().any(is_control_char) {
        return None;
    }
    let decoded = percent_decode_utf8(raw)?;
    if decoded.trim().is_empty() {
        return None;
    }
    Some(decoded)
}

fn percent_decode_utf8(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            let &[hi, lo, ref after @ ..] = tail else {
                return None;
            };
            out.push((hex_nibble(hi)? << 4) | hex_nibble(lo)?);
            rest = after;
        } else {
            out.push(byte);
            rest = tail;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Resolves a Computer reference against `catalog` matching ADR-0063 (`apps/cli/src/reference.ts`):
/// exact id (rank 3) > exact case-insensitive name (rank 2) > case-insensitive prefix (rank 1).
pub(crate) fn select_computer<'a>(
    catalog: &'a ComputerCatalog,
    selector: Option<&str>,
    command: &str,
) -> Result<&'a CatalogEntry, CliError> {
    let next = format!("Run {command} --help for the computer reference format.");
    let chosen_raw = match selector {
        Some(sel) => Some(sel.to_owned()),
        None => catalog
            .entries
            .iter()
            .find(|e| e.computer.local)
            .map(|e| e.computer.id.clone()),
    };

    let Some(raw) = chosen_raw else {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Specify a Computer reference.",
            next,
        ));
    };

    let Some(value) = decode_computer_selector(&raw) else {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("Invalid Computer reference {}.", serde_json::json!(raw)),
            next,
        ));
    };

    let lower = value.to_lowercase();
    let mut best_rank = 0u8;
    let mut best: Vec<&CatalogEntry> = Vec::new();
    for entry in &catalog.entries {
        let rank = if entry.computer.id == value {
            3
        } else if entry.computer.name.to_lowercase() == lower {
            2
        } else {
            u8::from(
                entry.computer.id.to_lowercase().starts_with(&lower)
                    || entry.computer.name.to_lowercase().starts_with(&lower),
            )
        };
        if rank > best_rank {
            best_rank = rank;
            best.clear();
            best.push(entry);
        } else if rank > 0 && rank == best_rank {
            best.push(entry);
        }
    }

    if let &[only] = best.as_slice() {
        return Ok(only);
    }
    if best.is_empty() {
        Err(CliError::new(
            ErrorCode::Usage,
            format!("No Computer matches {}.", serde_json::json!(value)),
            next,
        ))
    } else {
        best.sort_by(|a, b| a.computer.id.cmp(&b.computer.id));
        let list = best
            .iter()
            .map(|entry| {
                let label = sanitize_computer_name(&entry.computer.name);
                if label.is_empty() {
                    format!("  {}", entry.computer.id)
                } else {
                    format!("  {} ({label})", entry.computer.id)
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        Err(CliError::new(
            ErrorCode::Usage,
            format!(
                "Reference {} is ambiguous. Matching candidates:\n{list}",
                serde_json::json!(raw)
            ),
            format!("Use a more specific reference. {next}"),
        ))
    }
}

/// Asks a yes-or-no question in the terminal. Anything but yes is a no.
fn ask(question: &str) -> bool {
    crate::output::prompt(format_args!("{question} [y/N]: "));
    let mut line = String::new();
    let _ = std::io::stdin().lock().read_line(&mut line);
    matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

fn confirm_change(yes: bool, prompt: &str, command: &str) -> Result<(), CliError> {
    if yes {
        return Ok(());
    }
    let next = format!("{command} --yes");
    if !std::io::stdin().is_terminal() || !std::io::stderr().is_terminal() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "This operation requires confirmation.",
            next,
        ));
    }
    if ask(prompt) {
        Ok(())
    } else {
        Err(CliError::new(
            ErrorCode::Failed,
            "No changes made.",
            command,
        ))
    }
}

pub(crate) fn require_generation(generation: Option<&str>) -> Result<&str, CliError> {
    generation.filter(|g| !g.is_empty()).ok_or_else(|| {
        CliError::new(
            ErrorCode::Failed,
            "This Service does not report Computer link generations.",
            "Update the Service and run sigo computer list.",
        )
    })
}

fn report_remote_mutation_error(code: &str, id: &str) -> CliError {
    CliError::from_domain(
        reported_failure(code),
        FailureContext::RemoteMutation { computer_id: id },
    )
}

async fn notify_daemon_refresh_link_best_effort(state_dir: &Path) {
    if let Ok(client) = LocalDaemonClient::connect(state_dir, REFRESH_LINK_TIMEOUT).await {
        let _ = client
            .hello(
                &current_app_version(),
                vec!["computer".to_owned()],
                REFRESH_LINK_TIMEOUT,
            )
            .await;
        let _ = client.refresh_link(REFRESH_LINK_TIMEOUT).await;
        client.close();
    }
}

async fn list_async(output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = load_computer_catalog(&state_dir).await?;
    let computers: Vec<ComputerView> = catalog.entries.into_iter().map(|e| e.computer).collect();
    let rows: Vec<[String; 4]> = computers
        .iter()
        .map(|c| {
            [
                sanitize_computer_name(&c.name),
                c.id.clone(),
                format_connection(c),
                format_marks(c).to_owned(),
            ]
        })
        .collect();
    let mut lines = Vec::with_capacity(rows.len() + 2);
    lines.push(format!(
        "Computers linked to your account ({}/{})",
        computers.len(),
        catalog.quota
    ));
    lines.extend(format_table(&rows));
    lines.push(if computers.is_empty() {
        "Run sigo computer link to link this computer.".to_owned()
    } else {
        "Run sigo computer view <computer> for details.".to_owned()
    });
    let text = lines.join("\n");
    output.result(
        &ComputerListRecord {
            record_type: "computer_list",
            computers: &computers,
            quota: catalog.quota,
        },
        &text,
    );
    Ok(())
}

async fn connect_async(selector: &str, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = load_computer_catalog(&state_dir).await?;
    let selected = select_computer(&catalog, Some(selector), "sigo computer connect")?;
    if selected.computer.local {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Select another Computer to connect over Relay.",
            "sigo computer list",
        ));
    }
    let _ = require_generation(selected.generation.as_deref())?;
    let first =
        connect_remote_computer(&state_dir, &catalog, selected, REMOTE_CONNECT_TIMEOUT).await;
    let info = match first {
        Err(RemoteConnectError::PendingApproval {
            verification_code, ..
        }) if !output.is_json() && std::io::stdin().is_terminal() && output.stderr_is_tty() => {
            wait_for_approval(&state_dir, &catalog, selected, verification_code, output).await?
        }
        other => other.map_err(RemoteConnectError::into_cli_error)?,
    };

    let app_version = current_app_version();
    let id = &selected.computer.id;
    let name = sanitize_computer_name(&selected.computer.name);
    let version = &info.version;
    let update_available = is_remote_update_available(version, &app_version);
    let text = if update_available {
        format!(
            "Connected to {name} (Sigo {version}).\nThe Computer service is older. Run sigo computer update {id} to request a signed update."
        )
    } else {
        format!("Connected to {name} (Sigo {version}).")
    };
    output.result(
        &ComputerConnectRecord {
            record_type: "computer_connect",
            id,
            version,
            update_available,
        },
        &text,
    );
    Ok(())
}

/// Keeps a person's `connect` open until the selected Computer answers. Each attempt reads the same
/// request, and a request that expired comes back with a new code.
async fn wait_for_approval(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    selected: &CatalogEntry,
    mut code: String,
    output: &mut OutputWriter<'_>,
) -> Result<RemoteConnectInfo, CliError> {
    let id = &selected.computer.id;
    let name = sanitize_computer_name(&selected.computer.name);
    output.progress(&format!(
        "Waiting for {name} to approve this Computer.\nVerification code: {code}\nApprove it in Sigo on {name} or on another device it trusts. In a terminal on {name}, find it with sigo device list, then run sigo device approve <device>.\nPress Ctrl-C to stop waiting."
    ));
    let wait = async {
        loop {
            tokio::time::sleep(APPROVAL_POLL_INTERVAL).await;
            match connect_remote_computer(state_dir, catalog, selected, REMOTE_CONNECT_TIMEOUT)
                .await
            {
                Err(RemoteConnectError::PendingApproval {
                    verification_code, ..
                }) => {
                    if verification_code != code {
                        output.progress(&format!(
                            "The last request ended. New verification code: {verification_code}"
                        ));
                        code = verification_code;
                    }
                }
                other => return other.map_err(RemoteConnectError::into_cli_error),
            }
        }
    };
    tokio::select! {
        result = wait => result,
        _ = tokio::signal::ctrl_c() => Err(CliError::new(
            ErrorCode::ApprovalRequired,
            format!("Stopped waiting. {name} keeps the request until it expires."),
            format!("sigo computer connect {id}"),
        )),
    }
}

fn is_remote_update_available(remote_version: &str, local_version: &str) -> bool {
    match (
        sigo_release::SemVer::parse(remote_version),
        sigo_release::SemVer::parse(local_version),
    ) {
        (Ok(remote), Ok(local)) => remote < local,
        _ => false,
    }
}

async fn update_remote_async(
    selector: &str,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = load_computer_catalog(&state_dir).await?;
    let selected = select_computer(&catalog, Some(selector), "sigo computer update")?;
    if selected.computer.local {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Update this Computer with sigo update.",
            "sigo update",
        ));
    }
    let _ = require_generation(selected.generation.as_deref())?;
    crate::remote_computer::update_remote_computer(
        &state_dir,
        &catalog,
        selected,
        Duration::from_secs(16),
    )
    .await
    .map_err(RemoteConnectError::into_cli_error)?;

    let id = &selected.computer.id;
    let name = sanitize_computer_name(&selected.computer.name);
    let text = format!(
        "Signed update requested on {name}. Run sigo computer connect {id} to check its version."
    );
    output.result(
        &ComputerUpdateRecord {
            record_type: "computer_update",
            id,
        },
        &text,
    );
    Ok(())
}

async fn view_async(
    selector: Option<&str>,
    open: Option<OpenFlags>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = load_computer_catalog(&state_dir).await?;
    let selected = select_computer(&catalog, selector, "sigo computer view")?;
    let computer = &selected.computer;

    if let Some(flags) = open {
        let place = Place::Computer {
            environment_id: computer.id.clone(),
        };
        open_place(&place, &state_dir, Some(&catalog.service), flags)
            .await?
            .report(output);
        return Ok(());
    }

    let marks = format_marks(computer);
    let suffix = if marks.is_empty() {
        String::new()
    } else {
        format!(" ({marks})")
    };
    let text = [
        format!("{}{suffix}", sanitize_computer_name(&computer.name)),
        format!("  ID: {}", computer.id),
        format!("  Status: {}", format_connection(computer)),
        format!("  Linked: {}", computer.linked_at),
    ]
    .join("\n");
    output.result(
        &ComputerViewRecord {
            record_type: "computer_view",
            computer,
        },
        &text,
    );
    Ok(())
}

async fn mutate_computer(
    state_dir: &Path,
    catalog: &ComputerCatalog,
    selected: &CatalogEntry,
    action: EnvironmentMutationAction,
    new_name: Option<&str>,
) -> Result<(), CliError> {
    let computer = &selected.computer;
    let generation = require_generation(selected.generation.as_deref())?;

    // Match TS `runWithOfflineInstanceLock`: if the local Host daemon is stopped, acquire the
    // single-instance lock briefly so we know no daemon is starting concurrently.
    let lock_outcome = InstanceLock::acquire(state_dir, "cli").map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not access the local Computer state directory.",
            "sigo status",
        )
    })?;

    match lock_outcome {
        AcquireOutcome::Acquired(mut lock) => {
            if !computer.local || action == EnvironmentMutationAction::Unlink {
                lock.release();
                return Err(CliError::new(
                    ErrorCode::ComputerOffline,
                    "Start the local Computer service to request approval for this change.",
                    if computer.local {
                        "sigo daemon start or sigo unlink"
                    } else {
                        "sigo daemon start"
                    },
                ));
            }
            // Local offline rename: directly PATCH Service with If-Match while holding the offline lock.
            let client =
                ServiceClient::with_timeout(catalog.service.clone(), Duration::from_secs(15))
                    .map_err(|_| {
                        lock.release();
                        CliError::new(
                            ErrorCode::Failed,
                            "The Service could not complete the Computer request.",
                            "sigo computer list",
                        )
                    })?;
            let result = client
                .rename_environment(
                    catalog.bearer.expose_secret(),
                    &computer.id,
                    generation,
                    new_name.unwrap_or_default(),
                )
                .await;
            lock.release();
            result.map_err(|err| {
                CliError::from_domain(service_failure(err), FailureContext::ComputerRename)
            })
        }
        AcquireOutcome::Held(_) => {
            if catalog.link.is_none() {
                return Err(CliError::new(
                    ErrorCode::AccountMismatch,
                    "Link this Computer to the account before connecting to another Computer.",
                    "sigo computer link",
                ));
            }
            let client = LocalDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT)
                .await
                .map_err(|_| {
                    CliError::new(
                        ErrorCode::ComputerOffline,
                        "Could not confirm the request with the local Computer service.",
                        "sigo status",
                    )
                })?;
            let _hello = client
                .hello(
                    &current_app_version(),
                    vec!["computer".to_owned()],
                    LOCAL_RPC_TIMEOUT,
                )
                .await
                .map_err(map_local_rpc_err)?;
            let reply = client
                .mutate_environment(
                    &MutateEnvironmentRequest {
                        action: action as i32,
                        service_origin: catalog.service.as_str().to_owned(),
                        environment_id: computer.id.clone(),
                        generation: generation.to_owned(),
                        bearer: catalog.bearer.expose_secret().to_owned(),
                        name: new_name.unwrap_or_default().to_owned(),
                    },
                    LOCAL_RPC_TIMEOUT,
                )
                .await
                .map_err(map_local_rpc_err)?;
            client.close();

            match EnvironmentMutationOutcome::try_from(reply.outcome) {
                Ok(EnvironmentMutationOutcome::Renamed | EnvironmentMutationOutcome::Unlinked) => {
                    Ok(())
                }
                _ => Err(report_remote_mutation_error(
                    &reply.error_code,
                    &computer.id,
                )),
            }
        }
    }
}

fn map_local_rpc_err(err: LocalClientError) -> CliError {
    CliError::from_domain(local_client_failure(err), FailureContext::LocalComputer)
}

async fn rename_async(
    computer_or_name: &str,
    name: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let raw_name = name.unwrap_or(computer_or_name);
    let validated_name = validate_rename_input(raw_name)?;
    let selector = name.map(|_| computer_or_name);

    let state_dir = cli_state_dir();
    let catalog = load_computer_catalog(&state_dir).await?;
    let selected = select_computer(&catalog, selector, "sigo computer rename")?;
    mutate_computer(
        &state_dir,
        &catalog,
        selected,
        EnvironmentMutationAction::Rename,
        Some(&validated_name),
    )
    .await?;

    // The Service adds a number when another Computer has the name, so read what it is now. This
    // also updates the completion cache. The rename is done, so a failed read is not an error.
    let id = &selected.computer.id;
    let shown_name = load_computer_catalog(&state_dir)
        .await
        .ok()
        .and_then(|listed| {
            listed
                .entries
                .into_iter()
                .find(|entry| entry.computer.id == *id)
        })
        .map_or_else(|| validated_name.clone(), |entry| entry.computer.name);

    output.result(
        &ComputerRenameRecord {
            record_type: "computer_rename",
            id,
            name: &shown_name,
        },
        &rename_text(&selected.computer.name, &validated_name, &shown_name),
    );
    Ok(())
}

fn rename_text(previous: &str, requested: &str, shown: &str) -> String {
    let previous = sanitize_computer_name(previous);
    let shown = sanitize_computer_name(shown);
    let reason = if shown == requested {
        String::new()
    } else {
        format!(" because another Computer is named {requested}")
    };
    format!("Renamed {previous} to {shown}{reason}. Run sigo computer list to see your Computers.")
}

async fn computer_unlink_async(
    selector: Option<&str>,
    yes: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let mut catalog = load_computer_catalog(&state_dir).await?;
    let (selected_id, selected_name) = {
        let selected = select_computer(&catalog, selector, "sigo computer unlink")?;
        let display_name = sanitize_computer_name(&selected.computer.name);
        let cmd = format!("sigo computer unlink {}", selected.computer.id);
        confirm_change(
            yes,
            &format!("Unlink {display_name} from your account?"),
            &cmd,
        )?;
        mutate_computer(
            &state_dir,
            &catalog,
            selected,
            EnvironmentMutationAction::Unlink,
            None,
        )
        .await?;
        (selected.computer.id.clone(), display_name)
    };

    // Remove unlinked Computer from completion cache immediately.
    catalog.entries.retain(|e| e.computer.id != selected_id);
    write_catalog_completion_cache(
        &state_dir,
        catalog.completion_scope.as_ref(),
        &catalog.entries,
    );

    let text = format!(
        "Unlinked {selected_name} from your account. Run sigo computer list to see your Computers."
    );
    output.result(
        &ComputerUnlinkRecord {
            record_type: "computer_unlink",
            id: &selected_id,
        },
        &text,
    );
    Ok(())
}

enum DeviceSessionOutcome<T> {
    Completed(T),
    Denied,
    Expired,
}

fn show_device_code(output: &mut OutputWriter<'_>, code: &DeviceCode, action: &str) {
    // Whole minutes, rounding half up.
    let mins = (code.expires_in.saturating_add(30) / 60).max(1);
    output.progress(&format!(
        "Open the URL below on your phone or browser and confirm Device code {}{action}:\n{}\nWaiting for confirmation... (expires in {mins} min)",
        format_user_code(&code.user_code),
        code.verification_uri_complete
    ));
}

/// Runs RFC 8628 device authorization polling (`request_device_code` -> `poll_device_token`),
/// runs `operation(bearer)`, and always signs out the temporary session afterwards.
async fn with_device_session<T, F, Fut>(
    service: &ServiceOrigin,
    action_label: &str,
    output: &mut OutputWriter<'_>,
    operation: F,
) -> Result<DeviceSessionOutcome<T>, CliError>
where
    F: FnOnce(SecretString) -> Fut,
    Fut: Future<Output = Result<T, CliError>>,
{
    let client = ServiceClient::new(service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not contact the Service for Device code sign-in.",
            "sigo computer link",
        )
    })?;
    let code = client.request_device_code().await.map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not request a Device code. Check that the Service is reachable.",
            "sigo computer link",
        )
    })?;
    show_device_code(output, &code, action_label);

    let mut interval_ms = code.interval.saturating_mul(1000).max(500);
    let mut retry_after_ms: u64 = 0;
    let deadline = Instant::now() + Duration::from_secs(code.expires_in);

    let bearer = loop {
        let wait_ms = interval_ms.max(retry_after_ms);
        retry_after_ms = 0;
        let now = Instant::now();
        if now + Duration::from_millis(wait_ms) >= deadline {
            return Ok(DeviceSessionOutcome::Expired);
        }
        tokio::time::sleep(Duration::from_millis(wait_ms)).await;

        match client
            .poll_device_token(code.device_code.expose_secret())
            .await
        {
            Ok(DeviceTokenPoll::Token(token)) => break token,
            Ok(DeviceTokenPoll::AuthorizationPending) => {}
            Ok(DeviceTokenPoll::SlowDown) => {
                interval_ms = interval_ms.saturating_add(5_000);
            }
            Ok(DeviceTokenPoll::RateLimited {
                retry_after_ms: requested,
            }) => {
                if let Some(ms) = requested {
                    retry_after_ms = ms;
                } else {
                    interval_ms = interval_ms.saturating_add(5_000);
                }
            }
            Ok(DeviceTokenPoll::AccessDenied) => return Ok(DeviceSessionOutcome::Denied),
            Ok(DeviceTokenPoll::ExpiredToken) => return Ok(DeviceSessionOutcome::Expired),
            Err(_) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Device login failed. Check that the Service is reachable.",
                    "sigo computer link",
                ));
            }
        }
    };

    let result = operation(bearer.clone()).await;
    release_session_best_effort(service, bearer.expose_secret()).await;
    result.map(DeviceSessionOutcome::Completed)
}

async fn link_async(
    token: Option<SecretString>,
    token_stdin: bool,
    device_code: bool,
    replace: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let explicit_token = read_token_input(token, token_stdin, "sigo computer link")?;
    if device_code && explicit_token.is_some() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Choose either --device-code or --token.",
            "sigo computer link --help",
        ));
    }

    if device_code {
        let service = read_service_origin()?;
        let outcome = with_device_session(&service, "", output, |bearer| {
            let state_dir = state_dir.clone();
            let service = service.clone();
            async move {
                let client = ServiceClient::new(service.clone()).map_err(|_| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not link this computer. Check that the Service is reachable.",
                        "sigo computer link",
                    )
                })?;
                let session = client
                    .get_session(bearer.expose_secret())
                    .await
                    .ok()
                    .flatten()
                    .ok_or_else(|| {
                        CliError::new(
                            ErrorCode::Failed,
                            "Account session unavailable.",
                            "sigo computer link",
                        )
                    })?;
                link_or_replace(
                    &state_dir,
                    &service,
                    bearer.expose_secret(),
                    &session.user,
                    None,
                    replace,
                )
                .await
            }
        })
        .await?;

        return match outcome {
            DeviceSessionOutcome::Completed(account) => {
                finish_computer_link_output(&state_dir, &account, None, output).await
            }
            DeviceSessionOutcome::Denied => Err(CliError::new(
                ErrorCode::Failed,
                "Sign-in was denied. This computer was not linked to an account.",
                "sigo computer link",
            )),
            DeviceSessionOutcome::Expired => Err(CliError::new(
                ErrorCode::Failed,
                "Device code expired.",
                "sigo computer link",
            )),
        };
    }

    let env_token = std::env::var("SIGO_TOKEN").ok().map(SecretString::new);
    let (service, bearer, account, token_expires_at, stored_scope) = if explicit_token.is_none()
        && env_token.is_none()
    {
        let resolved = resolve_account(&state_dir, true).await?;
        let scope = if resolved.source == CredentialSource::Stored {
            resolved.receipt_id.map(|receipt_id| CompletionScope {
                service: resolved.service.as_str().to_owned(),
                account_id: resolved.account.id.clone(),
                receipt_id,
                local_link_at: None,
            })
        } else {
            None
        };
        (
            resolved.service,
            resolved.credential.bearer,
            resolved.account,
            None,
            scope,
        )
    } else {
        let raw = explicit_token
            .or(env_token)
            .unwrap_or_else(|| SecretString::new(String::new()));
        let service = read_service_origin()?;
        let cred = match parse_personal_access_token(raw.expose_secret()) {
            Ok(_) => ActiveCredential {
                kind: CredentialKind::PersonalAccessToken,
                bearer: raw,
            },
            Err(PersonalAccessTokenError::Malformed) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "This is not a Sigo personal access token. A token starts with sigo_pat_ and is 45 characters long; copy the whole token and try again.",
                    "sigo computer link --token",
                ));
            }
            Err(PersonalAccessTokenError::Checksum) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "This personal access token is mistyped (its checksum does not match). Copy the whole token again and retry.",
                    "sigo computer link --token",
                ));
            }
        };
        let client = ServiceClient::new(service.clone()).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not link this computer. Check that the Service is reachable.",
                "sigo computer link",
            )
        })?;
        let session = client
            .get_session(cred.bearer.expose_secret())
            .await
            .and_then(|session| session.ok_or(ServiceError::Unauthorized))
            .map_err(|err| {
                CliError::from_domain(
                    service_failure(err),
                    FailureContext::ComputerLink {
                        computer: "computer",
                    },
                )
            })?;
        let expires_at = session
            .personal_access_token
            .as_ref()
            .and_then(|p| p.expires_at);
        (service, cred.bearer, session.user, expires_at, None)
    };

    let linked_account = link_or_replace(
        &state_dir,
        &service,
        bearer.expose_secret(),
        &account,
        stored_scope,
        replace,
    )
    .await?;
    finish_computer_link_output(&state_dir, &linked_account, token_expires_at, output).await
}

const LINK_COMMAND: &str = "sigo computer link";

/// Links this computer. When another running link has its place in the Account, replaces that link
/// only with `replace` or after a confirmation in the terminal (ADR-0100).
async fn link_or_replace(
    state_dir: &Path,
    service: &ServiceOrigin,
    bearer: &str,
    account: &AccountUser,
    stored_scope: Option<CompletionScope>,
    replace: bool,
) -> Result<AccountUser, CliError> {
    let register = |replaces| {
        register_environment_link(
            state_dir,
            service,
            bearer,
            account,
            stored_scope.clone(),
            replaces,
        )
    };
    let LinkAttempt::ComputerActive(active) = register(None).await? else {
        return Ok(account.clone());
    };
    if !replace {
        confirm_replacement(&active)?;
    }
    match register(Some(active.generation)).await? {
        LinkAttempt::Linked => Ok(account.clone()),
        LinkAttempt::ComputerActive(_) => Err(CliError::new(
            ErrorCode::Failed,
            "The link of this computer changed in the meantime. Nothing was replaced.",
            LINK_COMMAND,
        )),
    }
}

fn confirm_replacement(active: &ActiveComputer) -> Result<(), CliError> {
    let name = sanitize_computer_name(&active.name);
    let explanation = format!(
        "This computer is already linked as {name}, by another Sigo that is running. Replacing it disconnects that Sigo from your account."
    );
    if !std::io::stdin().is_terminal() || !std::io::stderr().is_terminal() {
        return Err(CliError::new(
            ErrorCode::Usage,
            format!("{explanation} Nothing was changed."),
            format!("{LINK_COMMAND} --replace"),
        ));
    }
    if ask(&format!("{explanation}\nReplace it?")) {
        return Ok(());
    }
    Err(CliError::new(
        ErrorCode::Failed,
        "No changes made.",
        LINK_COMMAND,
    ))
}

enum LinkAttempt {
    Linked,
    ComputerActive(ActiveComputer),
}

async fn register_environment_link(
    state_dir: &Path,
    service: &ServiceOrigin,
    bearer: &str,
    account: &AccountUser,
    stored_scope: Option<CompletionScope>,
    replaces: Option<String>,
) -> Result<LinkAttempt, CliError> {
    let environment_id = load_or_create_environment_id(state_dir).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not initialize local computer identity.",
            "sigo computer link",
        )
    })?;
    let identity = load_or_create_relay_identity(state_dir).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not initialize local computer identity.",
            "sigo computer link",
        )
    })?;
    let origin = resolve_environment_origin(
        &EnvironmentStore::new(state_dir),
        service.as_str(),
        &account.id,
    )
    .map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not initialize local computer identity.",
            "sigo computer link",
        )
    })?;
    let proof_msg =
        environment_link_message(service.as_str(), &account.id, &environment_id, &origin);
    let proof = identity.sign_b64u(proof_msg.as_bytes()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not sign computer link proof.",
            "sigo computer link",
        )
    })?;

    let _lock = acquire_account_link_lock(state_dir).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Another account link operation is still running. Try again.",
            "sigo computer link",
        )
    })?;

    if let Some(current) = read_active_account_link(state_dir)
        && (current.service != service.as_str() || current.account_id != account.id)
    {
        return Err(CliError::new(
            ErrorCode::AccountMismatch,
            format!(
                "This computer is already linked to another account and was not moved to {}.",
                account.name
            ),
            "sigo unlink",
        ));
    }

    let cert = load_or_create_channel_key_certificate(state_dir, &environment_id, &identity)
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not prepare computer channel key.",
                "sigo computer link",
            )
        })?;

    let client = ServiceClient::new(service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not link this computer. Check that the Service is reachable.",
            "sigo computer link",
        )
    })?;
    let computer_name = default_environment_name(state_dir);
    let outcome = client
        .link_environment(
            bearer,
            &EnvironmentLinkRequest {
                environment_id: environment_id.clone(),
                public_key: identity.public_key_b64u().to_owned(),
                name: computer_name,
                proof,
                origin,
                channel_key_certificate: Some(cert),
                replaces,
            },
        )
        .await
        .map_err(|err| {
            CliError::from_domain(
                service_failure(err),
                FailureContext::ComputerLink {
                    computer: "Computer",
                },
            )
        })?;

    match outcome {
        EnvironmentLinkOutcome::Linked { .. } => {
            let display_name = if account.name.trim().is_empty() {
                account.email.as_str()
            } else {
                account.name.as_str()
            };
            save_local_account_link(state_dir, service.as_str(), &account.id, Some(display_name))
                .map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not save local account link.",
                    "sigo status",
                )
            })?;

            // Best-effort refresh of offline completion cache if signed in with a stored credential.
            if let Some(scope) = stored_scope
                && let Ok(envs) = client.list_environments(bearer).await
            {
                let entries: Vec<CatalogEntry> = envs
                    .environments
                    .into_iter()
                    .map(|env| convert_environment(env, Some(&environment_id)))
                    .collect();
                write_catalog_completion_cache(state_dir, Some(&scope), &entries);
            }

            Ok(LinkAttempt::Linked)
        }
        EnvironmentLinkOutcome::ComputerActive { computer } => {
            Ok(LinkAttempt::ComputerActive(computer))
        }
        EnvironmentLinkOutcome::QuotaReached { quota } => Err(CliError::new(
            ErrorCode::Failed,
            format!(
                "Account {} has reached its computer limit ({quota} / {quota}). This computer was not linked. Phones and browsers do not count toward the limit.",
                account.name
            ),
            "Remove a computer from My computers, then run sigo computer link",
        )),
        EnvironmentLinkOutcome::EnvironmentTaken {
            reason: Some(EnvironmentTakenReason::KeyChanged),
        } => Err(CliError::new(
            ErrorCode::Failed,
            format!(
                "Account {} still has an old record of this computer with a different key.",
                account.name
            ),
            "Remove it from My computers, then run sigo computer link",
        )),
        EnvironmentLinkOutcome::EnvironmentTaken { .. } => Err(CliError::new(
            ErrorCode::AccountMismatch,
            format!(
                "This computer is already linked to another account and was not moved to {}.",
                account.name
            ),
            "sigo unlink",
        )),
        EnvironmentLinkOutcome::UnlinkPending | EnvironmentLinkOutcome::LinkPending => {
            Err(CliError::new(
                ErrorCode::Failed,
                "Could not link this Computer. Check that the Service is reachable.",
                "sigo computer link",
            ))
        }
    }
}

async fn finish_computer_link_output(
    state_dir: &Path,
    account: &AccountUser,
    token_expires_at: Option<i64>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    notify_daemon_refresh_link_best_effort(state_dir).await;

    if let Some(days) = personal_access_token_expiry_warning(token_expires_at, SystemClock.now().0)
    {
        let unit = if days == 1 { "day" } else { "days" };
        let date_suffix = token_expires_at
            .map(|ms| format!(" ({})", &format_iso_utc_ms(ms)[..10]))
            .unwrap_or_default();
        output.progress(&format!(
            "Warning: this personal access token expires in {days} {unit}{date_suffix}. This computer stays linked, but scripts using the token will stop working. Create a new token before then."
        ));
    }
    let text = format!(
        "This computer is linked to account {} ({}). Run sigo status to check the link.",
        account.name, account.email
    );
    output.result(
        &ComputerLinkRecord {
            record_type: "computer_link",
            account: AccountSummary::from(account),
        },
        &text,
    );
    Ok(())
}

async fn unlink_async(yes: bool, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    enum LocalUnlinkStep {
        Unlinked,
        WrongAccount,
        LinkChanged,
    }

    let state_dir = cli_state_dir();
    let link = read_local_account_link(&state_dir);
    let Some(link) = link.filter(|l| l.ended.is_none()) else {
        output.result(
            &UnlinkRecord {
                record_type: "unlink",
            },
            "This computer is unlinked. Run sigo device list to manage trusted devices.",
        );
        return Ok(());
    };

    confirm_change(yes, "Unlink this computer from its account?", "sigo unlink")?;

    let service = ServiceOrigin::parse(&link.service).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm this computer's account link.",
            "sigo status",
        )
    })?;
    let environment_id = load_or_create_environment_id(&state_dir).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm this computer's account link.",
            "sigo status",
        )
    })?;

    let client = ServiceClient::new(service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not confirm this computer's account link.",
            "sigo status",
        )
    })?;
    let status = client
        .environment_link_status(&EnvironmentLinkStatusRequest {
            environment_id: environment_id.clone(),
            account_id: link.account_id.clone(),
            include_active: Some(true),
            public_key: None,
        })
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not confirm this computer's account link.",
                "sigo status",
            )
        })?;

    if !status.linked {
        let _lock = acquire_account_link_lock(&state_dir).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not confirm this computer's account link.",
                "sigo status",
            )
        })?;
        let current = read_local_account_link(&state_dir);
        let matches = current.as_ref().is_some_and(|c| {
            c.service == link.service
                && c.account_id == link.account_id
                && c.linked_at == link.linked_at
        });
        if !matches {
            return Err(CliError::new(
                ErrorCode::Failed,
                "This computer's account link changed. Run sigo unlink again to confirm the new link.",
                "sigo unlink",
            ));
        }
        let _ = mark_local_account_link_ended(&state_dir, &link, EndedLink::now(LinkEnd::Unlinked));
        notify_daemon_refresh_link_best_effort(&state_dir).await;
        output.result(
            &UnlinkRecord {
                record_type: "unlink",
            },
            "This computer is unlinked. Run sigo device list to manage trusted devices.",
        );
        return Ok(());
    }

    let Some(generation) = status.generation else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not confirm this computer's account link.",
            "sigo status",
        ));
    };

    let step = with_device_session(&service, " to unlink this computer", output, |bearer| {
        let state_dir = state_dir.clone();
        let service = service.clone();
        let link = link.clone();
        let environment_id = environment_id.clone();
        let generation = generation.clone();
        async move {
            let client = ServiceClient::new(service).map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not confirm this computer's account link.",
                    "sigo status",
                )
            })?;
            let session = client
                .get_session(bearer.expose_secret())
                .await
                .ok()
                .flatten()
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not confirm this computer's account link.",
                        "sigo status",
                    )
                })?;
            if session.user.id != link.account_id {
                return Ok(LocalUnlinkStep::WrongAccount);
            }
            let _lock = acquire_account_link_lock(&state_dir).map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not confirm this computer's account link.",
                    "sigo status",
                )
            })?;
            let current = read_local_account_link(&state_dir);
            let Some(current) =
                current.filter(|c| c.service == link.service && c.account_id == link.account_id)
            else {
                return Ok(LocalUnlinkStep::LinkChanged);
            };
            match client
                .unlink_environment(bearer.expose_secret(), &environment_id, &generation)
                .await
            {
                Ok(()) => {
                    let _ = mark_local_account_link_ended(
                        &state_dir,
                        &current,
                        EndedLink::now(LinkEnd::Unlinked),
                    );
                    Ok(LocalUnlinkStep::Unlinked)
                }
                Err(ServiceError::PreconditionFailed) => Ok(LocalUnlinkStep::LinkChanged),
                Err(_) => Err(CliError::new(
                    ErrorCode::Failed,
                    "Could not confirm this computer's account link.",
                    "sigo status",
                )),
            }
        }
    })
    .await?;

    match step {
        DeviceSessionOutcome::Completed(LocalUnlinkStep::Unlinked) => {
            notify_daemon_refresh_link_best_effort(&state_dir).await;
            output.result(
                &UnlinkRecord {
                    record_type: "unlink",
                },
                "This computer is unlinked. Run sigo device list to manage trusted devices.",
            );
            Ok(())
        }
        DeviceSessionOutcome::Completed(LocalUnlinkStep::WrongAccount) => Err(CliError::new(
            ErrorCode::AccountMismatch,
            "Sign in with the account linked to this computer and run sigo unlink again.",
            "sigo unlink",
        )),
        DeviceSessionOutcome::Completed(LocalUnlinkStep::LinkChanged) => Err(CliError::new(
            ErrorCode::Failed,
            "This computer's account link changed. Run sigo unlink again to confirm the new link.",
            "sigo unlink",
        )),
        DeviceSessionOutcome::Denied => Err(CliError::new(
            ErrorCode::Failed,
            "Unlinking was denied.",
            "sigo unlink",
        )),
        DeviceSessionOutcome::Expired => Err(CliError::new(
            ErrorCode::Failed,
            "Device code expired.",
            "sigo unlink",
        )),
    }
}

async fn device_list_async(
    computer_ref: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let is_remote = if let Some(ref_str) = computer_ref {
        let catalog = load_computer_catalog(&state_dir).await?;
        let selected = select_computer(&catalog, Some(ref_str), "sigo device list")?;
        if selected.computer.local {
            false
        } else {
            if catalog.link.is_none() {
                return Err(CliError::new(
                    ErrorCode::AccountMismatch,
                    "Link this Computer to the account before connecting to another Computer.",
                    "sigo computer link",
                ));
            }
            true
        }
    } else {
        false
    };

    if is_remote {
        // Remote device listing routes through the local Computer service; report computer_offline
        // when the local daemon is not running (matches `apps/cli/src/computer-remote.ts`).
        let client = LocalDaemonClient::connect(&state_dir, LOCAL_RPC_TIMEOUT)
            .await
            .map_err(|_| {
                CliError::new(
                    ErrorCode::ComputerOffline,
                    "Could not confirm the request with the local Computer service.",
                    "sigo status",
                )
            })?;
        client.close();
        return Err(CliError::new(
            ErrorCode::Failed,
            "Remote device listing over Relay is not yet implemented in the Rust CLI.",
            "sigo device list",
        ));
    }

    let snapshot = query_local_devices(&state_dir).await?;
    let policy = if snapshot.policy.is_empty() {
        "approve"
    } else {
        snapshot.policy.as_str()
    };
    let devices: Vec<DeviceJson> = snapshot
        .devices
        .into_iter()
        .map(|d| DeviceJson {
            id: d.id,
            name: (!d.name.is_empty()).then_some(d.name),
            kind: (!d.kind.is_empty()).then_some(d.kind),
            added_via: d.added_via,
            added_at: d.has_added_at.then_some(d.added_at_ms),
            last_active_at: d.has_last_active_at.then_some(d.last_active_at_ms),
            confirmed: d.confirmed,
        })
        .collect();
    let pending: Vec<PendingJson> = snapshot
        .approvals
        .into_iter()
        .map(|p| PendingJson {
            device_id: p.device_id,
            name: (!p.name.is_empty()).then_some(p.name),
            kind: (!p.kind.is_empty()).then_some(p.kind),
            code: p.code,
            expires_at: p.expires_at_ms,
        })
        .collect();
    let revoked: Vec<RevokedJson> = snapshot
        .revoked
        .into_iter()
        .map(|r| RevokedJson {
            id: r.id,
            revoked_at: r.revoked_at_ms,
        })
        .collect();

    let policy_label = if policy == "approve" { "on" } else { "off" };
    let mut lines = vec![format!(
        "New-device approval: {policy_label} (sigo device approval on|off)"
    )];
    if devices.is_empty() {
        lines.push(
            "No devices can access this computer yet. Devices signed in to the same account will appear here after opening this computer.".to_owned(),
        );
    } else {
        lines.push(format!(
            "Devices that can access this computer ({}):",
            devices.len()
        ));
    }
    let text = lines.join("\n");
    output.result(
        &DeviceListRecord {
            record_type: "devices",
            policy,
            devices,
            pending,
            revoked,
        },
        &text,
    );
    Ok(())
}

async fn query_local_devices(state_dir: &Path) -> Result<ListOwnerDevicesResponse, CliError> {
    if let Ok(client) = LocalDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT).await {
        let _ = client
            .hello(
                &current_app_version(),
                vec!["computer".to_owned()],
                LOCAL_RPC_TIMEOUT,
            )
            .await;
        if let Ok(resp) = client.list_owner_devices(LOCAL_RPC_TIMEOUT).await {
            client.close();
            return Ok(resp);
        }
        client.close();
    }
    Ok(crate::device::offline_owner_devices(state_dir))
}

/// Validates `--computer <ref>` for `sigo device *`, rejecting remote Computers with the
/// ADR-0063 error codes (`computer_offline` / `remote_write_disabled` / `account_mismatch`).
pub(crate) async fn validate_local_device_computer(
    state_dir: &Path,
    ref_str: &str,
    action: &str,
) -> Result<(), CliError> {
    let catalog = load_computer_catalog(state_dir).await?;
    let selected = select_computer(&catalog, Some(ref_str), &format!("sigo device {action}"))?;
    if selected.computer.local {
        return Ok(());
    }
    if action == "list" {
        if catalog.link.is_none() {
            return Err(CliError::new(
                ErrorCode::AccountMismatch,
                "Link this Computer to the account before connecting to another Computer.",
                "sigo computer link",
            ));
        }
        let client = LocalDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT)
            .await
            .map_err(|_| {
                CliError::new(
                    ErrorCode::ComputerOffline,
                    "Could not confirm the request with the local Computer service.",
                    "sigo status",
                )
            })?;
        client.close();
        return Err(CliError::new(
            ErrorCode::Failed,
            "Remote device listing over Relay is not yet implemented in the Rust CLI.",
            "sigo device list",
        ));
    }
    if std::env::var("SIGO_ALLOW_REMOTE_WRITES").as_deref() != Ok("1") {
        return Err(CliError::new(
            ErrorCode::RemoteWriteDisabled,
            "Cross-Computer writes are disabled.",
            "Run the command on the selected Computer.",
        ));
    }
    Err(CliError::new(
        ErrorCode::Failed,
        "Device management requires access to the selected Computer.",
        format!(
            "Run sigo device {action} on {}.",
            sanitize_computer_name(&selected.computer.name)
        ),
    ))
}

async fn device_change_async(action: &str, computer_ref: Option<&str>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    if let Some(ref_str) = computer_ref {
        let catalog = load_computer_catalog(&state_dir).await?;
        let selected = select_computer(&catalog, Some(ref_str), &format!("sigo device {action}"))?;
        if !selected.computer.local {
            if std::env::var("SIGO_ALLOW_REMOTE_WRITES").as_deref() != Ok("1") {
                return Err(CliError::new(
                    ErrorCode::RemoteWriteDisabled,
                    "Cross-Computer writes are disabled.",
                    "Run the command on the selected Computer.",
                ));
            }
            return Err(CliError::new(
                ErrorCode::Failed,
                "Device management requires access to the selected Computer.",
                format!(
                    "Run sigo device {action} on {}.",
                    sanitize_computer_name(&selected.computer.name)
                ),
            ));
        }
    }
    Err(CliError::new(
        ErrorCode::Failed,
        "Local device management mutations are not yet implemented in the Rust CLI.",
        "sigo device list",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rename_says_which_name_the_computer_got_and_why() {
        assert_eq!(
            rename_text("Mac", "Studio", "Studio"),
            "Renamed Mac to Studio. Run sigo computer list to see your Computers."
        );
        assert_eq!(
            rename_text("Mac", "Studio", "Studio 2"),
            "Renamed Mac to Studio 2 because another Computer is named Studio. Run sigo computer list to see your Computers."
        );
    }

    fn sample_catalog() -> ComputerCatalog {
        ComputerCatalog {
            service: ServiceOrigin::parse("http://127.0.0.1:8787").unwrap(),
            bearer: "tok".to_owned().into(),
            completion_scope: None,
            link: None,
            quota: 3,
            entries: vec![
                CatalogEntry {
                    generation: Some("gen-1".to_owned()),
                    computer: ComputerView {
                        id: "11111111-1111-1111-1111-111111111111".to_owned(),
                        name: "Studio".to_owned(),
                        local: true,
                        online: true,
                        latency_ms: Some(12),
                        linked_at: "2026-01-01T00:00:00.000Z".to_owned(),
                        last_seen_at: Some("2026-01-01T00:00:00.000Z".to_owned()),
                        development: false,
                    },
                },
                CatalogEntry {
                    generation: Some("gen-2".to_owned()),
                    computer: ComputerView {
                        id: "22222222-2222-2222-2222-222222222222".to_owned(),
                        name: "Studio Mini".to_owned(),
                        local: false,
                        online: false,
                        latency_ms: None,
                        linked_at: "2026-01-02T00:00:00.000Z".to_owned(),
                        last_seen_at: None,
                        development: true,
                    },
                },
            ],
        }
    }

    #[test]
    fn resolves_computer_reference_exact_prefix_and_ambiguity() {
        let cat = sample_catalog();
        assert_eq!(
            select_computer(&cat, None, "sigo computer view")
                .unwrap()
                .computer
                .name,
            "Studio"
        );
        assert_eq!(
            select_computer(&cat, Some("studio m"), "sigo computer view")
                .unwrap()
                .computer
                .name,
            "Studio Mini"
        );
        let ambig = select_computer(&cat, Some("stu"), "sigo computer view")
            .err()
            .unwrap();
        assert_eq!(ambig.code, ErrorCode::Usage);
        assert!(ambig.message.contains("Studio Mini"));
        assert!(ambig.message.contains("Studio"));
    }

    #[test]
    fn validates_rename_input_bounds_and_control_chars() {
        assert_eq!(validate_rename_input("  Build Box  ").unwrap(), "Build Box");
        assert!(validate_rename_input("   ").is_err());
        assert!(validate_rename_input("bad\nline").is_err());
        assert!(validate_rename_input(&"a".repeat(65)).is_err());
        assert_eq!(validate_rename_input(&"a".repeat(64)).unwrap().len(), 64);
    }

    #[test]
    fn detects_older_remote_computer_version_for_update_hint() {
        assert!(is_remote_update_available("1.0.0", "1.1.0"));
        assert!(!is_remote_update_available("1.1.0", "1.1.0"));
        assert!(!is_remote_update_available("1.2.0", "1.1.0"));
        assert!(!is_remote_update_available("invalid", "1.1.0"));
    }

    #[test]
    fn completion_cache_roundtrip_serves_computers_synchronously() {
        let dir = std::path::PathBuf::from("/tmp").join(format!(
            "sigo-comp-cache-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let receipt = uuid::Uuid::new_v4().to_string();
        let service = std::env::var("SIGO_SERVICE_ORIGIN")
            .unwrap_or_else(|_| "https://api.sigo.sh".to_owned());
        crate::completion::publish_completion_scope(&dir, &service, "acct-1", &receipt);
        let scope = CompletionScope {
            service: service.clone(),
            account_id: "acct-1".to_owned(),
            receipt_id: receipt,
            local_link_at: None,
        };
        save_completion_computers(
            &dir,
            &scope,
            &[
                CachedComputer {
                    id: "11111111-1111-1111-1111-111111111111".to_owned(),
                    name: "Studio".to_owned(),
                    generation: Some("gen-1".to_owned()),
                    local: true,
                },
                CachedComputer {
                    id: "22222222-2222-2222-2222-222222222222".to_owned(),
                    name: "Studio Mini".to_owned(),
                    generation: Some("gen-2".to_owned()),
                    local: false,
                },
            ],
            1_700_000_000_000,
        );

        let cache_dir = dir.join("cli-cache");
        assert!(cache_dir.is_dir());

        if std::env::var_os("SIGO_TOKEN").is_none() {
            let args: Vec<String> = vec![
                "zsh".to_owned(),
                "computer".to_owned(),
                "view".to_owned(),
                "Stu".to_owned(),
            ];
            let mut out: Vec<u8> = Vec::new();
            let code = crate::completion::run_in_state_dir(&dir, &args, &mut out);
            assert_eq!(code, 0);
            let rendered = String::from_utf8(out).unwrap();
            assert!(rendered.contains("Studio\tStudio"), "got: {rendered:?}");
            assert!(
                rendered.contains("Studio Mini\tStudio Mini"),
                "got: {rendered:?}"
            );
        }

        crate::completion::clear_completion_scope(&dir, &service);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_origin_marks_a_development_environment_and_its_name_does_not() {
        let environment = |origin: &str| {
            let json = format!(
                r#"{{"id":"env","name":"MacBook Pro (main)","publicKey":"key","linkedAt":0,"online":true{origin}}}"#
            );
            let environment = serde_json::from_str(&json).expect("environment");
            convert_environment(environment, None).computer
        };
        let development = environment(
            r#","origin":{"kind":"development","hostKey":"host","label":"MacBook Pro (main)"}"#,
        );
        assert_eq!(format_marks(&development), "Development");
        assert!(
            serde_json::to_string(&development)
                .expect("json")
                .contains(r#""development":true"#)
        );
        assert_eq!(format_marks(&environment("")), "");
        assert_eq!(
            format_marks(&environment(
                r#","origin":{"kind":"installed","hostKey":"host"}"#
            )),
            ""
        );
    }
}
