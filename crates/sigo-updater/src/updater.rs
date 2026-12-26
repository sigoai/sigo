//! Signed runtime store management, consistent SQLite snapshot migration rehearsal,
//! seamless `PrepareRestart` upgrade cutover, and automatic rollback (ADR-0062, ADR-0068, ADR-0072).

mod activation;
mod worker;

use activation::activate_staged_candidate;
pub use activation::{
    ActivationOutcome, ActivationRollbackPorts, CutoverOptions, DaemonOwner,
    rollback_failed_activation,
};
#[cfg(test)]
use activation::{CutoverError, hand_off_or_relaunch, terminate_process_if_alive};
pub(crate) use activation::{probe_daemon_hello, stop_process, wait_for_healthy_daemon};

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::{PermissionsExt, symlink};

use rusqlite::{Connection, ErrorCode as SqliteErrorCode, OpenFlags};
use sigo_release::{
    ArchiveLimits, ReleaseArtifact, ReleaseError, SemVer, verify_and_extract_archive,
};
use sigo_store::{StoreError, maintenance::Database};
use sigo_types::sync::MutexExt;
use sigo_types::version::InvalidSemVer;
use thiserror::Error;
use uuid::Uuid;

use sigo_daemon_client::LocalClientError;
use sigo_host_state::runtime_store_dir;
use sigo_os_service::{
    ServiceController, ServiceError, daemon_registration, installed_runtime_version,
    verify_runtime_signature,
};

use crate::service_cutover::{LocalHost, Selection, run_in_service};
use sigo_types::update_lines::{ServiceOutcome, UpdateProgress, UpdateStage};

/// Internal CLI flag invoked on the staged candidate executable to rehearse store migrations on a copy.
pub const INTERNAL_MIGRATE_ARGUMENT: &str = "--internal-rehearse-migrations";

/// Internal CLI flag for detached seamless cutover handoff after staging and rehearsal succeed.
pub const INTERNAL_CUTOVER_ARGUMENT: &str = "--internal-runtime-cutover";

/// Optional fallback executable path passed to `--internal-runtime-cutover` so automatic rollback
/// can restart the prior daemon even when `<runtime_store>/current` was not previously populated.
const ENV_CUTOVER_FALLBACK_EXE: &str = "SIGO_CUTOVER_FALLBACK_EXE";

/// Line prefix emitted on stderr by the candidate rehearsal subprocess when migrations exceed 2000 ms.
pub const MIGRATION_PROGRESS_PREFIX: &str = "SIGO_MIGRATION_PROGRESS:";

/// Persisted SQLite stores rehearsed on consistent online-backup snapshots before cutover (ADR-0068).
pub const REHEARSED_SQLITE_STORES: &[Database] = &[
    Database::Environment,
    Database::Access,
    Database::Inbox,
    Database::Notifications,
    Database::Bots,
    Database::WorkspaceReplica,
    Database::DaemonState,
];

const REHEARSED_STATE_FILES: &[&str] = &["account-link.json"];

const STORE_LOCK_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_PROGRESS_THRESHOLD_MS: u64 = 2_000;
const DEFAULT_MIGRATION_TIMEOUT: Duration = Duration::from_secs(120);
const DEFAULT_CUTOVER_HEALTH_TIMEOUT: Duration = Duration::from_secs(15);
/// Matches the service definitions' 10 second exit timeout, so a daemon drains as it would on stop.
pub(crate) const DAEMON_STOP_GRACE: Duration = Duration::from_secs(10);

/// Errors produced during runtime store staging, migration rehearsal, or live upgrade cutover.
#[derive(Debug, Error)]
pub enum UpdateError {
    #[error(transparent)]
    Release(#[from] ReleaseError),

    #[error(transparent)]
    Store(#[from] StoreError),

    #[error("{0}")]
    InvalidRuntimeStore(String),

    #[error("Another Sigo runtime update is still running.")]
    LockBusy,

    #[error("Refusing to downgrade installed Sigo runtime {installed} to {candidate}.")]
    DowngradeRejected {
        installed: SemVer,
        candidate: SemVer,
    },

    #[error("{0}")]
    PlatformVerificationFailed(String),

    #[error("{0}")]
    MigrationRehearsalFailed(String),

    #[error("Candidate Sigo {candidate} failed health check ({detail}){}", format_rollback_suffix(.rolled_back_to.as_deref()))]
    CutoverFailed {
        candidate: String,
        rolled_back_to: Option<String>,
        /// Whether the previous daemon was seen to serve again.
        previous_serves: bool,
        detail: String,
    },

    #[error(transparent)]
    Service(#[from] ServiceError),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

impl From<InvalidSemVer> for UpdateError {
    fn from(error: InvalidSemVer) -> Self {
        Self::Release(error.into())
    }
}

fn format_rollback_suffix(rolled_back_to: Option<&str>) -> String {
    match rolled_back_to {
        Some(prev) => format!("; rolled back to Sigo {prev}."),
        None => ".".to_owned(),
    }
}

/// Platform signature verifier callback (defaults to Apple Developer ID + notarization on macOS).
pub type PlatformVerifier = Arc<dyn Fn(&Path) -> Result<(), UpdateError> + Send + Sync>;

/// Returns the default platform verifier enforcing Apple Developer ID + notarization on macOS.
pub fn default_platform_verifier() -> PlatformVerifier {
    Arc::new(|exe: &Path| {
        verify_runtime_signature(exe)
            .map_err(|err| UpdateError::PlatformVerificationFailed(err.to_string()))
    })
}

/// Returns a no-op platform verifier for isolated loopback test feeds and unsigned dev fixtures.
pub fn noop_platform_verifier() -> PlatformVerifier {
    Arc::new(|_exe: &Path| Ok(()))
}

/// Outcome of rehearsing candidate store migrations on an isolated SQLite online-backup snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MigrationRehearsalResult {
    pub duration_ms: u64,
    pub checked_stores: Vec<String>,
}

/// Outcome of staging and rehearsing a verified archive before detached cutover.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StagedCandidateHandoff {
    pub version: String,
    pub previous_rel: Option<String>,
    pub changed: bool,
    pub migration_duration_ms: Option<u64>,
}

/// Outcome of staging and activating a runtime release.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeInstallResult {
    pub version: String,
    pub changed: bool,
    /// `true` when a serving Host daemon cut over and confirmed this release.
    pub active: bool,
    pub migration_duration_ms: Option<u64>,
    pub new_pid: Option<u32>,
    /// `None` when the update keeps the daemon with whatever runs it.
    pub service: Option<ServiceOutcome>,
}

/// Exclusive transaction lock and auto-cleaned scratch directory inside `<runtime_store>`.
pub struct RuntimeStoreTransaction {
    root: PathBuf,
    versions: PathBuf,
    scratch: PathBuf,
    _lock: Connection,
}

impl RuntimeStoreTransaction {
    /// Acquires exclusive access to `<runtime_store>`, validates private ownership/permissions,
    /// removes abandoned scratch directories, and creates a fresh private scratch directory.
    pub fn acquire(home: &Path) -> Result<Self, UpdateError> {
        let root = runtime_store_dir(home);
        let versions = root.join("versions");
        if let Some(parent) = root.parent()
            && !parent.as_os_str().is_empty()
        {
            ensure_private_directory(parent)?;
        }
        ensure_private_directory(&root)?;
        ensure_private_directory(&versions)?;

        let lock_path = root.join("update.lock");
        let lock = Connection::open_with_flags(
            &lock_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|err| {
            UpdateError::InvalidRuntimeStore(format!("Could not open update.lock: {err}"))
        })?;
        #[cfg(unix)]
        let _ = fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o600));
        let _ = lock.busy_timeout(Duration::from_millis(0));

