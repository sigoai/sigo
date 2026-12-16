//! OS user service management (`launchd` LaunchAgent on macOS, `systemd --user` on Linux),
//! runtime store selection, and idempotent unregistration of legacy `sh.sigo.daemon.*` units
//! (ADR-0062, ADR-0068, ADR-0072).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(target_os = "macos")]
use std::process::Stdio;
use std::thread;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceManagerKind {
    Launchd,
    Systemd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceState {
    NotInstalled,
    Stopped,
    Starting,
    Running,
    Stopping,
    Failed,
}

impl ServiceState {
    pub const fn human_message(self) -> &'static str {
        match self {
            Self::NotInstalled => {
                "The Host daemon service is not installed. Use sigo daemon install."
            }
            Self::Stopped => "The Host daemon service is stopped. Use sigo daemon start.",
            Self::Starting => "The Host daemon service is starting.",
            Self::Running => "The Host daemon service is running.",
            Self::Stopping => "The Host daemon service is stopping.",
            Self::Failed => "The Host daemon service failed. Use sigo daemon logs.",
        }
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
}

impl ServiceError {
    pub fn next(&self) -> &str {
        match self {
            Self::Usage { next, .. } | Self::Failed { next, .. } => next,
        }
    }

    pub fn is_usage(&self) -> bool {
        matches!(self, Self::Usage { .. })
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
        if path.to_string_lossy().chars().any(|c| c.is_control()) {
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
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".config"));
    config.join("systemd").join("user")
}

/// Renders the macOS per-user LaunchAgent plist preserving Desktop attribution and exit classification.
///
/// `ProcessType` is `Interactive` because terminal input and echo cross the daemon. Without it,
/// launchd schedules the daemon below ordinary user processes and a busy Computer delays typing.
pub fn render_launchd_plist(reg: &ServiceRegistration, executable: &Path) -> String {
    let exe = xml_escape(&executable.to_string_lossy());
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
pub fn render_systemd_unit(reg: &ServiceRegistration, executable: &Path) -> String {
    let exe = systemd_quote(&executable.to_string_lossy());
    let env_home = systemd_quote(&format!("HOME={}", reg.home.to_string_lossy()));
    let env_state = systemd_quote(&format!(
        "SIGO_STATE_DIR={}",
        reg.state_directory.to_string_lossy()
    ));
    let env_origin = systemd_quote(&format!("SIGO_SERVICE_ORIGIN={}", reg.service_origin));
    let env_managed = systemd_quote("SIGO_DAEMON_MANAGED=1");
    let log = reg.log_file.to_string_lossy().replace('%', "%%");
    format!(
        r#"[Unit]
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
"#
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
    if executable.to_string_lossy().chars().any(|c| c.is_control()) {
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
        let requirement = r#"identifier "sh.sigo.cli" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#;
        let output = Command::new("/usr/bin/codesign")
            .args([
                "--verify",
                "--strict",
                "--check-notarization",
                &format!("-R={requirement}"),
            ])
            .arg(executable)
            .env("LC_ALL", "C")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        match output {
            Ok(status) if status.success() => Ok(()),
            _ => Err(ServiceError::Failed {
                message: "The Sigo runtime must be signed and notarized.".to_owned(),
                next: "sigo update".to_owned(),
            }),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = executable;
        Ok(())
    }
}

/// Idempotently unregisters and removes any legacy TypeScript `sh.sigo.daemon.*` LaunchAgents
/// (macOS) or `systemd --user` units (Linux) so the legacy daemon cannot stay resident beside
/// the Rust daemon (ADR-0072). Returns the labels removed.
pub fn unregister_legacy_ts_services(home: &Path, manager: ServiceManagerKind) -> Vec<String> {
    let mut removed = Vec::new();
    let (dir, ext) = match manager {
        ServiceManagerKind::Launchd => (home.join("Library").join("LaunchAgents"), ".plist"),
        ServiceManagerKind::Systemd => (systemd_user_dir(home), ".service"),
    };
    let Ok(entries) = fs::read_dir(&dir) else {
        return removed;
    };

    let mut did_remove_systemd = false;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !name_str.starts_with(LEGACY_TS_SERVICE_PREFIX) || !name_str.ends_with(ext) {
            continue;
        }
        let label = name_str.trim_end_matches(ext).to_owned();
        let path = entry.path();
        match manager {
            ServiceManagerKind::Launchd => {
                #[cfg(unix)]
                {
                    let domain = format!("gui/{}", crate::paths::current_euid());
                    let target = format!("{domain}/{label}");
                    let running_pid = run_cmd("/bin/launchctl", &["print", &target])
                        .ok()
                        .filter(|out| out.code == 0)
                        .and_then(|out| launchd_parse_pid(&out.stdout));
                    let _ = run_cmd("/bin/launchctl", &["bootout", &target]);
                    if let Some(pid) = running_pid {
                        let _ = wait_for_pid_exit(pid);
                    }
                }
                let _ = fs::remove_file(&path);
                removed.push(label);
            }
            ServiceManagerKind::Systemd => {
                let _ = run_cmd(
                    "/usr/bin/systemctl",
                    &["--user", "disable", "--now", name_str],
                );
                let _ = fs::remove_file(&path);
                let wants_link = dir.join("default.target.wants").join(name_str);
                let _ = fs::remove_file(&wants_link);
                did_remove_systemd = true;
                removed.push(label);
            }
        }
    }
    if did_remove_systemd {
        let _ = run_cmd("/usr/bin/systemctl", &["--user", "daemon-reload"]);
    }
    removed.sort();
    removed
}

/// Ensures an existing macOS LaunchAgent plist sets `ProcessType=Interactive` so launchd does not
/// schedule the Host daemon below ordinary user processes (matching `main` commit `82596c27`).
pub fn ensure_interactive_definition(reg: &ServiceRegistration) -> Result<bool, ServiceError> {
    if reg.manager != ServiceManagerKind::Launchd {
        return Ok(false);
    }
    let contents = match fs::read_to_string(&reg.definition) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => {
            return Err(ServiceError::Failed {
                message: format!("Could not read service definition: {err}"),
                next: "sigo daemon status".to_owned(),
            });
        }
    };
    if contents.contains("<key>ProcessType</key>") {
        return Ok(false);
    }
    let marker = "<key>RunAtLoad</key>";
    if !contents.contains(marker) {
        return Ok(false);
    }
    let updated = contents.replacen(
        marker,
        &format!("<key>ProcessType</key><string>Interactive</string>\n{marker}"),
        1,
    );
    replace_service_definition(&reg.definition, &updated)?;
    Ok(true)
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

/// Atomically writes the OS service definition file (`0600`) and creates the log file (`0600`).
pub fn write_service_definition(
    reg: &ServiceRegistration,
    executable: &Path,
) -> Result<(), ServiceError> {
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

    let contents = match reg.manager {
        ServiceManagerKind::Launchd => render_launchd_plist(reg, executable),
        ServiceManagerKind::Systemd => render_systemd_unit(reg, executable),
    };
    replace_service_definition(&reg.definition, &contents)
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
    let lock_root = runtime_store_dir(home)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| home.join(crate::paths::DEFAULT_STATE_DIR_NAME));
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

/// Queries the current OS service manager status without modifying anything on disk.
pub fn query_service_status(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    let installed = has_service_definition(reg)?;
    match reg.manager {
        ServiceManagerKind::Launchd => launchd_status(reg, installed),
        ServiceManagerKind::Systemd => systemd_status(reg, installed),
    }
}

/// Installs and starts the Host daemon OS user service, idempotently removing legacy `sh.sigo.daemon.*`.
pub fn install_service(reg: &ServiceRegistration) -> Result<InstallServiceOutcome, ServiceError> {
    let _lock = acquire_registration_lock(&reg.home)?;
    let installed = has_service_definition(reg)?;
    let removed_legacy_services = if !installed {
        let (executable, _version) = resolve_current_runtime(&reg.home)?;
        verify_runtime_signature(&executable)?;
        let removed = unregister_legacy_ts_services(&reg.home, reg.manager);
        write_service_definition(reg, &executable)?;
        removed
    } else {
        let removed = unregister_legacy_ts_services(&reg.home, reg.manager);
        let _ = ensure_interactive_definition(reg);
        removed
    };

    match reg.manager {
        ServiceManagerKind::Launchd => launchd_start(reg)?,
        ServiceManagerKind::Systemd => systemd_enable_now(reg)?,
    }
    Ok(InstallServiceOutcome {
        status: query_service_status(reg)?,
        removed_legacy_services,
    })
}

pub fn uninstall_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    let _lock = acquire_registration_lock(&reg.home)?;
    let current = query_service_status(reg)?;
    if current.state != ServiceState::NotInstalled {
        match reg.manager {
            ServiceManagerKind::Launchd => {
                launchd_bootout(reg)?;
                let _ = fs::remove_file(&reg.definition);
            }
            ServiceManagerKind::Systemd => {
                let unit = reg
                    .definition
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("");
                require_ok(
                    "/usr/bin/systemctl",
                    &["--user", "disable", "--now", unit],
                    "unregister",
                )?;
                let _ = fs::remove_file(&reg.definition);
                require_ok("/usr/bin/systemctl", &["--user", "daemon-reload"], "reload")?;
            }
        }
    }
    query_service_status(reg)
}

pub fn start_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    let _lock = acquire_registration_lock(&reg.home)?;
    if !has_service_definition(reg)? {
        return Err(ServiceError::Failed {
            message: "The Host daemon service is not installed.".to_owned(),
            next: "sigo daemon install".to_owned(),
        });
    }
    let _ = ensure_interactive_definition(reg);
    match reg.manager {
        ServiceManagerKind::Launchd => launchd_start(reg)?,
        ServiceManagerKind::Systemd => {
            systemd_reload_if_needed(reg)?;
            let unit = unit_name(reg);
            let action = if is_backing_off(reg) {
                "restart"
            } else {
                "start"
            };
            require_ok("/usr/bin/systemctl", &["--user", action, unit], "start")?;
        }
    }
    query_service_status(reg)
}

pub fn stop_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    let _lock = acquire_registration_lock(&reg.home)?;
    if !has_service_definition(reg)? {
        return Err(ServiceError::Failed {
            message: "The Host daemon service is not installed.".to_owned(),
            next: "sigo daemon install".to_owned(),
        });
    }
    match reg.manager {
        ServiceManagerKind::Launchd => launchd_bootout(reg)?,
        ServiceManagerKind::Systemd => {
            let unit = unit_name(reg);
            require_ok("/usr/bin/systemctl", &["--user", "stop", unit], "stop")?;
        }
    }
    query_service_status(reg)
}

