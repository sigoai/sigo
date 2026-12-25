//! `sigo doctor [--offline] [--json]` diagnostic command (ADR-0062, ADR-0068, ADR-0072).

use sigo_types::secret::SecretString;
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use sigo_host_core::{
    LinkEnd, LocalClientError, LocalDaemonClient, ServiceError as DaemonServiceError, ServiceState,
    SocketPermissionError, StartupHealth, daemon_registration, degraded_code_str,
    inspect_native_socket, query_service_status, query_systemd_linger, read_startup_health,
};
use sigo_protocol::environment::v1::{
    CoreDiagnostics, CoreHealthState, CoreSourceKind, DegradedCapability, RelayHealthState,
};
use sigo_service_client::environments::EnvironmentLinkStatusRequest;
use sigo_service_client::pat::parse_personal_access_token;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};

use crate::codes::ExitCode;
use crate::credential_store::AccountCredentialStore;
use crate::local_state::{
    cli_state_dir, format_iso_utc_ms, read_environment_id_if_exists, read_local_account_link,
};
use crate::output::OutputWriter;
use crate::update::current_app_version;

const NATIVE_TIMEOUT: Duration = Duration::from_millis(1_500);
const ACCOUNT_TIMEOUT: Duration = Duration::from_millis(1_800);

const INSTALL_CMD: &str = "sigo daemon install";
const START_CMD: &str = "sigo daemon start";
const LOGS_CMD: &str = "sigo daemon logs";
const UPDATE_CMD: &str = "sigo update";
const DOCTOR_CMD: &str = "sigo doctor";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum CheckStatus {
    Pass,
    Fail,
    Skip,
}

impl CheckStatus {
    const fn label(self) -> &'static str {
        match self {
            Self::Pass => "PASS",
            Self::Fail => "FAIL",
            Self::Skip => "SKIP",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct DoctorCheck {
    id: String,
    status: CheckStatus,
    code: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<String>,
}

impl DoctorCheck {
    fn pass(id: impl Into<String>, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            status: CheckStatus::Pass,
            code: code.into(),
            message: message.into(),
            next: None,
        }
    }

    fn fail(
        id: impl Into<String>,
        code: impl Into<String>,
        message: impl Into<String>,
        next: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            status: CheckStatus::Fail,
            code: code.into(),
            message: message.into(),
            next: Some(next.into()),
        }
    }

    fn skip(
        id: impl Into<String>,
        code: impl Into<String>,
        message: impl Into<String>,
        next: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            status: CheckStatus::Skip,
            code: code.into(),
            message: message.into(),
            next: Some(next.into()),
        }
    }
}

#[derive(Serialize)]
struct DoctorRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    checks: &'a [DoctorCheck],
}

fn check_label(id: &str) -> String {
    match id {
        "daemon_registration" => "Service registration".to_owned(),
        "runtime" => "Runtime selection".to_owned(),
        "runtime_host" => "Runtime host".to_owned(),
        "startup" => "Service startup".to_owned(),
        "daemon" => "Host daemon".to_owned(),
        "core" => "herdr-core".to_owned(),
        "relay" => "Relay".to_owned(),
        "account" => "Account sign-in".to_owned(),
        "link" => "Computer link".to_owned(),
        "permissions" => "Socket permissions".to_owned(),
        "version" => "Protocol and version".to_owned(),
        "linger" => "Linux linger".to_owned(),
        other => format!("Module ({other})"),
    }
}

/// Runs `sigo doctor [--offline] [--json]` without creating any files in a fresh state directory.
pub fn run_doctor(offline: bool, output: &mut OutputWriter<'_>) -> ExitCode {
    let state_dir = cli_state_dir();

    let registered = registration_check(&state_dir);
    let runtime = runtime_check();
    let startup = startup_check(&state_dir);

    let (daemon, core, relay, permissions, version, degraded_checks) =
        native_checks(&state_dir, &registered);
    let (account, link) = account_and_link_checks(&state_dir, offline);
    let linger = linger_check();

    let mut checks = vec![
        registered,
        runtime,
        startup,
        daemon,
        core,
        relay,
        account,
        link,
        permissions,
        version,
    ];
    if let Some(linger) = linger {
        checks.push(linger);
    }
    checks.extend(degraded_checks);

    let text = checks
        .iter()
        .map(|check| {
            let mut line = format!(
                "{}  {}  {}",
                check.status.label(),
                check_label(&check.id),
                check.message
            );
            if check.status != CheckStatus::Pass
                && let Some(next) = &check.next
            {
                line.push_str("\n      ");
                line.push_str(next);
            }
            line
        })
        .collect::<Vec<_>>()
        .join("\n");

    let has_fail = checks.iter().any(|c| c.status == CheckStatus::Fail);
    output.result(
        &DoctorRecord {
            record_type: "doctor",
            checks: &checks,
        },
        &text,
    );
    if has_fail {
        ExitCode::Failed
    } else {
        ExitCode::Success
    }
}