        let deadline = Instant::now() + STORE_LOCK_TIMEOUT;
        loop {
            match lock.execute_batch("BEGIN IMMEDIATE") {
                Ok(()) => break,
                Err(rusqlite::Error::SqliteFailure(err, _))
                    if matches!(
                        err.code,
                        SqliteErrorCode::DatabaseBusy | SqliteErrorCode::DatabaseLocked
                    ) =>
                {
                    if Instant::now() >= deadline {
                        return Err(UpdateError::LockBusy);
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                Err(err) => {
                    return Err(UpdateError::InvalidRuntimeStore(format!(
                        "Could not acquire runtime store lock: {err}"
                    )));
                }
            }
        }

        cleanup_abandoned_scratch(&root);

        let scratch_name = format!(".update-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let scratch = root.join(scratch_name);
        create_private_dir_exact(&scratch)?;

        Ok(Self {
            root,
            versions,
            scratch,
            _lock: lock,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn versions_dir(&self) -> &Path {
        &self.versions
    }

    pub fn scratch_dir(&self) -> &Path {
        &self.scratch
    }

    pub fn current_link_path(&self) -> PathBuf {
        self.root.join("current")
    }

    /// Reads the raw symlink target of `<runtime_store>/current`, if present.
    pub fn read_current_link(&self) -> Result<Option<String>, UpdateError> {
        read_symlink_target(&self.current_link_path())
    }

    /// Atomically replaces `<runtime_store>/current` with a relative symlink to `target_rel`.
    pub fn swap_current_link(&self, target_rel: &str) -> Result<(), UpdateError> {
        swap_symlink(&self.scratch, target_rel, &self.current_link_path())
    }
}

impl Drop for RuntimeStoreTransaction {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.scratch);
    }
}

/// Validates that `target` is a safe relative runtime version link (`versions/<valid-semver>`).
pub fn is_valid_version_link(target: &str) -> bool {
    let Some(version) = target.strip_prefix("versions/") else {
        return false;
    };
    !version.is_empty()
        && !version.contains('/')
        && !version.contains('\\')
        && SemVer::parse(version).is_ok()
}

/// Atomically replaces `destination` symlink with `target` via a unique temp link in `scratch`.
fn swap_symlink(scratch: &Path, target: &str, destination: &Path) -> Result<(), UpdateError> {
    #[cfg(unix)]
    {
        let tmp = scratch.join(format!(
            "link-{}",
            &Uuid::new_v4().simple().to_string()[..12]
        ));
        symlink(target, &tmp)?;
        if let Err(err) = fs::rename(&tmp, destination) {
            let _ = fs::remove_file(&tmp);
            return Err(UpdateError::Io(err));
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = (scratch, target, destination);
        Err(UpdateError::InvalidRuntimeStore(
            "Runtime store symlinks require a Unix platform.".to_owned(),
        ))
    }
}

/// Verifies a downloaded `.tar.gz` release archive against `artifact`, extracts it safely into
/// `<versions>/<version>`, verifies platform signature, and returns the staged `sigo` executable path.
fn stage_verified_archive(
    tx: &RuntimeStoreTransaction,
    version: &str,
    archive_path: &Path,
    artifact: &ReleaseArtifact,
    verify_platform: &PlatformVerifier,
) -> Result<PathBuf, UpdateError> {
    let semver = SemVer::parse(version)?;
    let target_dir = tx.versions_dir().join(semver.to_string());
    let target_exe = target_dir.join("sigo");

    if is_valid_staged_release_dir(&target_dir)? {
        verify_platform(&target_exe)?;
        return Ok(target_exe);
    }
    if fs::symlink_metadata(&target_dir).is_ok() {
        let _ = fs::remove_dir_all(&target_dir);
    }

    let staging = tx.scratch_dir().join("release");
    create_private_dir_exact(&staging)?;
    let extracted =
        verify_and_extract_archive(archive_path, artifact, &staging, ArchiveLimits::default())?;

    #[cfg(unix)]
    {
        fs::set_permissions(&staging, fs::Permissions::from_mode(0o700))?;
        fs::set_permissions(
            &extracted.executable_path,
            fs::Permissions::from_mode(0o700),
        )?;
    }

    if let Err(err) = verify_platform(&extracted.executable_path) {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }

    fs::rename(&staging, &target_dir)?;
    Ok(target_exe)
}

/// Stages a local bundled executable (and optional sibling `web/` directory) into
/// `<versions>/<version>` for `sigo update --bootstrap`.
pub fn stage_bundled_release(
    tx: &RuntimeStoreTransaction,
    version: &str,
    source_executable: &Path,
    source_web_dir: Option<&Path>,
    verify_platform: &PlatformVerifier,
) -> Result<PathBuf, UpdateError> {
    let semver = SemVer::parse(version)?;
    let meta = fs::symlink_metadata(source_executable)?;
    if !meta.file_type().is_file() {
        return Err(UpdateError::InvalidRuntimeStore(
            "The installer runtime must be a regular executable file.".to_owned(),
        ));
    }

    let target_dir = tx.versions_dir().join(semver.to_string());
    let target_exe = target_dir.join("sigo");
    if is_valid_staged_release_dir(&target_dir)? {
        verify_platform(&target_exe)?;
        return Ok(target_exe);
    }
    if fs::symlink_metadata(&target_dir).is_ok() {
        let _ = fs::remove_dir_all(&target_dir);
    }

    let staging = tx.scratch_dir().join("bundled");
    create_private_dir_exact(&staging)?;
    let staged_exe = staging.join("sigo");
    fs::copy(source_executable, &staged_exe)?;
    #[cfg(unix)]
    fs::set_permissions(&staged_exe, fs::Permissions::from_mode(0o700))?;

    if let Some(web_dir) = source_web_dir
        && web_dir.join("index.html").is_file()
    {
        copy_dir_no_symlinks(web_dir, &staging.join("web"))?;
    }

    if let Err(err) = verify_platform(&staged_exe) {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }

    fs::rename(&staging, &target_dir)?;
    Ok(target_exe)
}

/// Options controlling copy-based migration rehearsal.
struct MigrationRehearsalOptions<'a, 'cb> {
    pub state_dir: &'a Path,
    pub candidate_executable: &'a Path,
    pub extra_args: &'a [String],
    pub progress_threshold_ms: u64,
    pub timeout: Duration,
    pub on_progress: Option<&'cb mut dyn FnMut(&str)>,
}

impl<'a> MigrationRehearsalOptions<'a, '_> {
    fn new(state_dir: &'a Path, candidate_executable: &'a Path) -> Self {
        Self {
            state_dir,
            candidate_executable,
            extra_args: &[],
            progress_threshold_ms: DEFAULT_PROGRESS_THRESHOLD_MS,
            timeout: DEFAULT_MIGRATION_TIMEOUT,
            on_progress: None,
        }
    }
}

struct TempRehearsalDir(PathBuf);

impl TempRehearsalDir {
    fn create() -> Result<Self, UpdateError> {
        let dir = std::env::temp_dir().join(format!(
            "sigo-migration-rehearsal-{}",
            &Uuid::new_v4().simple().to_string()[..12]
        ));
        create_private_dir_exact(&dir)?;
        Ok(Self(dir))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempRehearsalDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Rehearses candidate store migrations on transactionally consistent SQLite Online Backup
/// snapshots of all present stores in `state_dir` before switching `current` (ADR-0068, ADR-0072).
///
/// If snapshot creation, pre-check, candidate `--internal-rehearse-migrations`, or post-check fails,
/// returns `Err(UpdateError::MigrationRehearsalFailed)` and leaves the live `state_dir` untouched.
fn rehearse_store_migrations_on_copy(
    mut options: MigrationRehearsalOptions<'_, '_>,
) -> Result<MigrationRehearsalResult, UpdateError> {
    let copy_dir = TempRehearsalDir::create()?;
    let mut present_stores = Vec::new();

    for &database in REHEARSED_SQLITE_STORES {
        let store = database.filename();
        let src = options.state_dir.join(store);
        if !src.exists() {
            continue;
        }
        database
            .snapshot(options.state_dir, copy_dir.path())
            .map_err(|err| {
                UpdateError::MigrationRehearsalFailed(format!(
                    "Failed to snapshot {store} for migration rehearsal: {err}"
                ))
            })?;
        database.verify(copy_dir.path()).map_err(|err| {
            UpdateError::MigrationRehearsalFailed(format!(
                "Store migration rehearsal failed pre-migration integrity check for {store}: {err}"
            ))
        })?;
        present_stores.push(database);
    }

    for &file in REHEARSED_STATE_FILES {
        let src = options.state_dir.join(file);
        if src.is_file() {
            let dst = copy_dir.path().join(file);
            fs::copy(&src, &dst)?;
            #[cfg(unix)]
            let _ = fs::set_permissions(&dst, fs::Permissions::from_mode(0o600));
        }
    }

    let started = Instant::now();
    let mut reported_progress = false;

    run_candidate_rehearsal_subprocess(
        options.candidate_executable,
        options.extra_args,
        copy_dir.path(),
        options.timeout,
        |line| {
            reported_progress = true;
            if let Some(cb) = options.on_progress.as_deref_mut() {
                cb(line);
            }
        },
    )?;

    for &database in &present_stores {
        let store = database.filename();
        database.verify(copy_dir.path()).map_err(|err| {
            UpdateError::MigrationRehearsalFailed(format!(
                "Store migration rehearsal failed post-migration integrity check for {store}: {err}"
            ))
        })?;
    }

    let elapsed = started.elapsed();
    let duration_ms = u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX);
    if duration_ms > options.progress_threshold_ms
        && !reported_progress
        && let Some(cb) = options.on_progress.as_deref_mut()
    {
        let secs = elapsed.as_secs_f64();
        cb(&format!(
            "Completed store migration rehearsal in {secs:.1}s."
        ));
    }

    Ok(MigrationRehearsalResult {
        duration_ms,
        checked_stores: present_stores
            .into_iter()
            .map(|db| db.filename().to_owned())
            .collect(),
    })
}

fn run_candidate_rehearsal_subprocess(
    candidate_executable: &Path,
    extra_args: &[String],
    copy_dir: &Path,
    timeout: Duration,
    mut on_progress: impl FnMut(&str),
) -> Result<(), UpdateError> {
    let mut cmd = Command::new(candidate_executable);
    cmd.args(extra_args)
        .arg(INTERNAL_MIGRATE_ARGUMENT)
        .arg(copy_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|err| {
        UpdateError::MigrationRehearsalFailed(format!(
            "Candidate migration rehearsal could not start: {err}"
        ))
    })?;

    let stderr = child.stderr.take();
    let progress_lines = Arc::new(Mutex::new(Vec::<String>::new()));
    let error_lines = Arc::new(Mutex::new(Vec::<String>::new()));

    let reader_progress = Arc::clone(&progress_lines);
    let reader_errors = Arc::clone(&error_lines);
    #[expect(
        clippy::disallowed_methods,
        reason = "blocking stderr drain of the rehearsal child; joined on every exit path below"
    )]
    let reader_handle = stderr.map(|pipe| {
        thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut line = String::new();
            while let Ok(n) = reader.read_line(&mut line) {
                if n == 0 {
                    break;
                }
                let trimmed = line.trim_end_matches(['\r', '\n']);
                if let Some(msg) = trimmed.strip_prefix(MIGRATION_PROGRESS_PREFIX) {
                    let msg = msg.trim();
                    if !msg.is_empty() {
                        reader_progress.lock_unpoisoned().push(msg.to_owned());
                    }
                } else if !trimmed.trim().is_empty() {
                    reader_errors
                        .lock_unpoisoned()
                        .push(trimmed.trim().to_owned());
                }
                line.clear();
            }
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(h) = reader_handle {
                        let _ = h.join();
                    }
                    return Err(UpdateError::MigrationRehearsalFailed(
                        "Candidate store migration rehearsal timed out.".to_owned(),
                    ));
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = reader_handle {
                    let _ = h.join();
                }
                return Err(UpdateError::MigrationRehearsalFailed(format!(
                    "Failed waiting for candidate migration rehearsal: {err}"
                )));
            }
        }
    };

    if let Some(h) = reader_handle {
        let _ = h.join();
    }

    for msg in progress_lines.lock_unpoisoned().iter() {
        on_progress(msg);
    }

    if status.success() {
        return Ok(());
    }

    let collected = error_lines.lock_unpoisoned();
    let tail: Vec<&str> = collected
        .iter()
        .rev()
        .take(3)
        .rev()
        .map(String::as_str)
        .collect();
    let detail = tail.join(" ");
    let message = if detail.is_empty() {
        format!(
            "Candidate store migration rehearsal failed ({}).",
            status
                .code()
                .map_or_else(|| "signal".to_owned(), |c| c.to_string())
        )
    } else {
        format!("Candidate store migration rehearsal failed: {detail}")
    };
    Err(UpdateError::MigrationRehearsalFailed(message))
}

/// Stages and rehearses a verified release archive under the exclusive runtime store lock without
/// switching `current` yet, returning the handoff metadata for a detached cutover subprocess.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn stage_and_rehearse_verified_archive(
    home: &Path,
    state_dir: &Path,
    version: &str,
    minimum_version: Option<SemVer>,
    archive_path: &Path,
    artifact: &ReleaseArtifact,
    verify_platform: &PlatformVerifier,
    on_progress: Option<&mut dyn FnMut(&str)>,
) -> Result<StagedCandidateHandoff, UpdateError> {
    let (_, staged) = stage_archive(
        home,
        state_dir,
        version,
        minimum_version,
        archive_path,
        artifact,
        verify_platform,
        on_progress,
    )?;
    Ok(staged)
}

