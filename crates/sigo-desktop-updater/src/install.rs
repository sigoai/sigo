#[cfg(feature = "automation")]
use super::TestInstallBehavior;
#[cfg(not(feature = "automation"))]
use super::apply_packaged_macos_update;
use super::{
    Arc, Attendance, Path, PathBuf, Relaunch, Unattended, UpdateHandoffReceipt, UpdaterError, fs,
    handoff_path, install_error, write_handoff_receipt,
};
#[cfg(feature = "automation")]
use std::io::Write as _;

/// A frozen handoff. The worker owns these inputs through swap or rollback, even if the caller leaves.
pub(super) struct Install {
    pub(super) data_dir: PathBuf,
    pub(super) archive: Option<PathBuf>,
    pub(super) receipt: UpdateHandoffReceipt,
    pub(super) relaunch: Relaunch,
    pub(super) unattended: Option<(Arc<Attendance>, Unattended)>,
    #[cfg(feature = "automation")]
    pub(super) behavior: TestInstallBehavior,
}

impl Install {
    pub(super) fn run(self) -> Result<bool, UpdaterError> {
        let archive = self
            .archive
            .as_deref()
            .filter(|path| path.is_file())
            .ok_or_else(install_error)?;
        write_handoff_receipt(&self.data_dir, &self.receipt).map_err(|_| install_error())?;
        let result = self.apply_update(archive);
        if !matches!(result, Ok(true)) {
            let _ = fs::remove_file(handoff_path(&self.data_dir));
        }
        result
    }

    fn still_wanted(&self) -> bool {
        self.unattended
            .as_ref()
            .is_none_or(|(attendance, reason)| attendance.unattended() == Some(*reason))
    }

    #[cfg(not(feature = "automation"))]
    fn apply_update(&self, archive: &Path) -> Result<bool, UpdaterError> {
        apply_packaged_macos_update(archive, self.relaunch, &|| self.still_wanted())
    }

    /// Records the install in `test-installs.log` instead of replacing the app under test, so a
    /// spec can read it after the app is gone.
    #[cfg(feature = "automation")]
    fn apply_update(&self, _archive: &Path) -> Result<bool, UpdaterError> {
        if self.behavior == TestInstallBehavior::Fail {
            return Err(install_error());
        }
        if !self.still_wanted() {
            return Ok(false);
        }
        let mut log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.data_dir.join("test-installs.log"))
            .map_err(|_| install_error())?;
        writeln!(log, "{:?}", self.relaunch).map_err(|_| install_error())?;
        Ok(true)
    }
}
