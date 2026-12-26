//! Safe Desktop Handoff controller bridging `sigo-terminal-client::HandoffMachine`,
//! `LayoutController`, `WorkbenchManager`, and `NotificationsService` RPCs (`DP-051`, ADR-0007,
//! ADR-0014, ADR-0087).
//!
//! Zero `unsafe` code and zero `sigo-protocol` types appear here.

use crate::binding_id::OptionalJsId;
use sigo_types::id::{CoreId, TerminalId};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    EnvironmentClient, EnvironmentConnectionSnapshot, HandoffFocusTarget,
};
use sigo_terminal_client::{
    HANDOFF_DWELL_MS, HANDOFF_TTL_MS, HandoffAction, HandoffEvent, HandoffMachine, HandoffTarget,
};
use tokio::sync::watch;
use tokio::time::{Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;

use crate::layout::{LayoutController, LayoutShellSnapshot};
use crate::presence::{AwayTracker, PRESENCE_POLL, PresenceInput, PresenceSources};
use crate::runtime::ShellRuntime;
use crate::window::WindowWorkGate;
use crate::workbench::WorkbenchManager;

/// Acyclic view-model snapshot of the Desktop Handoff controller state.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct HandoffStateVm {
    /// Current machine phase (`"idle"`, `"focusing"`, `"away_no_handoff"`, `"surfaced"`).
    pub phase: String,
    /// True when the computer is currently locked/away.
    pub away: bool,
    /// Currently focused terminal's core ID (empty when unfocused).
    pub focused_core_id: OptionalJsId<CoreId>,
    /// Currently focused terminal ID (empty when unfocused).
    pub focused_terminal_id: OptionalJsId<TerminalId>,
    /// Focus start timestamp in Unix milliseconds (`0` when unfocused).
    pub focused_since_ms: u64,
    /// True when a dwelt handoff entry is currently surfaced.
    pub handoff_active: bool,
    /// Surfaced handoff terminal ID (empty when inactive).
    pub handoff_terminal_id: OptionalJsId<TerminalId>,
    /// Surfaced handoff terminal title (empty when inactive).
    pub handoff_title: String,
    /// Timestamp when the user left the computer (`0` when inactive).
    pub handoff_left_at: u64,
    /// Expiration timestamp (`left_at + HANDOFF_TTL_MS`, `0` when inactive).
    pub handoff_expires_at: u64,
    /// Total `ReportHandoffFocus` RPCs dispatched to the local Host daemon.
    pub focus_reports_sent: u64,
    /// Total `ReportHandoffPresence` RPCs dispatched to the local Host daemon.
    pub presence_reports_sent: u64,
    /// Monotonic view-model revision.
    pub revision: u64,
}

struct HandoffControllerInner {
    workbench: WorkbenchManager,
    layout: LayoutController,
    machine: Mutex<HandoffMachine>,
    /// Held across a transition and its RPCs: focus and presence come from different tasks, and the
    /// Host daemon must see them in the order they happened.
    report_order: tokio::sync::Mutex<()>,
    snapshot_tx: watch::Sender<HandoffStateVm>,
    focus_reports_sent: AtomicU64,
    presence_reports_sent: AtomicU64,
    revision: AtomicU64,
}

/// Process-wide Desktop handoff controller tracking focused-terminal dwell and whether the user is
/// at the computer.
#[derive(Clone)]
pub struct HandoffController {
    inner: Arc<HandoffControllerInner>,
}

impl HandoffController {
    /// Creates a new handoff controller bound to `workbench` and `layout`.
    #[must_use]
    pub fn new(workbench: WorkbenchManager, layout: LayoutController) -> Self {
        let machine = HandoffMachine::new(HANDOFF_DWELL_MS, HANDOFF_TTL_MS);
        let initial = project_vm(&machine, 0, 0, 0);
        let (snapshot_tx, _) = watch::channel(initial);
        Self {
            inner: Arc::new(HandoffControllerInner {
                workbench,
                layout,
                machine: Mutex::new(machine),
                report_order: tokio::sync::Mutex::new(()),
                snapshot_tx,
                focus_reports_sent: AtomicU64::new(0),
                presence_reports_sent: AtomicU64::new(0),
                revision: AtomicU64::new(0),
            }),
        }
    }

