//! Moves the selected runtime into the Host daemon service (ADR-0101).
//!
//! The service manager is the only owner of the installed Host daemon. A daemon that anything else
//! started is stopped and replaced, a service that the person turned off stays off, and a runtime
//! that cannot serve gives way to the previous one, which the service then runs again.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use sigo_platform::process::executable_path;
use sigo_store::read_instance_holder_async;
use sigo_types::time::{Clock, SystemClock};
use sigo_types::version::SemVer;

use crate::client::LocalClientError;
use crate::health::record_startup_failure;
use crate::paths::HANDOFF_STATE_FILE;
use crate::service::{
    ServiceController, ServiceError, ServiceState, ServiceStatus, service_definition_outdated,
    write_service_definition,
};
use crate::update_lines::{ServiceOutcome, UpdateProgress, UpdateStage};
use crate::updater::{
    DAEMON_STOP_GRACE, PlatformVerifier, RuntimeStoreTransaction, UpdateError, probe_daemon_hello,
    stage_bundled_release, stop_process, wait_for_healthy_daemon,
};

/// The Host daemon process that serves the state directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Serving {
    pub(crate) pid: u32,
    /// `None` when the daemon is too old to report a version this updater can read.
    pub(crate) version: Option<SemVer>,
}

/// Why the runtime that the service started does not count as serving.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub(crate) struct NotServing(String);

/// The runtime store and the serving daemon, as the cutover needs them.
pub(crate) trait CutoverHost {
    fn select_runtime(&self, link: &str) -> Result<(), UpdateError>;
    fn clear_runtime_selection(&self);
    fn has_runtime(&self, link: &str) -> bool;
    fn record_failure(&self, version: &str, reason: &str);
    /// PID that holds the state directory, whether or not it answers.
    async fn holder_pid(&self) -> Option<u32>;
    async fn serving(&self) -> Option<Serving>;
    /// Keeps the runtime of a daemon that is not the service in the store, so that a rollback can
    /// run it. Returns its link, or `None` when its file is gone or not older than `candidate`.
    fn keep_runtime(&self, daemon: Serving, candidate: SemVer) -> Option<String>;
    async fn stop(&self, pid: u32);
    /// Waits until a daemon other than `replaced` serves. `started` is the process that the
    /// service manager reports, and `version` is what it must report, or `None` for any version.
    async fn wait_until_serving(
        &self,
        replaced: Option<u32>,
        started: Option<u32>,
        version: Option<&str>,
    ) -> Result<u32, NotServing>;
}

/// The runtime to run and the one to return to.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Selection<'a> {
    pub(crate) version: SemVer,
    /// What `current` selects before the cutover, such as `versions/0.1.30`. A daemon outside the
    /// service may run another runtime, and then a rollback returns to that one.
    pub(crate) previous_link: Option<&'a str>,
}

/// Makes the service run `selection.version`. Returns what became of the service and the PID that
/// serves.
pub(crate) async fn run_in_service<H: CutoverHost>(
    host: &H,
    service: &ServiceController<'_>,
    selection: Selection<'_>,
    on_progress: &mut dyn FnMut(UpdateProgress),
) -> Result<(ServiceOutcome, Option<u32>), UpdateError> {
    let version = selection.version.to_string();
    let link = format!("versions/{version}");
    let status = service.status()?;
    if matches!(
        status.state,
        ServiceState::TurnedOff | ServiceState::Blocked
    ) {
        host.select_runtime(&link)?;
        refresh_definition(service)?;
        return outcome_of_unstartable(status.state);
    }

    let serving = host.serving().await;
    let serving_version = serving.and_then(|serving| serving.version);
    if serving_version.is_some_and(|serving| serving > selection.version) {
        return Ok((
            ServiceOutcome::NewerDaemon,
            serving.map(|serving| serving.pid),
        ));
    }
    let definition_outdated = service_definition_outdated(service.registration())?;
    host.select_runtime(&link)?;
    let service_serves = serving.is_some_and(|serving| status.pid == Some(serving.pid));
    if service_serves && serving_version == Some(selection.version) && !definition_outdated {
        return Ok((ServiceOutcome::Running, status.pid));
    }

    on_progress(UpdateProgress::new(
        UpdateStage::Starting,
        format!("Starting Sigo {version}."),
    ));
    let replaced = host.holder_pid().await;
    let mut kept = None;
    if let Some(pid) = replaced
        && status.pid != Some(pid)
    {
        let version = serving.filter(|serving| serving.pid == pid);
        let version = version.and_then(|serving| serving.version);
        kept = host.keep_runtime(Serving { pid, version }, selection.version);
        host.stop(pid).await;
    }
    let selection = Selection {
        previous_link: kept.as_deref().or(selection.previous_link),
        ..selection
    };
    let reason = match start(host, service, replaced, Some(&version)).await {
        Ok(pid) => return Ok((ServiceOutcome::Running, Some(pid))),
        Err(StartFailure::Service(error)) => {
            // The person may have turned the service off while this update ran. Without an answer,
            // the previous runtime has to come back as after any other failure.
            if let Ok(ServiceStatus { state, .. }) = service.status()
                && matches!(state, ServiceState::TurnedOff | ServiceState::Blocked)
            {
                return outcome_of_unstartable(state);
            }
            error.to_string()
        }
        Err(StartFailure::Unhealthy(reason)) => reason.to_string(),
    };
    on_progress(UpdateProgress::new(
        UpdateStage::RollingBack,
        format!("Sigo {version} did not start."),
    ));
    Err(roll_back(host, service, selection, &link, reason).await)
}

