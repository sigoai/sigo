use super::{
    AccountSummary, ActiveComputer, ActiveCredential, CatalogEntry, CliError, Clock,
    CompletionScope, CredentialKind, CredentialSource, DeviceSessionOutcome,
    EnvironmentLinkOutcome, EnvironmentLinkRequest, EnvironmentStore, EnvironmentTakenReason,
    ErrorCode, FailureContext, IsTerminal, OutputWriter, Path, PersonalAccessTokenError,
    ResolvedUser, SecretString, Serialize, ServiceClient, ServiceError, ServiceOrigin, SystemClock,
    acquire_account_link_lock, ask, cli_state_dir, convert_environment, default_environment_name,
    environment_link_message, format_iso_utc_ms, load_or_create_channel_key_certificate,
    load_or_create_environment_id, load_or_create_relay_identity,
    notify_daemon_refresh_link_best_effort, parse_personal_access_token,
    personal_access_token_expiry_warning, read_active_account_link, read_service_origin,
    read_token_input, resolve_account, resolve_environment_origin, sanitize_computer_name,
    save_local_account_link, service_failure, with_device_session, write_catalog_completion_cache,
};

#[derive(Serialize)]
struct ComputerLinkRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    account: AccountSummary<'a>,
}

pub async fn run_link(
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
                    &ResolvedUser::from(session.user),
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
        (
            service,
            cred.bearer,
            ResolvedUser::from(session.user),
            expires_at,
            None,
        )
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
    account: &ResolvedUser,
    stored_scope: Option<CompletionScope>,
    replace: bool,
) -> Result<ResolvedUser, CliError> {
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
    account: &ResolvedUser,
    stored_scope: Option<CompletionScope>,
    replaces: Option<String>,
) -> Result<LinkAttempt, CliError> {
    let environment_id = load_or_create_environment_id(state_dir)
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not initialize local computer identity.",
                "sigo computer link",
            )
        })?;
    let identity = load_or_create_relay_identity(state_dir)
        .await
        .map_err(|_| {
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
    .await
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

    let _lock = acquire_account_link_lock(state_dir).await.map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Another account link operation is still running. Try again.",
            "sigo computer link",
        )
    })?;

    if let Some(current) = read_active_account_link(state_dir).await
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
        .await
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
                .await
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
            "Remove a computer in Settings > Devices, then run sigo computer link",
        )),
        EnvironmentLinkOutcome::EnvironmentTaken {
            reason: Some(EnvironmentTakenReason::KeyChanged),
        } => Err(CliError::new(
            ErrorCode::Failed,
            format!(
                "Account {} still has an old record of this computer with a different key.",
                account.name
            ),
            "Remove it in Settings > Devices, then run sigo computer link",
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
    account: &ResolvedUser,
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
