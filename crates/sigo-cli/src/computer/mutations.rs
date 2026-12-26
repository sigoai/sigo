use super::{
    AcquireOutcome, CatalogEntry, CliDaemonClient, CliError, ComputerCatalog, Duration,
    EnvironmentId, EnvironmentMutationAction, EnvironmentMutationOutcome, ErrorCode,
    FailureContext, InstanceLock, LOCAL_RPC_TIMEOUT, LocalClientError, MAX_COMPUTER_NAME_CHARS,
    MutateEnvironmentRequest, OutputWriter, Path, Serialize, ServiceClient, cli_state_dir,
    confirm_change, current_app_version, is_control_char, load_computer_catalog,
    local_client_failure, reported_failure, require_generation, sanitize_computer_name,
    select_computer, service_failure, write_catalog_completion_cache,
};

#[derive(Serialize)]
struct ComputerRenameRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a EnvironmentId,
    name: &'a str,
}

#[derive(Serialize)]
struct ComputerUnlinkRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a EnvironmentId,
}

pub(super) fn validate_rename_input(raw: &str) -> Result<String, CliError> {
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

fn report_remote_mutation_error(code: &str, id: &EnvironmentId) -> CliError {
    CliError::from_domain(
        reported_failure(code),
        FailureContext::RemoteMutation { computer_id: id },
    )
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
            let client = CliDaemonClient::connect(state_dir, LOCAL_RPC_TIMEOUT)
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
                        environment_id: computer.id.to_string(),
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

pub async fn run_rename(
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

pub(super) fn rename_text(previous: &str, requested: &str, shown: &str) -> String {
    let previous = sanitize_computer_name(previous);
    let shown = sanitize_computer_name(shown);
    let reason = if shown == requested {
        String::new()
    } else {
        format!(" because another Computer is named {requested}")
    };
    format!("Renamed {previous} to {shown}{reason}. Run sigo computer list to see your Computers.")
}

pub async fn run_computer_unlink(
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