    /// Reports the focused terminal of the open window to the Host daemon as it changes.
    pub fn start_auto_watch(&self, runtime: &ShellRuntime) {
        runtime.spawn_tracked(self.clone().run_focus_watch(runtime.shutdown_token()));
    }

    async fn run_focus_watch(self, shutdown: CancellationToken) {
        let demand = self.inner.workbench.window_demand();
        let mut layout_rx = self.inner.layout.subscribe();
        let mut window_gate = WindowWorkGate::new(&demand, &shutdown, "handoff.watch");

        while window_gate.enter().await {
            loop {
                let snap = layout_rx.borrow_and_update().clone();
                self.sync_from_layout_snapshot(&snap).await;
                tokio::select! {
                    () = shutdown.cancelled() => return,
                    closed = window_gate.closed() => {
                        if !closed {
                            return;
                        }
                        // A closed window shows no terminal, so leaving later must not hand one off.
                        let _ = self.report_focus_async(None, None).await;
                        break;
                    }
                    changed = layout_rx.changed() => {
                        if changed.is_err() {
                            return;
                        }
                    }
                }
            }
        }
    }

    /// Watches whether the user is at this computer, for the process lifetime: leaving matters most
    /// while the window is closed and the app stays in the menu bar.
    pub fn start_presence_watch(&self, runtime: &ShellRuntime, sources: PresenceSources) {
        runtime.spawn_tracked(
            self.clone()
                .run_presence_watch(sources, runtime.shutdown_token()),
        );
    }

