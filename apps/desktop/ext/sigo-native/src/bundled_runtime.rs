//! The `sigo` runtime that Desktop ships, and the only way to run it (SIGO-1206).
//!
//! [`BundledRuntime::verify`] is the single entry for every place that starts the runtime. It
//! returns a [`VerifiedRuntime`], the only type that builds the process command, so an unverified
//! path cannot be executed by mistake.
//!
//! Signed release builds require the runtime to carry Sigo's identifier and a Developer ID
//! signature from the same team as the running app. The build decides this, never the running app:
//! an app that somebody signed again must not be able to turn the check off. Ad hoc signed,
//! automation and development builds have no team to compare with and skip the check.

use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use sigo_types::sync::MutexExt;

use crate::state::ShellError;

/// `package-nsh-mac.sh --signed true` sets this while it compiles the app.
#[cfg(not(any(debug_assertions, feature = "automation")))]
const SIGNED_RELEASE: bool = match option_env!("SIGO_DESKTOP_SIGNED") {
    Some(value) => matches!(value.as_bytes(), b"true"),
    None => false,
};

/// Which runtimes a caller may run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RuntimeSource {
    /// The runtime inside this app. Installing or updating uses it, because Desktop must install
    /// what it ships.
    Bundle,
    /// Also the runtime store, which development builds without a bundled runtime fall back to.
    BundleOrStore,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub(crate) enum BundledRuntimeError {
    #[error("Computer service is not available")]
    Missing,
    #[error("Sigo's computer service is damaged or was changed. Reinstall Sigo, then try again.")]
    Rejected,
}

impl From<BundledRuntimeError> for ShellError {
    fn from(error: BundledRuntimeError) -> Self {
        Self::Workbench(error.to_string())
    }
}

/// A runtime executable that passed this build's signature policy.
#[derive(Debug)]
pub(crate) struct VerifiedRuntime {
    executable: PathBuf,
}

impl VerifiedRuntime {
    /// Command that runs the runtime for Desktop, without standard streams.
    pub(crate) fn command(&self, state_dir: &Path) -> Command {
        let mut command = Command::new(&self.executable);
        command
            .env("SIGO_DAEMON_HOST", "desktop")
            .env("SIGO_STATE_DIR", state_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    }
}

type Locate = Box<dyn Fn(RuntimeSource) -> Option<PathBuf> + Send + Sync>;
type Trust = Box<dyn Fn(&Path) -> bool + Send + Sync>;

struct Inner {
    locate: Locate,
    /// `None` when this build does not verify signatures.
    trust: Option<Trust>,
    /// The executable that passed last, so an unchanged file is verified once per launch.
    verified: Mutex<Option<Fingerprint>>,
    rejected: AtomicBool,
}

/// Finds, verifies and runs the bundled runtime. Clones share the cached verification.
#[derive(Clone)]
pub(crate) struct BundledRuntime {
    inner: Arc<Inner>,
}

impl BundledRuntime {
    /// The runtime of the running app, under the policy this build was compiled with.
    pub(crate) fn from_build() -> Self {
        Self::new(Box::new(locate), build_trust())
    }

    fn new(locate: Locate, trust: Option<Trust>) -> Self {
        Self {
            inner: Arc::new(Inner {
                locate,
                trust,
                verified: Mutex::new(None),
                rejected: AtomicBool::new(false),
            }),
        }
    }

    /// A runtime at `executable` that `trust` accepts or rejects.
    #[cfg(test)]
    pub(crate) fn enforcing(
        executable: PathBuf,
        trust: impl Fn(&Path) -> bool + Send + Sync + 'static,
    ) -> Self {
        Self::new(
            Box::new(move |_| Some(executable.clone())),
            Some(Box::new(trust)),
        )
    }

    /// Whether a runtime file exists. It says nothing about its signature.
    pub(crate) fn is_present(&self, source: RuntimeSource) -> bool {
        (self.inner.locate)(source).is_some()
    }

    /// Whether the last verification failed, so the shell can say why the computer is offline.
    pub(crate) fn is_rejected(&self) -> bool {
        self.inner.rejected.load(Ordering::Acquire)
    }

