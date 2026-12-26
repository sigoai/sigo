//! CLI Computer commands (`sigo computer list/view/link/rename/unlink`), `sigo unlink`,
//! and Computer-scoped routing for `sigo device *` (ADR-0063, ADR-0072).

use sigo_types::id::{DeviceId, EnvironmentId};
use sigo_types::secret::SecretString;
use std::io::{BufRead, IsTerminal};
use std::{
    path::Path,
    time::{Duration, Instant},
};

use crate::daemon_rpc::CliDaemonClient;
use crate::workspace::sanitize_display as sanitize_computer_name;
use serde::Serialize;
use sigo_daemon_client::LocalClientError;
use sigo_environment_store::{
    EndedLink, EnvironmentStore, LinkEnd, default_environment_name, resolve_environment_origin,
};
use sigo_protocol::access::v1::ListOwnerDevicesResponse;
use sigo_protocol::environment::v1::{
    EnvironmentMutationAction, EnvironmentMutationOutcome, MutateEnvironmentRequest,
};
use sigo_records::WireId;
use sigo_records::reference::is_reference_control_char as is_control_char;
use sigo_service_client::environment_link_message;
use sigo_service_client::{
    ActiveComputer, EnvironmentLinkOutcome, EnvironmentLinkRequest, EnvironmentLinkStatusRequest,
    EnvironmentTakenReason,
};
use sigo_service_client::{DeviceCode, DeviceTokenPoll, format_user_code};
use sigo_service_client::{
    PersonalAccessTokenError, parse_personal_access_token, personal_access_token_expiry_warning,
};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::{AcquireOutcome, InstanceLock};
use sigo_types::time::{Clock, SystemClock};

use crate::account::{
    AccountSummary, ActiveCredential, CredentialSource, ResolvedUser, check_local_account,
    read_service_origin, read_token_input, release_session_best_effort, resolve_account,
};
use crate::codes::ErrorCode;
use crate::completion::CompletionScope;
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

mod devices;
mod link;
mod mutations;
mod remote;
mod session;
mod unlink;
pub(crate) use devices::validate_local_device_computer;
pub use devices::{run_device_change, run_device_list};
pub use link::run_link;
#[cfg(test)]
use mutations::{rename_text, validate_rename_input};
pub use mutations::{run_computer_unlink, run_rename};
#[cfg(test)]
use remote::is_remote_update_available;
pub use remote::{run_connect, run_update_remote};
use session::{DeviceSessionOutcome, with_device_session};
pub use unlink::run_unlink;
mod catalog;
use catalog::{convert_environment, write_catalog_completion_cache};

const LOCAL_RPC_TIMEOUT: Duration = Duration::from_secs(16);
const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(16);
/// Each poll also checks the account link with the Service.
const APPROVAL_POLL_INTERVAL: Duration = Duration::from_secs(3);
const REFRESH_LINK_TIMEOUT: Duration = Duration::from_millis(800);
const MAX_COMPUTER_NAME_CHARS: usize = 64;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ComputerView {
    pub(crate) id: EnvironmentId,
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

pub(crate) async fn load_computer_catalog(state_dir: &Path) -> Result<ComputerCatalog, CliError> {
    let resolved = resolve_account(state_dir, false).await?;
    let link = check_local_account(state_dir, &resolved.service, &resolved.account.id).await?;
    let local_id = if link.is_some() {
        read_environment_id_if_exists(state_dir).await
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
        .map(|env| convert_environment(env, local_id.as_ref()))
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

mod selector;
use selector::decode_computer_selector;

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
            .map(|e| e.computer.id.to_string()),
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
        let rank = if entry.computer.id.as_str() == value {
            3
        } else if entry.computer.name.to_lowercase() == lower {
            2
        } else {
            u8::from(
                entry
                    .computer
                    .id
                    .as_str()
                    .to_lowercase()
                    .starts_with(&lower)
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

async fn notify_daemon_refresh_link_best_effort(state_dir: &Path) {
    if let Ok(client) = CliDaemonClient::connect(state_dir, REFRESH_LINK_TIMEOUT).await {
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

pub async fn run_list(output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let catalog = load_computer_catalog(&state_dir).await?;
    let computers: Vec<ComputerView> = catalog.entries.into_iter().map(|e| e.computer).collect();
    let rows: Vec<[String; 4]> = computers
        .iter()
        .map(|c| {
            [
                sanitize_computer_name(&c.name),
                c.id.to_string(),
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

pub async fn run_view(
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::completion::{CachedComputer, save_completion_computers};
    use sigo_types::id::AccountId;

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
                        id: EnvironmentId::from_static("11111111-1111-1111-1111-111111111111"),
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
                        id: EnvironmentId::from_static("22222222-2222-2222-2222-222222222222"),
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
        let receipt = uuid::Uuid::new_v4().to_string().parse().unwrap();
        let service = std::env::var("SIGO_SERVICE_ORIGIN")
            .unwrap_or_else(|_| "https://api.sigo.sh".to_owned());
        crate::completion::publish_completion_scope(
            &dir,
            &service,
            &AccountId::from_static("acct-1"),
            &receipt,
        );
        let scope = CompletionScope {
            service: service.clone(),
            account_id: AccountId::from_static("acct-1"),
            receipt_id: receipt,
            local_link_at: None,
        };
        save_completion_computers(
            &dir,
            &scope,
            &[
                CachedComputer {
                    id: EnvironmentId::from_static("11111111-1111-1111-1111-111111111111"),
                    name: "Studio".to_owned(),
                    generation: Some("gen-1".to_owned()),
                    local: true,
                },
                CachedComputer {
                    id: EnvironmentId::from_static("22222222-2222-2222-2222-222222222222"),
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