fn registration_check(state_dir: &Path) -> DoctorCheck {
    let id = "daemon_registration";
    let Ok(reg) = daemon_registration(state_dir) else {
        return registration_unverified_check();
    };
    let Ok(status) = query_service_status(&reg) else {
        return registration_unverified_check();
    };
    if !status.installed {
        return DoctorCheck::fail(
            id,
            "not_registered",
            "The Host daemon has no registered user service.",
            INSTALL_CMD,
        );
    }
    match status.state {
        ServiceState::Running => DoctorCheck::pass(
            id,
            "registered_running",
            "The registered user service is running.",
        ),
        ServiceState::Failed => DoctorCheck::fail(
            id,
            "service_failed",
            "The registered user service failed. Inspect its recent logs before restarting it.",
            LOGS_CMD,
        ),
        ServiceState::Starting => DoctorCheck::fail(
            id,
            "service_starting",
            "The registered user service is starting. Give it a moment and retry.",
            DOCTOR_CMD,
        ),
        ServiceState::Stopping => DoctorCheck::fail(
            id,
            "service_stopping",
            "The registered user service is stopping. Wait for it to stop before starting it again.",
            START_CMD,
        ),
        ServiceState::TurnedOff => DoctorCheck::fail(
            id,
            "service_turned_off",
            "The registered user service is turned off.",
            START_CMD,
        ),
        ServiceState::Blocked => DoctorCheck::fail(
            id,
            "service_blocked",
            DaemonServiceError::Blocked.to_string(),
            DaemonServiceError::Blocked.next(),
        ),
        ServiceState::Stopped | ServiceState::NotInstalled => DoctorCheck::fail(
            id,
            "service_stopped",
            "The registered user service is stopped.",
            START_CMD,
        ),
    }
}

fn registration_unverified_check() -> DoctorCheck {
    if cfg!(target_os = "linux") {
        DoctorCheck::fail(
            "daemon_registration",
            "registration_unverified",
            "Could not check registration. Verify your systemd user session and Service configuration.",
            "systemctl --user status",
        )
    } else {
        DoctorCheck::fail(
            "daemon_registration",
            "registration_unverified",
            "Could not check registration. Run from the macOS desktop session and verify your Service configuration.",
            "launchctl print \"gui/$(id -u)\"",
        )
    }
}

fn runtime_check() -> DoctorCheck {
    DoctorCheck::skip(
        "runtime",
        "development_build",
        "This Sigo build does not use the runtime store.",
        UPDATE_CMD,
    )
}

fn startup_check(state_dir: &Path) -> DoctorCheck {
    let id = "startup";
    match read_startup_health(state_dir) {
        Err(_) => DoctorCheck::fail(
            id,
            "startup_unreadable",
            "The startup record could not be read.",
            LOGS_CMD,
        ),
        Ok(None) => DoctorCheck::skip(
            id,
            "no_record",
            "No managed Host daemon start has been recorded.",
            START_CMD,
        ),
        Ok(Some(StartupHealth::Serving { version, .. })) => DoctorCheck::pass(
            id,
            "serving",
            format!("Sigo {version} started successfully."),
        ),
        Ok(Some(StartupHealth::Failed {
            version,
            code,
            message,
            consecutive_failures,
            first_failure_at,
            ..
        })) => {
            let since = format_iso_utc_ms(first_failure_at);
            let code_suffix = code
                .as_deref()
                .map(|c| format!(" [{c}]"))
                .unwrap_or_default();
            DoctorCheck::fail(
                id,
                "startup_failing",
                format!(
                    "Sigo {version} failed to start {consecutive_failures} times since {since}{code_suffix}: {message}"
                ),
                LOGS_CMD,
            )
        }
    }
}

