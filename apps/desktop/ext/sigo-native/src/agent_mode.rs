//! Development/automation `--agent` launch mode (`DP-040..043`, ADR-0050, SIGO-1062).
//!
//! When launched with `--agent` in an automation or debug build, signs in strictly in memory using
//! `SIGO_TOKEN` against `SIGO_SERVICE_ORIGIN` (never persisting credentials to Keychain or disk),
//! links this computer to the Account, and prints a single `READY` line containing the automation
//! seam endpoint (never leaking email or token). Missing, malformed, or Service-rejected tokens
//! print a clear error to stderr and exit non-zero without printing `READY`.
//!
//! Production release builds (without `--features automation` and without `debug_assertions`)
//! ignore both `--agent` and `SIGO_TOKEN`.

use sigo_types::id::AccountId;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sigo_account_client::AccountProfile;
use sigo_service_client::{DEFAULT_SERVICE_ORIGIN, ServiceClient, ServiceError, ServiceOrigin};
use sigo_service_client::{parse_personal_access_token, personal_access_token_expiry_warning};
use sigo_types::secret::SecretString;

use crate::account::AccountController;
use crate::agent_output;
use crate::runtime::ShellRuntime;
use crate::workbench::WorkbenchManager;

/// CLI flag activating agent-mode sign-in.
pub const AGENT_FLAG: &str = "--agent";

/// Environment variable carrying the personal access token for `--agent` launches.
pub const SIGO_TOKEN_ENV: &str = "SIGO_TOKEN";

/// Environment variable overriding the Service origin.
pub const SIGO_SERVICE_ORIGIN_ENV: &str = "SIGO_SERVICE_ORIGIN";

static READY_PRINTED: AtomicBool = AtomicBool::new(false);

/// Validated `--agent` launch configuration.
#[derive(Debug, Clone)]
pub struct AgentLaunchConfig {
    pub service_origin: ServiceOrigin,
    pub token: SecretString,
}

/// Reason an `--agent` launch or token verification failed (never includes the token secret).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentFailureReason {
    MissingToken,
    MalformedToken,
    InvalidService,
    Rejected,
    RateLimited,
    ServiceError,
    Unreachable,
}

/// Verified `--agent` account session returned by `GET /api/auth/get-session`.
#[derive(Debug, Clone)]
pub struct VerifiedAgentSession {
    pub service_origin: ServiceOrigin,
    pub token: SecretString,
    pub account: AccountProfile,
    pub expires_at_ms: Option<i64>,
}

/// Whether this binary build permits `--agent` mode (automation or debug builds only).
#[must_use]
pub const fn agent_mode_allowed() -> bool {
    cfg!(feature = "automation") || cfg!(debug_assertions)
}

/// Parses `--agent` launch configuration from explicit `args` and `env_lookup`.
///
/// Returns `None` when agent mode is disabled (`!allowed` or `--agent` not present in `args`),
/// ensuring `SIGO_TOKEN` is completely ignored for normal launches (`DP-043`).
pub fn read_agent_launch<F>(
    args: &[String],
    env_lookup: F,
    allowed: bool,
) -> Option<Result<AgentLaunchConfig, AgentFailureReason>>
where
    F: Fn(&str) -> Option<String>,
{
    if !allowed || !args.iter().any(|arg| arg == AGENT_FLAG) {
        return None;
    }

    let token = env_lookup(SIGO_TOKEN_ENV)
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty());
    let Some(raw_token) = token else {
        return Some(Err(AgentFailureReason::MissingToken));
    };

    if parse_personal_access_token(&raw_token).is_err() {
        return Some(Err(AgentFailureReason::MalformedToken));
    }

    let raw_origin = env_lookup(SIGO_SERVICE_ORIGIN_ENV)
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| DEFAULT_SERVICE_ORIGIN.to_owned());

    let Ok(service_origin) = ServiceOrigin::parse(&raw_origin) else {
        return Some(Err(AgentFailureReason::InvalidService));
    };

    Some(Ok(AgentLaunchConfig {
        service_origin,
        token: SecretString::new(raw_token),
    }))
}

/// Reads `--agent` launch configuration from the live process environment and argv.
#[must_use]
pub fn read_agent_launch_from_process() -> Option<Result<AgentLaunchConfig, AgentFailureReason>> {
    let args: Vec<String> = std::env::args().collect();
    read_agent_launch(&args, |key| std::env::var(key).ok(), agent_mode_allowed())
}

