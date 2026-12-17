//! `sigo update` (`--bootstrap`, `--install-command`, `--bin-dir`), command shim installation,
//! and hidden internal migration-rehearsal / cutover entrypoints (ADR-0062, ADR-0068, ADR-0072).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

use reqwest::redirect::Policy;
use serde::Serialize;
use sigo_daemon::workspace_replica::store::REPLICA_SCHEMA_PLAN;
use sigo_host_core::{
    CutoverOptions, ENVIRONMENT_SCHEMA_PLAN, LocalClientError, LocalDaemonClient,
    MIGRATION_PROGRESS_PREFIX, REHEARSED_SQLITE_STORES, RuntimeInstallResult, ServiceState,
    UpdateError, daemon_registration, default_platform_verifier, has_service_definition,
    install_bundled_runtime, install_verified_archive_release, installed_runtime_version,
    noop_platform_verifier, query_service_status, resolve_current_runtime, resolve_web_assets_dir,
    run_internal_runtime_cutover as execute_internal_cutover, spawn_detached_runtime_cutover,
    stage_and_rehearse_verified_archive, unregister_legacy_ts_services, write_service_definition,
};
use sigo_release::{
    ReleaseArtifact, ReleaseError, SemVer, SignedManifestEnvelope, TargetArch, TargetPlatform,
    VerifyOptions, verify_manifest,
};
use sigo_store::{
    SqliteStore, StoreConfig, StoreError, read_instance_holder, rehearse_and_apply,
    verify_existing_wal_database,
};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use url::Url;
use uuid::Uuid;

use crate::codes::{ErrorCode, ExitCode};
use crate::failure::FailureContext;
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};

const UPDATE_NEXT: &str = "sigo update";
const DEFAULT_UPDATE_ORIGIN: &str = "https://updates.sigo.sh";
const MANIFEST_FETCH_TIMEOUT: Duration = Duration::from_secs(15);
const ARCHIVE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_MANIFEST_ENVELOPE_BYTES: usize = 32 * 1024;
const MIGRATION_PROGRESS_THRESHOLD_MS: u64 = 2_000;

const COMMAND_SHIM_CONTENTS: &str = r#"#!/bin/sh
# Installed by Sigo. Resolve current once before executing it.
unset CDPATH

unavailable() {
  printf '%s\n' 'The Sigo runtime is unavailable. Restore it with sigo update from a trusted Sigo installer.' >&2
  exit 1
}

if [ -n "${SIGO_RUNTIME_DIR:-}" ]; then
  runtime_root="$SIGO_RUNTIME_DIR"
