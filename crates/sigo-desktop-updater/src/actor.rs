//! One tracked task owns the updater. At most one check, download or install runs at a time, and
//! everything else stays responsive meanwhile.

use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::SystemTime;

use sigo_platform::worker::OwnedWorker;
use sigo_types::BoxFuture;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;

use crate::feed::{Feed, FeedAnswer, FeedError, Release};
use crate::files::{UpdatePreferences, downloads_dir, write_preferences};
use crate::install::{AppInstaller, InstallError, PreparedUpdate, install_with_receipt};
use crate::machine::{Asked, Machine, Next, WaitingInstall, WhileUnsynced, WindowContext};
use crate::relaunch::Relaunch;
use crate::snapshot::{UnsyncedChanges, UpdaterSnapshot};
use crate::{UpdatePort, UpdaterConfig, UpdaterError};

pub(crate) const CAPACITY: usize = 16;
type Reply = oneshot::Sender<Result<(), UpdaterError>>;

pub(crate) struct Command {
    pub(crate) request: Request,
    pub(crate) reply: Reply,
}

pub(crate) enum Request {
    /// Answered once it started. The sender hears whether the check and the download it led to
    /// worked, and nothing when neither could start.
    Check(Asked, Option<oneshot::Sender<bool>>),
    /// Answered once the update is in place, or not, or once it waits for changes to sync.
    Install {
        silent: bool,
        relaunch: Relaunch,
        unsynced: WhileUnsynced,
    },
    Unsynced(UnsyncedChanges),
    Window(WindowContext),
    MarkAnnounced,
    AutoCheck(bool),
    ClearJustUpdated,
    OpenNotes,
    OpenDownloadPage,
}

enum Outcome {
    Checked(Asked, Box<Result<FeedAnswer, FeedError>>),
    Downloaded(Result<PathBuf, FeedError>),
    Prepared(Result<Box<dyn PreparedUpdate>, InstallError>),
    Installed(Relaunch, Result<(), InstallError>),
}

/// Who waits for the end of the running work.
enum Waiting {
    Check(Option<oneshot::Sender<bool>>),
    Install(Vec<Reply>),
}

/// Only the owner polls the effect, so no completion can arrive after a newer command.
struct Active {
    effect: BoxFuture<'static, Outcome>,
    waiting: Waiting,
}

pub(crate) struct Actor {
    config: UpdaterConfig,
    machine: Machine,
    port: Box<dyn UpdatePort>,
    installer: Arc<dyn AppInstaller>,
    /// There exactly while the state is `Ready`.
    prepared: Option<Box<dyn PreparedUpdate>>,
    snapshots: watch::Sender<UpdaterSnapshot>,
    last_check: watch::Sender<Option<SystemTime>>,
    progress: watch::Sender<u32>,
    /// Settings and installs, which are quick.
    worker: OwnedWorker,
    /// Unpacking and checking an archive takes seconds, which nothing else waits for.
    unpacker: OwnedWorker,
    active: Option<Active>,
    /// Checks for another device, which wait for the running work instead of joining it: they
    /// download what a check of this computer may leave to the user.
    queued: VecDeque<Command>,
}

impl Actor {
    pub(crate) fn new(
        config: UpdaterConfig,
        machine: Machine,
        port: Box<dyn UpdatePort>,
        installer: Arc<dyn AppInstaller>,
        snapshots: watch::Sender<UpdaterSnapshot>,
        last_check: watch::Sender<Option<SystemTime>>,
    ) -> Self {
        Self {
            config,
            machine,
            port,
            installer,
            prepared: None,
            snapshots,
            last_check,
            progress: watch::channel(0).0,
            worker: OwnedWorker::new("sigo-desktop-updater", 4),
            unpacker: OwnedWorker::new("sigo-desktop-unpacker", 1),
            active: None,
            queued: VecDeque::new(),
        }
    }

    pub(crate) async fn run(
        mut self,
        mut incoming: mpsc::Receiver<Command>,
        shutdown: CancellationToken,
    ) {
        if !self.config.disabled {
            self.machine.can_install = self.clear_leftovers().await;
        }
        let mut progress = self.progress.subscribe();
        loop {
            tokio::select! {
                () = shutdown.cancelled() => break,
                command = incoming.recv() => match command {
                    Some(command) => self.handle(command).await,
                    None => break,
                },
                Ok(()) = progress.changed() => {
                    let percent = *progress.borrow_and_update();
                    self.machine.progressed(percent);
                    self.publish();
                }
                outcome = Self::poll(&mut self.active) => {
                    // The last percent of a finished download must not reach the next one.
                    progress.mark_unchanged();
                    self.complete(outcome);
                    while self.active.is_none()
                        && let Some(command) = self.queued.pop_front()
                    {
                        self.handle(command).await;
                    }
                }
            }
        }
        incoming.close();
        // A check or a download may stop anywhere. An install that began must finish or roll back
        // before the app exits.
        if matches!(&self.active, Some(active) if matches!(active.waiting, Waiting::Install(_))) {
            let outcome = Self::poll(&mut self.active).await;
            self.complete(outcome);
        }
    }