    async fn run_presence_watch(self, mut sources: PresenceSources, shutdown: CancellationToken) {
        let mut tracker = AwayTracker::new((sources.sample)());
        if tracker.is_away() {
            let _ = self.lock_screen_async(None).await;
        }
        let mut connections = ConnectionWatch::new(&self.inner.workbench);
        let mut poll = tokio::time::interval_at(Instant::now() + PRESENCE_POLL, PRESENCE_POLL);
        poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            let input = tokio::select! {
                () = shutdown.cancelled() => return,
                connected = connections.next() => {
                    if !connected {
                        return;
                    }
                    self.report_current_state().await;
                    continue;
                }
                input = sources.next_event() => input,
                _ = poll.tick() => PresenceInput::Poll {
                    sample: (sources.sample)(),
                },
            };
            let _ = match tracker.apply(input) {
                Some(true) => self.lock_screen_async(None).await,
                Some(false) => self.unlock_screen_async(None).await,
                None => continue,
            };
        }
    }

    /// Returns the latest acyclic handoff view-model snapshot.
    #[must_use]
    pub fn snapshot(&self) -> HandoffStateVm {
        self.inner.snapshot_tx.borrow().clone()
    }

    /// Subscribes to handoff snapshot updates.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<HandoffStateVm> {
        self.inner.snapshot_tx.subscribe()
    }

    /// Reports a focused terminal (or `None` when unfocused) to the state machine and Host daemon.
    pub async fn report_focus_async(
        &self,
        target: Option<HandoffTarget>,
        at_ms: Option<u64>,
    ) -> HandoffStateVm {
        let at_ms = at_ms.unwrap_or_else(current_unix_ms);
        self.apply(HandoffEvent::FocusChanged { target, at_ms })
            .await
    }

    /// Records that the user left (screen lock, sleep or idle, `DP-051`) and tells the Host daemon.
    pub async fn lock_screen_async(&self, at_ms: Option<u64>) -> HandoffStateVm {
        let at_ms = at_ms.unwrap_or_else(current_unix_ms);
        self.apply(HandoffEvent::ScreenLocked { at_ms }).await
    }

    /// Records that the user came back (`DP-051`), which clears the handoff on the Host daemon.
    pub async fn unlock_screen_async(&self, at_ms: Option<u64>) -> HandoffStateVm {
        let at_ms = at_ms.unwrap_or_else(current_unix_ms);
        self.apply(HandoffEvent::ScreenUnlocked { at_ms }).await
    }

    async fn apply(&self, event: HandoffEvent) -> HandoffStateVm {
        let _order = self.inner.report_order.lock().await;
        let actions = {
            let mut machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            machine.transition(event)
        };
        self.execute_actions(actions).await;
        self.publish_snapshot()
    }

    /// Records that a paired remote device opened `(core_id, terminal_id)`, clearing local handoff.
    pub fn report_remote_opened(
        &self,
        core_id: &CoreId,
        terminal_id: &TerminalId,
    ) -> HandoffStateVm {
        {
            let mut machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let _ = machine.transition(HandoffEvent::RemoteOpened {
                core_id: core_id.to_owned(),
                terminal_id: terminal_id.to_owned(),
            });
        }
        self.publish_snapshot()
    }

    /// Tells a newly connected Host daemon the current focus and presence, which it does not
    /// persist. Focus goes first and leaving keeps its original time, so a daemon that restarted
    /// while the user is away offers the same handoff again.
    async fn report_current_state(&self) {
        let _order = self.inner.report_order.lock().await;
        let now = current_unix_ms();
        let (away_since, focus) = {
            let machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let phase = machine.phase();
            (phase.away_since_ms(), phase.focus().cloned())
        };
        let (target, since_ms) = match focus {
            Some(focus) => (Some(focus.target), focus.since_ms),
            None => (None, now),
        };
        self.execute_actions(vec![
            HandoffAction::ReportFocus { target, since_ms },
            HandoffAction::ReportPresence {
                away: away_since.is_some(),
                at_ms: away_since.unwrap_or(now),
            },
        ])
        .await;
        let _ = self.publish_snapshot();
    }

    async fn sync_from_layout_snapshot(&self, snap: &LayoutShellSnapshot) {
        let front = self.inner.workbench.connected_core();
        if front.as_ref().is_some_and(|front| !front.own_computer) {
            // The focus is reported to this Computer, which does not know terminals of another one.
            let _ = self.report_focus_async(None, None).await;
            return;
        }
        let Some(core_id) = snap
            .core_id
            .as_ref()
            .cloned()
            .or_else(|| front.map(|c| c.core_id))
        else {
            return;
        };
        let target = if snap.peek.open && !snap.peek.terminal_id.is_empty() {
            snap.peek
                .terminal_id
                .as_ref()
                .map(|terminal_id| HandoffTarget {
                    core_id,
                    terminal_id: terminal_id.clone(),
                    title: snap.peek.title.clone(),
                })
        } else {
            snap.panes
                .iter()
                .find(|p| p.focused && !p.terminal_id.is_empty())
                .and_then(|focused| {
                    Some(HandoffTarget {
                        core_id,
                        terminal_id: focused.terminal_id.as_ref()?.clone(),
                        title: focused.title.clone(),
                    })
                })
        };
        let _ = self.report_focus_async(target, None).await;
    }

    async fn execute_actions(&self, actions: Vec<HandoffAction>) {
        let Some(env) = self.inner.workbench.local_environment() else {
            return;
        };
        for action in actions {
            match action {
                HandoffAction::ReportFocus { target, since_ms } => {
                    let wire_target = target.map(|t| HandoffFocusTarget {
                        core_id: t.core_id,
                        terminal_id: t.terminal_id,
                    });
                    if env
                        .report_handoff_focus(wire_target, since_ms)
                        .await
                        .is_ok()
                    {
                        self.inner.focus_reports_sent.fetch_add(1, Ordering::AcqRel);
                    }
                }
                HandoffAction::ReportPresence { away, at_ms } => {
                    if env.report_handoff_presence(away, at_ms).await.is_ok() {
                        self.inner
                            .presence_reports_sent
                            .fetch_add(1, Ordering::AcqRel);
                    }
                }
                HandoffAction::HandoffUpdated { .. } => {}
            }
        }
    }

    fn publish_snapshot(&self) -> HandoffStateVm {
        let rev = self.inner.revision.fetch_add(1, Ordering::AcqRel) + 1;
        let focus_sent = self.inner.focus_reports_sent.load(Ordering::Acquire);
        let presence_sent = self.inner.presence_reports_sent.load(Ordering::Acquire);
        let vm = {
            let machine = self
                .inner
                .machine
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            project_vm(&machine, focus_sent, presence_sent, rev)
        };
        let _ = self.inner.snapshot_tx.send_replace(vm.clone());
        vm
    }
}