    /// Verifies the runtime without blocking the caller's thread.
    pub(crate) async fn verify(
        &self,
        source: RuntimeSource,
    ) -> Result<VerifiedRuntime, ShellError> {
        let runtime = self.clone();
        tokio::task::spawn_blocking(move || runtime.verify_blocking(source))
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?
            .map_err(ShellError::from)
    }

    /// Like [`Self::verify`], for callers that already run on a background thread.
    pub(crate) fn verify_blocking(
        &self,
        source: RuntimeSource,
    ) -> Result<VerifiedRuntime, BundledRuntimeError> {
        let executable = (self.inner.locate)(source).ok_or(BundledRuntimeError::Missing)?;
        let Some(trust) = &self.inner.trust else {
            return Ok(VerifiedRuntime { executable });
        };
        let result = self.check(&executable, trust);
        self.inner
            .rejected
            .store(result.is_err(), Ordering::Release);
        if result.is_err() {
            tracing::error!(
                executable = %executable.display(),
                "refused to run a bundled runtime that failed signature verification"
            );
        }
        result
    }

    fn check(
        &self,
        executable: &Path,
        trust: &Trust,
    ) -> Result<VerifiedRuntime, BundledRuntimeError> {
        // Holding the lock makes a concurrent caller wait for this result instead of repeating it.
        let mut verified = self.inner.verified.lock_unpoisoned();
        let before = Fingerprint::read(executable).ok_or(BundledRuntimeError::Rejected)?;
        if verified.as_ref() != Some(&before) {
            *verified = None;
            // A file replaced during the check was not the file that passed it.
            if !trust(&before.executable) || Fingerprint::read(executable).as_ref() != Some(&before)
            {
                return Err(BundledRuntimeError::Rejected);
            }
        }
        let executable = before.executable.clone();
        *verified = Some(before);
        Ok(VerifiedRuntime { executable })
    }
}

/// Identity of a file's contents. The change time also moves when a writer restores the
/// modification time.
#[derive(Debug, PartialEq, Eq)]
struct Fingerprint {
    executable: PathBuf,
    device: u64,
    inode: u64,
    size: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Fingerprint {
    fn read(executable: &Path) -> Option<Self> {
        let executable = std::fs::canonicalize(executable).ok()?;
        let meta = std::fs::metadata(&executable).ok()?;
        Some(Self {
            device: meta.dev(),
            inode: meta.ino(),
            size: meta.size(),
            modified: (meta.mtime(), meta.mtime_nsec()),
            changed: (meta.ctime(), meta.ctime_nsec()),
            executable,
        })
    }
}

/// Release builds run only the runtime inside the app.
#[cfg(not(any(debug_assertions, feature = "automation")))]
fn locate(_source: RuntimeSource) -> Option<PathBuf> {
    current_bundle_runtime()
}

/// Development and automation builds can name a runtime, and may have none bundled.
#[cfg(any(debug_assertions, feature = "automation"))]
fn locate(source: RuntimeSource) -> Option<PathBuf> {
    let configured = std::env::var_os("SIGO_HOST_DAEMON_BIN")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty() && path.exists());
    let store = || {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        let (executable, _) = sigo_host_core::resolve_current_runtime(&home).ok()?;
        Some(executable)
    };
    configured
        .or_else(current_bundle_runtime)
        .or_else(|| match source {
            RuntimeSource::Bundle => None,
            RuntimeSource::BundleOrStore => store(),
        })
}

fn current_bundle_runtime() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let contents_dir = exe.parent().and_then(Path::parent)?;
    runtime_in_contents(contents_dir)
}

/// Finds the runtime inside a packaged macOS `.app/Contents` directory.
///
/// Checks `Resources/host-daemon/sigo` first (matching `package-nsh-mac.sh` and
/// `verify-nsh-bundle.sh`), then legacy candidate locations.
fn runtime_in_contents(contents_dir: &Path) -> Option<PathBuf> {
    [
        contents_dir
            .join("Resources")
            .join("host-daemon")
            .join("sigo"),
        contents_dir.join("Helpers").join("sigo"),
        contents_dir.join("MacOS").join("sigo-daemon"),
        contents_dir.join("Resources").join("sigo"),
    ]
    .into_iter()
    .find(|candidate| candidate.is_file())
}