    /// An earlier run may have ended in the middle of a download or of unpacking it.
    async fn clear_leftovers(&mut self) -> bool {
        let downloads = downloads_dir(&self.config.data_dir);
        let installer = Arc::clone(&self.installer);
        self.worker
            .run(move || {
                let _ = fs::remove_dir_all(downloads);
                installer.can_install()
            })
            .await
            .unwrap_or(false)
    }

    async fn poll(active: &mut Option<Active>) -> Outcome {
        match active {
            Some(active) => active.effect.as_mut().await,
            None => std::future::pending().await,
        }
    }

    /// Publishes what changed for the user.
    fn publish(&self) {
        let next = self.machine.snapshot();
        if *self.snapshots.borrow() == next {
            return;
        }
        // The shell first: whoever wakes on the snapshot sees a menu bar that matches.
        self.port.publish(&next);
        self.snapshots.send_replace(next);
    }

    async fn handle(&mut self, Command { request, reply }: Command) {
        if self.active.is_some() && matches!(request, Request::Check(Asked::Device, _)) {
            self.queued.push_back(Command { request, reply });
            return;
        }
        let result = match request {
            Request::Check(asked, done) => {
                if self.active.is_none() {
                    let next = self.machine.begin(asked);
                    self.go_on(asked, next, done);
                    self.publish();
                }
                Ok(())
            }
            Request::Install {
                silent,
                relaunch,
                unsynced,
            } => {
                if unsynced != WhileUnsynced::Install && self.machine.holds_install() {
                    if unsynced == WhileUnsynced::Wait {
                        let install = WaitingInstall { silent, relaunch };
                        self.machine.wait_to_install(install);
                        self.publish();
                    }
                    let _ = reply.send(Ok(()));
                    return;
                }
                self.install(silent, relaunch, reply);
                return;
            }
            Request::Unsynced(changes) => {
                if let Some(WaitingInstall { silent, relaunch }) = self.machine.unsynced(changes) {
                    // Whoever asked was answered when the wait began.
                    let (started, _) = oneshot::channel();
                    self.install(silent, relaunch, started);
                }
                self.publish();
                Ok(())
            }
            Request::Window(window) => {
                self.machine.window = window;
                Ok(())
            }
            Request::MarkAnnounced => self.mark_announced().await,
            Request::AutoCheck(enabled) => self.set_auto_check(enabled).await,
            Request::ClearJustUpdated => {
                self.machine.just_updated = false;
                self.publish();
                Ok(())
            }
            Request::OpenNotes => self.open_page(self.machine.notes_url()),
            Request::OpenDownloadPage => self.open_page(self.machine.download_url()),
        };
        let _ = reply.send(result);
    }