/// Human-readable error message for a failed `--agent` launch or sign-in (never echoes the token).
#[must_use]
pub fn agent_failure_message(
    reason: &AgentFailureReason,
    service_origin: Option<&ServiceOrigin>,
) -> String {
    let origin = service_origin.map_or("the Service", ServiceOrigin::as_str);
    match reason {
        AgentFailureReason::MissingToken => String::from(
            "ERROR --agent needs SIGO_TOKEN (a personal access token) in the environment or .env.local.",
        ),
        AgentFailureReason::MalformedToken => String::from(
            "ERROR SIGO_TOKEN is not a personal access token (expected sigo_pat_ followed by 36 characters).",
        ),
        AgentFailureReason::InvalidService => {
            String::from("ERROR SIGO_SERVICE_ORIGIN must be a bare http(s) origin.")
        }
        AgentFailureReason::Rejected => format!(
            "ERROR {origin} rejected SIGO_TOKEN (revoked, expired, or issued by another Service)."
        ),
        AgentFailureReason::RateLimited => format!(
            "ERROR {origin} is rate limiting sign-in attempts from this address; retry in a minute."
        ),
        AgentFailureReason::ServiceError => {
            format!("ERROR {origin} could not verify SIGO_TOKEN right now; try again later.")
        }
        AgentFailureReason::Unreachable => {
            format!("ERROR Could not reach {origin} to sign in with SIGO_TOKEN.")
        }
    }
}

/// Formats the `WARN` line when `expires_at_ms` falls within 7 days of `now_ms`.
#[must_use]
pub fn agent_expiry_warning(expires_at_ms: Option<i64>, now_ms: i64) -> Option<String> {
    let expires_at = expires_at_ms?;
    let days = personal_access_token_expiry_warning(Some(expires_at), now_ms)?;
    let unit = if days == 1 { "day" } else { "days" };
    let iso = format_unix_ms_iso8601(expires_at);
    Some(format!(
        "WARN SIGO_TOKEN expires in {days} {unit} ({iso}); create a new token in Settings."
    ))
}

/// Formats the single `READY` line printed to stdout once verified and linked (`DP-040`).
///
/// Names the Account strictly by `account_id` (never email) and exposes the automation seam
/// socket path instead of Electron's CDP URL.
#[must_use]
pub fn agent_ready_line(
    service_origin: &ServiceOrigin,
    account_id: &AccountId,
    automation_socket: &Path,
) -> String {
    format!(
        "READY service={} account={} automation={}",
        service_origin.as_str(),
        account_id,
        automation_socket.display()
    )
}

/// Verifies `config.token` against `GET /api/auth/get-session` on `config.service_origin`.
pub async fn verify_agent_token(
    config: AgentLaunchConfig,
) -> Result<VerifiedAgentSession, AgentFailureReason> {
    let client = ServiceClient::new(config.service_origin.clone())
        .map_err(|_| AgentFailureReason::InvalidService)?;
    match client.get_session(config.token.expose_secret()).await {
        Ok(Some(session)) => {
            let expires_at_ms = session.personal_access_token.and_then(|pat| pat.expires_at);
            Ok(VerifiedAgentSession {
                service_origin: config.service_origin,
                token: config.token,
                account: AccountProfile::from(session.user),
                expires_at_ms,
            })
        }
        Ok(None) | Err(ServiceError::Unauthorized) => Err(AgentFailureReason::Rejected),
        Err(ServiceError::RateLimited) => Err(AgentFailureReason::RateLimited),
        Err(ServiceError::Http(_) | ServiceError::Tls(_)) => Err(AgentFailureReason::Unreachable),
        Err(_) => Err(AgentFailureReason::ServiceError),
    }
}

/// Resolves the automation socket path for an `--agent` run (uses `SIGO_AUTOMATION_SOCKET` when
/// compiled with `--features automation`, otherwise allocates an isolated socket under the Desktop
/// state/temp directory).
#[must_use]
pub fn resolve_agent_automation_socket() -> PathBuf {
    #[cfg(feature = "automation")]
    if let Some(configured) = std::env::var_os("SIGO_AUTOMATION_SOCKET")
        && !configured.is_empty()
    {
        return PathBuf::from(configured);
    }
    let base = std::env::var_os("SIGO_STATE_DIR")
        .filter(|v| !v.is_empty())
        .map_or_else(std::env::temp_dir, PathBuf::from);
    base.join(format!("sigo-agent-{}.sock", std::process::id()))
}