#[cfg(any(debug_assertions, feature = "automation"))]
fn build_trust() -> Option<Trust> {
    None
}

#[cfg(not(any(debug_assertions, feature = "automation")))]
fn build_trust() -> Option<Trust> {
    if !SIGNED_RELEASE {
        return None;
    }
    // verify-nsh-bundle.sh looks for this text to prove that a signed release enforces the check.
    tracing::info!("sigo.bundled-runtime.signature-enforced");
    let app_team = std::sync::OnceLock::new();
    Some(Box::new(move |executable| {
        app_team
            .get_or_init(|| std::env::current_exe().ok().and_then(|app| team_of(&app)))
            .as_ref()
            .is_some_and(|team| signed_by_team(executable, team))
    }))
}

#[cfg(any(test, not(any(debug_assertions, feature = "automation"))))]
fn team_of(app: &Path) -> Option<sigo_host_core::TeamId> {
    sigo_host_core::signing_team(&sigo_platform::service::Launchd::new(), app)
}

#[cfg(any(test, not(any(debug_assertions, feature = "automation"))))]
fn signed_by_team(executable: &Path, team: &sigo_host_core::TeamId) -> bool {
    sigo_host_core::verify_runtime_signature_for_team(
        &sigo_platform::service::Launchd::new(),
        executable,
        team,
    )
    .is_ok()
}

/// Fake runtimes for the tests of every caller.
#[cfg(test)]
pub(crate) mod testing {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    /// A directory that holds a runtime script, removed on drop.
    pub(crate) struct FakeRuntime {
        root: PathBuf,
    }

