//! One tracked task owns the updater. At most one feed, archive or install effect is active.
use super::*;
use crate::{
    checks,
    install::Install,
    machine::{Next, Offer},
};
use std::collections::VecDeque;

use sigo_platform::worker::OwnedWorker;
use sigo_types::BoxFuture;
use tokio_util::sync::CancellationToken;

pub(super) const CAPACITY: usize = 16;
type Reply = oneshot::Sender<Result<UpdaterSnapshot, UpdaterError>>;

pub(super) struct Command {
    pub(super) request: Request,
    pub(super) reply: Reply,
}

pub(super) enum ReplyAt {
    Started,
    Finished,
}

pub(super) enum Request {
    Check(Check, ReplyAt),
    Download,
    Window {
        route: String,
        active_tab: String,
        window_bounds: Option<WindowBounds>,
    },
    Dismiss(Option<String>),
    AutoCheck(bool),
    ClearComplete,
    OpenNotes,
    OpenDownload,
    Install {
        silent: bool,
        relaunch: Relaunch,
        unattended: Option<(Arc<Attendance>, Unattended)>,
    },
    InstallForDevice(Relaunch),
    Quit,
    #[cfg(feature = "automation")]
    TestBehavior(TestInstallBehavior),
}

impl Request {
    fn is_for_device(&self) -> bool {
        matches!(
            self,
            Self::Check(Check::ForDevice, _) | Self::InstallForDevice(_)
        )
    }
}

enum Outcome {
    Checked(Check, Option<Offer>),
    Downloaded(Option<PathBuf>),
    Installed(Relaunch, Result<bool, UpdaterError>),
}

/// Only the owner polls the effect. It cannot deliver a stale completion after a newer command.
struct Active {
    effect: BoxFuture<'static, Outcome>,
    reply: Option<Reply>,
    installing: bool,
}

pub(super) struct Actor {
    state: UpdateState,
    port: Box<dyn UpdatePort>,
    snapshots: watch::Sender<UpdaterSnapshot>,
    status: watch::Sender<Status>,
    worker: OwnedWorker,
    active: Option<Active>,
    /// Requests of another device, which wait for the active effect instead of joining it.
    waiting: VecDeque<Command>,
    progress: watch::Sender<u32>,
}

impl Actor {
    pub(super) fn new(
        state: UpdateState,
        port: Box<dyn UpdatePort>,
        snapshots: watch::Sender<UpdaterSnapshot>,
        status: watch::Sender<Status>,
    ) -> Self {
        Self {
            state,
            port,
            snapshots,
            status,
            worker: OwnedWorker::new("sigo-desktop-updater", 4),
            active: None,
            waiting: VecDeque::new(),
            progress: watch::channel(0).0,
        }
    }

    pub(super) async fn run(
        mut self,
        mut incoming: mpsc::Receiver<Command>,
        shutdown: CancellationToken,
    ) {
        let mut progress = self.progress.subscribe();
        loop {
            tokio::select! {
                () = shutdown.cancelled() => break,
                command = incoming.recv() => match command {
                    Some(command) => self.handle(command).await,
                    None => break,
                },
                result = progress.changed() => {
                    if result.is_err() { break; }
                    let percent = *progress.borrow_and_update();
                    if self.state.snapshot.kind() == UpdaterStateKind::Downloading
                        && percent > self.state.snapshot.progress_percent {
                        self.state.snapshot.progress_percent = percent;
                        self.publish();
                    }
                }
                outcome = Self::poll(&mut self.active) => {
                    // A completed download can have a coalesced progress notification outstanding.
                    let _ = progress.borrow_and_update();
                    self.complete(outcome);
                    while self.active.is_none()
                        && let Some(command) = self.waiting.pop_front()
                    {
                        self.handle(command).await;
                    }
                }
            }
        }
        incoming.close();
        // Cancellation may discard a network request. A started install must finish its handoff
        // and rollback before the runtime tears down the worker or exits the app.
        if self.active.as_ref().is_some_and(|active| active.installing) {
            let outcome = Self::poll(&mut self.active).await;
            self.complete(outcome);
        }
    }

