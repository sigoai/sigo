//! CLI account commands: `sigo login`, `sigo whoami`, and `sigo logout`.

use sigo_types::secret::SecretString;
use std::io::{BufRead, IsTerminal};
use std::path::Path;
use std::time::Duration;
use zeroize::Zeroizing;

use serde::Serialize;
use sigo_service_client::account::{AccountSession, AccountUser};
use sigo_service_client::pat::{PersonalAccessTokenError, parse_personal_access_token};
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use uuid::Uuid;

use crate::browser_sign_in::browser_sign_in;
use crate::codes::{ErrorCode, ExitCode};
use crate::completion::{clear_completion_scope, publish_completion_scope};
use crate::credential_store::{
    AccountCredentialStore, CredentialKind, FALLBACK_WARNING, KeychainError,
    StoredAccountCredential, WriteStorageMode,
};
use crate::local_state::{
    LocalAccountLink, cli_state_dir, forget_local_replica_best_effort, read_active_account_link,
};
use crate::output::{CliError, OutputWriter};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CredentialSource {
    Stored,
    Environment,
}

#[derive(Serialize)]
pub(crate) struct AccountSummary<'a> {
    pub(crate) id: &'a str,
    pub(crate) name: &'a str,
    pub(crate) email: &'a str,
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

pub(crate) struct ActiveCredential {
    pub(crate) kind: CredentialKind,
    pub(crate) bearer: SecretString,
}

pub(crate) struct ResolvedAccount {
    pub(crate) service: ServiceOrigin,
    pub(crate) credential: ActiveCredential,
    pub(crate) account: AccountUser,
    pub(crate) source: CredentialSource,
    pub(crate) receipt_id: Option<String>,
}

pub(crate) fn build_runtime() -> Result<tokio::runtime::Runtime, CliError> {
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
            bearer: SecretString::new(raw.to_owned()),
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

pub(crate) fn read_token_input(
    token: Option<SecretString>,
    token_stdin: bool,
    command: &str,
) -> Result<Option<SecretString>, CliError> {
    if token.is_some() && token_stdin {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Pass --token only once.",
            format!("{command} --help"),
        ));
    }
    if !token_stdin {
        return Ok(token);
    }
    let trimmed = read_first_line_stdin();
    if trimmed.expose_secret().is_empty() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "No token on stdin. Pipe a personal access token into the command.",
            format!("{command} --token"),
        ));
    }
    Ok(Some(trimmed))
}

fn read_first_line_stdin() -> SecretString {
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        eprint!("Personal access token: ");
    }
    let mut line = Zeroizing::new(String::new());
    let _ = stdin.lock().read_line(&mut line);
    SecretString::new(line.trim().to_owned())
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

pub(crate) fn check_local_account(
    state_dir: &Path,
    service: &ServiceOrigin,
    account_id: &str,
) -> Result<Option<LocalAccountLink>, CliError> {
    let Some(link) = read_active_account_link(state_dir) else {
        return Ok(None);
    };
    if link.service != service.as_str() || link.account_id != account_id {
        return Err(CliError::new(
            ErrorCode::AccountMismatch,
            "This Computer is linked to a different account or Service. To keep that link, sign in with its account. To change it, unlink the current account first.",
            "sigo unlink",
        ));
    }
    Ok(Some(link))
}

async fn fetch_account_identity(
    client: &ServiceClient,
    credential: &ActiveCredential,
) -> Result<AccountSession, CliError> {
    match client.get_session(credential.bearer.expose_secret()).await {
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

pub(crate) async fn release_session_best_effort(service: &ServiceOrigin, bearer: &str) {
    if let Ok(client) = ServiceClient::with_timeout(service.clone(), Duration::from_secs(2)) {
        let _ = client.sign_out(bearer).await;
    }
}

pub(crate) async fn resolve_account(
    state_dir: &Path,
    check_local: bool,
) -> Result<ResolvedAccount, CliError> {
    let service = read_service_origin()?;
    let (credential, source, receipt_id) =
        if let Ok(env_token) = std::env::var("SIGO_TOKEN").map(SecretString::new) {
            (
                validate_pat(env_token.expose_secret(), "sigo login --help")?,
                CredentialSource::Environment,
                None,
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
            let receipt = saved.receipt_id().to_owned();
            (
                ActiveCredential {
                    kind: saved.kind,
                    bearer: saved.bearer,
                },
                CredentialSource::Stored,
                Some(receipt),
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
    Ok(ResolvedAccount {
        service,
        credential,
        account: session.user,
        source,
        receipt_id,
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
    token: Option<SecretString>,
    token_stdin: bool,
    no_browser: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(login_async(token, token_stdin, no_browser, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn login_async(
    token: Option<SecretString>,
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
        let cred = validate_pat(raw_token.expose_secret(), "sigo login --help")?;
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
        let receipt = Uuid::new_v4().to_string();
        let to_store = StoredAccountCredential {
            kind: credential.kind,
            bearer: credential.bearer.clone(),
            account_id: account.id.clone(),
            receipt_id: Some(receipt.clone()),
        };
        match store.write(&to_store).map_err(map_store_error) {
            Ok(mode) => {
                publish_completion_scope(&state_dir, service.as_str(), &account.id, &receipt);
                Ok(mode)
            }
            Err(err) => Err(err),
        }
    };

    let mode = match persist_result {
        Ok(mode) => mode,
        Err(err) => {
            if is_fresh_browser_session {
                release_session_best_effort(&service, credential.bearer.expose_secret()).await;
            }
            return Err(err);
        }
    };

    if mode == WriteStorageMode::PrivateFileFallback {
        output.progress(FALLBACK_WARNING);
    }

    if let Some(prev) = previous
        && prev.kind == CredentialKind::Session
        && prev.bearer.expose_secret() != credential.bearer.expose_secret()
    {
        release_session_best_effort(&service, prev.bearer.expose_secret()).await;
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
    clear_completion_scope(&state_dir, service.as_str());

    if let Some(prev) = previous
        && prev.kind == CredentialKind::Session
    {
        release_session_best_effort(&service, prev.bearer.expose_secret()).await;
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
