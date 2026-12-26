//! OS user service management (`launchd` LaunchAgent on macOS, `systemd --user` on Linux),
//! runtime store selection, and idempotent unregistration of legacy `sh.sigo.daemon.*` units
//! (ADR-0062, ADR-0068, ADR-0072).

use std::borrow::Cow;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use sigo_platform::service::{
    Launchd, OsServiceManager, ServiceAction, ServiceControlError, ServiceUnit, StartPermission,
    Systemd, UnitState,
};
use sigo_service_client::ServiceOrigin;
use thiserror::Error;
use uuid::Uuid;

use crate::health::{RuntimeVersion, StartupHealth, read_startup_health};
use crate::paths::{canonical_path, runtime_store_dir, sha256_hex};

/// Rust Host daemon service label prefix (distinct from legacy TypeScript `sh.sigo.daemon.*`).
pub const RUST_SERVICE_PREFIX: &str = "sh.sigo.host";

/// Legacy TypeScript Host daemon service label prefix unregistered idempotently during install.
pub const LEGACY_TS_SERVICE_PREFIX: &str = "sh.sigo.daemon.";

/// Desktop bundle attribution preserved on macOS LaunchAgents (ADR-0062).
pub const ASSOCIATED_BUNDLE_ID: &str = "sh.sigo.desktop";

/// Code signature that a macOS runtime executable must carry.
const RUNTIME_CODE_REQUIREMENT: &str = r#"identifier "sh.sigo.cli" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceManagerKind {
    Launchd,
    Systemd,
}

