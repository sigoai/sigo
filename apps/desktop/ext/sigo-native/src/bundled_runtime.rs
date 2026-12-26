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

use std::path::{Path, PathBuf};

#[cfg(test)]
use sigo_os_service::BundledRuntimeError;
pub(crate) use sigo_os_service::{BundledRuntime, VerifiedRuntime};

/// How this app was built. Only a [`Build::Release`] installs and upgrades the Host daemon service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "a build constructs only its own kind")
)]
pub(crate) enum Build {
    /// Signed by `package-nsh-mac.sh --signed true`, which sets `SIGO_DESKTOP_SIGNED`.
    Release,
    /// A release build without that signature.
    Preview,
    /// Development and automation.
    Development,
}

#[cfg(any(debug_assertions, feature = "automation"))]
pub(crate) const BUILD: Build = Build::Development;
#[cfg(not(any(debug_assertions, feature = "automation")))]
pub(crate) const BUILD: Build = match option_env!("SIGO_DESKTOP_SIGNED") {
    Some(value) if matches!(value.as_bytes(), b"true") => Build::Release,
    _ => Build::Preview,
};

type Trust = Box<dyn Fn(&Path) -> bool + Send + Sync>;

pub(crate) fn from_build() -> BundledRuntime {
    BundledRuntime::new(Box::new(locate), build_trust())
}

#[cfg(test)]
pub(crate) fn enforcing(
    executable: PathBuf,
    trust: impl Fn(&Path) -> bool + Send + Sync + 'static,
) -> BundledRuntime {
    BundledRuntime::new(
        Box::new(move || Some(executable.clone())),
        Some(Box::new(trust)),
    )
}

/// Release builds run only the runtime inside the app.
#[cfg(not(any(debug_assertions, feature = "automation")))]
fn locate() -> Option<PathBuf> {
    current_bundle_runtime()
}

/// Development and automation builds can name a runtime, and may have none bundled.
#[cfg(any(debug_assertions, feature = "automation"))]
fn locate() -> Option<PathBuf> {
    std::env::var_os("SIGO_HOST_DAEMON_BIN")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty() && path.exists())
        .or_else(current_bundle_runtime)
}

fn current_bundle_runtime() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let contents_dir = exe.parent().and_then(Path::parent)?;
    runtime_in_contents(contents_dir)
}

/// Finds the runtime inside a packaged macOS `.app/Contents` directory, where
/// `package-nsh-mac.sh` puts it and `verify-nsh-bundle.sh` checks it.
fn runtime_in_contents(contents_dir: &Path) -> Option<PathBuf> {
    let runtime = contents_dir.join("Resources/host-daemon/sigo");
    runtime.is_file().then_some(runtime)
}

#[cfg(any(debug_assertions, feature = "automation"))]
fn build_trust() -> Option<Trust> {
    None
}

#[cfg(not(any(debug_assertions, feature = "automation")))]
fn build_trust() -> Option<Trust> {
    if BUILD != Build::Release {
        return None;
    }
    let app_team = std::sync::OnceLock::new();
    Some(Box::new(move |executable| {
        app_team
            .get_or_init(|| std::env::current_exe().ok().and_then(|app| team_of(&app)))
            .as_ref()
            .is_some_and(|team| signed_by_team(executable, team))
    }))
}

#[cfg(any(test, not(any(debug_assertions, feature = "automation"))))]
fn team_of(app: &Path) -> Option<sigo_os_service::TeamId> {
    sigo_os_service::signing_team(&sigo_platform::service::Launchd::new(), app)
}

