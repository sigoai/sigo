//! Replacing the installed app. The app that embeds the updater does the replacing.
//!
//! An update is unpacked and checked as soon as it is downloaded. Installing it then only renames,
//! so a restart or a quit never waits for `tar` or `codesign`.

use std::fs;
use std::path::Path;
#[cfg(any(test, feature = "automation", feature = "test-support"))]
use std::path::PathBuf;
#[cfg(any(test, feature = "automation", feature = "test-support"))]
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use crate::files::{UpdateHandoffReceipt, handoff_path, write_handoff_receipt};
use crate::relaunch::Relaunch;

/// Why the app could not be replaced. For the log only: the UI never shows it.
pub type InstallError = Box<dyn std::error::Error + Send + Sync>;

/// Replaces the running app. Every call blocks, so the updater makes it on a worker.
pub trait AppInstaller: Send + Sync + 'static {
    /// Clears what an interrupted install left, and says whether this copy can replace itself. A
    /// copy that cannot gets the download page.
    fn can_install(&self) -> bool;

    /// Unpacks and checks a downloaded archive. It takes seconds.
    fn prepare(&self, archive: &Path) -> Result<Box<dyn PreparedUpdate>, InstallError>;

    /// Makes installs fail, or work again.
    #[cfg(any(test, feature = "automation", feature = "test-support"))]
    fn set_test_failure(&self, _fails: bool) {}
}

/// An update that is checked and waits beside the app. Dropping it removes it.
pub trait PreparedUpdate: Send {
    /// Puts the update in the place of the app, and has it start once this process is gone. On a
    /// failure the installed app is as it was.
    fn install(self: Box<Self>, relaunch: Relaunch) -> Result<(), InstallError>;
}

/// Installs `prepared` with the receipt that the next launch reads.
pub(crate) fn install_with_receipt(
    data_dir: &Path,
    receipt: &UpdateHandoffReceipt,
    prepared: Box<dyn PreparedUpdate>,
    relaunch: Relaunch,
) -> Result<(), InstallError> {
    let installed = write_handoff_receipt(data_dir, receipt)
        .map_err(InstallError::from)
        .and_then(|()| prepared.install(relaunch));
    if installed.is_err() {
        let _ = fs::remove_file(handoff_path(data_dir));
    }
    installed
}

/// Writes one line for each install to `test-installs.log` instead of replacing the app under
/// test, so that a spec can read it after the app is gone.
#[cfg(any(test, feature = "automation", feature = "test-support"))]
#[derive(Clone)]
pub struct RecordedInstaller {
    log: PathBuf,
    fails: Arc<AtomicBool>,
}

#[cfg(any(test, feature = "automation", feature = "test-support"))]
impl RecordedInstaller {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            log: data_dir.join("test-installs.log"),
            fails: Arc::default(),
        }
    }
}

#[cfg(any(test, feature = "automation", feature = "test-support"))]
impl AppInstaller for RecordedInstaller {
    fn can_install(&self) -> bool {
        true
    }

    fn prepare(&self, _archive: &Path) -> Result<Box<dyn PreparedUpdate>, InstallError> {
        Ok(Box::new(self.clone()))
    }

    fn set_test_failure(&self, fails: bool) {
        self.fails.store(fails, Ordering::Release);
    }
}

#[cfg(any(test, feature = "automation", feature = "test-support"))]
impl PreparedUpdate for RecordedInstaller {
    fn install(self: Box<Self>, relaunch: Relaunch) -> Result<(), InstallError> {
        use std::io::Write as _;
        if self.fails.load(Ordering::Acquire) {
            return Err("asked to fail".into());
        }
        let mut log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.log)?;
        writeln!(log, "{relaunch:?}")?;
        Ok(())
    }
}