/// The launch token must be accepted before it can enter Account state or reach the Host daemon.
async fn verify_and_sign_in(
    config: AgentLaunchConfig,
    account: &AccountController,
    shutdown: &tokio_util::sync::CancellationToken,
) -> Option<Result<VerifiedAgentSession, AgentFailureReason>> {
    shutdown
        .run_until_cancelled(async {
            let verified = verify_agent_token(config).await?;
            account
                .sign_in_agent_token(verified.token.clone(), verified.account.clone())
                .await;
            Ok(verified)
        })
        .await
}

/// Verifies the agent off the engine thread, then links and prints the single `READY` line (`DP-040`).
/// Exits non-zero if computer linking cannot complete within the startup timeout.
pub(crate) fn start_agent_session(
    runtime: &ShellRuntime,
    workbench: WorkbenchManager,
    account: AccountController,
    config: AgentLaunchConfig,
    automation_socket: PathBuf,
) {
    let shutdown = runtime.shutdown_token();
    runtime.spawn_tracked(async move {
        let origin = config.service_origin.clone();
        let verified = match verify_and_sign_in(config, &account, &shutdown).await {
            None => return,
            Some(Err(reason)) => agent_output::fail(agent_failure_message(&reason, Some(&origin))),
            Some(Ok(verified)) => verified,
        };
        if let Some(warning) = agent_expiry_warning(verified.expires_at_ms, now_unix_ms()) {
            agent_output::warn(warning);
        }
        let mut connected_rx = workbench.subscribe_connected_core();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(25);
        let env_client = loop {
            if let Some(env) = workbench.active_environment() {
                break Some(env);
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break None;
            }
            tokio::select! {
                () = shutdown.cancelled() => return,
                () = tokio::time::sleep(Duration::from_millis(100).min(remaining)) => {}
                res = connected_rx.changed() => {
                    if res.is_err() {
                        break workbench.active_environment();
                    }
                }
            }
        };

        let Some(env) = env_client else {
            agent_output::fail(
                "ERROR Could not connect to local Host daemon to link this computer.",
            );
        };

        match env
            .link_account(
                verified.service_origin.as_str(),
                Some(verified.token.expose_secret()),
                None,
            )
            .await
        {
            Ok(outcome) if outcome.linked_account_id.is_some() => {
                if !READY_PRINTED.swap(true, Ordering::AcqRel) {
                    let line = agent_ready_line(
                        &verified.service_origin,
                        &verified.account.id,
                        &automation_socket,
                    );
                    agent_output::ready(line);
                }
            }
            Ok(outcome) => {
                let detail = outcome
                    .login_reason
                    .or(outcome.login_state)
                    .unwrap_or_else(|| String::from("link_failed"));
                agent_output::fail(format_args!(
                    "ERROR Could not link this computer to the Account ({detail})."
                ));
            }
            Err(err) => {
                agent_output::fail(format_args!(
                    "ERROR Could not link this computer to the Account ({err})."
                ));
            }
        }
    });
}