    impl FakeRuntime {
        /// The script records its arguments and environment, then runs `then`.
        pub(crate) fn new(then: &str) -> Self {
            let root = std::env::temp_dir().join(format!("sigo-runtime-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(root.join("state")).expect("create fake runtime directory");
            let runtime = Self { root };
            runtime.replace(then);
            runtime
        }

        /// Swaps in a different file at the same path, as an updater or an attacker would.
        pub(crate) fn replace(&self, then: &str) {
            let next = self.root.join("sigo.next");
            let script = format!(
                "#!/bin/sh\necho \"$SIGO_DAEMON_HOST $*\" > \"$SIGO_STATE_DIR/ran.tmp\"\nmv \"$SIGO_STATE_DIR/ran.tmp\" \"$SIGO_STATE_DIR/ran\"\n{then}\n"
            );
            fs::write(&next, script).expect("write fake runtime");
            fs::set_permissions(&next, fs::Permissions::from_mode(0o755)).expect("make executable");
            fs::rename(&next, self.executable()).expect("place fake runtime");
        }

        pub(crate) fn executable(&self) -> PathBuf {
            self.root.join("sigo")
        }

        pub(crate) fn state_dir(&self) -> PathBuf {
            self.root.join("state")
        }

        /// What the script recorded, if it ran.
        pub(crate) fn recorded(&self) -> Option<String> {
            fs::read_to_string(self.state_dir().join("ran"))
                .ok()
                .map(|line| line.trim().to_owned())
        }

        /// Waits for a script that another task or process starts.
        pub(crate) async fn wait_recorded(&self) -> String {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                if let Some(line) = self.recorded() {
                    return line;
                }
                assert!(Instant::now() < deadline, "the fake runtime never ran");
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
    }

    impl Drop for FakeRuntime {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all::<&Path>(&self.root);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::atomic::AtomicUsize;

    use super::testing::FakeRuntime;
    use super::*;

    #[test]
    fn a_trusted_runtime_is_verified_once_until_its_file_changes() {
        let fake = FakeRuntime::new("exit 0");
        let checks = Arc::new(AtomicUsize::new(0));
        let trusted = Arc::new(AtomicBool::new(true));
        let runtime = BundledRuntime::enforcing(fake.executable(), {
            let (checks, trusted) = (Arc::clone(&checks), Arc::clone(&trusted));
            move |_| {
                checks.fetch_add(1, Ordering::Relaxed);
                trusted.load(Ordering::Relaxed)
            }
        });
        let verify = || runtime.verify_blocking(RuntimeSource::Bundle).map(drop);

        assert_eq!(verify(), Ok(()));
        assert_eq!(verify(), Ok(()));
        assert_eq!(checks.load(Ordering::Relaxed), 1);

        fake.replace("exit 1");
        trusted.store(false, Ordering::Relaxed);
        assert_eq!(verify(), Err(BundledRuntimeError::Rejected));
        assert!(runtime.is_rejected());

        // A failure is not cached: a reinstalled app works without restarting.
        trusted.store(true, Ordering::Relaxed);
        assert_eq!(verify(), Ok(()));
        assert!(!runtime.is_rejected());
        assert_eq!(checks.load(Ordering::Relaxed), 3);
    }

    #[test]
    fn a_runtime_replaced_during_its_check_is_rejected() {
        let fake = Arc::new(FakeRuntime::new("exit 0"));
        let runtime = BundledRuntime::enforcing(fake.executable(), {
            let fake = Arc::clone(&fake);
            move |_| {
                fake.replace("exit 1");
                true
            }
        });
        assert_eq!(
            runtime.verify_blocking(RuntimeSource::Bundle).map(drop),
            Err(BundledRuntimeError::Rejected)
        );
    }

    #[test]
    fn codesign_rejects_an_unsigned_runtime_and_another_identifier() {
        let team = sigo_host_core::TeamId::parse("AB12CD34EF").expect("team");
        let fake = FakeRuntime::new("exit 0");
        assert!(!signed_by_team(&fake.executable(), &team));
        assert!(!signed_by_team(Path::new("/bin/ls"), &team));
        assert_eq!(team_of(&fake.executable()), None);
        assert_eq!(team_of(Path::new("/bin/ls")), None);
    }

    /// `SIGO_DESKTOP_SIGNED=true cargo test --release` runs this against the policy that ships. The
    /// test executable has no team, which is what an app without a Developer ID signature looks like.
    #[cfg(not(any(debug_assertions, feature = "automation")))]
    #[test]
    fn release_builds_use_only_their_own_bundle_and_enforce_the_signed_marker() {
        assert_eq!(locate(RuntimeSource::BundleOrStore), None);
        let fake = FakeRuntime::new("exit 0");
        let executable = fake.executable();
        let runtime =
            BundledRuntime::new(Box::new(move |_| Some(executable.clone())), build_trust());
        let result = runtime.verify_blocking(RuntimeSource::Bundle).map(drop);
        let expected = if SIGNED_RELEASE {
            Err(BundledRuntimeError::Rejected)
        } else {
            Ok(())
        };
        assert_eq!(result, expected);
    }

    #[cfg(any(debug_assertions, feature = "automation"))]
    #[test]
    fn development_builds_run_an_unsigned_runtime() {
        let fake = FakeRuntime::new("exit 0");
        let executable = fake.executable();
        let runtime =
            BundledRuntime::new(Box::new(move |_| Some(executable.clone())), build_trust());
        let status = runtime
            .verify_blocking(RuntimeSource::BundleOrStore)
            .expect("an unsigned runtime is allowed")
            .command(&fake.state_dir())
            .args(["daemon", "run"])
            .status()
            .expect("run fake runtime");
        assert!(status.success());
        assert_eq!(fake.recorded().as_deref(), Some("desktop daemon run"));
    }

    #[test]
    fn resolves_packaged_host_daemon_under_resources_host_daemon() {
        let fake = FakeRuntime::new("exit 0");
        let contents = fake.state_dir().join("Sigo.app").join("Contents");
        assert!(runtime_in_contents(&contents).is_none());

        let legacy = contents.join("Resources").join("sigo");
        fs::create_dir_all(legacy.parent().expect("parent")).expect("create legacy dir");
        fs::write(&legacy, b"legacy").expect("write legacy");
        assert_eq!(runtime_in_contents(&contents), Some(legacy));

        let packaged = contents.join("Resources").join("host-daemon").join("sigo");
        fs::create_dir_all(packaged.parent().expect("parent")).expect("create packaged dir");
        fs::write(&packaged, b"packaged").expect("write packaged");
        assert_eq!(runtime_in_contents(&contents), Some(packaged));
    }
}
