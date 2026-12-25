//! `sigo update` (`--bootstrap`, `--install-command`, `--bin-dir`), command shim installation,
//! and hidden internal migration-rehearsal / cutover entrypoints (ADR-0062, ADR-0068, ADR-0072).

use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::{IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

use reqwest::redirect::Policy;
use sigo_host_core::{
    CutoverOptions, DaemonOwner, LocalClientError, LocalDaemonClient, RuntimeInstallResult,
    ServiceOutcome, UpdateError, UpdateLine, UpdateProgress, account_state_dir, canonical_path,
    daemon_registration, default_platform_verifier, install_bundled_runtime,
    install_verified_archive_release, installed_runtime_version, installed_state_dir,
    noop_platform_verifier, run_internal_runtime_cutover as execute_internal_cutover,
    spawn_detached_runtime_cutover, stage_and_rehearse_verified_archive,
    unregister_legacy_ts_services,
};
use sigo_release::{
    ReleaseArtifact, ReleaseError, SemVer, SignedManifestEnvelope, TargetArch, TargetPlatform,
    VerifyOptions, verify_manifest,
};
use sigo_store::read_instance_holder;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use url::Url;
use uuid::Uuid;

use crate::codes::{ErrorCode, ExitCode};
use crate::failure::{FailureContext, daemon_service_failure};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};