fn permissions_check(state_dir: &Path, start_cmd: &str) -> DoctorCheck {
    let id = "permissions";
    match inspect_native_socket(state_dir) {
        Ok(_) => DoctorCheck::pass(
            id,
            "private_socket",
            "The native socket and its directory are owner-only.",
        ),
        Err(SocketPermissionError::Missing) => DoctorCheck::skip(
            id,
            "socket_missing",
            "The Host daemon has no native socket to check.",
            start_cmd,
        ),
        Err(SocketPermissionError::UnsafeMode {
            path,
            expected_mode,
        }) => DoctorCheck::fail(
            id,
            "unsafe_mode",
            "The socket or its directory lacks the required private permissions.",
            format!("chmod {expected_mode} '{}'", path.display()),
        ),
        Err(SocketPermissionError::WrongOwner { path }) => DoctorCheck::fail(
            id,
            "wrong_owner",
            "The socket or its directory belongs to another user. Verify its owner before restoring ownership.",
            format!("ls -ld '{}'", path.display()),
        ),
        Err(SocketPermissionError::UnexpectedFile { path }) => DoctorCheck::fail(
            id,
            "unexpected_file",
            "An unexpected filesystem entry blocks the native socket. Inspect it and move it aside before starting the daemon.",
            format!("ls -ld '{}'", path.display()),
        ),
        Err(SocketPermissionError::Unreadable(_)) => DoctorCheck::fail(
            id,
            "socket_unreadable",
            "Could not inspect the native socket. Check access to the state and temporary directories.",
            LOGS_CMD,
        ),
    }
}

fn unavailable_native_checks(
    daemon: DoctorCheck,
    version: DoctorCheck,
    permissions: DoctorCheck,
    start_cmd: &str,
) -> (
    DoctorCheck,
    DoctorCheck,
    DoctorCheck,
    DoctorCheck,
    DoctorCheck,
    Vec<DoctorCheck>,
) {
    let next = if version.status == CheckStatus::Fail {
        version
            .next
            .clone()
            .unwrap_or_else(|| UPDATE_CMD.to_owned())
    } else if daemon.status == CheckStatus::Pass {
        start_cmd.to_owned()
    } else {
        daemon.next.clone().unwrap_or_else(|| start_cmd.to_owned())
    };
    (
        daemon,
        DoctorCheck::skip(
            "core",
            "daemon_unavailable",
            "Core reachability could not be checked through the Host daemon.",
            next.clone(),
        ),
        DoctorCheck::skip(
            "relay",
            "daemon_unavailable",
            "The Host daemon's Relay connection could not be checked.",
            next,
        ),
        permissions,
        version,
        Vec::new(),
    )
}