#[expect(
    clippy::too_many_arguments,
    reason = "shared staging inputs for local and remote updates"
)]
fn stage_archive(
    home: &Path,
    state_dir: &Path,
    version: &str,
    minimum_version: Option<SemVer>,
    archive_path: &Path,
    artifact: &ReleaseArtifact,
    verify_platform: &PlatformVerifier,
    on_progress: Option<&mut dyn FnMut(&str)>,
) -> Result<(RuntimeStoreTransaction, StagedCandidateHandoff), UpdateError> {
    let candidate_semver = SemVer::parse(version)?;
    if let Some(min_ver) = minimum_version
        && candidate_semver < min_ver
    {
        return Err(UpdateError::DowngradeRejected {
            installed: min_ver,
            candidate: candidate_semver,
        });
    }

    let tx = RuntimeStoreTransaction::acquire(home)?;
    if let Some(installed) = installed_runtime_version(home)
        && candidate_semver < installed
    {
        return Err(UpdateError::DowngradeRejected {
            installed,
            candidate: candidate_semver,
        });
    }

    let previous_rel = tx.read_current_link()?;
    let target_rel = format!("versions/{candidate_semver}");
    let changed = previous_rel.as_deref() != Some(target_rel.as_str());

    let candidate_exe = stage_verified_archive(
        &tx,
        &candidate_semver.to_string(),
        archive_path,
        artifact,
        verify_platform,
    )?;

    let migration_duration_ms = if changed {
        let mut opts = MigrationRehearsalOptions::new(state_dir, &candidate_exe);
        opts.on_progress = on_progress;
        let rehearsal = rehearse_store_migrations_on_copy(opts)?;
        Some(rehearsal.duration_ms)
    } else {
        None
    };

    Ok((
        tx,
        StagedCandidateHandoff {
            version: candidate_semver.to_string(),
            previous_rel,
            changed,
            migration_duration_ms,
        },
    ))
}