/// Follows the local Host daemon connection across replacements and silent reconnects.
struct ConnectionWatch {
    environment_rx: watch::Receiver<Option<EnvironmentClient>>,
    snapshot_rx: Option<watch::Receiver<EnvironmentConnectionSnapshot>>,
    /// Generation already returned by [`Self::next`] for the current client.
    seen: Option<u64>,
}

impl ConnectionWatch {
    fn new(workbench: &WorkbenchManager) -> Self {
        let mut watch = Self {
            environment_rx: workbench.subscribe_environment(),
            snapshot_rx: None,
            seen: None,
        };
        watch.follow_current();
        watch
    }

    fn follow_current(&mut self) {
        self.snapshot_rx = self
            .environment_rx
            .borrow_and_update()
            .as_ref()
            .map(EnvironmentClient::subscribe);
        self.seen = None;
    }

    /// Waits for the next new connection; `false` once the workbench is gone. Cancel safe.
    async fn next(&mut self) -> bool {
        loop {
            if let Some(rx) = self.snapshot_rx.as_mut() {
                let generation = {
                    let snapshot = rx.borrow_and_update();
                    snapshot.connected.then_some(snapshot.generation)
                };
                if generation.is_some() && generation != self.seen {
                    self.seen = generation;
                    return true;
                }
            }
            let snapshot_changed = async {
                match self.snapshot_rx.as_mut() {
                    Some(rx) => rx.changed().await.is_ok(),
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                changed = self.environment_rx.changed() => {
                    if changed.is_err() {
                        return false;
                    }
                    self.follow_current();
                }
                open = snapshot_changed => {
                    if !open {
                        self.snapshot_rx = None;
                    }
                }
            }
        }
    }
}

fn project_vm(
    machine: &HandoffMachine,
    focus_reports_sent: u64,
    presence_reports_sent: u64,
    revision: u64,
) -> HandoffStateVm {
    let phase = machine.phase();
    let (focused_core_id, focused_terminal_id, focused_since_ms) = match phase.focus() {
        Some(f) => (
            Some(f.target.core_id.clone()),
            Some(f.target.terminal_id.clone()),
            f.since_ms,
        ),
        None => (None, None, 0),
    };
    let (handoff_active, handoff_terminal_id, handoff_title, handoff_left_at, handoff_expires_at) =
        match phase.entry() {
            Some(e) => (
                true,
                Some(e.terminal_id.clone()),
                e.title.clone(),
                e.left_at_ms,
                e.expires_at_ms,
            ),
            None => (false, None, String::new(), 0, 0),
        };
    HandoffStateVm {
        phase: phase.label().to_owned(),
        away: phase.is_away(),
        focused_core_id: focused_core_id.into(),
        focused_terminal_id: focused_terminal_id.into(),
        focused_since_ms,
        handoff_active,
        handoff_terminal_id: handoff_terminal_id.into(),
        handoff_title,
        handoff_left_at,
        handoff_expires_at,
        focus_reports_sent,
        presence_reports_sent,
        revision,
    }
}

fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

#[cfg(test)]
pub(crate) mod tests {
    use std::time::Duration;

    use sigo_environment_client::{
        CallError, ChannelError, CoreHealth, CorePowerEvent, CreateTerminalSpec,
        DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
        EnvironmentClientError, EnvironmentClientOptions, EnvironmentConnectionPort,
        EnvironmentConnector, HelloInfo, LayoutEditOutcome, LayoutSnapshot, RecordsStreamPort,
        TerminalStreamPriority, TransportTarget,
    };
    use sigo_types::time::SystemClock;
    use tokio::sync::mpsc;

    use super::*;
    use crate::power::PowerEvents;
    use crate::presence::{PresenceSample, ScreenLockEvent};
    use crate::state::ShellStore;
    use sigo_types::BoxFuture;

