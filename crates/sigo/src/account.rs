//! CLI account commands: `sigo login`, `sigo whoami`, `sigo logout`, and `sigo computer link`.

use std::io::{BufRead, IsTerminal};
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use sigo_service_client::account::{AccountSession, AccountUser};
use sigo_service_client::environments::{
    EnvironmentLinkOutcome, EnvironmentLinkRequest, EnvironmentTakenReason,
};
use sigo_service_client::pat::{
    PersonalAccessTokenError, parse_personal_access_token, personal_access_token_expiry_warning,
};
use sigo_service_client::signing::environment_link_message;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use uuid::Uuid;

use crate::browser_sign_in::browser_sign_in;
use crate::codes::{ErrorCode, ExitCode};
use crate::credential_store::{
    AccountCredentialStore, CredentialKind, FALLBACK_WARNING, KeychainError,
    StoredAccountCredential, WriteStorageMode,
};
use crate::local_state::{
    acquire_account_link_lock, cli_state_dir, forget_local_replica_best_effort,
    load_or_create_channel_key_certificate, load_or_create_environment_id,
    load_or_create_relay_identity, now_unix_ms, read_active_account_link, resolve_computer_name,
    save_local_account_link,
};
use crate::output::{CliError, OutputWriter};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum CredentialSource {
    Stored,
    Environment,
}

#[derive(Serialize)]
struct AccountSummary<'a> {
    id: &'a str,
    name: &'a str,
    email: &'a str,
}

impl<'a> From<&'a AccountUser> for AccountSummary<'a> {
    fn from(user: &'a AccountUser) -> Self {
        Self {
            id: &user.id,
            name: &user.name,
            email: &user.email,
        }
    }
}

#[derive(Serialize)]
struct LoginRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    account: AccountSummary<'a>,
}

#[derive(Serialize)]
struct WhoamiRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    account: AccountSummary<'a>,
    service: &'a str,
    source: CredentialSource,
}

#[derive(Serialize)]
struct LogoutRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
}

#[derive(Serialize)]
struct ComputerLinkRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    account: AccountSummary<'a>,
}

struct ActiveCredential {
    kind: CredentialKind,
    bearer: String,
}

pub(crate) struct ResolvedAccount {
    pub service: ServiceOrigin,
    pub bearer: String,
    pub user: AccountUser,
}

struct AccountResolution {
    service: ServiceOrigin,
    credential: ActiveCredential,
    account: AccountUser,
    source: CredentialSource,
}

fn build_runtime() -> Result<tokio::runtime::Runtime, CliError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not initialize async runtime.",
                "sigo --help",
            )
        })
}

pub(crate) fn read_service_origin() -> Result<ServiceOrigin, CliError> {
    ServiceOrigin::from_env().map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "SIGO_SERVICE_ORIGIN must be a Service origin.",
            "sigo login --help",
        )
    })
}

fn validate_pat(raw: &str, next: &str) -> Result<ActiveCredential, CliError> {
    match parse_personal_access_token(raw) {
        Ok(_) => Ok(ActiveCredential {
            kind: CredentialKind::PersonalAccessToken,
            bearer: raw.to_owned(),
        }),
        Err(PersonalAccessTokenError::Malformed) => Err(CliError::new(
            ErrorCode::Failed,
            "This is not a Sigo personal access token. Copy the complete token.",
            next,
        )),
        Err(PersonalAccessTokenError::Checksum) => Err(CliError::new(
            ErrorCode::Failed,
            "This personal access token is mistyped (its checksum does not match).",
            next,
        )),
    }
}

fn read_token_input(
    token: Option<&str>,
    token_stdin: bool,
    command: &str,
) -> Result<Option<String>, CliError> {
    if token.is_some() && token_stdin {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Pass --token only once.",
            format!("{command} --help"),
        ));
    }
    if !token_stdin {
        return Ok(token.map(ToOwned::to_owned));
    }
    let trimmed = read_first_line_stdin();
    if trimmed.is_empty() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "No token on stdin. Pipe a personal access token into the command.",
            format!("{command} --token"),
        ));
    }
    Ok(Some(trimmed))
}

fn read_first_line_stdin() -> String {
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        eprint!("Personal access token: ");
    }
    let mut line = String::new();
    let _ = stdin.lock().read_line(&mut line);
    line.trim().to_owned()
}

fn map_store_error(err: KeychainError) -> CliError {
    let message = match err {
        KeychainError::AccessDenied(detail) => format!(
            "Could not access the account credential store ({detail}). Check your keychain and state directory permissions."
        ),
        KeychainError::Unavailable(_) | KeychainError::Other(_) => {
            "Could not access the account credential store. Check your keychain and state directory permissions.".to_owned()
        }
    };
    CliError::new(ErrorCode::Failed, message, "sigo whoami")
}