/// Returns current Unix epoch milliseconds.
#[must_use]
pub fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Formats Unix epoch milliseconds as UTC ISO-8601 (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
#[must_use]
pub fn format_unix_ms_iso8601(ms: i64) -> String {
    let total_secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = total_secs.div_euclid(86_400);
    let sec_of_day = total_secs.rem_euclid(86_400);
    let hour = sec_of_day / 3600;
    let minute = (sec_of_day % 3600) / 60;
    let second = sec_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (days since 1970-01-01).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

#[cfg(test)]
mod tests {
    use sigo_service_client::generate_personal_access_token;

    use super::*;

    #[cfg(feature = "automation")]
    #[test]
    fn a_pending_agent_verification_yields_to_shutdown_without_signing_in() {
        use crate::bindings::account::snapshot::AccountStatus;
        use tokio::net::TcpListener;
        use tokio::time::timeout;

        let runtime = ShellRuntime::new().unwrap();
        runtime.handle().block_on(async {
            let pending = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let service_origin =
                ServiceOrigin::parse(&format!("http://{}", pending.local_addr().unwrap())).unwrap();
            let account = AccountController::from_env_with_override(
                &runtime,
                crate::state::ShellStore::new(),
                Some(service_origin.clone()),
            )
            .unwrap();
            let config = AgentLaunchConfig {
                service_origin,
                token: SecretString::new(String::from("test-token")),
            };
            let shutdown = runtime.shutdown_token();
            let (done, result) = tokio::sync::oneshot::channel();
            let current = account.clone();
            runtime.spawn_tracked(async move {
                let _ = done.send(verify_and_sign_in(config, &current, &shutdown).await);
            });
            let (_socket, _) = timeout(Duration::from_secs(3), pending.accept())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(account.snapshot().phase, AccountStatus::SignedOut);
            runtime.shutdown_token().cancel();
            assert!(
                timeout(Duration::from_secs(1), result)
                    .await
                    .unwrap()
                    .unwrap()
                    .is_none()
            );
            assert_eq!(account.snapshot().phase, AccountStatus::SignedOut);
        });
    }

    #[test]
    fn formats_unix_ms_as_utc_iso8601_on_both_sides_of_the_epoch() {
        assert_eq!(format_unix_ms_iso8601(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(format_unix_ms_iso8601(-1), "1969-12-31T23:59:59.999Z");
        assert_eq!(
            format_unix_ms_iso8601(951_782_400_000),
            "2000-02-29T00:00:00.000Z"
        );
        assert_eq!(
            format_unix_ms_iso8601(1_798_761_599_999),
            "2026-12-31T23:59:59.999Z"
        );
    }

    #[test]
    fn without_agent_flag_ignores_sigo_token() {
        let tok = generate_personal_access_token().unwrap();
        let args = vec![String::from("Sigo")];
        let res = read_agent_launch(
            &args,
            |k| (k == SIGO_TOKEN_ENV).then(|| tok.expose_secret().to_owned()),
            true,
        );
        assert!(res.is_none());
    }

    #[test]
    fn packaged_release_ignores_agent_flag_and_token() {
        let tok = generate_personal_access_token().unwrap();
        let args = vec![String::from("Sigo"), String::from("--agent")];
        let res = read_agent_launch(
            &args,
            |k| (k == SIGO_TOKEN_ENV).then(|| tok.expose_secret().to_owned()),
            false,
        );
        assert!(res.is_none());
    }

    #[test]
    fn missing_and_malformed_tokens_return_clear_errors_without_leaking() {
        let args = vec![String::from("Sigo"), String::from("--agent")];
        let missing = read_agent_launch(&args, |_| None, true)
            .unwrap()
            .unwrap_err();
        assert_eq!(missing, AgentFailureReason::MissingToken);
        assert!(
            agent_failure_message(&missing, None).contains("--agent needs SIGO_TOKEN"),
            "missing token message must mention --agent needs SIGO_TOKEN"
        );

        let bad = "sigo_pat_invalid_secret_value";
        let malformed = read_agent_launch(
            &args,
            |k| (k == SIGO_TOKEN_ENV).then(|| bad.to_owned()),
            true,
        )
        .unwrap()
        .unwrap_err();
        assert_eq!(malformed, AgentFailureReason::MalformedToken);
        let msg = agent_failure_message(&malformed, None);
        assert!(!msg.contains(bad));
    }

    #[test]
    fn ready_line_and_expiry_warning_never_leak_email_or_token() {
        let origin = ServiceOrigin::parse("http://127.0.0.1:4321").unwrap();
        let line = agent_ready_line(
            &origin,
            &"acc-123".parse().unwrap(),
            Path::new("/tmp/agent.sock"),
        );
        assert_eq!(
            line,
            "READY service=http://127.0.0.1:4321 account=acc-123 automation=/tmp/agent.sock"
        );

        let now = 1_700_000_000_000_i64;
        let in_seven_days = now + 7 * 86_400_000;
        let warn = agent_expiry_warning(Some(in_seven_days), now).unwrap();
        assert!(warn.starts_with("WARN SIGO_TOKEN expires in 7 days ("));
        assert!(warn.ends_with("Z); create a new token in Settings."));
    }
}