/// Remote updates own the downloaded archive until staging finishes, including
/// the cancellation path. The helper starts only after the update lock is released.
pub async fn stage_downloaded_archive(
    home: PathBuf,
    state_dir: PathBuf,
    version: String,
    minimum_version: Option<SemVer>,
    archive: PathBuf,
    artifact: ReleaseArtifact,
    verifier: PlatformVerifier,
) -> std::io::Result<Result<StagedCandidateHandoff, UpdateError>> {
    worker::run(move || {
        let result = stage_and_rehearse_verified_archive(
            &home,
            &state_dir,
            &version,
            minimum_version,
            &archive,
            &artifact,
            &verifier,
            None,
        );
        let _ = fs::remove_file(archive);
        result
    })
    .await
}

/// Spawns a detached `--internal-runtime-cutover` helper process after staging, verification,
/// migration rehearsal, and `update.lock` release have completed (remote daemon-initiated updates).
pub fn spawn_detached_runtime_cutover(
    helper_executable: &Path,
    version: &str,
    previous_rel: Option<&str>,
    state_dir: &Path,
    listening_port: Option<u16>,
    fallback_previous_executable: Option<&Path>,
) -> Result<(), UpdateError> {
    let semver = SemVer::parse(version)?;
    if let Some(prev) = previous_rel
        && !is_valid_version_link(prev)
    {
        return Err(UpdateError::InvalidRuntimeStore(
            "Invalid previous runtime link for cutover.".to_owned(),
        ));
    }
    let mut cmd = Command::new(helper_executable);
    cmd.arg(INTERNAL_CUTOVER_ARGUMENT).arg(semver.to_string());
    if let Some(prev) = previous_rel {
        cmd.arg(prev);
    }
    cmd.env("SIGO_STATE_DIR", state_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // The helper may restart the service of the daemon that spawned it. launchd kills the
    // process group of a job that it stops, so the helper leads its own group to outlive it.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    if let Some(port) = listening_port.filter(|&p| p > 0) {
        cmd.env("SIGO_PORT", port.to_string());
    }
    if let Some(fallback) = fallback_previous_executable {
        cmd.env(ENV_CUTOVER_FALLBACK_EXE, fallback);
    }
    let _child = cmd.spawn()?;
    Ok(())
}

