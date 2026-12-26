#[cfg(feature = "automation")]
use super::TestInstallBehavior;
#[cfg(not(feature = "automation"))]
use super::apply_packaged_macos_update;
use super::{
    Path, REDACTED_INSTALL_ERROR, Relaunch, UpdateHandoffReceipt, UpdaterError, UpdaterSnapshot,
    UpdaterState, UpdaterStateKind, fs, handoff_path, install_error, write_handoff_receipt,
};
#[cfg(feature = "automation")]
use std::io::Write as _;

impl UpdaterState {
    /// Installs the staged update. `still_wanted` decides once more after the slow preparation,
    /// right before the app is replaced; `false` leaves everything as it was.
    pub(super) fn install_locked(
        &self,
        silent: bool,
        relaunch: Relaunch,
        still_wanted: &dyn Fn() -> bool,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let (receipt, staged_archive, data_dir) = {
            let guard = self.read()?;
            if guard.snapshot.kind() != UpdaterStateKind::ReadyToRestart
                || guard.pending_handoff.is_some()
            {
                return Err(UpdaterError::NotReady);
            }
            let Some(candidate) = &guard.candidate else {
                return Err(UpdaterError::NotReady);
            };
            let receipt = UpdateHandoffReceipt {
                target_version: candidate.version.clone(),
                release_notes_url: candidate.release_notes_url.clone(),
                route: guard.active_route.clone(),
                active_tab: guard.active_tab.clone(),
                window_bounds: guard.window_placement.clone(),
                silent,
            };
            (
                receipt,
                candidate.staged_archive_path.clone(),
                guard.config.data_dir.clone(),
            )
        };

        // Mark restarting and suppress transient connection notices through exit (DP-128).
        let installing = self.mutate(|inner| {
            inner.pending_handoff = Some(receipt.clone());
            inner.snapshot.restarting = relaunch != Relaunch::Never;
            inner.snapshot.suppress_connection_notices = true;
            inner.snapshot.error_message.clear();
            #[cfg(feature = "automation")]
            {
                inner.install_attempts = inner.install_attempts.saturating_add(1);
            }
        })?;

        let installed = staged_archive
            .filter(|path| path.is_file())
            .ok_or_else(install_error)
            .and_then(|archive| {
                write_handoff_receipt(&data_dir, &receipt).map_err(|_| install_error())?;
                self.apply_update(&archive, relaunch, still_wanted)
            });
        if matches!(installed, Ok(true)) {
            if relaunch != Relaunch::Never {
                // Skip quit confirmation dialogs and terminate cleanly so the new bundle runs.
                self.shell_store.request_app_quit();
            }
            return Ok(installing);
        }

        let _ = fs::remove_file(handoff_path(&data_dir));
        let restored = self.mutate(|inner| {
            inner.pending_handoff = None;
            inner.snapshot.restarting = false;
            inner.snapshot.suppress_connection_notices = false;
            if installed.is_err() {
                if let Some(candidate) = &mut inner.candidate {
                    candidate.install_failed = true;
                }
                REDACTED_INSTALL_ERROR.clone_into(&mut inner.snapshot.error_message);
                inner.snapshot.toast_visible = true;
            }
        })?;
        installed.map(|_| restored)
    }

    #[cfg(not(feature = "automation"))]
    #[expect(
        clippy::unused_self,
        reason = "the automation build reads the scripted install behavior from the store"
    )]
    fn apply_update(
        &self,
        archive: &Path,
        relaunch: Relaunch,
        still_wanted: &dyn Fn() -> bool,
    ) -> Result<bool, UpdaterError> {
        apply_packaged_macos_update(archive, relaunch, still_wanted)
    }

    /// Records the install in `test-installs.log` instead of replacing the app under test, so a
    /// spec can read it after the app is gone.
    #[cfg(feature = "automation")]
    fn apply_update(
        &self,
        _archive: &Path,
        relaunch: Relaunch,
        still_wanted: &dyn Fn() -> bool,
    ) -> Result<bool, UpdaterError> {
        let (behavior, data_dir) = {
            let guard = self.read()?;
            (guard.test_install_behavior, guard.config.data_dir.clone())
        };
        if behavior == TestInstallBehavior::Fail {
            return Err(install_error());
        }
        if !still_wanted() {
            return Ok(false);
        }
        let mut log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(data_dir.join("test-installs.log"))
            .map_err(|_| install_error())?;
        writeln!(log, "{relaunch:?}").map_err(|_| install_error())?;
        Ok(true)
    }
}
