use super::{
    APPROVAL_POLL_INTERVAL, CatalogEntry, CliError, ComputerCatalog, Duration, EnvironmentId,
    ErrorCode, IsTerminal, OutputWriter, Path, REMOTE_CONNECT_TIMEOUT, RemoteConnectError,
    RemoteConnectInfo, Serialize, cli_state_dir, connect_remote_computer, current_app_version,
    load_computer_catalog, require_generation, sanitize_computer_name, select_computer,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ComputerConnectRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a EnvironmentId,
    version: &'a str,
    update_available: bool,
}

#[derive(Serialize)]
struct ComputerUpdateRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a EnvironmentId,
}

pub async fn run_connect(selector: &str, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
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

pub(super) fn is_remote_update_available(remote_version: &str, local_version: &str) -> bool {
    match (
        sigo_release::SemVer::parse(remote_version),
        sigo_release::SemVer::parse(local_version),
    ) {
        (Ok(remote), Ok(local)) => remote < local,
        _ => false,
    }
}

pub async fn run_update_remote(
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