impl ServiceManagerKind {
    fn control(self) -> &'static dyn OsServiceManager {
        static LAUNCHD: Launchd = Launchd::new();
        static SYSTEMD: Systemd = Systemd::new();
        match self {
            Self::Launchd => &LAUNCHD,
            Self::Systemd => &SYSTEMD,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceState {
    NotInstalled,
    /// Not running, but it starts again at the next login.
    Stopped,
    /// The person turned the service off, and it stays off after a new login.
    TurnedOff,
    /// macOS does not let Sigo run in the background. Only the person can allow it, in System
    /// Settings.
    Blocked,
    Starting,
    Running,
    Stopping,
    Failed,
}

impl ServiceState {
    pub fn human_message(self) -> Cow<'static, str> {
        Cow::Borrowed(match self {
            Self::NotInstalled => {
                "The Host daemon service is not installed. Use sigo daemon install."
            }
            Self::Stopped => "The Host daemon service is stopped. Use sigo daemon start.",
            Self::TurnedOff => "The Host daemon service is turned off. Use sigo daemon start.",
            Self::Blocked => {
                let error = ServiceError::Blocked;
                return Cow::Owned(format!("{error} {}", error.next()));
            }
            Self::Starting => "The Host daemon service is starting.",
            Self::Running => "The Host daemon service is running.",
            Self::Stopping => "The Host daemon service is stopping.",
            Self::Failed => "The Host daemon service failed. Use sigo daemon logs.",
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceRegistration {
    pub home: PathBuf,
    pub state_directory: PathBuf,
    pub label: String,
    pub definition: PathBuf,
    pub log_file: PathBuf,
    pub manager: ServiceManagerKind,
    pub service_origin: String,
}

impl ServiceRegistration {
    fn unit(&self) -> ServiceUnit {
        ServiceUnit {
            label: self.label.clone(),
            definition: self.definition.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceStatus {
    pub installed: bool,
    pub state: ServiceState,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallServiceOutcome {
    pub status: ServiceStatus,
    pub removed_legacy_services: Vec<String>,
}

#[derive(Debug, Error)]
pub enum ServiceError {
    #[error("{message}")]
    Usage { message: String, next: String },

    #[error("{message}")]
    Failed { message: String, next: String },

    /// This session has no reachable service manager, so no service can run here.
    #[error("{message}")]
    Unavailable { message: String, next: String },

    /// The person turned off the background item, so launchd may not start the service.
    #[error("macOS does not allow Sigo to run in the background.")]
    Blocked,
}

/// Where macOS lets the person allow a background item again.
const ALLOW_IN_BACKGROUND: &str =
    "Open System Settings > General > Login Items & Extensions and allow Sigo.";

impl ServiceError {
    pub fn next(&self) -> &str {
        match self {
            Self::Usage { next, .. }
            | Self::Failed { next, .. }
            | Self::Unavailable { next, .. } => next,
            Self::Blocked => ALLOW_IN_BACKGROUND,
        }
    }

    pub fn is_usage(&self) -> bool {
        matches!(self, Self::Usage { .. })
    }
}

fn control_error(kind: ServiceManagerKind, error: ServiceControlError) -> ServiceError {
    let (message, next) = match (error, kind) {
        (ServiceControlError::ToolUnavailable, _) => (
            "Could not reach the system service manager.".to_owned(),
            "sigo daemon status",
        ),
        (ServiceControlError::NoUserSession, ServiceManagerKind::Launchd) => (
            "Could not reach launchd for this user. Sign in to the macOS desktop and try again."
                .to_owned(),
            "sigo daemon status",
        ),
        (ServiceControlError::NoUserSession, ServiceManagerKind::Systemd) => (
            "Could not reach systemd for this user. Sign in to a session with a systemd user manager."
                .to_owned(),
            "systemctl --user status",
        ),
        (ServiceControlError::Refused(action), _) => (
            format!("Could not {action} the Host daemon service."),
            "sigo daemon status",
        ),
        (ServiceControlError::StopTimeout, _) => (
            "Could not stop the Host daemon service.".to_owned(),
            "sigo daemon status",
        ),
    };
    let next = next.to_owned();
    match error {
        ServiceControlError::ToolUnavailable | ServiceControlError::NoUserSession => {
            ServiceError::Unavailable { message, next }
        }
        ServiceControlError::Refused(_) | ServiceControlError::StopTimeout => {
            ServiceError::Failed { message, next }
        }
    }
}

/// Computes the deterministic service registration metadata for `state_directory`.
pub fn daemon_registration(state_directory: &Path) -> Result<ServiceRegistration, ServiceError> {
    let manager = if cfg!(target_os = "macos") {
        ServiceManagerKind::Launchd
    } else if cfg!(target_os = "linux") {
        ServiceManagerKind::Systemd
    } else {
        return Err(ServiceError::Failed {
            message: "The Host daemon supports macOS and Linux.".to_owned(),
            next: "sigo --help".to_owned(),
        });
    };

    let home = std::env::var("HOME")
        .ok()
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| ServiceError::Failed {
            message: "HOME is not set.".to_owned(),
            next: "sigo daemon --help".to_owned(),
        })?;

    let canonical_state = canonical_path(state_directory).map_err(|err| ServiceError::Failed {
        message: format!("Could not resolve state directory: {err}"),
        next: "sigo daemon --help".to_owned(),
    })?;

    let origin = ServiceOrigin::from_env().map_err(|_| ServiceError::Usage {
        message: "SIGO_SERVICE_ORIGIN must be a Service origin.".to_owned(),
        next: "sigo daemon --help".to_owned(),
    })?;

    let origin_hash = &sha256_hex(origin.as_str().as_bytes())[..24];
    let state_hash = &sha256_hex(canonical_state.as_os_str().as_encoded_bytes())[..24];
    let label = format!("{RUST_SERVICE_PREFIX}.{origin_hash}.{state_hash}");

    let definition = match manager {
        ServiceManagerKind::Launchd => home
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{label}.plist")),
        ServiceManagerKind::Systemd => systemd_user_dir(&home).join(format!("{label}.service")),
    };
    let log_file = canonical_state.join("logs").join(format!("{label}.log"));

    for path in [&home, &definition, &log_file] {
        if path.to_string_lossy().chars().any(char::is_control) {
            return Err(ServiceError::Usage {
                message: "Service paths must not contain control characters.".to_owned(),
                next: "sigo daemon --help".to_owned(),
            });
        }
    }

    Ok(ServiceRegistration {
        home,
        state_directory: canonical_state,
        label,
        definition,
        log_file,
        manager,
        service_origin: origin.as_str().to_owned(),
    })
}

pub fn systemd_user_dir(home: &Path) -> PathBuf {
    let env_home = std::env::var_os("HOME").map(PathBuf::from);
    let xdg = if env_home.as_deref() == Some(home) {
        std::env::var("XDG_CONFIG_HOME").ok()
    } else {
        None
    };
    systemd_user_dir_with_xdg(home, xdg.as_deref())
}

fn systemd_user_dir_with_xdg(home: &Path, xdg_config_home: Option<&str>) -> PathBuf {
    let config = xdg_config_home
        .filter(|p| !p.is_empty() && Path::new(p).is_absolute())
        .map_or_else(|| home.join(".config"), PathBuf::from);
    config.join("systemd").join("user")
}

/// The executable a service definition launches: `<runtime store>/current/sigo`.
///
/// The service manager resolves `current` at every start, so selecting a runtime in the store is
/// enough for the next start to run it. A definition never names a version directory.
pub(crate) fn runtime_launcher(home: &Path) -> PathBuf {
    runtime_store_dir(home).join("current").join("sigo")
}

/// The path of `executable` that still names a Sigo runtime after an update: a selected release is
/// `<runtime store>/current/sigo`, whichever version that is by then.
pub fn lasting_executable(executable: &Path) -> PathBuf {
    let launcher = executable
        .parent()
        .and_then(Path::parent)
        .filter(|versions| versions.ends_with("versions"))
        .and_then(Path::parent)
        .map(|store| store.join("current").join("sigo"))
        .filter(|launcher| {
            let real = fs::canonicalize(launcher).ok();
            real.is_some() && real == fs::canonicalize(executable).ok()
        });
    launcher.unwrap_or_else(|| executable.to_path_buf())
}

/// Renders the macOS per-user LaunchAgent plist preserving Desktop attribution and exit classification.
///
/// `ProcessType` is `Interactive` because terminal input and echo cross the daemon. Without it,
/// launchd schedules the daemon below ordinary user processes and a busy Computer delays typing.
pub fn render_launchd_plist(reg: &ServiceRegistration) -> String {
    let exe = xml_escape(&runtime_launcher(&reg.home).to_string_lossy());
    let home = xml_escape(&reg.home.to_string_lossy());
    let state = xml_escape(&reg.state_directory.to_string_lossy());
    let origin = xml_escape(&reg.service_origin);
    let log = xml_escape(&reg.log_file.to_string_lossy());
    let label = xml_escape(&reg.label);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
<key>Label</key><string>{label}</string>
<key>AssociatedBundleIdentifiers</key><array><string>{ASSOCIATED_BUNDLE_ID}</string></array>
<key>ProgramArguments</key><array><string>{exe}</string><string>daemon</string><string>run</string></array>
<key>ProcessType</key><string>Interactive</string>
<key>RunAtLoad</key><true/>
<key>ExitTimeOut</key><integer>10</integer>
<key>ThrottleInterval</key><integer>10</integer>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>EnvironmentVariables</key><dict>
<key>HOME</key><string>{home}</string>
<key>SIGO_STATE_DIR</key><string>{state}</string>
<key>SIGO_SERVICE_ORIGIN</key><string>{origin}</string>
<key>SIGO_DAEMON_MANAGED</key><string>1</string>
</dict>
<key>StandardOutPath</key><string>{log}</string>
<key>StandardErrorPath</key><string>{log}</string>
</dict>
</plist>
"#
    )
}

/// Renders the Linux `systemd --user` unit file with exit classification and start throttling.
pub fn render_systemd_unit(reg: &ServiceRegistration) -> String {
    let exe = systemd_quote(&runtime_launcher(&reg.home).to_string_lossy());
    let env_home = systemd_quote(&format!("HOME={}", reg.home.to_string_lossy()));
    let env_state = systemd_quote(&format!(
        "SIGO_STATE_DIR={}",
        reg.state_directory.to_string_lossy()
    ));
    let env_origin = systemd_quote(&format!("SIGO_SERVICE_ORIGIN={}", reg.service_origin));
    let env_managed = systemd_quote("SIGO_DAEMON_MANAGED=1");
    let log = reg.log_file.to_string_lossy().replace('%', "%%");
    format!(
        r"[Unit]
Description=Sigo Host daemon
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
ExecStart=:{exe} daemon run
Environment={env_home}
Environment={env_state}
Environment={env_origin}
Environment={env_managed}
StandardOutput=append:{log}
StandardError=inherit
TimeoutStopSec=10s
Restart=on-failure
RestartSec=2s
UMask=0077

[Install]
WantedBy=default.target
"
    )
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn systemd_quote(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%");
    format!("\"{escaped}\"")
}

/// Resolves the currently selected signed runtime executable from the Rust runtime store.
///
/// Validates symlink confinement (`current` -> `versions/<version>/sigo`), monotonic version syntax,
/// and executable bit. Never reads legacy `~/.sigo/runtime`.
pub fn resolve_current_runtime(
    home: &Path,
) -> Result<(PathBuf, Option<RuntimeVersion>), ServiceError> {
    let store_path = runtime_store_dir(home);
    let unavailable = || ServiceError::Failed {
        message: "The Sigo runtime is unavailable. Use a trusted Sigo installer to restore it."
            .to_owned(),
        next: "sigo update".to_owned(),
    };

    let store = fs::canonicalize(&store_path).map_err(|_| unavailable())?;
    let versions_dir = store.join("versions");
    let pointer = store.join("current");

    let versions_meta = fs::symlink_metadata(&versions_dir).map_err(|_| unavailable())?;
    let pointer_meta = fs::symlink_metadata(&pointer).map_err(|_| unavailable())?;
    if !versions_meta.file_type().is_dir() || !pointer_meta.file_type().is_symlink() {
        return Err(unavailable());
    }

    let release = fs::canonicalize(&pointer).map_err(|_| unavailable())?;
    if release.parent() != Some(versions_dir.as_path()) {
        return Err(unavailable());
    }
    let version_name = release
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(unavailable)?;
    if version_name.is_empty()
        || !version_name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'_' | b'-'))
    {
        return Err(unavailable());
    }

    let executable = release.join("sigo");
    if executable.to_string_lossy().chars().any(char::is_control) {
        return Err(unavailable());
    }
    let exe_meta = fs::symlink_metadata(&executable).map_err(|_| unavailable())?;
    if !exe_meta.is_file() {
        return Err(unavailable());
    }
    #[cfg(unix)]
    if (exe_meta.permissions().mode() & 0o111) == 0 {
        return Err(unavailable());
    }

    let parsed_version = RuntimeVersion::parse(version_name);
    Ok((executable, parsed_version))
}

/// Verifies Developer ID signature and Apple notarization on macOS runtime executables (ADR-0062).
pub fn verify_runtime_signature(executable: &Path) -> Result<(), ServiceError> {
    #[cfg(target_os = "macos")]
    {
        verify_signature(&Launchd::new(), executable)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = executable;
        Ok(())
    }
}

/// Verifies Developer ID signature and Apple notarization using an injected `OsServiceManager`.
pub fn verify_runtime_signature_with(
    control: &dyn OsServiceManager,
    executable: &Path,
) -> Result<(), ServiceError> {
    verify_signature(control, executable)
}

fn verify_signature(control: &dyn OsServiceManager, executable: &Path) -> Result<(), ServiceError> {
    require_signature(control, executable, RUNTIME_CODE_REQUIREMENT)
}

fn require_signature(
    control: &dyn OsServiceManager,
    executable: &Path,
    requirement: &str,
) -> Result<(), ServiceError> {
    if control.verifies_signature(executable, requirement) {
        return Ok(());
    }
    Err(ServiceError::Failed {
        message: "The Sigo runtime must be signed and notarized.".to_owned(),
        next: "sigo update".to_owned(),
    })
}

/// Apple Developer Team ID: ten uppercase letters or digits, so it is safe inside a requirement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TeamId(String);

impl TeamId {
    pub fn parse(value: &str) -> Option<Self> {
        let valid = value.len() == 10
            && value
                .bytes()
                .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit());
        valid.then(|| Self(value.to_owned()))
    }
}

/// Reads the team that signed `executable`. `None` for unsigned and ad hoc signed code.
pub fn signing_team(control: &dyn OsServiceManager, executable: &Path) -> Option<TeamId> {
    TeamId::parse(&control.signing_team(executable)?)
}

/// Like [`verify_runtime_signature_with`], and the signer must also be `team`.
///
/// This does not prove notarization: `codesign --check-notarization` succeeds for code that has no
/// notarization ticket, such as an ad hoc signed binary. The `notarized` requirement would prove
/// it, but it may need Apple's servers, and an installed runtime has to start offline.
pub fn verify_runtime_signature_for_team(
    control: &dyn OsServiceManager,
    executable: &Path,
    team: &TeamId,
) -> Result<(), ServiceError> {
    // verify-nsh-bundle.sh looks for the team clause to prove that a signed Desktop runs this check.
    let requirement = format!(
        "{RUNTIME_CODE_REQUIREMENT} and certificate leaf[subject.OU] = \"{}\"",
        team.0
    );
    require_signature(control, executable, &requirement)
}

/// Idempotently unregisters and removes any legacy TypeScript `sh.sigo.daemon.*` LaunchAgents
/// (macOS) or `systemd --user` units (Linux) so the legacy daemon cannot stay resident beside
/// the Rust daemon (ADR-0072). Returns the labels removed.
pub fn unregister_legacy_ts_services(home: &Path, manager: ServiceManagerKind) -> Vec<String> {
    unregister_legacy_units(home, manager, manager.control())
}

/// Idempotently unregisters legacy TypeScript `sh.sigo.daemon.*` services using an injected
/// `OsServiceManager`.
pub fn unregister_legacy_ts_services_with(
    home: &Path,
    manager: ServiceManagerKind,
    control: &dyn OsServiceManager,
) -> Vec<String> {
    unregister_legacy_units(home, manager, control)
}

fn unregister_legacy_units(
    home: &Path,
    manager: ServiceManagerKind,
    control: &dyn OsServiceManager,
) -> Vec<String> {
    let mut removed = Vec::new();
    let (dir, ext) = match manager {
        ServiceManagerKind::Launchd => (home.join("Library").join("LaunchAgents"), ".plist"),
        ServiceManagerKind::Systemd => (systemd_user_dir(home), ".service"),
    };
    let Ok(entries) = fs::read_dir(&dir) else {
        return removed;
    };

    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !name_str.starts_with(LEGACY_TS_SERVICE_PREFIX) || !name_str.ends_with(ext) {
            continue;
        }
        let unit = ServiceUnit {
            label: name_str.trim_end_matches(ext).to_owned(),
            definition: entry.path(),
        };
        // The files go away even when the manager does not know the unit.
        let _ = control.unregister(&unit);
        let _ = fs::remove_file(&unit.definition);
        if manager == ServiceManagerKind::Systemd {
            let _ = fs::remove_file(dir.join("default.target.wants").join(name_str));
        }
        removed.push(unit.label);
    }
    if !removed.is_empty() {
        let _ = control.reload();
    }
    removed.sort();
    removed
}

fn replace_service_definition(definition: &Path, contents: &str) -> Result<(), ServiceError> {
    let tmp_path = definition.with_file_name(format!(
        "{}.{}.tmp",
        definition
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("service"),
        Uuid::new_v4()
    ));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);

    let write_res = (|| -> std::io::Result<()> {
        let mut file = opts.open(&tmp_path)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, definition)?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(ServiceError::Failed {
            message: format!("Could not write service definition: {err}"),
            next: "sigo daemon status".to_owned(),
        });
    }
    Ok(())
}

fn render_service_definition(reg: &ServiceRegistration) -> String {
    match reg.manager {
        ServiceManagerKind::Launchd => render_launchd_plist(reg),
        ServiceManagerKind::Systemd => render_systemd_unit(reg),
    }
}

/// Whether the definition on disk differs from the one this release renders, including a missing
/// definition.
pub(crate) fn service_definition_outdated(reg: &ServiceRegistration) -> Result<bool, ServiceError> {
    match fs::read_to_string(&reg.definition) {
        Ok(current) => Ok(current != render_service_definition(reg)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(err) => Err(ServiceError::Failed {
            message: format!("Could not read service definition: {err}"),
            next: "sigo daemon status".to_owned(),
        }),
    }
}

/// Atomically writes the definition this release renders (`0600`) and creates the log file
/// (`0600`). The service manager reads it at the next registration or restart.
pub(crate) fn write_service_definition(reg: &ServiceRegistration) -> Result<(), ServiceError> {
    create_private_dir(&reg.state_directory)?;
    if let Some(parent) = reg.definition.parent() {
        create_private_dir(parent)?;
    }
    if let Some(log_dir) = reg.log_file.parent() {
        create_private_dir(log_dir)?;
    }

    let mut log_opts = OpenOptions::new();
    log_opts.create(true).append(true);
    #[cfg(unix)]
    log_opts.mode(0o600);
    log_opts
        .open(&reg.log_file)
        .map_err(|err| ServiceError::Failed {
            message: format!("Could not prepare service log file: {err}"),
            next: "sigo daemon status".to_owned(),
        })?;

    replace_service_definition(&reg.definition, &render_service_definition(reg))
}

pub fn has_service_definition(reg: &ServiceRegistration) -> Result<bool, ServiceError> {
    match fs::symlink_metadata(&reg.definition) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(ServiceError::Failed {
            message: "The Host daemon service definition must be a regular file.".to_owned(),
            next: "sigo daemon status".to_owned(),
        }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(ServiceError::Failed {
            message: format!("Could not inspect service definition: {err}"),
            next: "sigo daemon status".to_owned(),
        }),
    }
}

/// Acquires the registration concurrency lock (`BEGIN IMMEDIATE` + 10s busy timeout).
fn acquire_registration_lock(home: &Path) -> Result<Connection, ServiceError> {
    let lock_root = runtime_store_dir(home).parent().map_or_else(
        || home.join(crate::paths::DEFAULT_STATE_DIR_NAME),
        Path::to_path_buf,
    );
    create_private_dir(&lock_root)?;
    let lock_path = lock_root.join("daemon-registration.lock");
    let conn = Connection::open_with_flags(
        &lock_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| ServiceError::Failed {
        message: format!("Could not open daemon registration lock: {err}"),
        next: "sigo daemon status".to_owned(),
    })?;
    let _ = conn.busy_timeout(Duration::from_secs(10));
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|_| ServiceError::Failed {
        message: "Could not lock the Host daemon registration. Wait for the other operation to finish.".to_owned(),
        next: "sigo daemon status".to_owned(),
    })?;
    Ok(conn)
}

/// Runs service operations for one registration under the Sigo registration lock.
pub struct ServiceController<'a> {
    reg: &'a ServiceRegistration,
    control: &'a dyn OsServiceManager,
}

impl<'a> ServiceController<'a> {
    pub fn new(reg: &'a ServiceRegistration) -> Self {
        Self {
            reg,
            control: reg.manager.control(),
        }
    }

    /// Constructs a service facade backed by a caller-supplied `OsServiceManager` (for fakes/tests).
    pub fn with_manager(reg: &'a ServiceRegistration, control: &'a dyn OsServiceManager) -> Self {
        Self { reg, control }
    }

    pub(crate) fn registration(&self) -> &'a ServiceRegistration {
        self.reg
    }

    fn check<T>(&self, result: Result<T, ServiceControlError>) -> Result<T, ServiceError> {
        result.map_err(|error| control_error(self.reg.manager, error))
    }

    pub fn status(&self) -> Result<ServiceStatus, ServiceError> {
        let installed = has_service_definition(self.reg)?;
        let unit = self.check(self.control.status(&self.reg.unit()))?;
        let state = match unit.state {
            UnitState::NotLoaded if !installed => ServiceState::NotInstalled,
            UnitState::NotLoaded | UnitState::Stopped => match self.start_permission()? {
                StartPermission::Allowed => ServiceState::Stopped,
                StartPermission::Disabled => ServiceState::TurnedOff,
                StartPermission::NeedsApproval => ServiceState::Blocked,
            },
            UnitState::Starting => ServiceState::Starting,
            UnitState::Running => ServiceState::Running,
            UnitState::Stopping => ServiceState::Stopping,
            UnitState::Failed => ServiceState::Failed,
        };
        Ok(ServiceStatus {
            installed,
            state,
            pid: unit.pid,
        })
    }

    fn start_permission(&self) -> Result<StartPermission, ServiceError> {
        self.check(self.control.start_permission(&self.reg.unit()))
    }

    /// Turns the service on for an explicit request to run it. Automatic starts never call this.
    fn turn_on(&self) -> Result<(), ServiceError> {
        match self.start_permission()? {
            StartPermission::Allowed => Ok(()),
            StartPermission::Disabled => self.check(self.control.enable(&self.reg.unit())),
            StartPermission::NeedsApproval => Err(ServiceError::Blocked),
        }
    }

    /// Checks an attempt to start the unit. The manager only says that it refused, so this asks
    /// again whether the person disallowed the background item in the meantime.
    fn check_start(&self, result: Result<(), ServiceControlError>) -> Result<(), ServiceError> {
        if let Err(ServiceControlError::Refused(_)) = result
            && self.start_permission()? == StartPermission::NeedsApproval
        {
            return Err(ServiceError::Blocked);
        }
        self.check(result)
    }

    /// Registers the service with the definition this release renders. An outdated definition is
    /// rewritten only for a signed runtime, and a loaded unit is restarted so the service manager
    /// reads it.
    pub fn install(&self) -> Result<InstallServiceOutcome, ServiceError> {
        let reg = self.reg;
        let _lock = acquire_registration_lock(&reg.home)?;
        let outdated = service_definition_outdated(reg)?;
        if outdated {
            let (executable, _version) = resolve_current_runtime(&reg.home)?;
            verify_signature(self.control, &executable)?;
        }
        self.turn_on()?;
        let removed_legacy_services = unregister_legacy_units(&reg.home, reg.manager, self.control);
        let unit = reg.unit();
        let loaded =
            outdated && self.check(self.control.status(&unit))?.state != UnitState::NotLoaded;
        if outdated {
            write_service_definition(reg)?;
        }
        if loaded {
            self.check_start(self.control.restart(&unit))?;
        } else {
            self.check_start(self.control.register(&unit, is_backing_off(reg)))?;
        }
        Ok(InstallServiceOutcome {
            status: self.status()?,
            removed_legacy_services,
        })
    }

    pub fn uninstall(&self) -> Result<ServiceStatus, ServiceError> {
        let _lock = acquire_registration_lock(&self.reg.home)?;
        if self.status()?.state != ServiceState::NotInstalled {
            self.check(self.control.unregister(&self.reg.unit()))?;
            let _ = fs::remove_file(&self.reg.definition);
            self.check(self.control.reload())?;
        }
        self.status()
    }

    pub fn start(&self) -> Result<ServiceStatus, ServiceError> {
        let _lock = self.lock_installed()?;
        self.turn_on()?;
        let retry_now = is_backing_off(self.reg);
        self.check_start(self.control.start(&self.reg.unit(), retry_now))?;
        self.status()
    }

    /// Turns the service off. It stays off after a new login, until [`Self::start`],
    /// [`Self::restart`] or [`Self::install`] turns it on again.
    pub fn stop(&self) -> Result<ServiceStatus, ServiceError> {
        let _lock = self.lock_installed()?;
        self.check(self.control.disable(&self.reg.unit()))?;
        self.check(self.control.stop(&self.reg.unit()))?;
        self.status()
    }

    pub fn restart(&self) -> Result<ServiceStatus, ServiceError> {
        let _lock = self.lock_installed()?;
        self.turn_on()?;
        self.check_start(self.control.restart(&self.reg.unit()))?;
        self.status()
    }

    /// Runs the selected runtime in the service: writes the definition this release renders, and
    /// starts a new process. For the updater, which has verified the runtime. It never turns on a
    /// service that the person turned off, so the manager refuses that one.
    pub(crate) fn run_selected_runtime(&self) -> Result<ServiceStatus, ServiceError> {
        let _lock = acquire_registration_lock(&self.reg.home)?;
        let unit = self.reg.unit();
        match self.start_permission()? {
            StartPermission::NeedsApproval => return Err(ServiceError::Blocked),
            // launchd keeps the entry of a service that no longer exists.
            StartPermission::Disabled if !has_service_definition(self.reg)? => {
                self.check(self.control.enable(&unit))?;
            }
            StartPermission::Disabled => {
                return Err(control_error(
                    self.reg.manager,
                    ServiceControlError::Refused(ServiceAction::Start),
                ));
            }
            StartPermission::Allowed => {}
        }
        let loaded = self.check(self.control.status(&unit))?.state != UnitState::NotLoaded;
        if service_definition_outdated(self.reg)? {
            write_service_definition(self.reg)?;
        }
        if loaded {
            self.check_start(self.control.restart(&unit))?;
        } else {
            self.check_start(self.control.register(&unit, false))?;
        }
        self.status()
    }

    fn lock_installed(&self) -> Result<Connection, ServiceError> {
        let lock = acquire_registration_lock(&self.reg.home)?;
        if has_service_definition(self.reg)? {
            return Ok(lock);
        }
        Err(ServiceError::Failed {
            message: "The Host daemon service is not installed.".to_owned(),
            next: "sigo daemon install".to_owned(),
        })
    }
}

/// Queries the current OS service manager status without modifying anything on disk.
pub fn query_service_status(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    ServiceController::new(reg).status()
}

/// Installs and starts the Host daemon OS user service, idempotently removing legacy `sh.sigo.daemon.*`.
pub fn install_service(reg: &ServiceRegistration) -> Result<InstallServiceOutcome, ServiceError> {
    ServiceController::new(reg).install()
}

pub fn uninstall_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    ServiceController::new(reg).uninstall()
}

