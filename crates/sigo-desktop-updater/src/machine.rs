//! What the updater decides, without IO.

use std::time::SystemTime;

use crate::feed::{FeedAnswer, FeedError, Release, RequiredVersion};
use crate::files::{UpdateHandoffReceipt, UpdatePreferences, WindowBounds};
use crate::relaunch::Relaunch;
use crate::snapshot::{UnsyncedChanges, UpdateItem, UpdateState, UpdateStep, UpdaterSnapshot};
use sigo_types::page_address::{Page, build_page_address};

/// Who asked for a check, and for what.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Asked {
    /// The schedule did. A failure stays quiet.
    Nobody,
    /// The user wants to know.
    Check,
    /// The user wants the newest version.
    Update,
    /// Another device wants the newest version here. This computer shows no more than for a check
    /// of the schedule.
    Device,
}

impl Asked {
    fn is_quiet(self) -> bool {
        matches!(self, Self::Nobody | Self::Device)
    }
}

/// What an install does while changes are not synced yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WhileUnsynced {
    /// Starts once they are synced.
    Wait,
    /// Leaves the update for later. Nobody asked for this install.
    Skip,
    Install,
}

/// An install that waits until every change is synced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WaitingInstall {
    pub(crate) silent: bool,
    pub(crate) relaunch: Relaunch,
}

/// What the owner does after a decision.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Next {
    Idle,
    Check,
    Download(Release),
    OpenPage,
}

/// What the main window shows, for the restart to bring back.
#[derive(Debug, Clone)]
pub(crate) struct WindowContext {
    pub(crate) route: String,
    pub(crate) active_tab: String,
    pub(crate) bounds: Option<WindowBounds>,
}

#[derive(Debug)]
pub(crate) struct Machine {
    pub(crate) current_version: String,
    pub(crate) disabled: bool,
    /// Whether this copy of Sigo can replace itself.
    pub(crate) can_install: bool,
    pub(crate) preferences: UpdatePreferences,
    pub(crate) state: UpdateState,
    /// The state that a quiet check goes back to when it fails.
    before_check: UpdateState,
    required: Option<RequiredVersion>,
    release: Option<Release>,
    /// A version that did not install. Only the user may try it again.
    failed_version: Option<String>,
    pub(crate) just_updated: bool,
    /// The notes of this version, when an update led to this launch.
    installed_notes_url: Option<String>,
    /// When the feed last answered, by the wall clock.
    pub(crate) last_check: Option<SystemTime>,
    pub(crate) window: WindowContext,
    unsynced: UnsyncedChanges,
    waiting_install: Option<WaitingInstall>,
}

impl Machine {
    pub(crate) fn new(
        current_version: String,
        disabled: bool,
        preferences: UpdatePreferences,
        handoff: Option<&UpdateHandoffReceipt>,
    ) -> Self {
        let state = UpdateState::UpToDate { confirmed: false };
        Self {
            current_version,
            disabled,
            can_install: false,
            preferences,
            before_check: state.clone(),
            state,
            required: None,
            release: None,
            failed_version: None,
            just_updated: handoff.is_some(),
            installed_notes_url: handoff.map(|receipt| receipt.release_notes_url.clone()),
            last_check: None,
            window: WindowContext {
                route: build_page_address(&Page::Home.into(), None),
                active_tab: String::from("main"),
                bounds: None,
            },
            unsynced: UnsyncedChanges::default(),
            waiting_install: None,
        }
    }

    /// Whether a ready update has to stay where it is for now.
    pub(crate) fn holds_install(&self) -> bool {
        matches!(self.state, UpdateState::Ready { .. }) && self.unsynced.hold_updates()
    }

    /// A restart that the user asked for here is not replaced by one that another device wants.
    pub(crate) fn wait_to_install(&mut self, install: WaitingInstall) {
        if self.waiting_install.is_none_or(|waiting| waiting.silent) {
            self.waiting_install = Some(install);
        }
    }

    /// Takes the new count, and the install that waited for it, if it waits no longer.
    pub(crate) fn unsynced(&mut self, unsynced: UnsyncedChanges) -> Option<WaitingInstall> {
        self.unsynced = unsynced;
        if self.holds_install() {
            return None;
        }
        self.waiting_install.take()
    }

    /// Starts a check, or takes the version that an earlier one found. Nothing starts while
    /// updates are off or an update waits already.
    pub(crate) fn begin(&mut self, asked: Asked) -> Next {
        let settled = matches!(
            self.state,
            UpdateState::Ready { .. } | UpdateState::Restarting { .. }
        );
        if self.disabled || settled {
            return Next::Idle;
        }
        let known = matches!(
            self.state,
            UpdateState::Available { .. } | UpdateState::Failed { .. }
        );
        if asked == Asked::Update
            && known
            && let Some(release) = self.release.clone()
        {
            return self.found(asked, release);
        }
        self.before_check = self.state.clone();
        // A quiet check keeps an offer in place that the user may be about to take.
        if !asked.is_quiet() || !matches!(self.state, UpdateState::Available { .. }) {
            self.state = UpdateState::Checking;
        }
        Next::Check
    }

