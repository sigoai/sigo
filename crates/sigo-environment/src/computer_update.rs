//! Updates of this computer that another device asks for (ADR-0108).
//!
//! The Sigo app updates itself and then brings its own Host daemon (ADR-0101), so the daemon only
//! passes the request on and repeats what the app reports. There is one update at a time, and every
//! device that asks follows the same one.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::{sleep, timeout};

/// How long the app may take to open and connect.
const APP_WAIT: Duration = Duration::from_secs(30);
/// How long one stage may take before the update counts as failed.
const STAGE_LIMIT: Duration = Duration::from_mins(5);

/// How far an update is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UpdateStage {
    Checking,
    Downloading,
    Installing,
    UpToDate,
    Failed,
}

/// Opens the Sigo app of this computer.
type OpenApp = Box<dyn Fn() + Send + Sync>;

/// The update of this computer, shared by the devices that ask and the app that runs it.
pub struct ComputerUpdates {
    /// `None` until a device asks.
    stage: watch::Sender<Option<UpdateStage>>,
    /// How many updates were started.
    started: watch::Sender<u64>,
    /// How many apps wait for requests.
    apps: watch::Sender<usize>,
    open: Option<OpenApp>,
}

const fn is_running(stage: Option<UpdateStage>) -> bool {
    matches!(
        stage,
        Some(UpdateStage::Checking | UpdateStage::Downloading | UpdateStage::Installing)
    )
}

impl ComputerUpdates {
    /// Only the installed Sigo opens the app: a development daemon must not touch the daily one.
    pub fn new(state_dir: &Path) -> Self {
        let app = installed_app(state_dir);
        Self::opening(app.map(|app| -> OpenApp { Box::new(move || open_hidden(&app)) }))
    }

    fn opening(open: Option<OpenApp>) -> Self {
        Self {
            stage: watch::Sender::new(None),
            started: watch::Sender::new(0),
            apps: watch::Sender::new(0),
            open,
        }
    }

    /// Whether a request can lead to an update here.
    pub(crate) fn available(&self) -> bool {
        self.open.is_some() || *self.apps.borrow() > 0
    }

    /// Joins the running update, or starts one. The receiver has its stages.
    pub(crate) fn request(&self) -> watch::Receiver<Option<UpdateStage>> {
        let started = self.stage.send_if_modified(|stage| {
            let starts = !is_running(*stage);
            if starts {
                *stage = Some(UpdateStage::Checking);
            }
            starts
        });
        if started {
            self.started.send_modify(|started| *started += 1);
            if *self.apps.borrow() == 0
                && let Some(open) = &self.open
            {
                open();
            }
        }
        self.stage.subscribe()
    }

    /// Takes a stage from the app. A report without a running update changes nothing.
    pub(crate) fn report(&self, reported: UpdateStage) {
        self.stage.send_if_modified(|stage| {
            let changes = is_running(*stage) && *stage != Some(reported);
            if changes {
                *stage = Some(reported);
            }
            changes
        });
    }

    /// Waits for the next stage and returns it, or `Failed` when nothing moves anymore.
    pub(crate) async fn next(&self, stages: &mut watch::Receiver<Option<UpdateStage>>) {
        let stage = *stages.borrow();
        tokio::select! {
            _ = stages.changed() => {}
            () = self.stalled(stage) => {
                self.report(UpdateStage::Failed);
                let _ = stages.changed().await;
            }
        }
    }

    /// Resolves when an update in `stage` cannot go on.
    async fn stalled(&self, stage: Option<UpdateStage>) {
        // An app that installs quits before the new one connects.
        if stage == Some(UpdateStage::Installing) {
            return sleep(STAGE_LIMIT).await;
        }
        let mut apps = self.apps.subscribe();
        let _ = timeout(STAGE_LIMIT, async {
            loop {
                let away = apps.wait_for(|apps| *apps == 0).await.is_ok();
                let back = timeout(APP_WAIT, apps.wait_for(|apps| *apps > 0)).await;
                if away && back.is_err() {
                    return;
                }
            }
        })
        .await;
    }

    /// Counts an app that waits for requests, until the guard drops.
    pub(crate) fn serve(&self) -> ServingApp<'_> {
        self.apps.send_modify(|apps| *apps += 1);
        let mut started = self.started.subscribe();
        // One that was asked for before the app connected, and that no app took.
        if *self.stage.borrow() == Some(UpdateStage::Checking) {
            started.mark_changed();
        }
        ServingApp {
            updates: self,
            started,
        }
    }
}