const UPDATE_NEXT: &str = "sigo update";
const DEFAULT_UPDATE_ORIGIN: &str = "https://updates.sigo.sh";
const MANIFEST_FETCH_TIMEOUT: Duration = Duration::from_secs(15);
const ARCHIVE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_MANIFEST_ENVELOPE_BYTES: usize = 32 * 1024;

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
            Self::Runtime(UpdateError::Service(err)) => return daemon_service_failure(&err),
            Self::Runtime(UpdateError::CutoverFailed {
                previous_serves: true,
                ..
            }) => (ErrorKind::FailedPrecondition, codes::UPDATE_ROLLED_BACK),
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
    CliError::from_domain(err.into(), FailureContext::Update)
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
    if !directory.is_absolute() || directory.to_string_lossy().chars().any(char::is_control) {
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

/// Opts an unsigned build into the service policy of a signed one, for tests in a private home.
const ENV_BOOTSTRAP_SERVICE: &str = "SIGO_BOOTSTRAP_SERVICE";

/// The directories that decide who owns the Host daemon after `--bootstrap`.
struct BootstrapTarget {
    signed: bool,
    /// Whether an unsigned build asks for the service policy.
    opted_in: bool,
    state_dir: PathBuf,
    /// The default state directory of this process, which follows `HOME`.
    default_dir: PathBuf,
    /// The default state directory of the account, whatever `HOME` says. `None` when unknown.
    account_dir: Option<PathBuf>,
}

impl BootstrapTarget {
    fn from_env(state_dir: &Path) -> Self {
        let canonical = |path: PathBuf| canonical_path(&path).unwrap_or(path);
        Self {
            signed: is_signed_release(),
            opted_in: std::env::var(ENV_BOOTSTRAP_SERVICE).as_deref() == Ok("1"),
            state_dir: canonical(state_dir.to_path_buf()),
            default_dir: canonical(installed_state_dir()),
            account_dir: account_state_dir().ok().map(canonical),
        }
    }
}

/// Only a signed release in the default state directory makes the service the owner (ADR-0101).
/// Everything else keeps the daemon with whatever runs it.
fn bootstrap_owner(target: &BootstrapTarget) -> Result<DaemonOwner, CliError> {
    if target.signed {
        return Ok(if target.state_dir == target.default_dir {
            DaemonOwner::Service
        } else {
            DaemonOwner::Unchanged
        });
    }
    if !target.opted_in {
        return Ok(DaemonOwner::Unchanged);
    }
    // The runtime store follows `HOME`, so a separate state directory alone is not enough.
    let is_private = target.account_dir.as_ref().is_some_and(|account_dir| {
        *account_dir != target.state_dir && *account_dir != target.default_dir
    });
    if !is_private {
        return Err(CliError::new(
            ErrorCode::Usage,
            "An unsigned Sigo build must not replace the installed Host daemon.",
            "Set HOME and SIGO_STATE_DIR to a private directory.",
        ));
    }
    Ok(DaemonOwner::Service)
}

/// Desktop may quit, and take its process group with it, while this process replaces the daemon.
/// A person who runs the command in a terminal keeps job control.
fn leave_the_callers_process_group() {
    if !std::io::stdin().is_terminal() {
        // This fails only for a session leader, which already leads a group of its own.
        let _ = sigo_platform::process::lead_own_process_group();
    }
}

fn report_progress(output: &mut OutputWriter<'_>, progress: UpdateProgress) {
    if output.is_json() {
        output.record(&UpdateLine::UpdateProgress {
            stage: progress.stage,
            message: progress.message,
        });
    } else {
        output.progress(&progress.message);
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
        return crate::computer::run_update_remote(&target_computer, output);
    }
    if bin_dir.is_some() && !install_command {
        return output.failure(&CliError::new(
            ErrorCode::Usage,
            "--bin-dir requires --install-command.",
            UPDATE_NEXT,
        ));
    }
    if let Some(ref dir) = bin_dir
        && !Path::new(dir).is_absolute()
    {
        return output.failure(&CliError::new(
            ErrorCode::Failed,
            "Choose an absolute path for the Sigo command.",
            "Choose an unused directory with sigo update --install-command --bin-dir.",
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
        let version = current_app_version();
        let verifier = if is_signed_release()
            && !resolve_release_feed_config().is_some_and(|c| c.is_loopback_feed)
        {
            default_platform_verifier()
        } else {
            noop_platform_verifier()
        };
        let owner = match bootstrap_owner(&BootstrapTarget::from_env(&state_dir)) {
            Ok(owner) => owner,
            Err(err) => return output.failure(&err),
        };
        leave_the_callers_process_group();
        let cutover_options = CutoverOptions {
            activate_desktop: std::env::var("SIGO_DAEMON_HOST").as_deref() == Ok("desktop"),
            owner,
            ..CutoverOptions::default()
        };
        let res = rt.block_on(async {
            install_bundled_runtime(
                &home,
                &state_dir,
                &version,
                &exe,
                None,
                &verifier,
                &cutover_options,
                &mut |progress| report_progress(output, progress),
            )
            .await
        });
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

    let command_path = if install_command {
        let target_dir = bin_dir.map_or_else(|| home.join(".local").join("bin"), PathBuf::from);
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

    let base_message = match result.service {
        _ if result.active => format!("Sigo {} is active.", result.version),
        Some(ServiceOutcome::TurnedOff) => format!(
            "Sigo {} is installed. The Host daemon service stays turned off. Use sigo daemon start to turn it on.",
            result.version
        ),
        Some(ServiceOutcome::NewerDaemon) => {
            "A newer Host daemon is running, so Sigo kept it.".to_owned()
        }
        _ => format!(
            "Sigo {} is ready for the next Host daemon start.",
            result.version
        ),
    };
    let mut human = match &command_path {
        Some(path) => format!("{base_message}\nCommand installed at {path}."),
        None => base_message,
    };
    if !removed_legacy.is_empty() {
        let _ = write!(
            human,
            "\nRemoved legacy Host daemon service(s): {}.",
            removed_legacy.join(", ")
        );
        human.push_str(
            "\nNext: link this Computer again with `sigo computer link` and approve Trusted devices with `sigo device approve`.",
        );
    }

    output.result(
        &UpdateLine::RuntimeUpdate {
            version: result.version,
            changed: result.changed,
            active: result.active,
            service: result.service,
            migration_duration_ms: result.migration_duration_ms,
            command_path,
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
                let daemon_pid = resp
                    .daemon
                    .as_ref()
                    .map_or(0, |d| u32::try_from(d.pid).unwrap_or(0));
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

/// Registers the signed remote updater with `sigo-host-core` when this build has a feed config.
pub fn maybe_register_remote_updater(
    state_dir: &Path,
) -> Option<sigo_host_core::RemoteUpdaterGuard> {
    resolve_release_feed_config()?;
    let update_state_dir = state_dir.to_path_buf();
    Some(sigo_host_core::register_remote_updater(
        state_dir,
        Arc::new(move |listening_port| {
            let dir = update_state_dir.clone();
            Box::pin(async move {
                trigger_remote_signed_update(dir, listening_port)
                    .await
                    .map_err(Into::into)
            })
        }),
    ))
}

/// Hidden internal command: `sigo --internal-runtime-cutover <version> [previousTarget]`.
pub fn run_internal_runtime_cutover(args: &[String]) -> i32 {
    let (version, previous) = match args {
        [version] => (version, None),
        [version, previous] => (version, Some(previous.as_str())),
        _ => {
            crate::output::error_line(
                "Usage: --internal-runtime-cutover <version> [previousTarget]",
            );
            return 1;
        }
    };
    let Ok(home) = std::env::var("HOME").map(PathBuf::from) else {
        crate::output::error_line("HOME is not set.");
        return 1;
    };
    let state_dir = cli_state_dir();
    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        crate::output::error_line("Could not initialize async runtime for cutover.");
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
            crate::output::error_line(err);
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(signed: bool, opted_in: bool, state: &str, default: &str) -> BootstrapTarget {
        BootstrapTarget {
            signed,
            opted_in,
            state_dir: PathBuf::from(state),
            default_dir: PathBuf::from(default),
            account_dir: Some(PathBuf::from("/Users/ada/.sigo-host")),
        }
    }

    #[test]
    fn only_a_signed_release_in_the_default_directory_owns_the_service() {
        let account = "/Users/ada/.sigo-host";
        let private = "/tmp/home/.sigo-host";
        let owner = |signed, opted_in, state, default| {
            bootstrap_owner(&target(signed, opted_in, state, default)).ok()
        };
        assert_eq!(
            owner(true, false, account, account),
            Some(DaemonOwner::Service)
        );
        assert_eq!(
            owner(true, true, "/tmp/state", account),
            Some(DaemonOwner::Unchanged)
        );
        assert_eq!(
            owner(false, false, account, account),
            Some(DaemonOwner::Unchanged)
        );

        // An unsigned build has to ask, and never gets the installed daemon.
        assert_eq!(
            owner(false, true, private, private),
            Some(DaemonOwner::Service)
        );
        assert_eq!(owner(false, true, account, account), None);
        assert_eq!(owner(false, true, account, private), None);
        assert_eq!(owner(false, true, "/tmp/state", account), None);
        let unknown_account = BootstrapTarget {
            account_dir: None,
            ..target(false, true, private, private)
        };
        assert!(bootstrap_owner(&unknown_account).is_err());
    }

    #[test]
    fn a_blocked_service_and_a_rollback_have_their_own_error_codes() {
        let code = |error: UpdateError| update_failure(error.into()).code;
        let cutover = |previous_serves| UpdateError::CutoverFailed {
            candidate: "0.1.31".to_owned(),
            rolled_back_to: Some("0.1.30".to_owned()),
            previous_serves,
            detail: "no hello".to_owned(),
        };
        assert_eq!(code(cutover(true)), ErrorCode::UpdateRolledBack);
        assert_eq!(code(cutover(false)), ErrorCode::Failed);
        assert_eq!(code(UpdateError::LockBusy), ErrorCode::Failed);

        let blocked =
            update_failure(UpdateError::from(sigo_host_core::ServiceError::Blocked).into());
        assert_eq!(blocked.code, ErrorCode::ServiceBlocked);
        assert!(blocked.next.contains("Login Items"), "{}", blocked.next);
    }

    #[test]
    fn json_lines_parse_with_the_shared_types() {
        let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
        let mut output = OutputWriter::new(true, false, true, &mut stdout, &mut stderr);
        let progress = UpdateProgress::new(sigo_host_core::UpdateStage::Starting, "Starting.");
        report_progress(&mut output, progress);
        output.failure(&update_failure(UpdateError::LockBusy.into()));
        let lines: Vec<UpdateLine> = std::str::from_utf8(&stdout)
            .unwrap()
            .lines()
            .map(|line| UpdateLine::parse(line).unwrap())
            .collect();
        assert!(matches!(
            lines.as_slice(),
            [UpdateLine::UpdateProgress { .. }, UpdateLine::Error { .. }]
        ));
        assert!(stderr.is_empty());
    }
}