pub fn start_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    ServiceController::new(reg).start()
}

pub fn stop_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    ServiceController::new(reg).stop()
}

pub fn restart_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    ServiceController::new(reg).restart()
}

/// Restarts the service with the runtime that the updater selected. This never turns the service on.
pub(crate) fn run_selected_runtime(
    reg: &ServiceRegistration,
) -> Result<ServiceStatus, ServiceError> {
    ServiceController::new(reg).run_selected_runtime()
}

/// Reads the last 100 lines of the Host daemon logs (preferring bounded `tracing` logs in
/// `<state_dir>/logs/daemon.log`, falling back to the OS service stdout/stderr log file).
pub fn read_service_logs(reg: &ServiceRegistration) -> Result<String, ServiceError> {
    if let Ok(daemon_logs) = crate::logging::read_daemon_log_tail(&reg.state_directory, 100)
        && !daemon_logs.is_empty()
    {
        return Ok(daemon_logs);
    }
    let contents = match fs::read_to_string(&reg.log_file) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(err) => {
            return Err(ServiceError::Failed {
                message: format!("Could not read recent logs for the Host daemon service: {err}"),
                next: "sigo daemon status".to_owned(),
            });
        }
    };
    let lines: Vec<&str> = contents.lines().collect();
    let start = lines.len().saturating_sub(100);
    let mut out = lines.get(start..).unwrap_or_default().join("\n");
    if !out.is_empty() && contents.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