fn check_local_account(
    state_dir: &Path,
    service: &ServiceOrigin,
    account_id: &str,
) -> Result<bool, CliError> {
    let Some(link) = read_active_account_link(state_dir) else {
        return Ok(false);
    };
    if link.service != service.as_str() || link.account_id != account_id {
        return Err(CliError::new(
            ErrorCode::AccountMismatch,
            "This Computer is linked to a different account or Service. To keep that link, sign in with its account. To change it, unlink the current account first.",
            "sigo unlink",
        ));
    }
    Ok(true)
}

async fn fetch_account_identity(
    client: &ServiceClient,
    credential: &ActiveCredential,
) -> Result<AccountSession, CliError> {
    match client.get_session(&credential.bearer).await {
        Ok(Some(session)) => Ok(session),
        Ok(None) | Err(ServiceError::Unauthorized) => {
            let msg = match credential.kind {
                CredentialKind::PersonalAccessToken => {
                    "This personal access token is expired, revoked, or was not issued by this Service. Create a new token in Settings."
                }
                CredentialKind::Session => "Your account session expired. Sign in again.",
            };
            Err(CliError::new(ErrorCode::SignInRequired, msg, "sigo login"))
        }
        Err(ServiceError::RateLimited) => Err(CliError::new(
            ErrorCode::Failed,
            "The Service is rate limiting sign-in attempts. Retry in a minute.",
            "sigo whoami",
        )),
        Err(_) => Err(CliError::new(
            ErrorCode::Failed,
            "Could not verify the account. Check that the Service is reachable.",
            "sigo whoami",
        )),
    }
}

async fn release_session_best_effort(service: &ServiceOrigin, bearer: &str) {
    if let Ok(client) = ServiceClient::with_timeout(service.clone(), Duration::from_secs(2)) {
        let _ = client.sign_out(bearer).await;
    }
}

async fn resolve_account(
    state_dir: &Path,
    check_local: bool,
) -> Result<AccountResolution, CliError> {
    let service = read_service_origin()?;
    let (credential, source) = if let Ok(env_token) = std::env::var("SIGO_TOKEN") {
        (
            validate_pat(&env_token, "sigo login --help")?,
            CredentialSource::Environment,
        )
    } else {
        let store = AccountCredentialStore::open(state_dir, service.as_str());
        let saved = store.read().map_err(map_store_error)?;
        let Some(saved) = saved else {
            return Err(CliError::new(
                ErrorCode::SignInRequired,
                "Sign in to your Sigo account.",
                "sigo login",
            ));
        };
        (
            ActiveCredential {
                kind: saved.kind,
                bearer: saved.bearer,
            },
            CredentialSource::Stored,
        )
    };

    let client = ServiceClient::new(service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not verify the account. Check that the Service is reachable.",
            "sigo whoami",
        )
    })?;
    let session = fetch_account_identity(&client, &credential).await?;
    if check_local {
        check_local_account(state_dir, &service, &session.user.id)?;
    }
    Ok(AccountResolution {
        service,
        credential,
        account: session.user,
        source,
    })
}

pub(crate) async fn resolve_account_for_cli(
    state_dir: &Path,
    check_local: bool,
) -> Result<ResolvedAccount, CliError> {
    let resolved = resolve_account(state_dir, check_local).await?;
    Ok(ResolvedAccount {
        service: resolved.service,
        bearer: resolved.credential.bearer,
        user: resolved.account,
    })
}

async fn forget_local_replica_async(
    state_dir: &Path,
    service_origin: &str,
    account_id: &str,
    receipt_id: &str,
) {
    crate::workspace::forget_workspace_default(state_dir, service_origin, account_id);
    if let Ok(client) =
        sigo_daemon::client::LocalDaemonClient::connect(state_dir, Duration::from_millis(1_500))
            .await
    {
        let res = client
            .workspace_forget(
                &sigo_protocol::workspaces::v1::ForgetRequest {
                    service: service_origin.to_owned(),
                    account_id: account_id.to_owned(),
                    receipt_id: receipt_id.to_owned(),
                },
                Duration::from_secs(5),
            )
            .await;
        client.close();
        if res.is_ok() {
            return;
        }
    }
    forget_local_replica_best_effort(state_dir, service_origin, account_id, receipt_id);
}