else
  case "${HOME:-}" in
    /*) runtime_root="$HOME/.sigo-host/runtime" ;;
    *) printf '%s\n' 'Set HOME to an absolute path before starting Sigo.' >&2; exit 1 ;;
  esac
fi

store=$(cd -P -- "$runtime_root" 2>/dev/null && pwd -P) || unavailable
[ -d "$store/versions" ] && [ ! -L "$store/versions" ] && [ -L "$store/current" ] || unavailable
target=$(cd -P -- "$store/current" 2>/dev/null && pwd -P) || unavailable
case "$target" in
  "$store/versions/"*) version=${target#"$store/versions/"} ;;
  *) unavailable ;;
esac
case "$version" in
  ""|[!A-Za-z0-9]*|*[!A-Za-z0-9.+_-]*) unavailable ;;
esac
[ -f "$target/sigo" ] && [ ! -L "$target/sigo" ] && [ -x "$target/sigo" ] || unavailable
exec "$target/sigo" "$@"
"#;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeUpdateRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    version: &'a str,
    changed: bool,
    active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    migration_duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    command_path: Option<&'a str>,
}

/// Resolved release feed configuration for signed updates.
#[derive(Debug, Clone)]
pub struct ReleaseFeedConfig {
    pub version: String,
    pub public_key: String,
    pub origin: Url,
    pub is_loopback_feed: bool,
}

/// Returns `true` when this binary was compiled with a pinned Ed25519 release public key.
pub fn is_signed_release() -> bool {
    option_env!("SIGO_RUNTIME_PUBLIC_KEY").is_some_and(|k| !k.trim().is_empty())
}

/// Returns the effective semantic version of this Sigo executable.
///
/// Signed release builds always use their compile-time version. Unsigned development/test builds
/// honor a valid `SIGO_RUNTIME_RELEASE_VERSION` environment variable when present, falling back
/// to `CARGO_PKG_VERSION`.
pub fn current_app_version() -> String {
    if is_signed_release() {
        return option_env!("SIGO_RUNTIME_RELEASE_VERSION")
            .filter(|v| !v.trim().is_empty())
            .unwrap_or(env!("CARGO_PKG_VERSION"))
            .to_owned();
    }
    if let Ok(override_ver) = std::env::var("SIGO_RUNTIME_RELEASE_VERSION") {
        let trimmed = override_ver.trim();
        if !trimmed.is_empty() && SemVer::parse(trimmed).is_ok() {
            return trimmed.to_owned();
        }
    }
    env!("CARGO_PKG_VERSION").to_owned()
}

/// Resolves the signed update feed configuration.
///
/// - Signed release builds strictly use their compile-time pinned public key and origin
///   (never overridable via environment variables).
/// - Unsigned development/test builds allow an isolated loopback feed (`http://127.0.0.1:<port>`)
///   when both `SIGO_RUNTIME_PUBLIC_KEY` and `SIGO_RUNTIME_UPDATE_ORIGIN` are set.
pub fn resolve_release_feed_config() -> Option<ReleaseFeedConfig> {
    let version = current_app_version();

    if let Some(pinned_key) = option_env!("SIGO_RUNTIME_PUBLIC_KEY")
        .map(str::trim)
        .filter(|k| !k.is_empty())
    {
        let raw_origin = option_env!("SIGO_RUNTIME_UPDATE_ORIGIN")
            .map(str::trim)
            .filter(|o| !o.is_empty())
            .unwrap_or(DEFAULT_UPDATE_ORIGIN);
        let origin = Url::parse(raw_origin).ok()?;
        let is_loopback_feed = is_loopback_http_origin(&origin);
        if !is_loopback_feed && origin.origin().ascii_serialization() != DEFAULT_UPDATE_ORIGIN {
            return None;
        }
        return Some(ReleaseFeedConfig {
            version,
            public_key: pinned_key.to_owned(),
            origin,
            is_loopback_feed,
        });
    }

    // Unsigned development/test build: only permit an explicitly configured loopback feed.
    let key = std::env::var("SIGO_RUNTIME_PUBLIC_KEY")
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())?;
    let raw_origin = std::env::var("SIGO_RUNTIME_UPDATE_ORIGIN")
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())?;
    let origin = Url::parse(&raw_origin).ok()?;
    if !is_loopback_http_origin(&origin) {
        return None;
    }

    Some(ReleaseFeedConfig {
        version,
        public_key: key,
        origin,
        is_loopback_feed: true,
    })
}

fn is_loopback_http_origin(url: &Url) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some()
}

/// A failure to fetch, verify, or stage a signed Sigo release.
#[derive(Debug, thiserror::Error)]
pub enum SignedUpdateError {
    #[error("HOME is not set.")]
    HomeUnset,
    #[error("This Sigo build has no release signing key.")]
    SigningKeyMissing,
    #[error("Could not initialize HTTP client: {0}")]
    Tls(rustls::Error),
    #[error("Could not initialize HTTP client: {0}")]
    HttpClient(reqwest::Error),
    #[error("Invalid manifest URL: {0}")]
    ManifestUrl(url::ParseError),
    #[error("The Sigo release manifest could not be downloaded.")]
    ManifestUnavailable,
    #[error("The Sigo release manifest could not be downloaded (HTTP {0}).")]
    ManifestStatus(u16),
    #[error("The Sigo release manifest could not be read.")]
    ManifestInterrupted,
    #[error("The Sigo release manifest exceeds its expected size.")]
    ManifestTooLarge,
    #[error("The Sigo release manifest is invalid: {0}")]
    ManifestInvalid(serde_json::Error),
    #[error("Invalid release archive URL: {0}")]
    ArchiveUrl(url::ParseError),
    #[error("The Sigo release archive could not be downloaded.")]
    ArchiveUnavailable,
    #[error("The Sigo release archive could not be downloaded (HTTP {0}).")]
    ArchiveStatus(u16),
    #[error("Could not create download file: {0}")]
    ArchiveCreate(std::io::Error),
    #[error("The Sigo release archive download was interrupted.")]
    ArchiveInterrupted,
    #[error("The Sigo release archive exceeds its expected size.")]
    ArchiveTooLarge,
    #[error("Failed writing downloaded release archive: {0}")]
    ArchiveWrite(std::io::Error),
    #[error("Failed syncing downloaded release archive: {0}")]
    ArchiveSync(std::io::Error),
    #[error("Remote update staging task panicked: {0}")]
    StagingTask(tokio::task::JoinError),
    #[error("Could not locate the running Sigo executable: {0}")]
    CurrentExecutable(std::io::Error),
    #[error(transparent)]
    Release(#[from] ReleaseError),
    #[error(transparent)]
    Runtime(#[from] UpdateError),
}

impl IntoDomainError for SignedUpdateError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::Release(err) => return err.into(),
            Self::ManifestUnavailable
            | Self::ManifestStatus(_)
            | Self::ManifestInterrupted
            | Self::ArchiveUnavailable
            | Self::ArchiveStatus(_)
            | Self::ArchiveInterrupted => (ErrorKind::Unavailable, "update_download_failed"),
            Self::ManifestTooLarge | Self::ManifestInvalid(_) | Self::ArchiveTooLarge => {
                (ErrorKind::FailedPrecondition, "update_release_invalid")
            }
            Self::HomeUnset
            | Self::SigningKeyMissing
            | Self::ManifestUrl(_)
            | Self::ArchiveUrl(_) => (ErrorKind::FailedPrecondition, "update_not_configured"),
            Self::Tls(_)
            | Self::HttpClient(_)
            | Self::ArchiveCreate(_)
            | Self::ArchiveWrite(_)
            | Self::ArchiveSync(_)
            | Self::StagingTask(_)
            | Self::CurrentExecutable(_)
            | Self::Runtime(_) => (ErrorKind::Internal, "update_failed"),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

fn update_failure(err: SignedUpdateError) -> CliError {
    CliError::from_domain(err.into(), FailureContext::Verbatim { next: UPDATE_NEXT })
}

/// A failure to install the `sigo` command into a directory.
#[derive(Debug, thiserror::Error)]
pub enum CommandShimError {
    #[error("Choose an absolute path for the Sigo command.")]
    PathNotAbsolute,
    #[error("A different command already exists at the selected path.")]
    Occupied,
    #[error("Could not create command directory: {0}")]
    CreateDirectory(std::io::Error),
    #[error("Could not inspect target command path: {0}")]
    Inspect(std::io::Error),
    #[error("Could not prepare command installation directory: {0}")]
    Prepare(std::io::Error),
    #[error("Could not write command shim: {0}")]
    Write(std::io::Error),
    #[error("Could not set command shim permissions: {0}")]
    SetPermissions(std::io::Error),
    #[error("Could not sync command shim: {0}")]
    Sync(std::io::Error),
    #[error("Could not publish command shim: {0}")]
    Publish(std::io::Error),
}

impl IntoDomainError for CommandShimError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match self {
            Self::PathNotAbsolute => (ErrorKind::InvalidArgument, "command_path_invalid"),
            Self::Occupied => (ErrorKind::AlreadyExists, "command_path_occupied"),
            Self::CreateDirectory(_)
            | Self::Inspect(_)
            | Self::Prepare(_)
            | Self::Write(_)
            | Self::SetPermissions(_)
            | Self::Sync(_)
            | Self::Publish(_) => (ErrorKind::Internal, "command_install_failed"),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

fn home_dir() -> Result<PathBuf, CliError> {
    std::env::var("HOME")
        .ok()
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| CliError::new(ErrorCode::Failed, "HOME is not set.", UPDATE_NEXT))
}

fn rustls_client_config() -> Result<rustls::ClientConfig, rustls::Error> {
    static CONFIG: OnceLock<Result<rustls::ClientConfig, rustls::Error>> = OnceLock::new();
    let config = CONFIG.get_or_init(|| {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let mut root_store = rustls::RootCertStore::empty();
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        Ok(rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(root_store)
            .with_no_client_auth())
    });
    config.clone()
}

fn build_http_client(timeout: Duration) -> Result<reqwest::Client, SignedUpdateError> {
    let tls_config = rustls_client_config().map_err(SignedUpdateError::Tls)?;
    reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(timeout)
        .use_preconfigured_tls(tls_config)
        .build()
        .map_err(SignedUpdateError::HttpClient)
}

async fn fetch_signed_manifest(origin: &Url) -> Result<SignedManifestEnvelope, SignedUpdateError> {
    let client = build_http_client(MANIFEST_FETCH_TIMEOUT)?;
    let manifest_url = origin
        .join("/cli/latest.json")
        .map_err(SignedUpdateError::ManifestUrl)?;
    let mut response = client
        .get(manifest_url)
        .send()
        .await
        .map_err(|_| SignedUpdateError::ManifestUnavailable)?;
    if !response.status().is_success() {
        return Err(SignedUpdateError::ManifestStatus(
            response.status().as_u16(),
        ));
    }

    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| SignedUpdateError::ManifestInterrupted)?
    {
        if body.len().saturating_add(chunk.len()) > MAX_MANIFEST_ENVELOPE_BYTES {
            return Err(SignedUpdateError::ManifestTooLarge);
        }
        body.extend_from_slice(&chunk);
    }

    serde_json::from_slice(&body).map_err(SignedUpdateError::ManifestInvalid)
}

async fn download_archive_bounded(
    origin: &Url,
    download_path: &str,
    dest_path: &Path,
    expected_bytes: u64,
) -> Result<(), SignedUpdateError> {
    let client = build_http_client(ARCHIVE_DOWNLOAD_TIMEOUT)?;
    let url = origin
        .join(download_path)
        .map_err(SignedUpdateError::ArchiveUrl)?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|_| SignedUpdateError::ArchiveUnavailable)?;
    if !response.status().is_success() {
        return Err(SignedUpdateError::ArchiveStatus(response.status().as_u16()));
    }

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts
        .open(dest_path)
        .map_err(SignedUpdateError::ArchiveCreate)?;

    let mut received: u64 = 0;
    let write_res = async {
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| SignedUpdateError::ArchiveInterrupted)?
        {
            received = received.saturating_add(chunk.len() as u64);
            if received > expected_bytes {
                return Err(SignedUpdateError::ArchiveTooLarge);
            }
            file.write_all(&chunk)
                .map_err(SignedUpdateError::ArchiveWrite)?;
        }
        file.sync_all().map_err(SignedUpdateError::ArchiveSync)?;
        Ok::<(), SignedUpdateError>(())
    }
    .await;

    drop(file);
    if write_res.is_err() {
        let _ = fs::remove_file(dest_path);
    }
    write_res
}

/// Installs the Sigo command shim into `directory` without clobbering any unrelated command.
pub fn install_command_shim(directory: &Path) -> Result<PathBuf, CommandShimError> {
    if !directory.is_absolute() || directory.to_string_lossy().chars().any(|c| c.is_control()) {
        return Err(CommandShimError::PathNotAbsolute);
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o755);
    builder
        .create(directory)
        .map_err(CommandShimError::CreateDirectory)?;

    let target = directory.join("sigo");
    match fs::symlink_metadata(&target) {
        Ok(meta) => {
            if meta.file_type().is_file()
                && fs::read_to_string(&target).ok().as_deref() == Some(COMMAND_SHIM_CONTENTS)
            {
                return Ok(target);
            }
            return Err(CommandShimError::Occupied);
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(CommandShimError::Inspect(err)),
    }

    let tmp_dir = directory.join(format!(
        ".sigo-install-{}",
        &Uuid::new_v4().simple().to_string()[..12]
    ));
    fs::create_dir(&tmp_dir).map_err(CommandShimError::Prepare)?;
    let staging = tmp_dir.join("sigo");

    let install_res = (|| -> Result<(), CommandShimError> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o755);
        let mut file = opts.open(&staging).map_err(CommandShimError::Write)?;
        file.write_all(COMMAND_SHIM_CONTENTS.as_bytes())
            .map_err(CommandShimError::Write)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o755))
            .map_err(CommandShimError::SetPermissions)?;
        file.sync_all().map_err(CommandShimError::Sync)?;
        drop(file);
        // Publish via hard_link so we never overwrite an entry created concurrently by another installer.
        fs::hard_link(&staging, &target).map_err(|err| {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                CommandShimError::Occupied
            } else {
                CommandShimError::Publish(err)
            }
        })?;
        Ok(())
    })();

    let _ = fs::remove_dir_all(&tmp_dir);
    install_res.map(|()| target)
}

fn build_cli_runtime() -> Result<tokio::runtime::Runtime, CliError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|err| {
            CliError::new(
                ErrorCode::Failed,
                format!("Could not initialize async runtime: {err}"),
                UPDATE_NEXT,
            )
        })
}

async fn perform_signed_update(
    home: &Path,
    state_dir: &Path,
    cfg: &ReleaseFeedConfig,
    mut on_progress: impl FnMut(&str),
) -> Result<RuntimeInstallResult, SignedUpdateError> {
    let installed = installed_runtime_version(home);
    let minimum = SemVer::parse(&cfg.version).ok();

    let envelope = fetch_signed_manifest(&cfg.origin).await?;
    let manifest = verify_manifest(
        &envelope,
        &cfg.public_key,
        &VerifyOptions {
            now_unix_secs: None,
            installed_version: installed,
        },
    )?;

    let platform = TargetPlatform::current()?;
    let arch = TargetArch::current()?;
    let artifact: &ReleaseArtifact = manifest.artifact_for(platform, arch)?;

    let download_path = artifact.download_path(&manifest.version)?;

    let temp_archive = std::env::temp_dir().join(format!(
        "sigo-release-dl-{}.tar.gz",
        &Uuid::new_v4().simple().to_string()[..12]
    ));
    download_archive_bounded(&cfg.origin, &download_path, &temp_archive, artifact.bytes).await?;

    let verifier = if cfg.is_loopback_feed {
        noop_platform_verifier()
    } else {
        default_platform_verifier()
    };

    let install_res = install_verified_archive_release(
        home,
        state_dir,
        &manifest.version,
        minimum,
        &temp_archive,
        artifact,
        &verifier,
        &CutoverOptions::default(),
        Some(&mut on_progress),
    )
    .await;

    let _ = fs::remove_file(&temp_archive);
    Ok(install_res?)
}

/// Executes a remote-triggered signed runtime update on the target Host daemon:
/// verifies the signed manifest and archive, rehearses SQLite WAL migrations on a copy,
/// releases the runtime store lock, and spawns a detached `--internal-runtime-cutover` helper
/// so the serving daemon can hand off live terminals and automatically roll back unhealthy candidates.
pub async fn trigger_remote_signed_update(
    state_dir: PathBuf,
    listening_port: Option<u16>,
) -> Result<(), SignedUpdateError> {
    let home = std::env::var("HOME")
        .ok()
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
        .ok_or(SignedUpdateError::HomeUnset)?;
    let cfg = resolve_release_feed_config().ok_or(SignedUpdateError::SigningKeyMissing)?;

    let installed = installed_runtime_version(&home);
    let minimum = SemVer::parse(&cfg.version).ok();

    let envelope = fetch_signed_manifest(&cfg.origin).await?;
    let manifest = verify_manifest(
        &envelope,
        &cfg.public_key,
        &VerifyOptions {
            now_unix_secs: None,
            installed_version: installed,
        },
    )?;

    let platform = TargetPlatform::current()?;
    let arch = TargetArch::current()?;
    let artifact: &ReleaseArtifact = manifest.artifact_for(platform, arch)?;

    let download_path = artifact.download_path(&manifest.version)?;

    let temp_archive = std::env::temp_dir().join(format!(
        "sigo-remote-release-dl-{}.tar.gz",
        &Uuid::new_v4().simple().to_string()[..12]
    ));
    download_archive_bounded(&cfg.origin, &download_path, &temp_archive, artifact.bytes).await?;

    let verifier = if cfg.is_loopback_feed {
        noop_platform_verifier()
    } else {
        default_platform_verifier()
    };

    let stage_home = home.clone();
    let stage_state_dir = state_dir.clone();
    let stage_version = manifest.version.clone();
    let stage_archive = temp_archive.clone();
    let stage_artifact = artifact.clone();
    let staged_res = tokio::task::spawn_blocking(move || {
        let res = stage_and_rehearse_verified_archive(
            &stage_home,
            &stage_state_dir,
            &stage_version,
            minimum,
            &stage_archive,
            &stage_artifact,
            &verifier,
            None,
        );
        let _ = fs::remove_file(&stage_archive);
        res
    })
    .await
    .map_err(SignedUpdateError::StagingTask)?;

    let staged = staged_res?;
    let running_older = match (
        SemVer::parse(&cfg.version).ok(),
        SemVer::parse(&staged.version).ok(),
    ) {
        (Some(cur), Some(cand)) => cur < cand,
        _ => false,
    };
    if !staged.changed && !running_older {
        return Ok(());
    }

    let helper_exe = std::env::current_exe().map_err(SignedUpdateError::CurrentExecutable)?;
    Ok(spawn_detached_runtime_cutover(
        &helper_exe,
        &staged.version,
        staged.previous_rel.as_deref(),
        &state_dir,
        listening_port,
        Some(&helper_exe),
    )?)
}

fn refresh_inactive_service_definition_best_effort(state_dir: &Path, home: &Path) {
    let Ok(reg) = daemon_registration(state_dir) else {
        return;
    };
    if !matches!(has_service_definition(&reg), Ok(true)) {
        return;
    }
    if matches!(
        query_service_status(&reg),
        Ok(status) if status.state == ServiceState::Stopped
    ) && let Ok((exe, _)) = resolve_current_runtime(home)
    {
        let _ = write_service_definition(&reg, &exe);
    }
}

/// Executes `sigo update [--bootstrap] [--install-command] [--bin-dir <dir>] [--computer <computer>]`.
pub fn run_update(
    bootstrap: bool,
    install_command: bool,
    bin_dir: Option<String>,
    computer: Option<String>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    if let Some(target_computer) = computer {
        if bootstrap || install_command || bin_dir.is_some() {
            return output.failure(&CliError::new(
                ErrorCode::Usage,
                "--computer cannot be combined with --bootstrap, --install-command, or --bin-dir.",
                "sigo computer update --help",
            ));
        }
        return crate::computer::run_update_remote(target_computer, output);
    }
    if bin_dir.is_some() && !install_command {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "--bin-dir requires --install-command.",
            UPDATE_NEXT,
        ));
    }

    let home = match home_dir() {
        Ok(home) => home,
        Err(err) => return output.failure(&err),
    };
    let state_dir = cli_state_dir();
    let rt = match build_cli_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };

    let result = if bootstrap {
        let exe = match std::env::current_exe() {
            Ok(path) => path,
            Err(err) => {
                return output.failure(&CliError::new(
                    ErrorCode::Failed,
                    format!("Could not locate the running Sigo executable: {err}"),
                    UPDATE_NEXT,
                ));
            }
        };
        let web_dir = resolve_web_assets_dir(&state_dir);
        let version = current_app_version();
        let verifier = if is_signed_release()
            && !resolve_release_feed_config().is_some_and(|c| c.is_loopback_feed)
        {
            default_platform_verifier()
        } else {
            noop_platform_verifier()
        };
        let mut progress_msgs = Vec::<String>::new();
        let res = rt.block_on(async {
            let mut collect = |msg: &str| progress_msgs.push(msg.to_owned());
            install_bundled_runtime(
                &home,
                &state_dir,
                &version,
                &exe,
                web_dir.as_deref(),
                &verifier,
                &CutoverOptions::default(),
                Some(&mut collect),
            )
            .await
        });
        for msg in progress_msgs {
            output.progress(&msg);
        }
        match res {
            Ok(installed) => installed,
            Err(err) => {
                return output.failure(&update_failure(err.into()));
            }
        }
    } else {
        let Some(cfg) = resolve_release_feed_config() else {
            return output.failure(&CliError::new(
                ErrorCode::Failed,
                "This Sigo build has no release signing key.",
                "Use an official Sigo installer.",
            ));
        };
        let mut progress_msgs = Vec::<String>::new();
        let res = rt.block_on(async {
            perform_signed_update(&home, &state_dir, &cfg, |msg| {
                progress_msgs.push(msg.to_owned());
            })
            .await
        });
        for msg in progress_msgs {
            output.progress(&msg);
        }
        match res {
            Ok(installed) => installed,
            Err(err) => {
                return output.failure(&update_failure(err));
            }
        }
    };

    let removed_legacy = if bootstrap {
        daemon_registration(&state_dir)
            .map(|reg| unregister_legacy_ts_services(&reg.home, reg.manager))
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    if !bootstrap && !result.active {
        refresh_inactive_service_definition_best_effort(&state_dir, &home);
    }

    let command_path = if install_command {
        let target_dir = bin_dir
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local").join("bin"));
        match install_command_shim(&target_dir) {
            Ok(path) => Some(path.to_string_lossy().into_owned()),
            Err(err) => {
                return output.failure(&CliError::from_domain(
                    err.into(),
                    FailureContext::Verbatim {
                        next: "Choose an unused directory with sigo update --install-command --bin-dir.",
                    },
                ));
            }
        }
    } else {
        None
    };

    let base_message = if result.active {
        format!("Sigo {} is active.", result.version)
    } else {
        format!(
            "Sigo {} is ready for the next Host daemon start.",
            result.version
        )
    };
    let mut human = match &command_path {
        Some(path) => format!("{base_message}\nCommand installed at {path}."),
        None => base_message,
    };
    if !removed_legacy.is_empty() {
        human.push_str(&format!(
            "\nRemoved legacy Host daemon service(s): {}.",
            removed_legacy.join(", ")
        ));
        human.push_str(
            "\nNext: link this Computer again with `sigo computer link` and approve Trusted devices with `sigo device approve`.",
        );
    }

    output.result(
        &RuntimeUpdateRecord {
            record_type: "runtime_update",
            version: &result.version,
            changed: result.changed,
            active: result.active,
            migration_duration_ms: result.migration_duration_ms,
            command_path: command_path.as_deref(),
        },
        &human,
    );
    ExitCode::Success
}

/// Automatically updates an older running local CLI daemon when a newer signed CLI invokes `status`
/// (parity with `apps/cli/src/update-command.ts#updateOlderLocalDaemon`).
pub fn maybe_update_older_local_daemon(
    state_dir: &Path,
    daemon_version: &str,
    output: &mut OutputWriter<'_>,
) -> Result<bool, CliError> {
    let Some(cfg) = resolve_release_feed_config() else {
        return Ok(false);
    };
    let Ok(cli_ver) = SemVer::parse(&cfg.version) else {
        return Ok(false);
    };
    let Ok(running_ver) = SemVer::parse(daemon_version) else {
        return Ok(false);
    };
    if running_ver >= cli_ver {
        return Ok(false);
    }
    let home = home_dir()?;
    output.progress("Updating the Host daemon.");
    let rt = build_cli_runtime()?;
    let mut progress_msgs = Vec::<String>::new();
    let res = rt.block_on(async {
        perform_signed_update(&home, state_dir, &cfg, |msg| {
            progress_msgs.push(msg.to_owned());
        })
        .await
    });
    for msg in progress_msgs {
        output.progress(&msg);
    }
    res.map(|_| true).map_err(update_failure)
}

/// Probes a running local CLI-hosted daemon over its Unix socket and automatically triggers a
/// signed update when this CLI is newer (parity with `apps/cli/src/update-command.ts#updateOlderLocalDaemon`).
pub fn maybe_update_older_local_daemon_if_running(
    state_dir: &Path,
    output: &mut OutputWriter<'_>,
) -> Result<bool, CliError> {
    let Some(cfg) = resolve_release_feed_config() else {
        return Ok(false);
    };
    let Ok(cli_ver) = SemVer::parse(&cfg.version) else {
        return Ok(false);
    };
    let Some(holder) = read_instance_holder(state_dir, false).ok().flatten() else {
        return Ok(false);
    };
    if holder.host != "cli" {
        return Ok(false);
    }

    let rt = build_cli_runtime()?;
    let probe: Result<Option<String>, ()> = rt.block_on(async {
        let Ok(client) = LocalDaemonClient::connect(state_dir, Duration::from_secs(1)).await else {
            return Err(());
        };
        let hello = client
            .hello(
                &cfg.version,
                vec!["status".to_owned()],
                Duration::from_secs(1),
            )
            .await;
        client.close();
        match hello {
            Ok(resp) => {
                let daemon_pid = resp.daemon.as_ref().map(|d| d.pid as u32).unwrap_or(0);
                if daemon_pid != holder.pid {
                    return Err(());
                }
                let ver = resp
                    .daemon
                    .as_ref()
                    .map(|d| d.app_version.as_str())
                    .filter(|v| !v.is_empty())
                    .unwrap_or(resp.app_version.as_str())
                    .to_owned();
                Ok(Some(ver))
            }
            Err(LocalClientError::UpdateDaemon { .. }) => Ok(None),
            Err(_) => Err(()),
        }
    });

    let should_update = match probe {
        Ok(Some(daemon_version)) => SemVer::parse(&daemon_version).is_ok_and(|v| v < cli_ver),
        Ok(None) => true,
        Err(()) => false,
    };
    if !should_update {
        return Ok(false);
    }

    let home = home_dir()?;
    output.progress("Updating the Host daemon.");
    let mut progress_msgs = Vec::<String>::new();
    let res = rt.block_on(async {
        perform_signed_update(&home, state_dir, &cfg, |msg| {
            progress_msgs.push(msg.to_owned());
        })
        .await
    });
    for msg in progress_msgs {
        output.progress(&msg);
    }
    res.map(|_| true).map_err(update_failure)
}

/// Hidden internal command: `sigo --internal-rehearse-migrations <copyDir>`.
///
/// Opens every present SQLite store inside `<copyDir>`, applies any pending Rust schema
/// migrations (`bots.sqlite`, `workspace-replica.sqlite`), verifies integrity (`PRAGMA quick_check`),
/// and streams `SIGO_MIGRATION_PROGRESS:` updates to stderr when rehearsal exceeds 2 seconds.
pub fn run_internal_rehearse_migrations(args: &[String]) -> i32 {
    if args.len() != 1 || args[0].is_empty() {
        eprintln!("Migration rehearsal requires a single copy directory path.");
        return 1;
    }
    let copy_dir = Path::new(&args[0]);
    if !copy_dir.is_dir() {
        eprintln!(
            "Migration rehearsal directory does not exist: {}",
            copy_dir.display()
        );
        return 1;
    }

    let present: Vec<&str> = REHEARSED_SQLITE_STORES
        .iter()
        .copied()
        .filter(|name| copy_dir.join(name).exists())
        .collect();
    let total = present.len();
    let started = Instant::now();

    for (idx, store_name) in present.iter().enumerate() {
        let path = copy_dir.join(store_name);
        let namespace = store_name.trim_end_matches(".sqlite");
        let step_result: Result<(), StoreError> = match *store_name {
            "environment.sqlite" => SqliteStore::open(
                &path,
                Some(&ENVIRONMENT_SCHEMA_PLAN),
                StoreConfig::default(),
            )
            .map(|store| store.close()),
            "bots.sqlite" => (|| -> Result<(), StoreError> {
                let store = SqliteStore::open(&path, None, StoreConfig::default())?;
                let result: Result<(), StoreError> = (|| {
                    for plan in sigo_runtime::schema_plans() {
                        let db_path = path.clone();
                        store.write(move |conn| {
                            rehearse_and_apply(&db_path, conn, &plan)?;
                            Ok(())
                        })?;
                    }
                    Ok(())
                })();
                store.close();
                result
            })(),
            "workspace-replica.sqlite" => {
                SqliteStore::open(&path, Some(&REPLICA_SCHEMA_PLAN), StoreConfig::default())
                    .map(|store| store.close())
            }
            "access.sqlite" => SqliteStore::open(
                &path,
                Some(sigo_access::schema_plan()),
                StoreConfig::default(),
            )
            .map(|store| store.close()),
            "inbox.sqlite" => {
                let plan = sigo_inbox::schema_plan();
                SqliteStore::open(&path, Some(&plan), StoreConfig::default())
                    .map(|store| store.close())
            }
            _ => verify_existing_wal_database(&path),
        };

        if let Err(err) = step_result {
            eprintln!("Migration rehearsal failed for {store_name}: {err}");
            return 1;
        }

        let elapsed_ms = started.elapsed().as_millis() as u64;
        if elapsed_ms > MIGRATION_PROGRESS_THRESHOLD_MS {
            let secs = (elapsed_ms as f64) / 1000.0;
            let completed = idx + 1;
            eprintln!(
                "{MIGRATION_PROGRESS_PREFIX}Migrating {namespace} ({completed}/{total}, {secs:.1}s)..."
            );
        }
    }

    0
}

/// Hidden internal command: `sigo --internal-runtime-cutover <version> [previousTarget]`.
pub fn run_internal_runtime_cutover(args: &[String]) -> i32 {
    if args.is_empty() || args.len() > 2 {
        eprintln!("Usage: --internal-runtime-cutover <version> [previousTarget]");
        return 1;
    }
    let version = &args[0];
    let previous = args.get(1).map(String::as_str);
    let Ok(home) = std::env::var("HOME").map(PathBuf::from) else {
        eprintln!("HOME is not set.");
        return 1;
    };
    let state_dir = cli_state_dir();
    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        eprintln!("Could not initialize async runtime for cutover.");
        return 1;
    };

    match rt.block_on(execute_internal_cutover(
        &home,
        &state_dir,
        version,
        previous,
        &CutoverOptions::default(),
    )) {
        Ok(_) => 0,
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}