fn native_checks(
    state_dir: &Path,
    registration: &DoctorCheck,
) -> (
    DoctorCheck,
    DoctorCheck,
    DoctorCheck,
    DoctorCheck,
    DoctorCheck,
    Vec<DoctorCheck>,
) {
    let start_cmd = match registration.code.as_str() {
        "service_stopped" | "service_turned_off" => START_CMD,
        // macOS refuses a start, so only the step of the registration helps.
        "service_blocked" => registration.next.as_deref().unwrap_or(START_CMD),
        "registered_running" => "sigo daemon restart",
        "service_failed" => LOGS_CMD,
        _ => INSTALL_CMD,
    };

    let permissions = permissions_check(state_dir, start_cmd);
    if permissions.status != CheckStatus::Pass {
        let perm_next = permissions
            .next
            .clone()
            .unwrap_or_else(|| start_cmd.to_owned());
        let daemon = if permissions.status == CheckStatus::Fail {
            DoctorCheck::skip(
                "daemon",
                "blocked_by_permissions",
                "Could not contact the Host daemon until socket access is repaired.",
                perm_next.clone(),
            )
        } else {
            DoctorCheck::fail(
                "daemon",
                "not_running",
                "The Host daemon is not available on its native socket.",
                start_cmd,
            )
        };
        let version = DoctorCheck::skip(
            "version",
            "daemon_unavailable",
            "Could not negotiate with the Host daemon.",
            perm_next,
        );
        return unavailable_native_checks(daemon, version, permissions, start_cmd);
    }

    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return unavailable_native_checks(
            DoctorCheck::fail(
                "daemon",
                "unresponsive",
                "Could not initialize local RPC runtime.",
                LOGS_CMD,
            ),
            DoctorCheck::skip(
                "version",
                "daemon_unavailable",
                "Could not negotiate with the Host daemon.",
                LOGS_CMD,
            ),
            permissions,
            start_cmd,
        );
    };

    let probe = rt.block_on(async {
        let client = LocalDaemonClient::connect(state_dir, NATIVE_TIMEOUT).await?;
        let hello = client
            .hello(
                &current_app_version(),
                vec!["diagnostics".to_owned(), "status".to_owned()],
                NATIVE_TIMEOUT,
            )
            .await?;
        let diag = client.diagnostics(NATIVE_TIMEOUT).await.ok();
        client.close();
        Ok::<_, LocalClientError>((hello, diag))
    });

    match probe {
        Ok((hello, diag)) => {
            let daemon = DoctorCheck::pass(
                "daemon",
                "running",
                "The Host daemon responded on its native socket.",
            );
            let daemon_version = hello
                .daemon
                .as_ref()
                .map(|d| d.app_version.as_str())
                .filter(|v| !v.is_empty())
                .unwrap_or(hello.app_version.as_str());
            let version = if daemon_version == current_app_version() {
                DoctorCheck::pass(
                    "version",
                    "compatible",
                    format!(
                        "CLI and Host daemon builds match with protocol {}.",
                        hello.protocol_version
                    ),
                )
            } else {
                DoctorCheck::fail(
                    "version",
                    "version_mismatch",
                    format!(
                        "Protocol {} works, but the CLI and Host daemon builds differ.",
                        hello.protocol_version
                    ),
                    UPDATE_CMD,
                )
            };

            let managed_service = registration.code == "registered_running";
            let (core, relay, extra_degraded) = match diag {
                Some(diag) => {
                    let core_diag = diag.core.unwrap_or(CoreDiagnostics {
                        state: CoreHealthState::Unknown as i32,
                        source: CoreSourceKind::Unspecified as i32,
                    });
                    let core = core_check(core_diag, managed_service);
                    let merged = merge_degraded(&hello.degraded, &diag.degraded);
                    let relay = relay_check(diag.relay, &merged);
                    (core, relay, degraded_module_checks(&merged))
                }
                None => (
                    DoctorCheck::fail(
                        "core",
                        "diagnostics_unavailable",
                        "The Host daemon did not return health information.",
                        LOGS_CMD,
                    ),
                    DoctorCheck::fail(
                        "relay",
                        "diagnostics_unavailable",
                        "The Host daemon did not return health information.",
                        LOGS_CMD,
                    ),
                    degraded_module_checks(&hello.degraded),
                ),
            };
            (daemon, core, relay, permissions, version, extra_degraded)
        }
        Err(LocalClientError::UpdateClient { .. }) => unavailable_native_checks(
            DoctorCheck::pass(
                "daemon",
                "running",
                "The Host daemon responded to its native handshake.",
            ),
            DoctorCheck::fail(
                "version",
                "update_client",
                "Update the CLI to negotiate with the Host daemon.",
                UPDATE_CMD,
            ),
            permissions,
            start_cmd,
        ),
        Err(LocalClientError::UpdateDaemon { .. }) => unavailable_native_checks(
            DoctorCheck::pass(
                "daemon",
                "running",
                "The Host daemon responded to its native handshake.",
            ),
            DoctorCheck::fail(
                "version",
                "update_daemon",
                "Update the Host daemon to negotiate with the CLI.",
                UPDATE_CMD,
            ),
            permissions,
            start_cmd,
        ),
        Err(_) => unavailable_native_checks(
            DoctorCheck::fail(
                "daemon",
                "unresponsive",
                "The native socket did not return a valid Host daemon status. Inspect the logs before restarting.",
                LOGS_CMD,
            ),
            DoctorCheck::skip(
                "version",
                "daemon_unavailable",
                "Could not negotiate with the Host daemon.",
                LOGS_CMD,
            ),
            permissions,
            start_cmd,
        ),
    }
}