    pub(crate) fn checked(
        &mut self,
        asked: Asked,
        answer: Result<FeedAnswer, FeedError>,
        now: SystemTime,
    ) -> Result<Next, FeedError> {
        let release = answer.and_then(|answer| {
            self.required = answer.required;
            answer.release
        });
        match release {
            Ok(Some(release)) => {
                self.last_check = Some(now);
                Ok(self.found(asked, release))
            }
            Ok(None) => {
                self.last_check = Some(now);
                self.release = None;
                self.state = UpdateState::UpToDate { confirmed: true };
                // The version that must be installed is not in the feed.
                if asked == Asked::Update && self.required.is_some() {
                    return Ok(Next::OpenPage);
                }
                Ok(Next::Idle)
            }
            Err(error) => {
                self.state = if asked.is_quiet() {
                    self.before_check.clone()
                } else {
                    UpdateState::Failed {
                        step: UpdateStep::Check,
                    }
                };
                Err(error)
            }
        }
    }

    fn found(&mut self, asked: Asked, release: Release) -> Next {
        let version = release.version.clone();
        let self_install = self.can_install && release.archive.is_some();
        let wanted = matches!(asked, Asked::Update | Asked::Device)
            || (self.preferences.auto_check
                && self.failed_version.as_deref() != Some(version.as_str()));
        self.release = Some(release.clone());
        if !self_install || !wanted {
            self.state = UpdateState::Available {
                version,
                self_install,
            };
            return if asked == Asked::Update {
                Next::OpenPage
            } else {
                Next::Idle
            };
        }
        self.failed_version = None;
        if asked == Asked::Update {
            // Whoever asks for it also hears when it is ready.
            self.preferences.dismissed_version = None;
        }
        self.state = UpdateState::Downloading {
            version,
            percent: 0,
        };
        Next::Download(release)
    }

    pub(crate) fn progressed(&mut self, now: u32) {
        if let UpdateState::Downloading { percent, .. } = &mut self.state {
            *percent = now.max(*percent);
        }
    }

    pub(crate) fn downloaded(&mut self) {
        if let UpdateState::Downloading { version, .. } = &self.state {
            self.state = UpdateState::Preparing {
                version: version.clone(),
            };
        }
    }

    pub(crate) fn prepared(&mut self) {
        if let UpdateState::Preparing { version } = &self.state {
            self.state = UpdateState::Ready {
                version: version.clone(),
            };
        }
    }

    pub(crate) fn download_failed(&mut self) {
        self.state = UpdateState::Failed {
            step: UpdateStep::Download,
        };
    }

    /// What the next launch reads, or `None` when no update is ready.
    pub(crate) fn begin_install(&mut self, silent: bool) -> Option<UpdateHandoffReceipt> {
        let (UpdateState::Ready { version }, Some(release)) = (&self.state, &self.release) else {
            return None;
        };
        let receipt = UpdateHandoffReceipt {
            target_version: version.clone(),
            release_notes_url: release.notes_url.clone(),
            route: self.window.route.clone(),
            active_tab: self.window.active_tab.clone(),
            window_bounds: self.window.bounds.clone(),
            silent,
        };
        self.state = UpdateState::Restarting {
            version: version.clone(),
        };
        self.waiting_install = None;
        Some(receipt)
    }

    pub(crate) fn install_failed(&mut self) {
        self.failed_version = self.release.as_ref().map(|release| release.version.clone());
        self.state = UpdateState::Failed {
            step: UpdateStep::Install,
        };
    }

    /// The version a notice in the main window is about.
    pub(crate) fn announced_version(&self) -> Option<&str> {
        match &self.state {
            UpdateState::Available { version, .. } | UpdateState::Ready { version } => {
                Some(version)
            }
            _ => None,
        }
    }

    /// The notes of the newer version, or of this one right after its update.
    pub(crate) fn notes_url(&self) -> Option<&str> {
        let newer = self.release.as_ref().map(|release| &release.notes_url);
        let required = self.required.as_ref().map(|r| &r.release_notes_url);
        newer
            .or(required)
            .or(self.installed_notes_url.as_ref())
            .map(String::as_str)
    }

    /// Where the user gets the newer version by hand.
    pub(crate) fn download_url(&self) -> Option<&str> {
        let newer = self.release.as_ref().map(|release| &release.download_url);
        let required = self.required.as_ref().map(|r| &r.download_url);
        newer.or(required).map(String::as_str)
    }

    pub(crate) fn snapshot(&self) -> UpdaterSnapshot {
        let required = self.required.as_ref().map(|r| r.version.clone());
        let item = UpdateItem::new(&self.state, required.as_deref());
        // The count changes with every edit. It only matters to an update that is ready.
        let unsynced = match self.state {
            UpdateState::Ready { .. } if self.unsynced.changes > 0 => self.unsynced,
            _ => UnsyncedChanges::default(),
        };
        UpdaterSnapshot {
            announce: self.announced_version().is_some_and(|version| {
                self.preferences.dismissed_version.as_deref() != Some(version)
            }),
            state: self.state.clone(),
            current_version: self.current_version.clone(),
            required_version: required,
            just_updated: self.just_updated,
            auto_check: self.preferences.auto_check,
            disabled: self.disabled,
            unsynced_changes: unsynced.changes,
            sync_stopped: unsynced.sync_stopped,
            restart_waits: self.waiting_install.is_some(),
            menu_label: item.menu_label(),
            menu_enabled: item.enabled && !self.disabled,
        }
    }
}