/// Runs the detached `--internal-runtime-cutover <version> [previousTarget]` flow.
pub async fn run_internal_runtime_cutover(
    home: &Path,
    state_dir: &Path,
    candidate_version: &str,
    previous_rel: Option<&str>,
    options: &CutoverOptions,
) -> Result<ActivationOutcome, UpdateError> {
    let semver = SemVer::parse(candidate_version)?;
    if let Some(prev) = previous_rel
        && !is_valid_version_link(prev)
    {
        return Err(UpdateError::InvalidRuntimeStore(
            "Invalid previous runtime link for cutover.".to_owned(),
        ));
    }
    let tx = RuntimeStoreTransaction::acquire(home)?;
    let version_str = semver.to_string();
    activate_staged_candidate(&tx, state_dir, &version_str, previous_rel, options).await
}

/// Convenience helper for full-archive local installation (used by both `sigo update` and tests).
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub async fn install_verified_archive_release(
    home: &Path,
    state_dir: &Path,
    version: &str,
    minimum_version: Option<SemVer>,
    archive_path: &Path,
    artifact: &ReleaseArtifact,
    verify_platform: &PlatformVerifier,
    cutover_options: &CutoverOptions,
    on_progress: Option<&mut dyn FnMut(&str)>,
) -> Result<RuntimeInstallResult, UpdateError> {
    let home = home.to_owned();
    let state = state_dir.to_owned();
    let version = version.to_owned();
    let archive_path = archive_path.to_owned();
    let artifact = artifact.clone();
    let verifier = Arc::clone(verify_platform);
    let mut on_progress = on_progress;
    let (tx, staged) = worker::progress(
        move |events| {
            let mut progress = |message: &str| {
                let _ = events.blocking_send(message.to_owned());
            };
            stage_archive(
                &home,
                &state,
                &version,
                minimum_version,
                &archive_path,
                &artifact,
                &verifier,
                Some(&mut progress),
            )
        },
        |message: String| {
            if let Some(report) = on_progress.as_mut() {
                report(&message);
            }
        },
    )
    .await
    .map_err(|err| UpdateError::MigrationRehearsalFailed(err.to_string()))??;
    let StagedCandidateHandoff {
        version,
        previous_rel,
        changed,
        migration_duration_ms,
    } = staged;
    if changed {
        let outcome = activate_staged_candidate(
            &tx,
            state_dir,
            &version,
            previous_rel.as_deref(),
            cutover_options,
        )
        .await?;
        Ok(RuntimeInstallResult {
            version,
            changed: true,
            active: outcome.active,
            migration_duration_ms,
            new_pid: outcome.new_pid,
            service: None,
        })
    } else {
        let active = converge_serving_daemon(&tx, state_dir, &version, cutover_options).await?;
        Ok(RuntimeInstallResult {
            version,
            changed: false,
            active,
            migration_duration_ms: None,
            new_pid: None,
            service: None,
        })
    }
}

/// Replaces a serving daemon that runs an older release than the selected `selected_version`, so
/// selecting a runtime always reaches the process. Returns whether the selected release serves.
async fn converge_serving_daemon(
    tx: &RuntimeStoreTransaction,
    state_dir: &Path,
    selected_version: &str,
    cutover_options: &CutoverOptions,
) -> Result<bool, UpdateError> {
    let serving = match probe_daemon_hello(state_dir, Duration::from_millis(800)).await {
        Ok((_pid, version)) => Some(version),
        // A daemon too old to answer this client's hello still serves and must be replaced.
        Err(LocalClientError::UpdateDaemon { daemon_version }) => {
            Some(daemon_version.unwrap_or_default())
        }
        Err(_) => None,
    };
    let selected_semver = SemVer::parse(selected_version)?;
    match serving.map(|version| SemVer::parse(&version).ok()) {
        None => Ok(false),
        Some(Some(version)) if version >= selected_semver => Ok(version == selected_semver),
        // Older, or too old to report a version.
        Some(_) => {
            let selected = tx.read_current_link()?;
            let outcome = activate_staged_candidate(
                tx,
                state_dir,
                selected_version,
                selected.as_deref(),
                cutover_options,
            )
            .await?;
            Ok(outcome.active)
        }
    }
}