/// Reports whether systemd keeps this user's services running after logout (`loginctl` Linger).
pub fn query_systemd_linger() -> Option<bool> {
    #[cfg(target_os = "linux")]
    {
        Systemd::new().lingers()
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

fn is_backing_off(reg: &ServiceRegistration) -> bool {
    matches!(
        read_startup_health(&reg.state_directory).ok().flatten(),
        Some(StartupHealth::Failed { .. })
    )
}

fn create_private_dir(path: &Path) -> Result<(), ServiceError> {
    if path.exists() {
        return Ok(());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(path).map_err(|err| ServiceError::Failed {
        message: format!("Could not create directory {}: {err}", path.display()),
        next: "sigo daemon status".to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use sigo_platform::service::FakeServiceManager;

    #[cfg(unix)]
    #[test]
    fn a_selected_release_is_named_by_the_path_that_updates_keep() {
        let store = std::env::temp_dir().join(format!("sigo-lasting-{}", uuid::Uuid::new_v4()));
        let release = |version: &str| store.join("versions").join(version).join("sigo");
        for version in ["1.0.0", "1.1.0"] {
            fs::create_dir_all(release(version).parent().unwrap()).unwrap();
            fs::write(release(version), version).unwrap();
        }
        std::os::unix::fs::symlink("versions/1.1.0", store.join("current")).unwrap();
        let selected = store.join("current").join("sigo");
        assert_eq!(lasting_executable(&release("1.1.0")), selected);
        // Not the selected one, and not a release at all.
        assert_eq!(lasting_executable(&release("1.0.0")), release("1.0.0"));
        assert_eq!(lasting_executable(&selected), selected);
        fs::remove_dir_all(&store).unwrap();
    }

    #[test]
    fn team_pinned_runtime_accepts_only_sigo_signed_by_that_team() {
        let runtime = Path::new("/Applications/Sigo.app/Contents/Resources/host-daemon/sigo");
        let team = TeamId::parse("AB12CD34EF").unwrap();
        let accepts = |control: FakeServiceManager| {
            verify_runtime_signature_for_team(&control, runtime, &team).is_ok()
        };
        assert!(accepts(FakeServiceManager::signed_by(
            "sh.sigo.cli",
            "AB12CD34EF"
        )));
        assert!(!accepts(FakeServiceManager::signed_by(
            "sh.sigo.cli",
            "ZZ99ZZ99ZZ"
        )));
        assert!(!accepts(FakeServiceManager::signed_by(
            "com.example.tool",
            "AB12CD34EF"
        )));
        assert!(!accepts(FakeServiceManager::rejecting_signatures()));

        // The CLI updater keeps accepting any Developer ID team.
        let other_team = FakeServiceManager::signed_by("sh.sigo.cli", "ZZ99ZZ99ZZ");
        assert!(verify_runtime_signature_with(&other_team, runtime).is_ok());
    }

    #[test]
    fn team_id_cannot_extend_a_requirement() {
        assert!(TeamId::parse("AB12CD34EF").is_some());
        for invalid in ["", "not set", "ab12cd34ef", "AB12CD34E", "A\" or true"] {
            assert_eq!(TeamId::parse(invalid), None, "{invalid}");
        }
    }

    use super::*;

    #[test]
    fn plist_and_systemd_unit_preserve_adr_0062_and_0068_contracts() {
        let reg = ServiceRegistration {
            home: PathBuf::from("/tmp/home"),
            state_directory: PathBuf::from("/tmp/state & %$"),
            label: "sh.sigo.host.aaaa.bbbb".to_owned(),
            definition: PathBuf::from(
                "/tmp/home/Library/LaunchAgents/sh.sigo.host.aaaa.bbbb.plist",
            ),
            log_file: PathBuf::from("/tmp/state & %$/logs/sh.sigo.host.aaaa.bbbb.log"),
            manager: ServiceManagerKind::Launchd,
            service_origin: "https://api.sigo.sh".to_owned(),
        };

        let plist = render_launchd_plist(&reg);
        assert!(plist.contains(
            "<key>AssociatedBundleIdentifiers</key><array><string>sh.sigo.desktop</string></array>"
        ));
        assert!(plist.contains("<key>ProcessType</key><string>Interactive</string>"));
        assert!(plist.contains("<key>RunAtLoad</key><true/>"));
        assert!(plist.contains("<key>SuccessfulExit</key><false/>"));
        assert!(plist.contains("<key>ThrottleInterval</key><integer>10</integer>"));
        assert!(plist.contains("SIGO_DAEMON_MANAGED</key><string>1</string>"));
        assert!(plist.contains("/tmp/state &amp; %$"));

        let unit = render_systemd_unit(&reg);
        assert!(
            unit.contains("ExecStart=:\"/tmp/home/.sigo-host/runtime/current/sigo\" daemon run")
        );
        assert!(unit.contains("Restart=on-failure"));
        assert!(unit.contains("StartLimitBurst=5"));
        assert!(unit.contains("UMask=0077"));
        assert!(unit.contains("%%$"));
    }

    #[test]
    fn legacy_ts_unregistration_is_idempotent_and_preserves_rust_service_files() {
        let root = std::env::temp_dir().join(format!(
            "sigo-legacy-clean-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        let agents = root.join("Library/LaunchAgents");
        fs::create_dir_all(&agents).unwrap();

        let legacy = agents.join("sh.sigo.daemon.abc123.def456.plist");
        let rust_svc = agents.join("sh.sigo.host.abc123.def456.plist");
        fs::write(&legacy, "legacy").unwrap();
        fs::write(&rust_svc, "rust").unwrap();

        let control = FakeServiceManager::default();
        let removed = unregister_legacy_units(&root, ServiceManagerKind::Launchd, &control);
        assert_eq!(removed, vec!["sh.sigo.daemon.abc123.def456"]);
        assert!(!legacy.exists());
        assert!(rust_svc.exists());

        // Second invocation is idempotent.
        let removed_again = unregister_legacy_units(&root, ServiceManagerKind::Launchd, &control);
        assert_eq!(removed_again, Vec::<String>::new());
        let calls = ["unregister sh.sigo.daemon.abc123.def456", "reload"];
        assert_eq!(control.calls(), calls);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_ts_systemd_unregistration_is_idempotent_and_cleans_wants_symlink() {
        let root = std::env::temp_dir().join(format!(
            "sigo-legacy-systemd-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        let unit_dir = root.join(".config/systemd/user");
        let wants_dir = unit_dir.join("default.target.wants");
        fs::create_dir_all(&wants_dir).unwrap();

        let legacy_unit = unit_dir.join("sh.sigo.daemon.abc123.def456.service");
        let legacy_link = wants_dir.join("sh.sigo.daemon.abc123.def456.service");
        let rust_unit = unit_dir.join("sh.sigo.host.abc123.def456.service");
        fs::write(&legacy_unit, "[Unit]\nDescription=Legacy\n").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&legacy_unit, &legacy_link).unwrap();
        fs::write(&rust_unit, "[Unit]\nDescription=Rust\n").unwrap();

        let control = FakeServiceManager::default();
        let removed = unregister_legacy_units(&root, ServiceManagerKind::Systemd, &control);
        assert_eq!(removed, vec!["sh.sigo.daemon.abc123.def456"]);
        assert!(!legacy_unit.exists());
        assert!(!legacy_link.exists());
        assert!(rust_unit.exists());

        let removed_again = unregister_legacy_units(&root, ServiceManagerKind::Systemd, &control);
        assert_eq!(removed_again, Vec::<String>::new());
        let calls = ["unregister sh.sigo.daemon.abc123.def456", "reload"];
        assert_eq!(control.calls(), calls);

        let _ = fs::remove_dir_all(&root);
    }

    /// Temporary home with a selected runtime, and a registration inside it.
    struct TestHome(ServiceRegistration);

    impl TestHome {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("sigo-service-{}", Uuid::new_v4()));
            let release = runtime_store_dir(&root).join("versions/1.0.0");
            fs::create_dir_all(&release).unwrap();
            let executable = release.join("sigo");
            fs::write(&executable, "").unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
            let current = runtime_store_dir(&root).join("current");
            std::os::unix::fs::symlink("versions/1.0.0", current).unwrap();
            let state_directory = root.join("state");
            Self(ServiceRegistration {
                label: "sh.sigo.host.test".to_owned(),
                definition: root.join("Library/LaunchAgents/sh.sigo.host.test.plist"),
                log_file: state_directory.join("logs/service.log"),
                state_directory,
                manager: ServiceManagerKind::Launchd,
                service_origin: "https://api.sigo.sh".to_owned(),
                home: root,
            })
        }

        fn controller<'a>(&'a self, control: &'a FakeServiceManager) -> ServiceController<'a> {
            ServiceController {
                reg: &self.0,
                control,
            }
        }
    }

    impl Drop for TestHome {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0.home);
        }
    }

    #[test]
    fn service_lifecycle_tracks_the_definition_and_the_manager() {
        let home = TestHome::new();
        let control = FakeServiceManager::default();
        let service = home.controller(&control);
        let state = || service.status().unwrap().state;

        assert_eq!(state(), ServiceState::NotInstalled);
        let error = service.start().unwrap_err();
        assert_eq!(error.next(), "sigo daemon install");

        assert_eq!(
            service.install().unwrap().status.state,
            ServiceState::Running
        );
        assert!(home.0.definition.exists());
        assert_eq!(service.stop().unwrap().state, ServiceState::TurnedOff);
        assert_eq!(service.start().unwrap().state, ServiceState::Running);
        assert_eq!(service.restart().unwrap().state, ServiceState::Running);
        let removed = service.uninstall().unwrap();
        assert_eq!(removed.state, ServiceState::NotInstalled);
        assert!(!home.0.definition.exists());

        let calls = [
            "register",
            "disable",
            "stop",
            "enable",
            "start",
            "restart",
            "unregister",
        ]
        .map(|call| format!("{call} sh.sigo.host.test"));
        assert_eq!(
            control.calls(),
            [&calls[..], &["reload".to_owned()]].concat()
        );
    }

    #[test]
    fn the_updater_does_not_turn_on_a_service_that_the_person_turned_off() {
        let home = TestHome::new();
        let control = FakeServiceManager::default();
        let service = home.controller(&control);
        service.install().unwrap();
        service.stop().unwrap();

        assert!(service.run_selected_runtime().is_err());
        assert_eq!(service.status().unwrap().state, ServiceState::TurnedOff);

        // Each explicit request turns it on again.
        for turn_on in [
            ServiceController::start,
            ServiceController::restart,
            |service: &ServiceController<'_>| Ok(service.install()?.status),
        ] {
            assert_eq!(turn_on(&service).unwrap().state, ServiceState::Running);
            service.stop().unwrap();
        }
    }

    #[test]
    fn a_disallowed_background_item_has_its_own_state_and_error() {
        let home = TestHome::new();
        let control = FakeServiceManager::default();
        let service = home.controller(&control);
        service.install().unwrap();
        service.stop().unwrap();
        control.set_permission(&home.0.unit(), StartPermission::NeedsApproval);

        assert_eq!(service.status().unwrap().state, ServiceState::Blocked);
        for error in [
            service.start().unwrap_err(),
            service.restart().unwrap_err(),
            service.install().unwrap_err(),
            service.run_selected_runtime().unwrap_err(),
        ] {
            assert!(matches!(error, ServiceError::Blocked), "{error}");
            assert!(error.next().contains("Login Items"));
        }
    }

    #[test]
    fn definitions_launch_the_selected_runtime_instead_of_a_version() {
        let home = TestHome::new();
        let launcher = runtime_launcher(&home.0.home);
        assert!(launcher.ends_with(".sigo-host/runtime/current/sigo"));
        let plist = render_launchd_plist(&home.0);
        let program = format!(
            "<key>ProgramArguments</key><array><string>{}</string>",
            launcher.display()
        );
        assert!(plist.contains(&program));
        assert!(!plist.contains("versions/"));
    }

    #[test]
    fn install_rewrites_an_outdated_definition_and_restarts_the_loaded_unit() {
        let home = TestHome::new();
        let control = FakeServiceManager::default();
        let service = home.controller(&control);
        service.install().unwrap();
        let pinned = render_launchd_plist(&home.0).replace("current/sigo", "versions/0.9.0/sigo");
        fs::write(&home.0.definition, &pinned).unwrap();

        service.install().unwrap();
        assert_eq!(
            fs::read_to_string(&home.0.definition).unwrap(),
            render_launchd_plist(&home.0)
        );
        // An unchanged definition only registers again; the manager keeps the running unit.
        service.install().unwrap();
        let calls =
            ["register", "restart", "register"].map(|call| format!("{call} sh.sigo.host.test"));
        assert_eq!(control.calls(), calls);
    }

    #[test]
    fn install_keeps_an_outdated_definition_when_the_runtime_is_unsigned() {
        let home = TestHome::new();
        fs::create_dir_all(home.0.definition.parent().unwrap()).unwrap();
        fs::write(&home.0.definition, "<plist/>").unwrap();
        let control = FakeServiceManager::rejecting_signatures();
        let error = home.controller(&control).install().unwrap_err();
        assert_eq!(
            error.to_string(),
            "The Sigo runtime must be signed and notarized."
        );
        assert_eq!(fs::read_to_string(&home.0.definition).unwrap(), "<plist/>");
        assert_eq!(control.calls(), Vec::<String>::new());
    }

    #[test]
    fn unsigned_runtime_is_never_registered() {
        let home = TestHome::new();
        let control = FakeServiceManager::rejecting_signatures();
        let error = home.controller(&control).install().unwrap_err();
        assert_eq!(
            error.to_string(),
            "The Sigo runtime must be signed and notarized."
        );
        assert!(!home.0.definition.exists());
        assert_eq!(control.calls(), Vec::<String>::new());
    }

    #[test]
    fn failed_unregistration_keeps_the_definition() {
        let home = TestHome::new();
        let control = FakeServiceManager::default();
        let service = home.controller(&control);
        service.install().unwrap();
        control.refuse(ServiceAction::Unregister);
        let error = service.uninstall().unwrap_err();
        assert_eq!(
            error.to_string(),
            "Could not unregister the Host daemon service."
        );
        assert!(home.0.definition.exists());
    }

    #[test]
    fn manager_errors_name_the_next_step() {
        let next = |kind| {
            let error = control_error(kind, ServiceControlError::NoUserSession);
            error.next().to_owned()
        };
        assert_eq!(next(ServiceManagerKind::Launchd), "sigo daemon status");
        assert_eq!(next(ServiceManagerKind::Systemd), "systemctl --user status");
    }

    #[test]
    fn systemd_user_dir_respects_absolute_xdg_and_ignores_relative_or_foreign_home() {
        let home = Path::new("/tmp/fake-home");
        assert_eq!(
            systemd_user_dir_with_xdg(home, Some("/custom/xdg")),
            PathBuf::from("/custom/xdg/systemd/user")
        );
        assert_eq!(
            systemd_user_dir_with_xdg(home, Some("relative/xdg")),
            home.join(".config/systemd/user")
        );
        assert_eq!(
            systemd_user_dir_with_xdg(home, None),
            home.join(".config/systemd/user")
        );
        // Synthetic home != $HOME must not inherit process XDG_CONFIG_HOME.
        assert_eq!(systemd_user_dir(home), home.join(".config/systemd/user"));
    }
}
