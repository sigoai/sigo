use super::{
    CandidateRelease, DesktopMinimumVersion, PathBuf, REDACTED_CHECK_ERROR,
    REDACTED_DOWNLOAD_ERROR, REDACTED_INSTALL_ERROR, Relaunch, SystemTime, UpdateHandoffReceipt,
    UpdatePreferences, UpdateState, UpdaterError, UpdaterSnapshot, UpdaterStateKind,
};

pub(super) fn recompute_derived_fields(snapshot: &mut UpdaterSnapshot) {
    if snapshot.disabled {
        snapshot.menu_label = String::from("Check for Updates...");
        snapshot.menu_enabled = false;
        snapshot.toast_visible = false;
        return;
    }
    match snapshot.kind() {
        UpdaterStateKind::Checking => {
            snapshot.menu_label = String::from("Checking for Updates...");
            snapshot.menu_enabled = false;
        }
        UpdaterStateKind::Available => {
            snapshot.menu_label = format!("Download Update (v{})...", snapshot.available_version);
            snapshot.menu_enabled = true;
        }
        UpdaterStateKind::Downloading => {
            snapshot.menu_label = format!("Downloading Update ({}%)...", snapshot.progress_percent);
            snapshot.menu_enabled = false;
        }
        UpdaterStateKind::ReadyToRestart => {
            snapshot.menu_label = format!("Restart to Update (v{})...", snapshot.available_version);
            snapshot.menu_enabled = true;
        }
        UpdaterStateKind::MinimumVersionRequired => {
            snapshot.menu_label = format!("Update Required (v{})...", snapshot.minimum_version);
            snapshot.menu_enabled = true;
            snapshot.banner_required = true;
            snapshot.toast_visible = false;
        }
        _ => {
            snapshot.menu_label = String::from("Check for Updates...");
            snapshot.menu_enabled = true;
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Check {
    Background,
    Manual,
    ExplicitDownload,
    /// Another device asked for the update. It downloads, but shows nothing on this computer.
    ForDevice,
}

impl Check {
    fn is_silent(self) -> bool {
        matches!(self, Self::Background | Self::ForDevice)
    }

    pub(super) fn regular(manual: bool) -> Self {
        if manual {
            Self::Manual
        } else {
            Self::Background
        }
    }
}

pub(super) enum Offer {
    Required(DesktopMinimumVersion),
    Current,
    Paused,
    Available(CandidateRelease, String),
}

pub(super) enum Next {
    Idle,
    OpenPage,
    Download,
}

impl UpdateState {
    pub(super) fn can_start(&self) -> bool {
        !self.config.disabled && self.snapshot.kind() != UpdaterStateKind::ReadyToRestart
    }

    pub(super) fn begin_check(&mut self, check: Check) {
        // Background checks preserve a notice until the feed supplies something more urgent.
        if !check.is_silent()
            || matches!(
                self.snapshot.kind(),
                UpdaterStateKind::UpToDate | UpdaterStateKind::Paused | UpdaterStateKind::Error
            )
        {
            self.snapshot.state = UpdaterStateKind::Checking;
            self.snapshot.error_message.clear();
        }
    }

    pub(super) fn checked(&mut self, check: Check, offer: Option<Offer>, now: SystemTime) -> Next {
        let Some(offer) = offer else {
            if check.is_silent() {
                if self.snapshot.kind() == UpdaterStateKind::Checking {
                    self.snapshot.state = UpdaterStateKind::UpToDate;
                }
                self.snapshot.error_message.clear();
            } else {
                self.snapshot.state = UpdaterStateKind::Error;
                REDACTED_CHECK_ERROR.clone_into(&mut self.snapshot.error_message);
            }
            return Next::Idle;
        };
        self.last_check = Some(now);
        let snapshot = &mut self.snapshot;
        if check.is_silent()
            && snapshot.kind() == UpdaterStateKind::UpdateComplete
            && matches!(offer, Offer::Current | Offer::Paused)
        {
            return Next::Idle;
        }
        self.candidate = None;
        snapshot.available_version.clear();
        snapshot.minimum_version.clear();
        snapshot.release_notes.clear();
        snapshot.release_notes_url.clear();
        snapshot.download_url.clear();
        snapshot.progress_percent = 0;
        snapshot.error_message.clear();
        snapshot.banner_required = false;
        snapshot.toast_visible = false;
        let explicit = check == Check::ExplicitDownload;
        match offer {
            Offer::Required(policy) => {
                snapshot.state = UpdaterStateKind::MinimumVersionRequired;
                snapshot.minimum_version = policy.minimum_version;
                snapshot.release_notes = policy.reason.unwrap_or_default();
                snapshot.release_notes_url = policy
                    .release_notes_url
                    .unwrap_or_else(|| policy.download_url.clone());
                snapshot.download_url = policy.download_url;
            }
            Offer::Current => {
                snapshot.state = UpdaterStateKind::UpToDate;
                if explicit {
                    snapshot.error_message = String::from("No newer Desktop version is available.");
                }
                return Next::Idle;
            }
            Offer::Paused => {
                snapshot.state = UpdaterStateKind::Paused;
                if explicit {
                    snapshot.error_message = String::from("Desktop updates are currently paused.");
                }
                return Next::Idle;
            }
            Offer::Available(candidate, notes) => {
                snapshot.state = UpdaterStateKind::Available;
                snapshot.available_version.clone_from(&candidate.version);
                snapshot.release_notes = notes;
                snapshot
                    .release_notes_url
                    .clone_from(&candidate.release_notes_url);
                snapshot.download_url.clone_from(&candidate.download_url);
                snapshot.toast_visible =
                    self.preferences.dismissed_version.as_deref() != Some(&candidate.version);
                let download =
                    (explicit || check == Check::ForDevice || self.preferences.auto_check)
                        && candidate.archive_url.is_some();
                self.candidate = Some(candidate);
                if download {
                    return Next::Download;
                }
            }
        }
        if explicit { Next::OpenPage } else { Next::Idle }
    }

    pub(super) fn begin_download(&mut self) {
        self.snapshot.state = UpdaterStateKind::Downloading;
        self.snapshot.progress_percent = 0;
        self.snapshot.error_message.clear();
    }

    pub(super) fn downloaded(&mut self, archive: Option<PathBuf>) {
        if let (Some(candidate), Some(path)) = (&mut self.candidate, archive) {
            candidate.staged_archive_path = Some(path);
            self.snapshot.state = UpdaterStateKind::ReadyToRestart;
            self.snapshot.progress_percent = 100;
            self.snapshot.error_message.clear();
            self.snapshot.toast_visible =
                self.preferences.dismissed_version.as_deref() != Some(&candidate.version);
        } else {
            self.snapshot.state = UpdaterStateKind::Error;
            self.snapshot.progress_percent = 0;
            REDACTED_DOWNLOAD_ERROR.clone_into(&mut self.snapshot.error_message);
        }
    }

    pub(super) fn can_install_unasked(&self) -> bool {
        self.snapshot.kind() == UpdaterStateKind::ReadyToRestart
            && self.pending_handoff.is_none()
            && self
                .candidate
                .as_ref()
                .is_some_and(|candidate| !candidate.install_failed)
    }

    pub(super) fn begin_install(
        &mut self,
        silent: bool,
        relaunch: Relaunch,
    ) -> Result<UpdateHandoffReceipt, UpdaterError> {
        if self.snapshot.kind() != UpdaterStateKind::ReadyToRestart
            || self.pending_handoff.is_some()
        {
            return Err(UpdaterError::NotReady);
        }
        let candidate = self.candidate.as_ref().ok_or(UpdaterError::NotReady)?;
        let receipt = UpdateHandoffReceipt {
            target_version: candidate.version.clone(),
            release_notes_url: candidate.release_notes_url.clone(),
            route: self.active_route.clone(),
            active_tab: self.active_tab.clone(),
            window_bounds: self.window_placement.clone(),
            silent,
        };
        self.pending_handoff = Some(receipt.clone());
        self.snapshot.restarting = relaunch != Relaunch::Never;
        self.snapshot.suppress_connection_notices = true;
        self.snapshot.error_message.clear();
        #[cfg(feature = "automation")]
        {
            self.install_attempts = self.install_attempts.saturating_add(1);
        }
        Ok(receipt)
    }

    pub(super) fn restore_after_install(&mut self, failed: bool) {
        self.pending_handoff = None;
        self.snapshot.restarting = false;
        self.snapshot.suppress_connection_notices = false;
        if failed {
            if let Some(candidate) = &mut self.candidate {
                candidate.install_failed = true;
            }
            REDACTED_INSTALL_ERROR.clone_into(&mut self.snapshot.error_message);
            self.snapshot.toast_visible = true;
        }
    }

    pub(super) fn set_preferences(&mut self, preferences: UpdatePreferences) {
        self.snapshot.auto_check = preferences.auto_check;
        self.snapshot.dismissed_version = preferences.dismissed_version.clone().unwrap_or_default();
        if self.snapshot.available_version == self.snapshot.dismissed_version {
            self.snapshot.toast_visible = false;
        }
        self.preferences = preferences;
    }

    pub(super) fn clear_complete(&mut self) {
        if self.snapshot.kind() == UpdaterStateKind::UpdateComplete {
            self.snapshot.state = UpdaterStateKind::UpToDate;
            self.snapshot.available_version.clear();
            self.snapshot.release_notes_url.clear();
        }
    }
}