fn core_check(core: CoreDiagnostics, managed: bool) -> DoctorCheck {
    match CoreHealthState::try_from(core.state) {
        Ok(CoreHealthState::Reachable) => {
            DoctorCheck::pass("core", "reachable", "The Host daemon can reach herdr-core.")
        }
        Ok(CoreHealthState::NotFound) => DoctorCheck::fail(
            "core",
            "not_found",
            "The Host daemon found no herdr-core socket. Start herdr-core or configure the daemon to use an existing socket.",
            "hc server start",
        ),
        Ok(CoreHealthState::Unreachable) => match CoreSourceKind::try_from(core.source) {
            Ok(CoreSourceKind::Explicit) => DoctorCheck::fail(
                "core",
                "unreachable",
                if managed {
                    "The Host daemon could not connect to its configured HC_SOCKET. Correct its configuration and restart the service."
                } else {
                    "The Host daemon could not connect to its configured HC_SOCKET. Stop the foreground daemon and start it with a working socket."
                },
                if managed {
                    "sigo daemon restart"
                } else {
                    "sigo daemon run"
                },
            ),
            Ok(CoreSourceKind::Selected) => DoctorCheck::fail(
                "core",
                "unreachable",
                "The saved core is unreachable. Open Sigo Desktop and select a running core.",
                "sigo open",
            ),
            _ => DoctorCheck::fail(
                "core",
                "unreachable",
                "Discovered herdr-core sockets did not respond. Check or start herdr-core.",
                "hc server start",
            ),
        },
        _ => DoctorCheck::fail(
            "core",
            "core_unverified",
            "The Host daemon could not resolve its core configuration.",
            LOGS_CMD,
        ),
    }
}

fn relay_check(relay_state: i32, degraded: &[DegradedCapability]) -> DoctorCheck {
    let relay_degraded = degraded.iter().find(|cap| cap.module == "relay");
    match RelayHealthState::try_from(relay_state) {
        Ok(RelayHealthState::Connected) => DoctorCheck::pass(
            "relay",
            "connected",
            "The Host daemon has an authenticated Relay connection.",
        ),
        Ok(RelayHealthState::Unconfigured) => {
            if let Some(cap) = relay_degraded
                && !cap.message.is_empty()
            {
                let next = if cap.recovery_action.is_empty() {
                    "sigo computer link"
                } else {
                    cap.recovery_action.as_str()
                };
                return DoctorCheck::fail("relay", "unconfigured", cap.message.clone(), next);
            }
            DoctorCheck::fail(
                "relay",
                "unconfigured",
                "The Host daemon has no Service configured for Relay. Link this computer to an account.",
                "sigo computer link",
            )
        }
        Ok(RelayHealthState::Disconnected) => {
            if let Some(cap) = relay_degraded
                && !cap.message.is_empty()
            {
                let next = if cap.recovery_action.is_empty() {
                    LOGS_CMD
                } else {
                    cap.recovery_action.as_str()
                };
                return DoctorCheck::fail("relay", "disconnected", cap.message.clone(), next);
            }
            DoctorCheck::fail(
                "relay",
                "disconnected",
                "The Host daemon is not connected to Relay. Check its logs for Service discovery or network failures.",
                LOGS_CMD,
            )
        }
        _ => DoctorCheck::fail(
            "relay",
            "relay_unverified",
            "The Host daemon could not confirm its Relay connection state. Check the Host daemon logs.",
            LOGS_CMD,
        ),
    }
}

fn merge_degraded(
    from_hello: &[DegradedCapability],
    from_diag: &[DegradedCapability],
) -> Vec<DegradedCapability> {
    let mut merged: Vec<DegradedCapability> = from_diag.to_vec();
    for item in from_hello {
        if !merged.iter().any(|existing| existing.module == item.module) {
            merged.push(item.clone());
        }
    }
    merged.sort_by(|a, b| a.module.cmp(&b.module));
    merged
}

fn degraded_module_checks(degraded: &[DegradedCapability]) -> Vec<DoctorCheck> {
    degraded
        .iter()
        .filter(|cap| !matches!(cap.module.as_str(), "core" | "relay"))
        .map(|cap| {
            let code = degraded_code_str(cap.code);
            let next = if cap.recovery_action.is_empty() {
                LOGS_CMD.to_owned()
            } else {
                cap.recovery_action.clone()
            };
            DoctorCheck::fail(
                cap.module.clone(),
                code,
                format!("Module '{}' is degraded: {}", cap.module, cap.message),
                next,
            )
        })
        .collect()
}

fn account_and_link_checks(state_dir: &Path, offline: bool) -> (DoctorCheck, DoctorCheck) {
    let service = ServiceOrigin::from_env().ok();
    let (account_check, verified_account_id) = check_account(state_dir, service.as_ref(), offline);
    let link_check = check_link(
        state_dir,
        service.as_ref(),
        offline,
        verified_account_id.as_deref(),
    );
    (account_check, link_check)
}