pub fn restart_service(reg: &ServiceRegistration) -> Result<ServiceStatus, ServiceError> {
    let _lock = acquire_registration_lock(&reg.home)?;
    if !has_service_definition(reg)? {
        return Err(ServiceError::Failed {
            message: "The Host daemon service is not installed.".to_owned(),
            next: "sigo daemon install".to_owned(),
        });
    }
    let _ = ensure_interactive_definition(reg);
    match reg.manager {
        ServiceManagerKind::Launchd => {
            launchd_bootout(reg)?;
            launchd_start(reg)?;
        }
        ServiceManagerKind::Systemd => {
            systemd_reload_if_needed(reg)?;
            let unit = unit_name(reg);
            require_ok(
                "/usr/bin/systemctl",
                &["--user", "restart", unit],
                "restart",
            )?;
        }
    }
    query_service_status(reg)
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
    let mut out = lines[start..].join("\n");
    if !out.is_empty() && contents.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

/// Queries Linux `loginctl show-user <uid> --property=Linger --value`.
pub fn query_systemd_linger() -> Option<bool> {
    #[cfg(target_os = "linux")]
    {
        let uid = crate::paths::current_euid().to_string();
        let out = run_cmd(
            "/usr/bin/loginctl",
            &["show-user", &uid, "--property=Linger", "--value"],
        )
        .ok()?;
        if out.code == 0 {
            match out.stdout.trim() {
                "yes" => return Some(true),
                "no" => return Some(false),
                _ => {}
            }
        }
        None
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

fn unit_name(reg: &ServiceRegistration) -> &str {
    reg.definition
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
}

struct CmdOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

fn run_cmd(program: &str, args: &[&str]) -> Result<CmdOutput, ServiceError> {
    let output = Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .output()
        .map_err(|_| ServiceError::Failed {
            message: "Could not reach the system service manager.".to_owned(),
            next: "sigo daemon status".to_owned(),
        })?;
    Ok(CmdOutput {
        code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

fn require_ok(program: &str, args: &[&str], action: &str) -> Result<(), ServiceError> {
    let out = run_cmd(program, args)?;
    if out.code != 0 {
        return Err(ServiceError::Failed {
            message: format!("Could not {action} the Host daemon service."),
            next: "sigo daemon status".to_owned(),
        });
    }
    Ok(())
}

fn launchd_domain_and_target(reg: &ServiceRegistration) -> (String, String) {
    #[cfg(unix)]
    let uid = crate::paths::current_euid();
    #[cfg(not(unix))]
    let uid = 0u32;
    let domain = format!("gui/{uid}");
    let target = format!("{domain}/{}", reg.label);
    (domain, target)
}

fn launchd_query(reg: &ServiceRegistration) -> Result<Option<String>, ServiceError> {
    let (domain, target) = launchd_domain_and_target(reg);
    let res = run_cmd("/bin/launchctl", &["print", &target])?;
    if res.code == 0 {
        return Ok(Some(res.stdout));
    }
    if res.code == 113 || res.stderr.contains("Could not find service") {
        let dom = run_cmd("/bin/launchctl", &["print", &domain])?;
        if dom.code == 0 {
            return Ok(None);
        }
    }
    Err(ServiceError::Failed {
        message:
            "Could not reach launchd for this user. Sign in to the macOS desktop and try again."
                .to_owned(),
        next: "sigo daemon status".to_owned(),
    })
}

fn launchd_parse_pid(output: &str) -> Option<u32> {
    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("pid = ")
            && let Ok(pid) = rest.trim().parse::<u32>()
            && pid > 0
        {
            return Some(pid);
        }
    }
    None
}

fn launchd_status(
    reg: &ServiceRegistration,
    installed: bool,
) -> Result<ServiceStatus, ServiceError> {
    let loaded = launchd_query(reg)?;
    let pid = loaded.as_deref().and_then(launchd_parse_pid);
    let state = if pid.is_some() {
        ServiceState::Running
    } else if loaded.is_some() {
        ServiceState::Starting
    } else if installed {
        ServiceState::Stopped
    } else {
        ServiceState::NotInstalled
    };
    Ok(ServiceStatus {
        installed,
        state,
        pid,
    })
}

fn launchd_start(reg: &ServiceRegistration) -> Result<(), ServiceError> {
    let (domain, target) = launchd_domain_and_target(reg);
    let loaded = launchd_query(reg)?;
    require_ok("/bin/launchctl", &["enable", &target], "enable")?;
    let def_str = reg.definition.to_string_lossy().into_owned();
    if loaded.is_none() {
        require_ok(
            "/bin/launchctl",
            &["bootstrap", &domain, &def_str],
            "register",
        )?;
    } else if loaded.as_deref().and_then(launchd_parse_pid).is_none() {
        require_ok("/bin/launchctl", &["kickstart", &target], "start")?;
    } else if is_backing_off(reg) {
        require_ok("/bin/launchctl", &["kickstart", "-k", &target], "start")?;
    }
    Ok(())
}

fn launchd_bootout(reg: &ServiceRegistration) -> Result<(), ServiceError> {
    let (_, target) = launchd_domain_and_target(reg);
    if let Some(loaded) = launchd_query(reg)? {
        let pid = launchd_parse_pid(&loaded);
        require_ok("/bin/launchctl", &["bootout", &target], "stop")?;
        if let Some(pid) = pid {
            wait_for_pid_exit(pid)?;
        }
    }
    Ok(())
}

fn wait_for_pid_exit(pid: u32) -> Result<(), ServiceError> {
    let deadline = Instant::now() + Duration::from_secs(12);
    while Instant::now() < deadline {
        if !sigo_store::is_process_alive(pid) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err(ServiceError::Failed {
        message: "Could not stop the Host daemon service.".to_owned(),
        next: "sigo daemon status".to_owned(),
    })
}

fn systemd_enable_now(reg: &ServiceRegistration) -> Result<(), ServiceError> {
    let def = reg.definition.to_string_lossy().into_owned();
    require_ok(
        "/usr/bin/systemctl",
        &["--user", "enable", "--now", &def],
        "register",
    )
}

fn systemd_reload_if_needed(reg: &ServiceRegistration) -> Result<(), ServiceError> {
    let unit = unit_name(reg);
    let out = run_cmd(
        "/usr/bin/systemctl",
        &[
            "--user",
            "show",
            "--property=NeedDaemonReload",
            "--value",
            unit,
        ],
    )?;
    if out.code == 0 && out.stdout.trim() == "yes" {
        require_ok("/usr/bin/systemctl", &["--user", "daemon-reload"], "reload")?;
    }
    Ok(())
}

fn systemd_status(
    reg: &ServiceRegistration,
    installed: bool,
) -> Result<ServiceStatus, ServiceError> {
    let unit = unit_name(reg);
    let out = run_cmd(
        "/usr/bin/systemctl",
        &[
            "--user",
            "show",
            "--property=LoadState,ActiveState,MainPID",
            unit,
        ],
    )?;
    if out.stdout.contains("LoadState=not-found\n") {
        return Ok(ServiceStatus {
            installed,
            state: if installed {
                ServiceState::Stopped
            } else {
                ServiceState::NotInstalled
            },
            pid: None,
        });
    }
    if out.code != 0 {
        return Err(ServiceError::Failed {
            message: "Could not reach systemd for this user. Sign in to a session with a systemd user manager."
                .to_owned(),
            next: "systemctl --user status".to_owned(),
        });
    }
    let mut active = "";
    let mut pid: Option<u32> = None;
    for line in out.stdout.lines() {
        if let Some(val) = line.strip_prefix("ActiveState=") {
            active = val.trim();
        } else if let Some(val) = line.strip_prefix("MainPID=")
            && let Ok(parsed) = val.trim().parse::<u32>()
            && parsed > 0
        {
            pid = Some(parsed);
        }
    }
    let state = match active {
        "active" | "reloading" => ServiceState::Running,
        "activating" => ServiceState::Starting,
        "deactivating" => ServiceState::Stopping,
        "failed" => ServiceState::Failed,
        _ => ServiceState::Stopped,
    };
    Ok(ServiceStatus {
        installed,
        state,
        pid,
    })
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

        let plist = render_launchd_plist(&reg, Path::new("/tmp/sigo"));
        assert!(plist.contains(
            "<key>AssociatedBundleIdentifiers</key><array><string>sh.sigo.desktop</string></array>"
        ));
        assert!(plist.contains("<key>ProcessType</key><string>Interactive</string>"));
        assert!(plist.contains("<key>RunAtLoad</key><true/>"));
        assert!(plist.contains("<key>SuccessfulExit</key><false/>"));
        assert!(plist.contains("<key>ThrottleInterval</key><integer>10</integer>"));
        assert!(plist.contains("SIGO_DAEMON_MANAGED</key><string>1</string>"));
        assert!(plist.contains("/tmp/state &amp; %$"));

        let unit = render_systemd_unit(&reg, Path::new("/tmp/sigo"));
        assert!(unit.contains("ExecStart=:\"/tmp/sigo\" daemon run"));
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

        let removed = unregister_legacy_ts_services(&root, ServiceManagerKind::Launchd);
        assert_eq!(removed, vec!["sh.sigo.daemon.abc123.def456"]);
        assert!(!legacy.exists());
        assert!(rust_svc.exists());

        // Second invocation is idempotent.
        let removed_again = unregister_legacy_ts_services(&root, ServiceManagerKind::Launchd);
        assert!(removed_again.is_empty());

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

        let removed = unregister_legacy_ts_services(&root, ServiceManagerKind::Systemd);
        assert_eq!(removed, vec!["sh.sigo.daemon.abc123.def456"]);
        assert!(!legacy_unit.exists());
        assert!(!legacy_link.exists());
        assert!(rust_unit.exists());

        let removed_again = unregister_legacy_ts_services(&root, ServiceManagerKind::Systemd);
        assert!(removed_again.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ensure_interactive_definition_upgrades_existing_launchd_plist_idempotently() {
        let root = std::env::temp_dir().join(format!(
            "sigo-interactive-plist-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        let agents = root.join("Library/LaunchAgents");
        fs::create_dir_all(&agents).unwrap();
        let def = agents.join("sh.sigo.host.aaaa.bbbb.plist");
        fs::write(
            &def,
            "<plist><dict>\n<key>Label</key><string>sh.sigo.host.aaaa.bbbb</string>\n<key>RunAtLoad</key><true/>\n</dict></plist>\n",
        )
        .unwrap();
        let reg = ServiceRegistration {
            home: root.clone(),
            state_directory: root.join("state"),
            label: "sh.sigo.host.aaaa.bbbb".to_owned(),
            definition: def.clone(),
            log_file: root.join("state/logs/sigo.log"),
            manager: ServiceManagerKind::Launchd,
            service_origin: "https://api.sigo.sh".to_owned(),
        };

        assert!(ensure_interactive_definition(&reg).unwrap());
        let updated = fs::read_to_string(&def).unwrap();
        assert!(updated.contains("<key>ProcessType</key><string>Interactive</string>"));
        assert!(!ensure_interactive_definition(&reg).unwrap());

        let _ = fs::remove_dir_all(&root);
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