fn outcome_of_unstartable(
    state: ServiceState,
) -> Result<(ServiceOutcome, Option<u32>), UpdateError> {
    if state == ServiceState::Blocked {
        return Err(ServiceError::Blocked.into());
    }
    Ok((ServiceOutcome::TurnedOff, None))
}

fn refresh_definition(service: &ServiceController<'_>) -> Result<(), ServiceError> {
    let registration = service.registration();
    if service_definition_outdated(registration)? {
        write_service_definition(registration)?;
    }
    Ok(())
}

enum StartFailure {
    Service(ServiceError),
    Unhealthy(NotServing),
}

/// Starts the selected runtime in the service and waits until exactly that process serves.
async fn start<H: CutoverHost>(
    host: &H,
    service: &ServiceController<'_>,
    replaced: Option<u32>,
    version: Option<&str>,
) -> Result<u32, StartFailure> {
    let ServiceStatus { pid: started, .. } = service
        .run_selected_runtime()
        .map_err(StartFailure::Service)?;
    let pid = host
        .wait_until_serving(replaced, started, version)
        .await
        .map_err(StartFailure::Unhealthy)?;
    let owner = service.status().map_err(StartFailure::Service)?.pid;
    if owner == Some(pid) {
        Ok(pid)
    } else {
        Err(StartFailure::Unhealthy(NotServing(format!(
            "process {pid} serves instead of the Host daemon service"
        ))))
    }
}

/// Returns to the previous runtime. The service runs it, whatever ran it before.
async fn roll_back<H: CutoverHost>(
    host: &H,
    service: &ServiceController<'_>,
    selection: Selection<'_>,
    failed_link: &str,
    mut detail: String,
) -> UpdateError {
    let candidate = selection.version.to_string();
    host.record_failure(&candidate, &detail);
    let previous = selection
        .previous_link
        .filter(|previous| *previous != failed_link && host.has_runtime(previous));
    let Some(previous) = previous else {
        // The service manager keeps trying a runtime that was selected before. One that this run
        // selected has never served, so a registration would only crash again.
        if selection.previous_link != Some(failed_link) {
            if let Err(error) = service.uninstall() {
                detail = format!("{detail}; {error}");
            }
            host.clear_runtime_selection();
        }
        return UpdateError::CutoverFailed {
            candidate,
            rolled_back_to: None,
            previous_serves: false,
            detail,
        };
    };
    let failed_pid = host.holder_pid().await;
    if let Err(error) = host.select_runtime(previous) {
        return UpdateError::CutoverFailed {
            candidate,
            rolled_back_to: None,
            previous_serves: false,
            detail: format!("{detail}; could not return to {previous}: {error}"),
        };
    }
    let previous_serves = start(host, service, failed_pid, None).await.is_ok();
    UpdateError::CutoverFailed {
        candidate,
        rolled_back_to: previous.strip_prefix("versions/").map(str::to_owned),
        previous_serves,
        detail,
    }
}

/// The runtime store on disk and the daemon behind the local socket.
pub(crate) struct LocalHost<'a> {
    pub(crate) tx: &'a RuntimeStoreTransaction,
    pub(crate) state_dir: &'a Path,
    pub(crate) health_timeout: Duration,
    pub(crate) verify_platform: &'a PlatformVerifier,
}