fn check_account(
    state_dir: &Path,
    service: Option<&ServiceOrigin>,
    offline: bool,
) -> (DoctorCheck, Option<String>) {
    let Some(service) = service else {
        return (
            DoctorCheck::fail(
                "account",
                "invalid_service",
                "Set SIGO_SERVICE_ORIGIN to a valid Service origin.",
                "sigo login --help",
            ),
            None,
        );
    };

    // Check SIGO_TOKEN first, then stored credential (without creating files in state_dir).
    let (bearer, from_env) = if let Ok(env_token) =
        std::env::var("SIGO_TOKEN").map(SecretString::new)
    {
        if parse_personal_access_token(env_token.expose_secret()).is_err() {
            return (
                DoctorCheck::fail(
                    "account",
                    "invalid_token",
                    "SIGO_TOKEN is invalid. Replace it or remove it from your shell to use a stored credential.",
                    "env -u SIGO_TOKEN sigo login",
                ),
                None,
            );
        }
        (Some(env_token), true)
    } else if !state_dir.exists() {
        // Fresh state directory cannot hold a completion/fallback credential; avoid creating
        // anything on disk and report signed_out unless a keychain item exists.
        match AccountCredentialStore::open(state_dir, service.as_str()).read() {
            Ok(Some(cred)) => (Some(cred.bearer), false),
            Ok(None) => (None, false),
            Err(_) => {
                return (
                    DoctorCheck::fail(
                        "account",
                        "credential_unavailable",
                        "Could not read the account credential. Unlock your keychain or check access to the private credential file.",
                        "sigo whoami",
                    ),
                    None,
                );
            }
        }
    } else {
        match AccountCredentialStore::open(state_dir, service.as_str()).read() {
            Ok(Some(cred)) => (Some(cred.bearer), false),
            Ok(None) => (None, false),
            Err(_) => {
                return (
                    DoctorCheck::fail(
                        "account",
                        "credential_unavailable",
                        "Could not read the account credential. Unlock your keychain or check access to the private credential file.",
                        "sigo whoami",
                    ),
                    None,
                );
            }
        }
    };

    let Some(bearer) = bearer else {
        return (
            DoctorCheck::fail(
                "account",
                "signed_out",
                "No Sigo account credential is available.",
                "sigo login",
            ),
            None,
        );
    };

    if offline {
        return (
            DoctorCheck::skip(
                "account",
                "offline",
                "A credential is available locally. Its session was not verified.",
                DOCTOR_CMD,
            ),
            None,
        );
    }

    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return (
            DoctorCheck::fail(
                "account",
                "service_unreachable",
                "Could not verify the account with the Service. Check your connection and Service configuration.",
                "sigo whoami",
            ),
            None,
        );
    };

    let res = rt.block_on(async {
        let client = ServiceClient::with_timeout(service.clone(), ACCOUNT_TIMEOUT)?;
        client.get_session(bearer.expose_secret()).await
    });

    match res {
        Ok(Some(session)) => (
            DoctorCheck::pass(
                "account",
                "signed_in",
                "The Service accepted the Sigo account credential.",
            ),
            Some(session.user.id),
        ),
        Ok(None) | Err(ServiceError::Unauthorized) => (
            DoctorCheck::fail(
                "account",
                "session_expired",
                "The Service rejected the account credential. Replace an expired token or sign in again.",
                if from_env {
                    "env -u SIGO_TOKEN sigo login"
                } else {
                    "sigo login"
                },
            ),
            None,
        ),
        Err(ServiceError::RateLimited) => (
            DoctorCheck::fail(
                "account",
                "rate_limited",
                "The Service rate limited the account check. Wait a minute and retry.",
                DOCTOR_CMD,
            ),
            None,
        ),
        Err(_) => (
            DoctorCheck::fail(
                "account",
                "service_unreachable",
                "Could not verify the account with the Service. Check your connection and Service configuration.",
                "sigo whoami",
            ),
            None,
        ),
    }
}

fn superseded_link() -> DoctorCheck {
    DoctorCheck::fail(
        "link",
        "superseded",
        "Another Sigo replaced the account link of this computer.",
        "sigo computer link",
    )
}