/// An app that waits for requests.
pub(crate) struct ServingApp<'a> {
    updates: &'a ComputerUpdates,
    started: watch::Receiver<u64>,
}

impl ServingApp<'_> {
    /// Returns when there is an update to run.
    pub(crate) async fn requested(&mut self) {
        // The sender lives as long as `updates`.
        let _ = self.started.changed().await;
    }
}

impl Drop for ServingApp<'_> {
    fn drop(&mut self) {
        self.updates.apps.send_modify(|apps| *apps -= 1);
    }
}

fn installed_app(state_dir: &Path) -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let real = |path: &Path| path.canonicalize().unwrap_or_else(|_| path.into());
    let installed = sigo_environment_store::account_state_dir().ok()?;
    if real(state_dir) != real(&installed) {
        return None;
    }
    let home = installed.parent()?.join("Applications");
    [Path::new("/Applications"), &home]
        .into_iter()
        .map(|folder| folder.join("Sigo.app"))
        .find(|app| app.is_dir())
}

/// Opens the app in the menu bar only, or leaves a running one as it is.
fn open_hidden(app: &Path) {
    // Tokio waits for the process after the handle is gone, so it leaves no zombie.
    let opened = tokio::process::Command::new("/usr/bin/open")
        .arg("-g")
        .arg(app)
        .args(["--args", "--hidden"])
        .spawn();
    if let Err(error) = opened {
        tracing::warn!(%error, "could not open Sigo for an update");
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    fn updates() -> (ComputerUpdates, Arc<AtomicUsize>) {
        let opened = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&opened);
        let open: OpenApp = Box::new(move || {
            count.fetch_add(1, Ordering::Relaxed);
        });
        (ComputerUpdates::opening(Some(open)), opened)
    }

    #[tokio::test(start_paused = true)]
    async fn devices_follow_one_update_and_a_finished_one_can_start_again() {
        let (updates, opened) = updates();
        let mut app = updates.serve();
        let mut phone = updates.request();
        let web = updates.request();
        app.requested().await;
        assert!(timeout(STAGE_LIMIT / 2, app.requested()).await.is_err());
        updates.report(UpdateStage::Downloading);
        updates.next(&mut phone).await;
        assert_eq!(*phone.borrow(), Some(UpdateStage::Downloading));
        assert_eq!(*web.borrow(), Some(UpdateStage::Downloading));
        updates.report(UpdateStage::UpToDate);
        // A late report of an update that ended does not bring it back.
        updates.report(UpdateStage::Installing);
        assert_eq!(*web.borrow(), Some(UpdateStage::UpToDate));
        let _again = updates.request();
        app.requested().await;
        assert_eq!(opened.load(Ordering::Relaxed), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_closed_app_opens_and_gets_the_request_it_missed() {
        let (updates, opened) = updates();
        let mut phone = updates.request();
        assert_eq!(opened.load(Ordering::Relaxed), 1);
        assert!(
            timeout(APP_WAIT / 2, updates.next(&mut phone))
                .await
                .is_err()
        );
        updates.serve().requested().await;
        assert_eq!(*phone.borrow(), Some(UpdateStage::Checking));
    }

    #[tokio::test(start_paused = true)]
    async fn an_update_fails_when_the_app_stays_away_or_stops_moving() {
        let (updates, _) = updates();
        let mut phone = updates.request();
        updates.next(&mut phone).await;
        assert_eq!(*phone.borrow(), Some(UpdateStage::Failed));

        let app = updates.serve();
        let mut phone = updates.request();
        phone.mark_unchanged();
        updates.report(UpdateStage::Installing);
        updates.next(&mut phone).await;
        drop(app);
        assert!(
            timeout(APP_WAIT * 2, updates.next(&mut phone))
                .await
                .is_err()
        );
        updates.next(&mut phone).await;
        assert_eq!(*phone.borrow(), Some(UpdateStage::Failed));
    }

    #[test]
    fn only_a_computer_with_the_app_offers_an_update() {
        let headless = ComputerUpdates::opening(None);
        assert!(!headless.available());
        let app = headless.serve();
        assert!(headless.available());
        drop(app);
        assert!(!headless.available());
        assert!(!ComputerUpdates::new(Path::new("/tmp/sigo-development")).available());
    }
}