    /// One handoff RPC as the Host daemon received it.
    #[derive(Debug, Clone, PartialEq, Eq)]
    enum Report {
        Focus(Option<String>),
        Presence(bool),
    }

    /// Host daemon that records handoff reports, and that a test can restart.
    #[derive(Clone)]
    struct FakeDaemon {
        reports: mpsc::UnboundedSender<Report>,
        restart: watch::Sender<u64>,
    }

    impl FakeDaemon {
        fn descriptor() -> DaemonDescriptorInfo {
            DaemonDescriptorInfo {
                environment_id: "env-fake".parse().unwrap(),
                app_version: String::from("0.1.0"),
                pid: 100,
                started_at_ms: 1_000,
                host: String::from("cli"),
            }
        }
    }

    fn unsupported<T>() -> Result<T, EnvironmentClientError> {
        Err(CallError::unsupported("not used by handoff").into())
    }

    impl EnvironmentConnector for FakeDaemon {
        fn connect<'a>(
            &'a self,
            _target: &'a TransportTarget,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
            let connection: Box<dyn EnvironmentConnectionPort> = Box::new(self.clone());
            Box::pin(async move { Ok(connection) })
        }
    }

    impl EnvironmentConnectionPort for FakeDaemon {
        fn hello<'a>(
            &'a self,
            app_version: &'a str,
            features: &'a [String],
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
            let hello = HelloInfo {
                protocol_version: 1,
                app_version: app_version.to_owned(),
                features: features.to_vec(),
                daemon: Some(Self::descriptor()),
                degraded: vec![],
            };
            Box::pin(async move { Ok(hello) })
        }

        fn status(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
            Box::pin(async { unsupported() })
        }

        fn diagnostics(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
            Box::pin(async {
                Ok(DaemonDiagnostics {
                    daemon: None,
                    core_health: CoreHealth::Reachable,
                    degraded: vec![],
                })
            })
        }

        fn get_catalog(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
            Box::pin(async { unsupported() })
        }