/// Converges the runtime store to at least the bundled executable's version (`--bootstrap`, ADR-0068).
///
/// - Never moves backwards when the store already selects the same or newer version.
/// - Repairs missing or broken selections (such as `current` pointing at a removed directory).
/// - Rehearses store migrations on consistent SQLite snapshots before switching `current`.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub async fn install_bundled_runtime(
    home: &Path,
    state_dir: &Path,
    version: &str,
    source_executable: &Path,
    source_web_dir: Option<&Path>,
    verify_platform: &PlatformVerifier,
    cutover_options: &CutoverOptions,
    on_progress: &mut dyn FnMut(UpdateProgress),
) -> Result<RuntimeInstallResult, UpdateError> {
    let home = home.to_owned();
    let state = state_dir.to_owned();
    let version = version.to_owned();
    let source_executable = source_executable.to_owned();
    let source_web_dir = source_web_dir.map(Path::to_owned);
    let verifier = Arc::clone(verify_platform);
    let (tx, previous, installed, selected, bundled_semver, migration_duration_ms) =
        worker::progress(
            move |events| {
                let report = |progress| {
                    let _ = events.blocking_send(progress);
                };
                let verify_platform = &verifier;
                let source_executable = source_executable.as_path();
                let source_web_dir = source_web_dir.as_deref();
                let state_dir = state.as_path();

                let bundled_semver = SemVer::parse(&version)?;
                verify_platform(source_executable)?;

                let tx = RuntimeStoreTransaction::acquire(&home)?;
                let previous = tx.read_current_link()?;
                let installed = installed_runtime_version(&home);
                let selected = installed.filter(|installed| *installed >= bundled_semver);

                let migration_duration_ms = if selected.is_some() {
                    None
                } else {
                    report(UpdateProgress::new(
                        UpdateStage::Installing,
                        format!("Installing Sigo {bundled_semver}."),
                    ));
                    let candidate_exe = stage_bundled_release(
                        &tx,
                        &bundled_semver.to_string(),
                        source_executable,
                        source_web_dir,
                        verify_platform,
                    )?;
                    report(UpdateProgress::new(
                        UpdateStage::CheckingData,
                        "Checking that your data works with this version.",
                    ));
                    let mut on_migration = |message: &str| {
                        report(UpdateProgress::new(UpdateStage::CheckingData, message));
                    };
                    let mut opts = MigrationRehearsalOptions::new(state_dir, &candidate_exe);
                    opts.on_progress = Some(&mut on_migration);
                    Some(rehearse_store_migrations_on_copy(opts)?.duration_ms)
                };
                Ok::<_, UpdateError>((
                    tx,
                    previous,
                    installed,
                    selected,
                    bundled_semver,
                    migration_duration_ms,
                ))
            },
            &mut *on_progress,
        )
        .await
        .map_err(|err| UpdateError::MigrationRehearsalFailed(err.to_string()))??;
    let version = selected.unwrap_or(bundled_semver);
    let result = |active, new_pid, service| RuntimeInstallResult {
        version: version.to_string(),
        changed: selected.is_none(),
        active,
        migration_duration_ms,
        new_pid,
        service,
    };

    let mut service = None;
    if cutover_options.owner == DaemonOwner::Service {
        let registration = daemon_registration(state_dir)?;
        let controller =
            ServiceController::new(&registration, sigo_store::acquire_registration_lock);
        // A session without a service manager, such as a container, still gets the runtime.
        if let Err(ServiceError::Unavailable { .. }) = controller.status() {
            service = Some(ServiceOutcome::Unavailable);
        } else {
            let host = LocalHost {
                tx: &tx,
                state_dir,
                health_timeout: cutover_options.health_timeout,
                verify_platform,
            };
            let selection = Selection {
                version,
                previous_link: previous.as_deref(),
            };
            let (outcome, pid) = run_in_service(&host, &controller, selection, on_progress).await?;
            let mut result = result(outcome == ServiceOutcome::Running, pid, Some(outcome));
            result.changed &= outcome != ServiceOutcome::NewerDaemon;
            return Ok(result);
        }
    }

    if selected.is_some() {
        let active =
            converge_serving_daemon(&tx, state_dir, &version.to_string(), cutover_options).await?;
        return Ok(result(active, None, service));
    }
    // Only attempt live handoff if there was an existing usable selection and a live daemon.
    if installed.is_some() {
        let outcome = activate_staged_candidate(
            &tx,
            state_dir,
            &version.to_string(),
            previous.as_deref(),
            cutover_options,
        )
        .await?;
        Ok(result(outcome.active, outcome.new_pid, service))
    } else {
        tx.swap_current_link(&format!("versions/{version}"))?;
        Ok(result(false, None, service))
    }
}