/// The version that a verified `sigo` executable reports.
fn version_of(executable: &Path) -> Option<SemVer> {
    #[derive(serde::Deserialize)]
    struct Record {
        version: String,
    }
    let output = Command::new(executable)
        .args(["version", "--json"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let record: Record = serde_json::from_slice(&output.stdout).ok()?;
    SemVer::parse(&record.version).ok()
}

impl LocalHost<'_> {
    fn executable(&self, link: &str) -> PathBuf {
        self.tx.root().join(link).join("sigo")
    }
}

const PROBE_TIMEOUT: Duration = Duration::from_millis(800);
const PROBE_INTERVAL: Duration = Duration::from_millis(50);

impl CutoverHost for LocalHost<'_> {
    fn select_runtime(&self, link: &str) -> Result<(), UpdateError> {
        self.tx.swap_current_link(link)
    }

    fn clear_runtime_selection(&self) {
        let _ = fs::remove_file(self.tx.current_link_path());
    }

    fn has_runtime(&self, link: &str) -> bool {
        self.executable(link).is_file()
    }

    fn record_failure(&self, version: &str, reason: &str) {
        let _ = fs::remove_file(self.state_dir.join(HANDOFF_STATE_FILE));
        let _ = record_startup_failure(
            self.state_dir,
            version,
            Some("upgrade_candidate_unhealthy"),
            reason,
            SystemClock.now().0,
        );
    }

    async fn holder_pid(&self) -> Option<u32> {
        read_instance_holder_async(self.state_dir)
            .await
            .ok()
            .flatten()
            .map(|holder| holder.pid)
    }

    async fn serving(&self) -> Option<Serving> {
        match probe_daemon_hello(self.state_dir, PROBE_TIMEOUT).await {
            Ok((pid, version)) => Some(Serving {
                pid,
                version: SemVer::parse(&version).ok(),
            }),
            // A daemon that speaks an older protocol still serves.
            Err(LocalClientError::UpdateDaemon { daemon_version }) => Some(Serving {
                pid: self.holder_pid().await?,
                version: daemon_version.and_then(|version| SemVer::parse(&version).ok()),
            }),
            Err(_) => None,
        }
    }

    fn keep_runtime(&self, daemon: Serving, candidate: SemVer) -> Option<String> {
        let executable = executable_path(daemon.pid)?;
        // An app update can put another version at the path of a process that still runs, so only
        // the file itself tells which runtime it is.
        let version = (self.verify_platform)(&executable)
            .ok()
            .and_then(|()| version_of(&executable))?;
        if version >= candidate || daemon.version.is_some_and(|serving| serving != version) {
            return None;
        }
        let version = version.to_string();
        stage_bundled_release(self.tx, &version, &executable, None, self.verify_platform)
            .inspect_err(|error| tracing::warn!(%error, "could not keep the previous runtime"))
            .ok()?;
        Some(format!("versions/{version}"))
    }

    async fn stop(&self, pid: u32) {
        stop_process(pid, DAEMON_STOP_GRACE).await;
    }

    async fn wait_until_serving(
        &self,
        replaced: Option<u32>,
        started: Option<u32>,
        version: Option<&str>,
    ) -> Result<u32, NotServing> {
        if version.is_some() {
            return wait_for_healthy_daemon(
                self.state_dir,
                replaced.unwrap_or(0),
                started,
                version,
                self.health_timeout,
            )
            .await
            .map_err(|error| NotServing(error.to_string()));
        }
        let deadline = Instant::now() + self.health_timeout;
        while Instant::now() < deadline {
            if let Some(serving) = self.serving().await
                && Some(serving.pid) != replaced
            {
                return Ok(serving.pid);
            }
            tokio::time::sleep(PROBE_INTERVAL).await;
        }
        Err(NotServing(
            "the previous Host daemon did not serve again in time".to_owned(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::os::unix::fs::PermissionsExt;

    use sigo_platform::service::{FakeServiceManager, ServiceAction, ServiceUnit, StartPermission};
    use uuid::Uuid;

    use super::*;
    use crate::service::{ServiceManagerKind, ServiceRegistration};

    const OLD: &str = "versions/0.1.30";
    const NEW: &str = "versions/0.1.31";
    /// A daemon that Desktop or a person started.
    const STRAY: u32 = 4_242;

    /// A runtime store in memory. The fake service runs as this process and serves the selected
    /// runtime, unless that runtime is broken.
    struct FakeHost {
        manager: FakeServiceManager,
        registration: ServiceRegistration,
        current: RefCell<Option<String>>,
        stray: Cell<Option<Serving>>,
        broken: Vec<&'static str>,
        /// A link that the store cannot select, as when the disk is full.
        unselectable: Option<&'static str>,
        /// The service manager goes away while the cutover stops a stray daemon.
        session_ends: bool,
        log: RefCell<Vec<String>>,
    }

    impl FakeHost {
        fn new(current: Option<&str>) -> Self {
            let home = std::env::temp_dir().join(format!("sigo-cutover-{}", Uuid::new_v4()));
            fs::create_dir_all(&home).unwrap();
            fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();
            let state_directory = home.join("state");
            Self {
                manager: FakeServiceManager::default(),
                registration: ServiceRegistration {
                    label: "sh.sigo.host.test".to_owned(),
                    definition: home.join("Library/LaunchAgents/sh.sigo.host.test.plist"),
                    log_file: state_directory.join("logs/service.log"),
                    state_directory,
                    home,
                    manager: ServiceManagerKind::Launchd,
                    service_origin: "https://api.sigo.test".to_owned(),
                },
                current: RefCell::new(current.map(str::to_owned)),
                stray: Cell::new(None),
                broken: Vec::new(),
                unselectable: None,
                session_ends: false,
                log: RefCell::new(Vec::new()),
            }
        }

        fn service(&self) -> ServiceController<'_> {
            ServiceController::with_manager(&self.registration, &self.manager)
        }

        fn unit(&self) -> ServiceUnit {
            ServiceUnit {
                label: self.registration.label.clone(),
                definition: self.registration.definition.clone(),
            }
        }

        /// The version that the service serves, if it runs a working runtime.
        fn service_version(&self) -> Option<SemVer> {
            let running = self.service().status().unwrap().pid.is_some();
            let current = self.current.borrow();
            let link = current
                .as_deref()
                .filter(|link| !self.broken.contains(link));
            let version = link.and_then(|link| link.strip_prefix("versions/"));
            version
                .filter(|_| running)
                .map(|version| SemVer::parse(version).unwrap())
        }

        async fn update(&self) -> Result<(ServiceOutcome, Option<u32>), UpdateError> {
            let previous = self.current.borrow().clone();
            let selection = Selection {
                version: SemVer::parse("0.1.31").unwrap(),
                previous_link: previous.as_deref(),
            };
            let mut on_progress = |progress: UpdateProgress| {
                self.log.borrow_mut().push(format!("{:?}", progress.stage));
            };
            run_in_service(self, &self.service(), selection, &mut on_progress).await
        }
    }

    impl Drop for FakeHost {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.registration.home);
        }
    }

    impl CutoverHost for FakeHost {
        fn select_runtime(&self, link: &str) -> Result<(), UpdateError> {
            if self.unselectable == Some(link) {
                return Err(std::io::Error::other("no space left").into());
            }
            *self.current.borrow_mut() = Some(link.to_owned());
            Ok(())
        }

        fn clear_runtime_selection(&self) {
            *self.current.borrow_mut() = None;
        }

        fn has_runtime(&self, _link: &str) -> bool {
            true
        }

        fn record_failure(&self, version: &str, _reason: &str) {
            self.log.borrow_mut().push(format!("failed {version}"));
        }

        fn holder_pid(&self) -> impl Future<Output = Option<u32>> {
            let service_pid = || self.service().status().ok()?.pid;
            std::future::ready(self.stray.get().map(|stray| stray.pid).or_else(service_pid))
        }

        fn serving(&self) -> impl Future<Output = Option<Serving>> {
            let of_service = || {
                Some(Serving {
                    pid: std::process::id(),
                    version: Some(self.service_version()?),
                })
            };
            std::future::ready(self.stray.get().or_else(of_service))
        }

        fn keep_runtime(&self, daemon: Serving, candidate: SemVer) -> Option<String> {
            let version = daemon.version.filter(|version| *version < candidate)?;
            Some(format!("versions/{version}"))
        }

        fn stop(&self, pid: u32) -> impl Future<Output = ()> {
            self.log.borrow_mut().push(format!("stop {pid}"));
            self.stray.set(None);
            if self.session_ends {
                self.manager.end_session();
            }
            std::future::ready(())
        }

        async fn wait_until_serving(
            &self,
            _replaced: Option<u32>,
            _started: Option<u32>,
            version: Option<&str>,
        ) -> Result<u32, NotServing> {
            let serving = self.serving().await;
            let serving = serving.ok_or_else(|| NotServing("no daemon serves".to_owned()))?;
            match (version, serving.version) {
                (Some(expected), Some(actual)) if actual.to_string() != expected => {
                    Err(NotServing(format!("{actual} serves")))
                }
                _ => Ok(serving.pid),
            }
        }
    }

    fn serving(pid: u32, version: Option<&str>) -> Serving {
        Serving {
            pid,
            version: version.map(|version| SemVer::parse(version).unwrap()),
        }
    }

    #[tokio::test]
    async fn a_new_computer_gets_a_running_service() {
        let host = FakeHost::new(None);
        let (outcome, pid) = host.update().await.unwrap();
        assert_eq!(outcome, ServiceOutcome::Running);
        assert_eq!(pid, Some(std::process::id()));
        assert_eq!(host.current.borrow().as_deref(), Some(NEW));
        assert_eq!(host.manager.calls(), ["register sh.sigo.host.test"]);
    }

    #[tokio::test]
    async fn a_daemon_that_the_service_does_not_run_is_stopped_and_replaced() {
        // The version does not matter: only the service may own the daemon.
        for version in [None, Some("0.1.30"), Some("0.1.31")] {
            let host = FakeHost::new(Some(OLD));
            host.stray.set(Some(serving(STRAY, version)));
            assert_eq!(host.update().await.unwrap().0, ServiceOutcome::Running);
            assert_eq!(*host.log.borrow(), ["Starting", "stop 4242"], "{version:?}");
            assert_eq!(host.service_version(), SemVer::parse("0.1.31").ok());
        }
    }

    #[tokio::test]
    async fn an_older_service_restarts_and_a_current_one_is_left_alone() {
        let host = FakeHost::new(Some(OLD));
        host.service().run_selected_runtime().unwrap();
        assert_eq!(host.update().await.unwrap().0, ServiceOutcome::Running);
        let calls = ["register sh.sigo.host.test", "restart sh.sigo.host.test"];
        assert_eq!(host.manager.calls(), calls);
        assert_eq!(*host.log.borrow(), ["Starting"]);

        assert_eq!(host.update().await.unwrap().0, ServiceOutcome::Running);
        assert_eq!(host.manager.calls(), calls);
    }

    #[tokio::test]
    async fn a_newer_daemon_keeps_serving() {
        let host = FakeHost::new(Some(OLD));
        host.stray.set(Some(serving(STRAY, Some("0.2.0"))));
        let result = host.update().await.unwrap();
        assert_eq!(result, (ServiceOutcome::NewerDaemon, Some(STRAY)));
        assert_eq!(host.current.borrow().as_deref(), Some(OLD));
        assert_eq!(host.manager.calls(), Vec::<String>::new());
        assert_eq!(*host.log.borrow(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_service_that_is_turned_off_only_gets_the_runtime() {
        let host = FakeHost::new(Some(OLD));
        host.service().run_selected_runtime().unwrap();
        host.service().stop().unwrap();
        let calls = host.manager.calls();

        let result = host.update().await.unwrap();
        assert_eq!(result, (ServiceOutcome::TurnedOff, None));
        assert_eq!(host.current.borrow().as_deref(), Some(NEW));
        assert_eq!(host.manager.calls(), calls);
        let state = host.service().status().unwrap().state;
        assert_eq!(state, ServiceState::TurnedOff);
    }

    #[tokio::test]
    async fn a_disallowed_background_item_has_its_own_error() {
        let host = FakeHost::new(Some(OLD));
        host.service().run_selected_runtime().unwrap();
        host.service().stop().unwrap();
        let blocked = StartPermission::NeedsApproval;
        host.manager.set_permission(&host.unit(), blocked);
        host.stray.set(Some(serving(STRAY, Some("0.1.30"))));

        let error = host.update().await.unwrap_err();
        assert!(
            matches!(error, UpdateError::Service(ServiceError::Blocked)),
            "{error}"
        );
        // The daemon that still serves keeps running.
        assert_eq!(*host.log.borrow(), Vec::<String>::new());
        assert_eq!(host.current.borrow().as_deref(), Some(NEW));
    }

    #[tokio::test]
    async fn a_runtime_that_cannot_serve_gives_way_to_the_previous_one_in_the_service() {
        for stray in [None, Some(serving(STRAY, Some("0.1.30")))] {
            let mut host = FakeHost::new(Some(OLD));
            host.broken.push(NEW);
            host.stray.set(stray);
            if stray.is_none() {
                host.service().run_selected_runtime().unwrap();
            }
            let error = host.update().await.unwrap_err();
            let UpdateError::CutoverFailed {
                rolled_back_to,
                previous_serves,
                ..
            } = error
            else {
                panic!("unexpected error: {error}");
            };
            assert_eq!(rolled_back_to.as_deref(), Some("0.1.30"));
            assert!(previous_serves);
            assert_eq!(host.current.borrow().as_deref(), Some(OLD));
            // The service runs the previous runtime, even when something else ran it before.
            assert_eq!(host.service_version(), SemVer::parse("0.1.30").ok());
            let log = host.log.borrow();
            assert!(log.ends_with(&["RollingBack".to_owned(), "failed 0.1.31".to_owned()]));
        }
    }

    #[tokio::test]
    async fn a_service_manager_that_goes_away_still_gets_the_previous_runtime_selected() {
        let mut host = FakeHost::new(Some(OLD));
        host.stray.set(Some(serving(STRAY, Some("0.1.30"))));
        host.session_ends = true;
        let error = host.update().await.unwrap_err();
        assert!(
            matches!(&error, UpdateError::CutoverFailed { rolled_back_to: Some(version), previous_serves: false, .. } if version == "0.1.30"),
            "{error}"
        );
        assert_eq!(host.current.borrow().as_deref(), Some(OLD));
    }

    #[tokio::test]
    async fn a_rollback_that_cannot_select_the_previous_runtime_does_not_claim_it() {
        let mut host = FakeHost::new(Some(OLD));
        host.broken.push(NEW);
        host.unselectable = Some(OLD);
        let error = host.update().await.unwrap_err();
        assert!(
            matches!(
                &error,
                UpdateError::CutoverFailed {
                    rolled_back_to: None,
                    previous_serves: false,
                    ..
                }
            ),
            "{error}"
        );
        assert!(error.to_string().contains("no space left"), "{error}");
    }

    #[tokio::test]
    async fn a_rollback_returns_to_the_runtime_that_served_outside_the_service() {
        // Desktop 0.1.30 ran the runtime of its own bundle. The store has none, or an older one.
        for selected in [None, Some("versions/0.1.25")] {
            let mut host = FakeHost::new(selected);
            host.broken.push(NEW);
            host.stray.set(Some(serving(STRAY, Some("0.1.30"))));
            let error = host.update().await.unwrap_err();
            assert!(
                matches!(&error, UpdateError::CutoverFailed { rolled_back_to: Some(version), previous_serves: true, .. } if version == "0.1.30"),
                "{error}"
            );
            assert_eq!(host.current.borrow().as_deref(), Some(OLD));
            assert_eq!(host.service_version(), SemVer::parse("0.1.30").ok());
        }
    }

    #[test]
    fn an_executable_has_a_version_only_when_it_reports_one() {
        let host = FakeHost::new(None);
        let executable = host.registration.home.join("sigo");
        let script = |body: &str| {
            fs::write(&executable, format!("#!/bin/sh\n{body}\n")).unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
            version_of(&executable)
        };
        let reported = script(r#"echo "{\"type\":\"$1\",\"version\":\"0.1.30\"}""#);
        assert_eq!(reported, SemVer::parse("0.1.30").ok());
        assert_eq!(script("echo 0.1.30"), None);
        assert_eq!(script("exit 1"), None);
    }

    #[tokio::test]
    async fn a_service_that_cannot_be_removed_is_named() {
        let mut host = FakeHost::new(None);
        host.broken.push(NEW);
        host.manager.refuse(ServiceAction::Unregister);
        let error = host.update().await.unwrap_err().to_string();
        assert!(error.contains("Could not unregister"), "{error}");
    }

    #[tokio::test]
    async fn a_first_runtime_that_cannot_serve_leaves_no_service_behind() {
        let mut host = FakeHost::new(None);
        host.broken.push(NEW);
        let error = host.update().await.unwrap_err();
        assert!(matches!(
            error,
            UpdateError::CutoverFailed {
                rolled_back_to: None,
                previous_serves: false,
                ..
            }
        ));
        assert_eq!(*host.current.borrow(), None);
        let state = host.service().status().unwrap().state;
        assert_eq!(state, ServiceState::NotInstalled);
    }
}