pub fn run_login(
    token: Option<String>,
    token_stdin: bool,
    no_browser: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(login_async(
        token.as_deref(),
        token_stdin,
        no_browser,
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn login_async(
    token: Option<&str>,
    token_stdin: bool,
    no_browser: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let explicit_token = read_token_input(token, token_stdin, "sigo login")?;

    if std::env::var_os("SIGO_TOKEN").is_some() {
        if explicit_token.is_some() {
            return Err(CliError::new(
                ErrorCode::Usage,
                "Unset SIGO_TOKEN before saving a credential.",
                "sigo login",
            ));
        }
        let resolved = resolve_account(&state_dir, true).await?;
        let text = format!(
            "Signed in as {} ({}) for this process via SIGO_TOKEN.",
            resolved.account.name, resolved.account.email
        );
        output.result(
            &LoginRecord {
                record_type: "login",
                account: AccountSummary::from(&resolved.account),
            },
            &text,
        );
        return Ok(());
    }

    let service = read_service_origin()?;
    let store = AccountCredentialStore::open(&state_dir, service.as_str());
    let previous = store.read().map_err(map_store_error)?;

    let (credential, account, is_fresh_browser_session) = if let Some(raw_token) = explicit_token {
        let cred = validate_pat(&raw_token, "sigo login --help")?;
        let client = ServiceClient::new(service.clone()).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not verify the account. Check that the Service is reachable.",
                "sigo whoami",
            )
        })?;
        let session = fetch_account_identity(&client, &cred).await?;
        (cred, session.user, false)
    } else {
        let exchanged = browser_sign_in(&service, no_browser, output).await?;
        (
            ActiveCredential {
                kind: CredentialKind::Session,
                bearer: exchanged.token,
            },
            exchanged.user,
            true,
        )
    };

    let persist_result = {
        let _linked = check_local_account(&state_dir, &service, &account.id)?;
        if let Some(ref prev) = previous
            && prev.account_id != account.id
        {
            forget_local_replica_async(
                &state_dir,
                service.as_str(),
                &prev.account_id,
                prev.receipt_id(),
            )
            .await;
        }
        let to_store = StoredAccountCredential {
            kind: credential.kind,
            bearer: credential.bearer.clone(),
            account_id: account.id.clone(),
            receipt_id: Some(Uuid::new_v4().to_string()),
        };
        store.write(&to_store).map_err(map_store_error)
    };

    let mode = match persist_result {
        Ok(mode) => mode,
        Err(err) => {
            if is_fresh_browser_session {
                release_session_best_effort(&service, &credential.bearer).await;
            }
            return Err(err);
        }
    };

    if mode == WriteStorageMode::PrivateFileFallback {
        output.progress(FALLBACK_WARNING);
    }

    if let Some(prev) = previous
        && prev.kind == CredentialKind::Session
        && prev.bearer != credential.bearer
    {
        release_session_best_effort(&service, &prev.bearer).await;
    }

    let text = format!("Signed in as {} ({}).", account.name, account.email);
    output.result(
        &LoginRecord {
            record_type: "login",
            account: AccountSummary::from(&account),
        },
        &text,
    );
    Ok(())
}