    fn go_on(&mut self, asked: Asked, next: Next, done: Option<oneshot::Sender<bool>>) {
        let effect: BoxFuture<'static, Outcome> = match next {
            Next::Idle => return,
            Next::OpenPage => {
                if let Err(error) = self.open_page(self.machine.download_url()) {
                    tracing::warn!(%error, "could not open the desktop download page");
                }
                return;
            }
            Next::Check => {
                let config = self.config.clone();
                Box::pin(async move {
                    let answer = match Feed::new(&config) {
                        Ok(feed) => feed.check().await,
                        Err(error) => Err(error),
                    };
                    Outcome::Checked(asked, Box::new(answer))
                })
            }
            Next::Download(release) => self.download(release),
        };
        self.active = Some(Active {
            effect,
            waiting: Waiting::Check(done),
        });
    }

    fn download(&self, release: Release) -> BoxFuture<'static, Outcome> {
        let config = self.config.clone();
        let progress = self.progress.clone();
        Box::pin(async move {
            let dir = downloads_dir(&config.data_dir);
            let result = async {
                let archive = release.archive.ok_or(FeedError::NotFound("archive"))?;
                Feed::new(&config)?
                    .download(&archive, &dir, |percent| {
                        progress.send_replace(percent);
                    })
                    .await
            }
            .await;
            if result.is_err() {
                let _ = tokio::fs::remove_dir_all(&dir).await;
            }
            Outcome::Downloaded(result)
        })
    }

    fn prepare(&self, archive: PathBuf) -> BoxFuture<'static, Outcome> {
        let installer = Arc::clone(&self.installer);
        let downloads = downloads_dir(&self.config.data_dir);
        let unpacker = self.unpacker.clone();
        Box::pin(async move {
            let prepared = unpacker
                .run(move || {
                    let prepared = installer.prepare(&archive);
                    let _ = fs::remove_dir_all(downloads);
                    prepared
                })
                .await
                .unwrap_or_else(|error| Err(error.into()));
            Outcome::Prepared(prepared)
        })
    }

    fn install(&mut self, silent: bool, relaunch: Relaunch, reply: Reply) {
        // A quit during an install waits for its end.
        if let Some(Active {
            waiting: Waiting::Install(replies),
            ..
        }) = &mut self.active
        {
            replies.push(reply);
            return;
        }
        let Some(prepared) = self.prepared.take() else {
            let _ = reply.send(Err(UpdaterError::NotReady));
            return;
        };
        let Some(receipt) = self.machine.begin_install(silent) else {
            let _ = reply.send(Err(UpdaterError::NotReady));
            return;
        };
        let worker = self.worker.clone();
        let data_dir = self.config.data_dir.clone();
        self.active = Some(Active {
            effect: Box::pin(async move {
                let installed = worker
                    .run(move || install_with_receipt(&data_dir, &receipt, prepared, relaunch))
                    .await
                    .unwrap_or_else(|error| Err(error.into()));
                Outcome::Installed(relaunch, installed)
            }),
            waiting: Waiting::Install(vec![reply]),
        });
        self.publish();
    }

    fn complete(&mut self, outcome: Outcome) {
        let Some(active) = self.active.take() else {
            return;
        };
        match (outcome, active.waiting) {
            (Outcome::Installed(relaunch, installed), Waiting::Install(replies)) => {
                self.installed(relaunch, installed, replies);
            }
            (outcome, Waiting::Check(done)) => self.advance(outcome, done),
            (_, Waiting::Install(_)) => {}
        }
        self.publish();
    }

    /// One step from a check to a ready update.
    fn advance(&mut self, outcome: Outcome, done: Option<oneshot::Sender<bool>>) {
        let worked = match outcome {
            Outcome::Checked(asked, answer) => {
                let checked = self.machine.checked(asked, *answer, SystemTime::now());
                self.last_check.send_replace(self.machine.last_check);
                match checked {
                    Ok(next @ Next::Download(_)) => {
                        self.go_on(asked, next, done);
                        return;
                    }
                    Ok(next) => {
                        self.go_on(asked, next, None);
                        true
                    }
                    Err(error) => {
                        tracing::warn!(%error, "desktop update check failed");
                        if asked == Asked::Update
                            && self.machine.snapshot().required_version.is_some()
                        {
                            self.go_on(asked, Next::OpenPage, None);
                        }
                        false
                    }
                }
            }
            Outcome::Downloaded(Ok(archive)) => {
                self.machine.downloaded();
                self.active = Some(Active {
                    effect: self.prepare(archive),
                    waiting: Waiting::Check(done),
                });
                return;
            }
            Outcome::Prepared(Ok(prepared)) => {
                self.prepared = Some(prepared);
                self.machine.prepared();
                true
            }
            Outcome::Downloaded(Err(error)) => {
                tracing::warn!(%error, "desktop update download failed");
                self.machine.download_failed();
                false
            }
            Outcome::Prepared(Err(error)) => {
                tracing::warn!(%error, "could not prepare the desktop update");
                self.machine.download_failed();
                false
            }
            Outcome::Installed(..) => false,
        };
        if let Some(done) = done {
            let _ = done.send(worked);
        }
    }

    fn installed(
        &mut self,
        relaunch: Relaunch,
        installed: Result<(), InstallError>,
        replies: Vec<Reply>,
    ) {
        let worked = installed.is_ok();
        match installed {
            Ok(()) if relaunch != Relaunch::Never => self.port.request_app_quit(),
            Ok(()) => {}
            Err(error) => {
                tracing::warn!(%error, "could not install the desktop update");
                self.machine.install_failed();
            }
        }
        self.publish();
        for reply in replies {
            let _ = reply.send(if worked {
                Ok(())
            } else {
                Err(UpdaterError::InstallFailed)
            });
        }
    }

    /// The notice goes away even when the choice cannot be written.
    async fn mark_announced(&mut self) -> Result<(), UpdaterError> {
        let Some(version) = self.machine.announced_version().map(ToOwned::to_owned) else {
            return Ok(());
        };
        self.machine.preferences.dismissed_version = Some(version);
        self.publish();
        self.save(self.machine.preferences.clone()).await
    }

    async fn set_auto_check(&mut self, enabled: bool) -> Result<(), UpdaterError> {
        let preferences = UpdatePreferences {
            auto_check: enabled,
            ..self.machine.preferences.clone()
        };
        self.save(preferences.clone()).await?;
        self.machine.preferences = preferences;
        self.publish();
        Ok(())
    }

    async fn save(&mut self, preferences: UpdatePreferences) -> Result<(), UpdaterError> {
        let data_dir = self.config.data_dir.clone();
        self.worker
            .run(move || write_preferences(&data_dir, &preferences))
            .await
            .and_then(|written| written)
            .map_err(|error| {
                tracing::warn!(%error, "could not save the update preferences");
                UpdaterError::NotSaved
            })
    }

    fn open_page(&self, url: Option<&str>) -> Result<(), UpdaterError> {
        self.port.open_page(url.ok_or(UpdaterError::NotReady)?)
    }
}