fn check_link(
    state_dir: &Path,
    service: Option<&ServiceOrigin>,
    offline: bool,
    verified_account_id: Option<&str>,
) -> DoctorCheck {
    let retry_link = "sigo computer link";
    let Some(saved) = read_local_account_link(state_dir) else {
        return DoctorCheck::fail(
            "link",
            "not_linked",
            "This computer has no saved account link.",
            retry_link,
        );
    };
    if let Some(ended) = saved.ended {
        if ended.reason == LinkEnd::Superseded {
            return superseded_link();
        }
        return DoctorCheck::fail(
            "link",
            "unlinked",
            "This computer was unlinked from its account.",
            retry_link,
        );
    }

    let Ok(linked_origin) = ServiceOrigin::parse(&saved.service) else {
        return DoctorCheck::fail(
            "link",
            "invalid_link",
            "This computer's saved link has an invalid Service origin.",
            "sigo status",
        );
    };
    if let Some(active_service) = service
        && active_service.as_str() != linked_origin.as_str()
    {
        return DoctorCheck::fail(
            "link",
            "service_mismatch",
            "This computer is linked to a different Service. Use the linked Service to sign in.",
            "sigo login",
        );
    }
    if offline {
        return DoctorCheck::skip(
            "link",
            "offline",
            "An account link is saved locally. Its current state was not verified.",
            DOCTOR_CMD,
        );
    }

    let Some(environment_id) = read_environment_id_if_exists(state_dir) else {
        return DoctorCheck::fail(
            "link",
            "missing_environment_identity",
            "The saved account link is missing this computer's identity.",
            retry_link,
        );
    };

    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return DoctorCheck::fail(
            "link",
            "link_unverified",
            "Could not verify this computer's account link. Check your connection to the linked Service.",
            DOCTOR_CMD,
        );
    };

    let status = rt.block_on(async {
        let client = ServiceClient::with_timeout(linked_origin, ACCOUNT_TIMEOUT).ok()?;
        client
            .environment_link_status(&EnvironmentLinkStatusRequest {
                environment_id,
                account_id: saved.account_id.clone(),
                include_active: Some(true),
                public_key: None,
            })
            .await
            .ok()
    });

    let Some(status) = status else {
        return DoctorCheck::fail(
            "link",
            "link_unverified",
            "Could not verify this computer's account link. Check your connection to the linked Service.",
            DOCTOR_CMD,
        );
    };

    if status.superseded {
        return superseded_link();
    }
    if !status.linked {
        return DoctorCheck::fail(
            "link",
            "unlinked",
            "The Service no longer recognizes this computer's account link.",
            retry_link,
        );
    }
    if status.active == Some(false) {
        return DoctorCheck::fail(
            "link",
            "unlink_pending",
            "The Service is still removing this computer's account link. Wait for it to finish before linking again.",
            DOCTOR_CMD,
        );
    }
    if let Some(account_id) = verified_account_id
        && account_id != saved.account_id
    {
        return DoctorCheck::fail(
            "link",
            "account_mismatch",
            "The CLI and this computer use different accounts. Sign in with the linked account.",
            "env -u SIGO_TOKEN sigo login",
        );
    }
    DoctorCheck::pass(
        "link",
        "linked",
        "The Service confirmed this computer's account link.",
    )
}

fn linger_check() -> Option<DoctorCheck> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    #[cfg(unix)]
    let uid = sigo_host_core::current_euid();
    #[cfg(not(unix))]
    let uid = 0u32;

    Some(match query_systemd_linger() {
        Some(true) => DoctorCheck::pass(
            "linger",
            "enabled",
            "systemd can keep the Host daemon running after you sign out.",
        ),
        Some(false) => DoctorCheck::fail(
            "linger",
            "disabled",
            "systemd may stop the Host daemon when you sign out. Enable linger for this user.",
            format!("loginctl enable-linger {uid}"),
        ),
        None => DoctorCheck::fail(
            "linger",
            "unverified",
            "Could not read linger from systemd-logind. Check that it is running and can see your user session.",
            format!("loginctl show-user {uid} --property=Linger"),
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blocked_service_points_every_check_to_login_items() {
        let state_dir = std::env::temp_dir().join(format!("sigo-doctor-{}", std::process::id()));
        let next = DaemonServiceError::Blocked.next().to_owned();
        let registration = DoctorCheck::fail(
            "registration",
            "service_blocked",
            DaemonServiceError::Blocked.to_string(),
            next.clone(),
        );
        let (daemon, version, permissions, core, relay, _) =
            native_checks(&state_dir, &registration);
        for check in [daemon, version, permissions, core, relay] {
            assert_eq!(check.next.as_ref(), Some(&next), "{}", check.id);
        }
    }
}