    async fn poll(active: &mut Option<Active>) -> Outcome {
        match active {
            Some(active) => active.effect.as_mut().await,
            None => std::future::pending().await,
        }
    }

    fn publish(&mut self) {
        let snapshot = &mut self.state.snapshot;
        recompute_derived_fields(snapshot);
        snapshot.revision = snapshot.revision.saturating_add(1);
        // The tray must already reflect a snapshot by the time signal listeners wake.
        self.port.publish(snapshot);
        self.status.send_replace(Status {
            installing: self.active.as_ref().is_some_and(|job| job.installing),
            last_check: self.state.last_check,
            ready: self.state.can_install_unasked(),
            #[cfg(feature = "automation")]
            install_attempts: self.state.install_attempts,
        });
        self.snapshots.send_replace(self.state.snapshot.clone());
    }

    async fn handle(&mut self, Command { request, reply }: Command) {
        if self.active.is_some() && request.is_for_device() {
            self.waiting.push_back(Command { request, reply });
            return;
        }
        let result = match request {
            Request::Check(check, reply_at) if self.active.is_none() && self.state.can_start() => {
                self.state.begin_check(check);
                self.publish();
                let config = self.state.config.clone();
                let reply = match reply_at {
                    ReplyAt::Started => {
                        let _ = reply.send(Ok(self.state.snapshot.clone()));
                        None
                    }
                    ReplyAt::Finished => Some(reply),
                };
                self.active = Some(Active {
                    effect: Box::pin(async move {
                        Outcome::Checked(check, checks::fetch_offer(config).await)
                    }),
                    reply,
                    installing: false,
                });
                return;
            }
            Request::Download if self.active.is_none() && self.state.can_start() => {
                match &self.state.candidate {
                    Some(candidate) if candidate.archive_url.is_some() => self.download(None),
                    Some(_) => self.open_download(),
                    None => Err(UpdaterError::NotReady),
                }
            }
            Request::Install {
                silent,
                relaunch,
                unattended,
            } if self.active.is_none() => {
                if unattended.is_some()
                    && (!self.state.can_install_unasked() || !self.state.preferences.auto_check)
                {
                    Ok(())
                } else {
                    self.install(silent, relaunch, unattended, reply);
                    return;
                }
            }
            Request::Quit if self.active.is_none() && self.state.can_install_unasked() => {
                self.install(true, Relaunch::Never, None, reply);
                return;
            }
            Request::InstallForDevice(relaunch) => {
                self.install(true, relaunch, None, reply);
                return;
            }
            // Busy requests coalesce to the current snapshot. Non-IO commands remain responsive.
            Request::Check(..) | Request::Download | Request::Install { .. } | Request::Quit => {
                Ok(())
            }
            Request::Window {
                route,
                active_tab,
                window_bounds,
            } => {
                self.state.active_route = route;
                self.state.active_tab = active_tab;
                self.state.window_placement = window_bounds;
                Ok(())
            }
            Request::ClearComplete => {
                self.state.clear_complete();
                self.publish();
                Ok(())
            }
            Request::OpenNotes => self.open_page(&self.state.snapshot.release_notes_url),
            Request::OpenDownload => self.open_download(),
            Request::Dismiss(version) => self.dismiss(version).await,
            Request::AutoCheck(enabled) => {
                let mut preferences = self.state.preferences.clone();
                preferences.auto_check = enabled;
                self.save(preferences).await
            }
            #[cfg(feature = "automation")]
            Request::TestBehavior(behavior) => {
                self.state.test_install_behavior = behavior;
                Ok(())
            }
        };
        let _ = reply.send(result.map(|()| self.state.snapshot.clone()));
    }

    fn download(&mut self, reply: Option<Reply>) -> Result<(), UpdaterError> {
        let candidate = self.state.candidate.clone().ok_or(UpdaterError::NotReady)?;
        self.state.begin_download();
        self.publish();
        let dir = self.state.config.data_dir.clone();
        let loopback = self.state.config.allow_loopback_http;
        let progress = self.progress.clone();
        self.active = Some(Active {
            effect: Box::pin(async move {
                Outcome::Downloaded(checks::fetch_archive(candidate, dir, loopback, progress).await)
            }),
            reply,
            installing: false,
        });
        Ok(())
    }