pub fn run_whoami(output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(whoami_async(output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn whoami_async(output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let resolved = resolve_account(&state_dir, true).await?;
    let suffix = if resolved.source == CredentialSource::Environment {
        " via SIGO_TOKEN"
    } else {
        ""
    };
    let text = format!(
        "{} ({}) on {}{suffix}.",
        resolved.account.name,
        resolved.account.email,
        resolved.service.host()
    );
    output.result(
        &WhoamiRecord {
            record_type: "whoami",
            account: AccountSummary::from(&resolved.account),
            service: resolved.service.as_str(),
            source: resolved.source,
        },
        &text,
    );
    Ok(())
}

pub fn run_logout(output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(logout_async(output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn logout_async(output: &mut OutputWriter<'_>) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let service = read_service_origin()?;
    let store = AccountCredentialStore::open(&state_dir, service.as_str());
    let previous = store.read().map_err(map_store_error)?;
    if let Some(ref prev) = previous {
        forget_local_replica_async(
            &state_dir,
            service.as_str(),
            &prev.account_id,
            prev.receipt_id(),
        )
        .await;
    }
    store.clear().map_err(map_store_error)?;

    if let Some(prev) = previous
        && prev.kind == CredentialKind::Session
    {
        release_session_best_effort(&service, &prev.bearer).await;
    }

    if std::env::var_os("SIGO_TOKEN").is_some() {
        output.progress("Unset SIGO_TOKEN to stop authenticating with it.");
    }

    output.result(
        &LogoutRecord {
            record_type: "logout",
        },
        "Cleared the stored Sigo account credential.",
    );
    Ok(())
}

pub fn run_computer_link(
    token: Option<String>,
    token_stdin: bool,
    device_code: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(computer_link_async(
        token.as_deref(),
        token_stdin,
        device_code,
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn computer_link_async(
    token: Option<&str>,
    token_stdin: bool,
    device_code: bool,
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
        return Err(CliError::new(
            ErrorCode::Failed,
            "Device-code computer linking is not yet implemented in the Rust CLI.",
            "sigo login",
        ));
    }

    let env_token = std::env::var("SIGO_TOKEN").ok();
    let (service, bearer, account, token_expires_at) = if explicit_token.is_none()
        && env_token.is_none()
    {
        let resolved = resolve_account(&state_dir, true).await?;
        (
            resolved.service,
            resolved.credential.bearer,
            resolved.account,
            None,
        )
    } else {
        let raw = explicit_token.or(env_token).unwrap_or_default();
        let service = read_service_origin()?;
        let cred = match parse_personal_access_token(&raw) {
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
        let session = match client.get_session(&cred.bearer).await {
            Ok(Some(session)) => session,
            Ok(None) | Err(ServiceError::Unauthorized) => {
                return Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "This personal access token is expired, revoked, or was not issued by this service. Create a new token in Settings > Personal access tokens.",
                    "sigo computer link --token",
                ));
            }
            Err(ServiceError::RateLimited) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "The service is rate limiting sign-in attempts from this address after too many invalid tokens; retry in a minute.",
                    "sigo computer link",
                ));
            }
            Err(_) => {
                return Err(CliError::new(
                    ErrorCode::Failed,
                    "Could not link this computer. Check that the Service is reachable.",
                    "sigo computer link",
                ));
            }
        };
        let expires_at = session
            .personal_access_token
            .as_ref()
            .and_then(|p| p.expires_at);
        (service, cred.bearer, session.user, expires_at)
    };

    let environment_id = load_or_create_environment_id(&state_dir).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not initialize local computer identity.",
            "sigo computer link",
        )
    })?;
    let identity = load_or_create_relay_identity(&state_dir).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not initialize local computer identity.",
            "sigo computer link",
        )
    })?;
    let proof_msg = environment_link_message(service.as_str(), &account.id, &environment_id);
    let proof = identity.sign_b64u(proof_msg.as_bytes()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not sign computer link proof.",
            "sigo computer link",
        )
    })?;

    let _lock = acquire_account_link_lock(&state_dir).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Another account link operation is still running. Try again.",
            "sigo computer link",
        )
    })?;

    if let Some(current) = read_active_account_link(&state_dir)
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

    let cert = load_or_create_channel_key_certificate(&state_dir, &environment_id, &identity)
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
    let computer_name = resolve_computer_name();
    let outcome = client
        .link_environment(
            &bearer,
            &EnvironmentLinkRequest {
                environment_id: environment_id.clone(),
                public_key: identity.public_key_b64u().to_owned(),
                name: computer_name,
                proof,
                channel_key_certificate: Some(cert),
            },
        )
        .await
        .map_err(|err| match err {
            ServiceError::RateLimited => CliError::new(
                ErrorCode::Failed,
                "The service is rate limiting sign-in attempts from this address after too many invalid tokens; retry in a minute.",
                "sigo computer link",
            ),
            ServiceError::Unauthorized => CliError::new(
                ErrorCode::SignInRequired,
                "This personal access token is expired, revoked, or was not issued by this service. Create a new token in Settings > Personal access tokens.",
                "sigo computer link --token",
            ),
            _ => CliError::new(
                ErrorCode::Failed,
                "Could not link this Computer. Check that the Service is reachable.",
                "sigo computer link",
            ),
        })?;

    match outcome {
        EnvironmentLinkOutcome::Linked { .. } => {
            let display_name = if account.name.trim().is_empty() {
                account.email.as_str()
            } else {
                account.name.as_str()
            };
            save_local_account_link(
                &state_dir,
                service.as_str(),
                &account.id,
                Some(display_name),
            )
            .map_err(|_| {
                CliError::new(
                    ErrorCode::Failed,
                    "Could not save local account link.",
                    "sigo status",
                )
            })?;

            if let Some(days) =
                personal_access_token_expiry_warning(token_expires_at, now_unix_ms())
            {
                let unit = if days == 1 { "day" } else { "days" };
                output.progress(&format!(
                    "Warning: this personal access token expires in {days} {unit}. This computer stays linked, but scripts using the token will stop working. Create a new token before then."
                ));
            }
            let text = format!(
                "This computer is linked to account {} ({}). Run sigo status to check the link.",
                account.name, account.email
            );
            output.result(
                &ComputerLinkRecord {
                    record_type: "computer_link",
                    account: AccountSummary::from(&account),
                },
                &text,
            );
            Ok(())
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