#[cfg(any(test, not(any(debug_assertions, feature = "automation"))))]
fn signed_by_team(executable: &Path, team: &sigo_os_service::TeamId) -> bool {
    sigo_os_service::verify_runtime_signature_for_team(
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

    /// A directory that holds a runtime script, removed on drop.
    pub(crate) struct FakeRuntime {
        root: PathBuf,
    }

    impl FakeRuntime {
        /// The script records its arguments, then runs `then`.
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
                "#!/bin/sh\necho \"$*\" > \"$SIGO_STATE_DIR/ran.tmp\"\nmv \"$SIGO_STATE_DIR/ran.tmp\" \"$SIGO_STATE_DIR/ran\"\n{then}\n"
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
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use super::testing::FakeRuntime;
    use super::*;

    #[tokio::test]
    async fn a_trusted_runtime_is_verified_once_until_its_file_changes() {
        let fake = FakeRuntime::new("exit 0");
        let checks = Arc::new(AtomicUsize::new(0));
        let trusted = Arc::new(AtomicBool::new(true));
        let runtime = enforcing(fake.executable(), {
            let (checks, trusted) = (Arc::clone(&checks), Arc::clone(&trusted));
            move |_| {
                checks.fetch_add(1, Ordering::Relaxed);
                trusted.load(Ordering::Relaxed)
            }
        });
        let verify = || async { runtime.verify().await.map(drop) };

        assert_eq!(verify().await, Ok(()));
        assert_eq!(verify().await, Ok(()));
        assert_eq!(checks.load(Ordering::Relaxed), 1);

        fake.replace("exit 1");
        trusted.store(false, Ordering::Relaxed);
        assert_eq!(verify().await, Err(BundledRuntimeError::Rejected));
        assert!(runtime.is_rejected());

        // A failure is not cached: a reinstalled app works without restarting.
        trusted.store(true, Ordering::Relaxed);
        assert_eq!(verify().await, Ok(()));
        assert!(!runtime.is_rejected());
        assert_eq!(checks.load(Ordering::Relaxed), 3);
    }

    #[tokio::test]
    async fn a_runtime_replaced_during_its_check_is_rejected() {
        let fake = Arc::new(FakeRuntime::new("exit 0"));
        let runtime = enforcing(fake.executable(), {
            let fake = Arc::clone(&fake);
            move |_| {
                fake.replace("exit 1");
                true
            }
        });
        assert_eq!(
            runtime.verify().await.map(drop),
            Err(BundledRuntimeError::Rejected)
        );
    }

    #[test]
    fn codesign_rejects_an_unsigned_runtime_and_another_identifier() {
        let team = sigo_os_service::TeamId::parse("AB12CD34EF").expect("team");
        let fake = FakeRuntime::new("exit 0");
        assert!(!signed_by_team(&fake.executable(), &team));
        assert!(!signed_by_team(Path::new("/bin/ls"), &team));
        assert_eq!(team_of(&fake.executable()), None);
        assert_eq!(team_of(Path::new("/bin/ls")), None);
    }

    /// `SIGO_DESKTOP_SIGNED=true cargo test --release` runs this against the policy that ships. The
    /// test executable has no team, which is what an app without a Developer ID signature looks like.
    #[cfg(not(any(debug_assertions, feature = "automation")))]
    #[tokio::test]
    async fn release_builds_use_only_their_own_bundle_and_enforce_the_signed_marker() {
        assert_eq!(locate(), None);
        let fake = FakeRuntime::new("exit 0");
        let executable = fake.executable();
        let runtime =
            BundledRuntime::new(Box::new(move || Some(executable.clone())), build_trust());
        let result = runtime.verify().await.map(drop);
        let expected = if BUILD == Build::Release {
            Err(BundledRuntimeError::Rejected)
        } else {
            Ok(())
        };
        assert_eq!(result, expected);
    }

    #[cfg(any(debug_assertions, feature = "automation"))]
    #[tokio::test]
    async fn development_builds_run_an_unsigned_runtime() {
        let fake = FakeRuntime::new("exit 0");
        let executable = fake.executable();
        let runtime =
            BundledRuntime::new(Box::new(move || Some(executable.clone())), build_trust());
        let status = runtime
            .verify()
            .await
            .expect("an unsigned runtime is allowed")
            .command(&fake.state_dir())
            .args(["daemon", "run"])
            .status()
            .expect("run fake runtime");
        assert!(status.success());
        assert_eq!(fake.recorded().as_deref(), Some("daemon run"));
    }

    #[test]
    fn resolves_packaged_host_daemon_under_resources_host_daemon() {
        let fake = FakeRuntime::new("exit 0");
        let contents = fake.state_dir().join("Sigo.app").join("Contents");
        for never_packaged in ["Helpers/sigo", "MacOS/sigo-daemon", "Resources/sigo"] {
            let path = contents.join(never_packaged);
            fs::create_dir_all(path.parent().expect("parent")).expect("create directory");
            fs::write(&path, b"other").expect("write other file");
        }
        assert!(runtime_in_contents(&contents).is_none());

        let packaged = contents.join("Resources").join("host-daemon").join("sigo");
        fs::create_dir_all(packaged.parent().expect("parent")).expect("create packaged dir");
        fs::write(&packaged, b"packaged").expect("write packaged");
        assert_eq!(runtime_in_contents(&contents), Some(packaged));
    }
}