mod paths;
use paths::{
    cleanup_abandoned_scratch, copy_dir_no_symlinks, create_private_dir_exact,
    ensure_private_directory, is_valid_staged_release_dir, read_symlink_target,
};

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use sigo_release::{
        PackOptions, ReleaseArtifact, TargetArch, TargetPlatform, pack_release_archive,
    };
    use sigo_store::is_process_alive;

    fn temp_root(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            &Uuid::new_v4().simple().to_string()[..10]
        ));
        create_private_dir_exact(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn write_script(path: &Path, body: &str) {
        fs::write(path, body).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    /// Answers one `PrepareRestart` call the way a daemon without planned handoff does.
    #[cfg(unix)]
    fn serve_unimplemented_prepare_restart(state_dir: &Path) -> tokio::task::JoinHandle<()> {
        use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
        use sigo_protocol::environment::v1::environment_service;
        use sigo_rpc::{StatusCode, Trailer, decode_open_header, encode_trailer_frame};

        // Long temporary paths resolve to the shared fallback socket directory.
        let socket = sigo_host_state::resolve_socket_endpoint(state_dir)
            .unwrap()
            .path;
        sigo_host_state::ensure_private_socket_dir(socket.parent().unwrap()).unwrap();
        let _ = fs::remove_file(&socket);
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).unwrap();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let session = MuxSession::open_local_unix(
                stream,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let call = session.accept_stream().await.unwrap();
            let header = decode_open_header(&call.options().metadata).unwrap();
            assert_eq!(header.method, environment_service::methods::PREPARE_RESTART);
            let _request = call.recv().await.unwrap();
            let trailer = Trailer::error(StatusCode::Unimplemented, "", "No planned handoff.");
            call.send(encode_trailer_frame(&trailer)).await.unwrap();
            call.close();
            let _ = fs::remove_file(&socket);
        })
    }

    /// Starts a process that is not this test's child, so it is reaped as soon as it exits.
    #[cfg(unix)]
    fn spawn_orphan_sleeper() -> u32 {
        let output = Command::new("/bin/sh")
            .args(["-c", "sleep 60 >/dev/null 2>&1 & echo $!"])
            .output()
            .unwrap();
        String::from_utf8(output.stdout)
            .unwrap()
            .trim()
            .parse()
            .unwrap()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_daemon_without_planned_handoff_is_stopped_and_replaced_by_the_candidate() {
        let root = temp_root("sigo-cold-cutover");
        let state_dir = root.join("state");
        create_private_dir_exact(&state_dir).unwrap();
        let server = serve_unimplemented_prepare_restart(&state_dir);
        let old_pid = spawn_orphan_sleeper();
        let arguments = root.join("candidate-arguments");
        let candidate = root.join("sigo");
        write_script(
            &candidate,
            &format!(
                "#!/bin/sh\nprintf '%s ' \"$@\" > '{}'\nexec sleep 60\n",
                arguments.display()
            ),
        );

        let new_pid = hand_off_or_relaunch(&state_dir, old_pid, &candidate, Some(4123))
            .await
            .unwrap();
        server.await.unwrap();

        assert!(!is_process_alive(old_pid));
        assert_ne!(new_pid, old_pid);
        let deadline = Instant::now() + Duration::from_secs(5);
        while fs::read_to_string(&arguments)
            .unwrap_or_default()
            .is_empty()
        {
            assert!(Instant::now() < deadline, "the candidate never started");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(fs::read_to_string(&arguments).unwrap(), "daemon run ");
        terminate_process_if_alive(new_pid).await;
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_handoff_failure_other_than_a_missing_handoff_keeps_the_daemon() {
        let root = temp_root("sigo-cutover-unreachable");
        let state_dir = root.join("state");
        create_private_dir_exact(&state_dir).unwrap();
        let old_pid = spawn_orphan_sleeper();
        let candidate = root.join("sigo");
        write_script(&candidate, "#!/bin/sh\nexit 0\n");

        let error = hand_off_or_relaunch(&state_dir, old_pid, &candidate, None)
            .await
            .unwrap_err();
        assert!(matches!(error, CutoverError::Connect(_)), "{error}");
        assert!(is_process_alive(old_pid));
        terminate_process_if_alive(old_pid).await;
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn rehearsal_snapshots_active_wal_streams_progress_and_aborts_without_mutating_live_stores() {
        let root = temp_root("sigo-rehearsal-wal");
        let state_dir = root.join("state");
        create_private_dir_exact(&state_dir).unwrap();

        // Keep an active WAL writer with uncheckpointed rows!
        let live_db = state_dir.join("bots.sqlite");
        let live_conn = Connection::open(&live_db).unwrap();
        live_conn
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA wal_autocheckpoint = 0;
                 CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);
                 INSERT INTO items VALUES (1, 'live-wal-row');",
            )
            .unwrap();
        assert!(state_dir.join("bots.sqlite-wal").exists());

        // Passing candidate verifies WAL row exists in copy, mutates copy, and emits progress.
        let pass_script = root.join("candidate-pass.sh");
        write_script(
            &pass_script,
            r#"#!/bin/sh
set -eu
if [ "$1" != "--internal-rehearse-migrations" ]; then exit 2; fi
COPY_DIR="$2"
python3 -c '
import os, sqlite3, sys
db = os.path.join(sys.argv[1], "bots.sqlite")
conn = sqlite3.connect(db)
rows = conn.execute("SELECT id, label FROM items").fetchall()
assert rows == [(1, "live-wal-row")], f"unexpected rows: {rows}"
conn.execute("INSERT INTO items VALUES (2, \"migrated-in-copy\")")
conn.commit()
conn.close()
' "$COPY_DIR"
printf 'SIGO_MIGRATION_PROGRESS:Migrating bots (1/1, 2.3s)...\n' >&2
"#,
        );

        let mut progress = Vec::new();
        let mut on_progress = |msg: &str| progress.push(msg.to_owned());
        let mut opts = MigrationRehearsalOptions::new(&state_dir, &pass_script);
        opts.on_progress = Some(&mut on_progress);
        let result = rehearse_store_migrations_on_copy(opts).unwrap();
        assert_eq!(result.checked_stores, vec!["bots.sqlite"]);
        assert_eq!(progress, vec!["Migrating bots (1/1, 2.3s)..."]);

        // Live database MUST remain completely untouched (still only 1 row)!
        let live_count: i64 = live_conn
            .query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0))
            .unwrap();
        assert_eq!(live_count, 1);

        // Failing candidate aborts cleanly without touching live state.
        let fail_script = root.join("candidate-fail.sh");
        write_script(
            &fail_script,
            "#!/bin/sh\nprintf 'migration v99 constraint failed\\n' >&2\nexit 1\n",
        );
        let err = rehearse_store_migrations_on_copy(MigrationRehearsalOptions::new(
            &state_dir,
            &fail_script,
        ))
        .unwrap_err();
        assert!(
            matches!(err, UpdateError::MigrationRehearsalFailed(ref msg) if msg.contains("migration v99 constraint failed")),
            "unexpected error: {err:?}"
        );

        let live_count_after: i64 = live_conn
            .query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0))
            .unwrap();
        assert_eq!(live_count_after, 1);

        drop(live_conn);
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn install_archive_and_bootstrap_enforce_monotonic_versions_and_repair_broken_links() {
        let root = temp_root("sigo-store-monotonic");
        let home = root.join("home");
        let state_dir = root.join("state");
        create_private_dir_exact(&home).unwrap();
        create_private_dir_exact(&state_dir).unwrap();

        let web_dir = root.join("web");
        create_private_dir_exact(&web_dir).unwrap();
        fs::write(web_dir.join("index.html"), b"<html>sigo</html>").unwrap();

        let make_archive = |ver: &str| {
            let exe = root.join(format!("sigo-{ver}"));
            write_script(&exe, "#!/bin/sh\nexit 0\n");
            let archive_path = root.join(format!("sigo-{ver}.tar.gz"));
            let packed = pack_release_archive(&PackOptions {
                executable_path: exe,
                web_assets_dir: web_dir.clone(),
                output_path: archive_path.clone(),
            })
            .unwrap();
            let artifact = ReleaseArtifact {
                platform: TargetPlatform::current().unwrap(),
                arch: TargetArch::current().unwrap(),
                filename: format!("sigo-{ver}.tar.gz"),
                format: "tar.gz".to_owned(),
                bytes: packed.bytes,
                sha256: packed.sha256,
            };
            (archive_path, artifact)
        };

        let verifier = noop_platform_verifier();
        let cutover = CutoverOptions::default();

        // 1. Install 1.1.0 from verified archive.
        let (arc_110, art_110) = make_archive("1.1.0");
        let res = install_verified_archive_release(
            &home, &state_dir, "1.1.0", None, &arc_110, &art_110, &verifier, &cutover, None,
        )
        .await
        .unwrap();
        assert_eq!(res.version, "1.1.0");
        assert!(res.changed);
        assert!(!res.active);
        assert_eq!(
            installed_runtime_version(&home),
            Some(SemVer::parse("1.1.0").unwrap())
        );

        // 2. Downgrade to 1.0.0 must be refused!
        let (arc_100, art_100) = make_archive("1.0.0");
        let err = install_verified_archive_release(
            &home, &state_dir, "1.0.0", None, &arc_100, &art_100, &verifier, &cutover, None,
        )
        .await
        .unwrap_err();
        assert!(matches!(err, UpdateError::DowngradeRejected { .. }));
        assert_eq!(
            installed_runtime_version(&home),
            Some(SemVer::parse("1.1.0").unwrap())
        );

        // 3. --bootstrap with older 1.0.0 keeps 1.1.0 unchanged (ADR-0068 monotonic convergence).
        let bundled_100 = root.join("bundled-100");
        write_script(&bundled_100, "#!/bin/sh\nexit 0\n");
        let boot_older = install_bundled_runtime(
            &home,
            &state_dir,
            "1.0.0",
            &bundled_100,
            Some(&web_dir),
            &verifier,
            &cutover,
            &mut |_| {},
        )
        .await
        .unwrap();
        assert_eq!(boot_older.version, "1.1.0");
        assert!(!boot_older.changed);

        // 4. Break `current` by removing versions/1.1.0 -> --bootstrap repairs it cleanly!
        let store_dir = runtime_store_dir(&home);
        fs::remove_dir_all(store_dir.join("versions/1.1.0")).unwrap();
        assert_eq!(installed_runtime_version(&home), None);

        let repaired = install_bundled_runtime(
            &home,
            &state_dir,
            "1.0.0",
            &bundled_100,
            Some(&web_dir),
            &verifier,
            &cutover,
            &mut |_| {},
        )
        .await
        .unwrap();
        assert_eq!(repaired.version, "1.0.0");
        assert!(repaired.changed);
        assert_eq!(
            installed_runtime_version(&home),
            Some(SemVer::parse("1.0.0").unwrap())
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn stage_and_rehearse_verified_archive_stages_without_switching_current_and_rejects_downgrade()
    {
        let root = temp_root("sigo-stage-rehearse");
        let home = root.join("home");
        let state_dir = root.join("state");
        create_private_dir_exact(&home).unwrap();
        create_private_dir_exact(&state_dir).unwrap();

        let web_dir = root.join("web");
        create_private_dir_exact(&web_dir).unwrap();
        fs::write(web_dir.join("index.html"), b"<html>sigo</html>").unwrap();

        let exe = root.join("sigo-1.2.0");
        write_script(&exe, "#!/bin/sh\nexit 0\n");
        let archive_path = root.join("sigo-1.2.0.tar.gz");
        let packed = pack_release_archive(&PackOptions {
            executable_path: exe,
            web_assets_dir: web_dir,
            output_path: archive_path.clone(),
        })
        .unwrap();
        let artifact = ReleaseArtifact {
            platform: TargetPlatform::current().unwrap(),
            arch: TargetArch::current().unwrap(),
            filename: "sigo-1.2.0.tar.gz".to_owned(),
            format: "tar.gz".to_owned(),
            bytes: packed.bytes,
            sha256: packed.sha256,
        };
        let verifier = noop_platform_verifier();

        // Downgrade against minimum_version is rejected immediately.
        let err = stage_and_rehearse_verified_archive(
            &home,
            &state_dir,
            "1.2.0",
            Some(SemVer::parse("1.3.0").unwrap()),
            &archive_path,
            &artifact,
            &verifier,
            None,
        )
        .unwrap_err();
        assert!(matches!(err, UpdateError::DowngradeRejected { .. }));

        // Valid candidate stages into versions/1.2.0 and rehearses WITHOUT touching `current`.
        let staged = stage_and_rehearse_verified_archive(
            &home,
            &state_dir,
            "1.2.0",
            Some(SemVer::parse("1.0.0").unwrap()),
            &archive_path,
            &artifact,
            &verifier,
            None,
        )
        .unwrap();
        assert_eq!(staged.version, "1.2.0");
        assert!(staged.changed);
        assert_eq!(staged.previous_rel, None);
        assert!(staged.migration_duration_ms.is_some());
        assert_eq!(installed_runtime_version(&home), None);
        assert!(
            runtime_store_dir(&home)
                .join("versions/1.2.0/sigo")
                .is_file()
        );

        let _ = fs::remove_dir_all(&root);
    }
}