    fn install(
        &mut self,
        silent: bool,
        relaunch: Relaunch,
        unattended: Option<(Arc<Attendance>, Unattended)>,
        reply: Reply,
    ) {
        let receipt = match self.state.begin_install(silent, relaunch) {
            Ok(receipt) => receipt,
            Err(error) => {
                let _ = reply.send(Err(error));
                return;
            }
        };
        let install = Install {
            data_dir: self.state.config.data_dir.clone(),
            archive: self
                .state
                .candidate
                .as_ref()
                .and_then(|candidate| candidate.staged_archive_path.clone()),
            receipt,
            relaunch,
            unattended,
            #[cfg(feature = "automation")]
            behavior: self.state.test_install_behavior,
        };
        let worker = self.worker.clone();
        self.active = Some(Active {
            effect: Box::pin(async move {
                let result = worker
                    .run(move || install.run())
                    .await
                    .unwrap_or_else(|_| Err(install_error()));
                Outcome::Installed(relaunch, result)
            }),
            reply: Some(reply),
            installing: true,
        });
        self.publish();
    }

    fn complete(&mut self, outcome: Outcome) {
        let Some(active) = self.active.take() else {
            return;
        };
        let result = match outcome {
            Outcome::Checked(check, offer) => {
                let next = self.state.checked(check, offer, SystemTime::now());
                if matches!(next, Next::OpenPage) && self.open_download().is_err() {
                    self.state.snapshot.error_message =
                        String::from("Could not open the Desktop download page.");
                }
                self.publish();
                if matches!(next, Next::Download) {
                    let _ = self.download(active.reply);
                    return;
                }
                Ok(())
            }
            Outcome::Downloaded(archive) => {
                self.state.downloaded(archive);
                self.publish();
                Ok(())
            }
            Outcome::Installed(relaunch, result) => {
                if matches!(result, Ok(true)) {
                    self.status.send_modify(|status| status.installing = false);
                    if relaunch != Relaunch::Never {
                        self.port.request_app_quit();
                    }
                } else {
                    self.state.restore_after_install(result.is_err());
                    self.publish();
                }
                result.map(|_| ())
            }
        };
        if let Some(reply) = active.reply {
            let _ = reply.send(result.map(|()| self.state.snapshot.clone()));
        }
    }

    async fn dismiss(&mut self, version: Option<String>) -> Result<(), UpdaterError> {
        let version = version.unwrap_or_else(|| self.state.snapshot.available_version.clone());
        if version.is_empty() || self.state.snapshot.banner_required {
            return Ok(());
        }
        SemVer::parse(&version).map_err(|_| UpdaterError::InvalidVersion)?;
        let mut preferences = self.state.preferences.clone();
        preferences.dismissed_version = Some(version);
        self.save(preferences).await
    }

    async fn save(&mut self, preferences: UpdatePreferences) -> Result<(), UpdaterError> {
        let dir = self.state.config.data_dir.clone();
        let saved = self
            .worker
            .run(move || {
                write_preferences(&dir, &preferences)?;
                Ok::<_, std::io::Error>(preferences)
            })
            .await
            .ok()
            .and_then(Result::ok);
        let Some(saved) = saved else {
            return Err(UpdaterError::OperationFailed(
                REDACTED_CHECK_ERROR.to_owned(),
            ));
        };
        self.state.set_preferences(saved);
        self.publish();
        Ok(())
    }

    fn open_download(&self) -> Result<(), UpdaterError> {
        let snapshot = &self.state.snapshot;
        self.open_page(if snapshot.download_url.is_empty() {
            &snapshot.release_notes_url
        } else {
            &snapshot.download_url
        })
    }

    fn open_page(&self, url: &str) -> Result<(), UpdaterError> {
        if !url.trim().starts_with("https://") && !url.trim().starts_with("http://") {
            return Err(UpdaterError::InvalidUrl);
        }
        self.port.open_page(url)
    }
}