        fn read_layout<'a>(
            &'a self,
            _core_id: &'a CoreId,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
            Box::pin(async { unsupported() })
        }

        fn create_terminal<'a>(
            &'a self,
            _core_id: &'a CoreId,
            _version: u64,
            _spec: CreateTerminalSpec,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
            Box::pin(async { unsupported() })
        }

        fn open_terminal_records_stream(
            &self,
            _priority: TerminalStreamPriority,
        ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
            unsupported()
        }

        fn report_handoff_focus(
            &self,
            target: Option<HandoffFocusTarget>,
            _since_ms: u64,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
            let _ = self.reports.send(Report::Focus(
                target.map(|target| target.terminal_id.to_string()),
            ));
            Box::pin(async { Ok(true) })
        }

        fn report_handoff_presence(
            &self,
            away: bool,
            _at_ms: u64,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
            let _ = self.reports.send(Report::Presence(away));
            Box::pin(async { Ok(true) })
        }

        fn close(&self) {}

        fn wait_closed(&self) -> BoxFuture<'_, Option<sigo_environment_client::ChannelClose>> {
            let mut restart = self.restart.subscribe();
            Box::pin(async move {
                let _ = restart.changed().await;
                Some(sigo_environment_client::ChannelClose::Lost(String::from(
                    "daemon restarted",
                )))
            })
        }
    }

    async fn connect(daemon: FakeDaemon) -> EnvironmentClient {
        EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: std::path::PathBuf::from("/nonexistent"),
            },
            Arc::new(daemon),
            Arc::new(SystemClock),
            EnvironmentClientOptions::default(),
        )
        .await
        .expect("fake daemon connects")
    }

    /// A connection to a Host daemon that serves no layout.
    pub(crate) async fn fake_environment() -> EnvironmentClient {
        connect(FakeDaemon {
            reports: mpsc::unbounded_channel().0,
            restart: watch::channel(0).0,
        })
        .await
    }

    struct Fixture {
        controller: HandoffController,
        workbench: WorkbenchManager,
        daemon: FakeDaemon,
        reports: mpsc::UnboundedReceiver<Report>,
        shutdown: CancellationToken,
    }

    impl Fixture {
        /// Controller whose workbench is connected to a [`FakeDaemon`].
        async fn connected() -> Self {
            let workbench = WorkbenchManager::new(ShellStore::new());
            let (tx, reports) = mpsc::unbounded_channel();
            let daemon = FakeDaemon {
                reports: tx,
                restart: watch::channel(0).0,
            };
            let env = connect(daemon.clone()).await;
            workbench.bind_environment(env);
            let layout = LayoutController::new(workbench.clone());
            Self {
                controller: HandoffController::new(workbench.clone(), layout),
                workbench,
                daemon,
                reports,
                shutdown: CancellationToken::new(),
            }
        }

        async fn next_report(&mut self) -> Report {
            tokio::time::timeout(Duration::from_secs(60), self.reports.recv())
                .await
                .expect("the Host daemon receives a report")
                .expect("the fake daemon is alive")
        }
    }

    /// Scripted system signals behind [`PresenceSources`].
    struct Signals {
        sample: Arc<Mutex<PresenceSample>>,
        lock: mpsc::UnboundedSender<ScreenLockEvent>,
        power: PowerEvents,
    }

    impl Signals {
        fn new(sample: PresenceSample) -> (Self, PresenceSources) {
            let sample = Arc::new(Mutex::new(sample));
            let (lock, screen_lock) = mpsc::unbounded_channel();
            let power = PowerEvents::new();
            let read = Arc::clone(&sample);
            let sources = PresenceSources {
                sample: Box::new(move || *read.lock().unwrap()),
                screen_lock,
                power: power.subscribe(),
            };
            let signals = Self {
                sample,
                lock,
                power,
            };
            (signals, sources)
        }

        fn set_sample(&self, sample: PresenceSample) {
            *self.sample.lock().unwrap() = sample;
        }
    }

    fn terminal(id: &str) -> HandoffTarget {
        HandoffTarget {
            core_id: CoreId::from_static("c1"),
            terminal_id: id.parse().unwrap(),
            title: String::from("handoff-probe"),
        }
    }

    #[tokio::test]
    async fn handoff_closing_the_window_clears_focus_so_a_later_lock_surfaces_nothing() {
        let mut fixture = Fixture::connected().await;
        let demand = fixture.workbench.window_demand();
        demand.set_open(true);
        let watch = tokio::spawn(
            fixture
                .controller
                .clone()
                .run_focus_watch(fixture.shutdown.clone()),
        );
        // The watch has seen the open window once it holds its work lease.
        while demand.snapshot().active_work.is_empty() {
            tokio::task::yield_now().await;
        }
        let dwelt_since = current_unix_ms() - HANDOFF_DWELL_MS - 1_000;
        let focused = fixture
            .controller
            .report_focus_async(Some(terminal("t7")), Some(dwelt_since))
            .await;
        assert_eq!(
            fixture.next_report().await,
            Report::Focus(Some(String::from("t7")))
        );

        demand.set_open(false);
        assert_eq!(fixture.next_report().await, Report::Focus(None));

        let locked = fixture.controller.lock_screen_async(None).await;
        assert_eq!(locked.focus_reports_sent, focused.focus_reports_sent + 1);
        assert!(locked.away);
        assert!(!locked.handoff_active);
        fixture.shutdown.cancel();
        watch.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn handoff_presence_watch_reports_each_flip_of_the_system_signals() {
        let mut fixture = Fixture::connected().await;
        // The window is closed: presence still has to reach the Host daemon.
        fixture.workbench.window_demand().set_open(false);
        let (signals, sources) = Signals::new(PresenceSample::Active);
        let watch = tokio::spawn(
            fixture
                .controller
                .clone()
                .run_presence_watch(sources, fixture.shutdown.clone()),
        );
        assert_eq!(fixture.next_report().await, Report::Focus(None));
        assert_eq!(fixture.next_report().await, Report::Presence(false));

        signals.lock.send(ScreenLockEvent::Locked).unwrap();
        assert_eq!(fixture.next_report().await, Report::Presence(true));
        signals.lock.send(ScreenLockEvent::Unlocked).unwrap();
        assert_eq!(fixture.next_report().await, Report::Presence(false));

        signals.power.publish(CorePowerEvent::Suspend);
        assert_eq!(fixture.next_report().await, Report::Presence(true));
        signals.power.publish(CorePowerEvent::Resume);
        assert_eq!(fixture.next_report().await, Report::Presence(false));

        signals.set_sample(PresenceSample::Idle);
        let changed_at = Instant::now();
        assert_eq!(fixture.next_report().await, Report::Presence(true));
        assert!(changed_at.elapsed() <= PRESENCE_POLL);
        signals.set_sample(PresenceSample::Active);
        assert_eq!(fixture.next_report().await, Report::Presence(false));

        fixture.shutdown.cancel();
        watch.await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn handoff_restarted_daemon_learns_focus_then_away_again() {
        let mut fixture = Fixture::connected().await;
        let dwelt_since = current_unix_ms() - HANDOFF_DWELL_MS - 1_000;
        let _ = fixture
            .controller
            .report_focus_async(Some(terminal("t7")), Some(dwelt_since))
            .await;
        let focus = Report::Focus(Some(String::from("t7")));
        assert_eq!(fixture.next_report().await, focus);
        let (signals, sources) = Signals::new(PresenceSample::Active);
        let watch = tokio::spawn(
            fixture
                .controller
                .clone()
                .run_presence_watch(sources, fixture.shutdown.clone()),
        );
        assert_eq!(fixture.next_report().await, focus);
        assert_eq!(fixture.next_report().await, Report::Presence(false));
        signals.lock.send(ScreenLockEvent::Locked).unwrap();
        assert_eq!(fixture.next_report().await, Report::Presence(true));

        fixture
            .daemon
            .restart
            .send_modify(|restarts| *restarts += 1);
        assert_eq!(fixture.next_report().await, focus);
        assert_eq!(fixture.next_report().await, Report::Presence(true));
        assert!(fixture.controller.snapshot().handoff_active);

        fixture.shutdown.cancel();
        watch.await.unwrap();
    }

    #[tokio::test]
    async fn handoff_controller_enforces_dwell_lock_unlock_and_remote_clear() {
        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let layout = LayoutController::new(wb.clone());
        let controller = HandoffController::new(wb, layout);

        let target = HandoffTarget {
            core_id: CoreId::from_static("c1"),
            terminal_id: TerminalId::from_static("t7"),
            title: String::from("handoff-probe"),
        };

        // Brief glance (2s < 30s) -> no handoff on lock.
        let _ = controller
            .report_focus_async(Some(target.clone()), Some(10_000))
            .await;
        let locked_brief = controller.lock_screen_async(Some(12_000)).await;
        assert!(locked_brief.away);
        assert!(!locked_brief.handoff_active);

        // Unlock, clear focus, reopen, dwell 31s -> handoff surfaces.
        let _ = controller.unlock_screen_async(Some(13_000)).await;
        let _ = controller.report_focus_async(None, Some(14_000)).await;
        let _ = controller
            .report_focus_async(Some(target), Some(20_000))
            .await;
        let surfaced = controller
            .lock_screen_async(Some(20_000 + HANDOFF_DWELL_MS + 1_000))
            .await;
        assert!(surfaced.handoff_active);
        assert_eq!(surfaced.handoff_terminal_id.as_str(), "t7");
        assert_eq!(
            surfaced.handoff_expires_at - surfaced.handoff_left_at,
            HANDOFF_TTL_MS
        );

        // Unlock clears handoff.
        let unlocked = controller.unlock_screen_async(Some(55_000)).await;
        assert!(!unlocked.handoff_active);
        assert!(!unlocked.away);

        // Relock resurfaces; remote open clears it.
        let relocked = controller.lock_screen_async(Some(56_000)).await;
        assert!(relocked.handoff_active);
        let cleared = controller
            .report_remote_opened(&CoreId::from_static("c1"), &TerminalId::from_static("t7"));
        assert!(!cleared.handoff_active);
        assert!(cleared.away);
    }
}
