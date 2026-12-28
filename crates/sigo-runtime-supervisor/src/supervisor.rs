//! On-demand Runtime host process supervisor actor, wake scheduler, and transparent prefix RPC
//! forwarder (ADR-0068, ADR-0072, ADR-0082).
//!
//! `RuntimeSupervisor` is a single-owner actor that owns the Runtime child process handle, backoff
//! state, idle/wake timers, the `RuntimeInternalService` session, and all in-flight forwarded
//! operations (tracked in an owned `JoinSet`). It deterministically escalates shutdown as
//! `Drain -> SIGTERM -> SIGKILL` and reaps the child before returning.

mod relay;
mod rpc;

use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::Instant;

use crate::{
    PreviewError, PreviewResult, RuntimeClient, State, StateStream, StateUpdate, TerminalLoan,
    WebhookResult,
};
use sigo_channel::session::MuxSession;
#[cfg(unix)]
use sigo_platform::process::{Signal, signal_process};
use sigo_rpc::{RpcClient, RpcError};

use sigo_host_state::HostActivity;
use sigo_types::id::{AttemptId, BotId};
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use tokio::process::Child;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::RuntimeSupervisorConfig;
use sigo_host_state::{DegradedCode, SupervisionRegistry, startup_retry_delay_ms_with_bounds};
use sigo_live_preview::LivePreviewBroker;

pub const RUNTIME_MODULE_NAME: &str = "runtime_host";
const RUNTIME_BOOT_TIMEOUT: Duration = Duration::from_secs(10);
/// A Runtime that lived this long did not crash because of its start.
const RUNTIME_STEADY_AFTER: Duration = Duration::from_mins(1);
const RUNTIME_IDLE_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
use crate::{RuntimeExitClass, classify_runtime_exit};
use crate::{RuntimeUnavailable, RuntimeWakeSource};

/// Binary-compatible service handle owned by the actor and cloned into scoped operation tasks.
#[derive(Clone)]
struct ActiveHandle {
    session: MuxSession,
    internal: RuntimeClient,
}

struct ActiveRuntime {
    generation: u64,
    pid: u32,
    child: RuntimeChild,
    session: MuxSession,
    internal: RuntimeClient,
    expected_exit: bool,
    started_at: Instant,
}

/// Owning handle for the Runtime child process (real OS child, or a deterministic in-process fake
/// used by virtual-time simulations).
enum RuntimeChild {
    Real(Child),
    #[cfg(test)]
    Fake(FakeChild),
}

impl RuntimeChild {
    async fn wait_code(&mut self) -> Option<i32> {
        match self {
            Self::Real(child) => child.wait().await.ok().and_then(|status| status.code()),
            #[cfg(test)]
            Self::Fake(child) => child.wait_code().await,
        }
    }

    fn has_exited(&mut self) -> bool {
        match self {
            Self::Real(child) => matches!(child.try_wait(), Ok(Some(_))),
            #[cfg(test)]
            Self::Fake(child) => *child.killed.lock_unpoisoned(),
        }
    }

    fn signal(&mut self, pid: u32, signal: Signal) {
        match self {
            Self::Real(_) => {
                #[cfg(unix)]
                let _ = signal_process(pid, signal);
            }
            #[cfg(test)]
            Self::Fake(child) => child.signal(signal),
        }
    }

    fn start_kill(&mut self) {
        match self {
            Self::Real(child) => {
                let _ = child.start_kill();
            }
            #[cfg(test)]
            Self::Fake(child) => child.signal(Signal::Kill),
        }
    }
}

#[cfg(test)]
struct FakeChild {
    exits_after: Option<Duration>,
    exit_on_term: bool,
    killed: Arc<Mutex<bool>>,
    signals: Arc<Mutex<Vec<Signal>>>,
    notify: Arc<tokio::sync::Notify>,
}

#[cfg(test)]
impl FakeChild {
    fn new(exits_after: Option<Duration>, exit_on_term: bool) -> Self {
        Self {
            exits_after,
            exit_on_term,
            killed: Arc::new(Mutex::new(false)),
            signals: Arc::new(Mutex::new(Vec::new())),
            notify: Arc::new(tokio::sync::Notify::new()),
        }
    }

    fn signal(&mut self, signal: Signal) {
        self.signals.lock_unpoisoned().push(signal);
        if signal == Signal::Kill || (signal == Signal::Terminate && self.exit_on_term) {
            *self.killed.lock_unpoisoned() = true;
            self.notify.notify_waiters();
        }
    }

    async fn wait_code(&mut self) -> Option<i32> {
        if let Some(delay) = self.exits_after {
            tokio::select! {
                () = tokio::time::sleep(delay) => return Some(0),
                () = wait_fake_killed(&self.killed, &self.notify) => return Some(0),
            }
        }
        wait_fake_killed(&self.killed, &self.notify).await;
        Some(0)
    }
}

#[cfg(test)]
async fn wait_fake_killed(killed: &Arc<Mutex<bool>>, notify: &Arc<tokio::sync::Notify>) {
    loop {
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if *killed.lock_unpoisoned() {
            return;
        }
        notified.await;
    }
}

impl ActiveRuntime {
    fn handle(&self) -> ActiveHandle {
        ActiveHandle {
            session: self.session.clone(),
            internal: self.internal.clone(),
        }
    }
}

enum ActorEvent {
    Command(Option<Command>),
    OpDone(Option<Result<OperationCompletion, tokio::task::JoinError>>),
    StateUpdate(Option<Result<Option<StateUpdate>, RpcError>>),
    ChildExit(u64, u32, Option<i32>),
    Timer,
}

struct ActorState {
    active: Option<ActiveRuntime>,
    watch_stream: Option<StateStream>,
    consecutive_failures: u32,
    retry_not_before_ms: Option<i64>,
    /// Crashes since a Runtime ran steadily. A start that succeeds does not end the row: work that
    /// crashes the Runtime each time must not start it again without a pause.
    crashes_in_a_row: u32,
    idle_deadline: Option<Instant>,
    wake_deadline: Option<Instant>,
    in_flight: usize,
    shutting_down: bool,
}

struct RuntimeSupervisorActor {
    config: RuntimeSupervisorConfig,
    supervision: SupervisionRegistry,
    bots_changed: Arc<tokio::sync::Notify>,
    state_tx: watch::Sender<Option<State>>,
    active_pid: Arc<AtomicU32>,
    running_tx: watch::Sender<bool>,
    activity_tx: watch::Sender<HostActivity>,
    commands_rx: mpsc::Receiver<Command>,
    ops: JoinSet<OperationCompletion>,
    host_requests: TaskTracker,
    workspace: Option<Arc<dyn crate::WorkspaceWorkPort>>,
    shutdown: CancellationToken,
    state: ActorState,
    drain_timeout: Duration,
    sigterm_grace: Duration,
}

async fn wait_child(active: &mut Option<ActiveRuntime>) -> (u64, u32, Option<i32>) {
    match active {
        Some(runtime) => {
            let code = runtime.child.wait_code().await;
            (runtime.generation, runtime.pid, code)
        }
        None => std::future::pending().await,
    }
}

async fn next_state_update(
    stream: &mut Option<StateStream>,
) -> Option<Result<Option<StateUpdate>, RpcError>> {
    match stream {
        Some(stream) => Some(stream.recv().await),
        None => std::future::pending().await,
    }
}

impl RuntimeSupervisorActor {
    fn new(
        config: RuntimeSupervisorConfig,
        supervision: SupervisionRegistry,
        bots_changed: Arc<tokio::sync::Notify>,
        state_tx: watch::Sender<Option<State>>,
        activity_tx: watch::Sender<HostActivity>,
        commands_rx: mpsc::Receiver<Command>,
        shutdown: CancellationToken,
    ) -> Self {
        Self {
            config,
            supervision,
            bots_changed,
            state_tx,
            active_pid: Arc::new(AtomicU32::new(0)),
            running_tx: watch::Sender::new(false),
            activity_tx,
            commands_rx,
            ops: JoinSet::new(),
            host_requests: TaskTracker::new(),
            workspace: None,
            shutdown,
            drain_timeout: crate::drain_timeout(),
            sigterm_grace: crate::sigterm_grace(),
            state: ActorState {
                active: None,
                watch_stream: None,
                consecutive_failures: 0,
                retry_not_before_ms: None,
                crashes_in_a_row: 0,
                idle_deadline: None,
                wake_deadline: None,
                in_flight: 0,
                shutting_down: false,
            },
        }
    }

    async fn run(mut self) {
        loop {
            self.publish_activity();
            let deadline = match (self.state.idle_deadline, self.state.wake_deadline) {
                (Some(idle), Some(wake)) => Some(idle.min(wake)),
                (Some(idle), None) => Some(idle),
                (None, Some(wake)) => Some(wake),
                (None, None) => None,
            };
            let timer = async move {
                match deadline {
                    Some(deadline) => {
                        tokio::time::sleep_until(deadline).await;
                    }
                    None => std::future::pending::<()>().await,
                }
            };
            let ops_nonempty = !self.ops.is_empty();
            let event = tokio::select! {
                biased;
                command = self.commands_rx.recv() => ActorEvent::Command(command),
                completed = self.ops.join_next(), if ops_nonempty => ActorEvent::OpDone(completed),
                update = next_state_update(&mut self.state.watch_stream) => ActorEvent::StateUpdate(update),
                (generation, pid, code) = wait_child(&mut self.state.active) => {
                    ActorEvent::ChildExit(generation, pid, code)
                }
                () = timer => ActorEvent::Timer,
            };

            let exit = match event {
                ActorEvent::Command(None) => {
                    self.shutdown_after_channel_drop().await;
                    true
                }
                ActorEvent::Command(Some(command)) => self.handle_command(command).await,
                ActorEvent::OpDone(completed) => {
                    self.handle_op_done(completed.as_ref());
                    false
                }
                ActorEvent::StateUpdate(update) => {
                    self.handle_state_update(update);
                    false
                }
                ActorEvent::ChildExit(generation, pid, code) => {
                    self.handle_child_exit(generation, pid, code);
                    false
                }
                ActorEvent::Timer => {
                    self.handle_timer().await;
                    false
                }
            };
            if exit {
                break;
            }
        }
        self.ops.abort_all();
        while self.ops.join_next().await.is_some() {}
        self.host_requests.close();
        self.host_requests.wait().await;
    }

    /// A turn runs in the Runtime process, so without a process there is no turn.
    fn publish_activity(&self) {
        let turn_running = self.state.active.is_some()
            && self
                .state_tx
                .borrow()
                .as_ref()
                .is_some_and(State::turn_running);
        let activity = if turn_running {
            HostActivity::BotTurnRunning
        } else {
            HostActivity::Idle
        };
        self.activity_tx
            .send_if_modified(|current| std::mem::replace(current, activity) != activity);
        let running = self.state.active.is_some();
        self.running_tx
            .send_if_modified(|current| std::mem::replace(current, running) != running);
    }

    async fn shutdown_after_channel_drop(&mut self) {
        self.state.shutting_down = true;
        self.state.idle_deadline = None;
        self.state.wake_deadline = None;
        self.state.watch_stream = None;
        if let Some(active) = self.state.active.take() {
            self.active_pid.store(0, Ordering::Release);
            self.stop_runtime_escalating(active, "Host daemon dropped")
                .await;
        }
    }

    async fn handle_command(&mut self, command: Command) -> bool {
        match command {
            Command::FlushSnapshots { reply } => {
                if let Some(active) = &self.state.active {
                    active.internal.flush_snapshots().await;
                }
                let _ = reply.send(());
                false
            }
            Command::Call(call) => {
                let active = match self.ensure_active(call.wake_source()).await {
                    Ok(active) => active,
                    Err(error) => {
                        call.refuse(error).await;
                        return false;
                    }
                };
                self.begin_operation();
                self.ops
                    .spawn(call.execute(active.internal, active.session));
                false
            }
            Command::ReconcileStartup => {
                self.reload_snapshot_from_disk();
                self.apply_wake_from_snapshot();
                if self.has_unfinished_work() && !self.state.shutting_down {
                    self.trigger_background_wake(RuntimeWakeSource::Schedule)
                        .await;
                }
                false
            }
            Command::Shutdown { reply } => {
                self.state.shutting_down = true;
                self.state.idle_deadline = None;
                self.state.wake_deadline = None;
                self.state.watch_stream = None;
                if let Some(active) = self.state.active.take() {
                    self.active_pid.store(0, Ordering::Release);
                    self.stop_runtime_escalating(active, "Host daemon shutting down")
                        .await;
                }
                let _ = reply.send(());
                true
            }
        }
    }

    fn begin_operation(&mut self) {
        self.state.in_flight = self.state.in_flight.saturating_add(1);
        self.state.idle_deadline = None;
    }

    fn finish_operation(&mut self) {
        self.state.in_flight = self.state.in_flight.saturating_sub(1);
        self.arm_idle_timer_if_needed();
    }

    fn arm_idle_timer_if_needed(&mut self) {
        if self.state.shutting_down || self.state.active.is_none() || self.state.in_flight > 0 {
            self.state.idle_deadline = None;
            return;
        }
        if self.state.idle_deadline.is_none() {
            self.state.idle_deadline = Some(Instant::now() + self.config.idle_timeout);
        }
    }

    fn apply_wake_target(&mut self, wake_at_ms: Option<i64>) {
        if self.state.shutting_down {
            self.state.wake_deadline = None;
            return;
        }
        match wake_at_ms {
            Some(target_ms) => {
                let now = SystemClock.now().0;
                let delay_ms = u64::try_from(target_ms.saturating_sub(now)).unwrap_or(0);
                self.state.wake_deadline = Some(Instant::now() + Duration::from_millis(delay_ms));
            }
            None => self.state.wake_deadline = None,
        }
    }

    /// Whether the last Runtime left work that must go on without anybody asking for it.
    fn has_unfinished_work(&self) -> bool {
        sigo_host_state::has_unfinished_attempts(&self.config.state_dir)
            || self.state_tx.borrow().as_ref().is_some_and(State::wake_now)
    }

    /// Wakes the Runtime once the backoff is over: at once after one crash, later after several in a
    /// row.
    fn wake_after_backoff(&mut self) {
        let pause_ms = startup_retry_delay_ms_with_bounds(
            self.state.crashes_in_a_row,
            self.config.retry_base_ms,
            self.config.retry_max_ms,
        );
        let paused = SystemClock.now().0.saturating_add_unsigned(pause_ms);
        let not_before = self.state.retry_not_before_ms.unwrap_or(paused);
        self.apply_wake_target(Some(paused.max(not_before)));
    }

    fn apply_wake_from_snapshot(&mut self) {
        let target = self.state_tx.borrow().as_ref().and_then(State::next_wake);
        self.apply_wake_target(target);
    }

    fn reload_snapshot_from_disk(&mut self) {
        if let Some(snapshot) = State::read(&self.config.state_dir) {
            self.state_tx.send_replace(Some(snapshot));
        }
    }

    fn handle_state_update(&mut self, update: Option<Result<Option<StateUpdate>, RpcError>>) {
        match update {
            Some(Ok(Some(update))) => {
                self.state_tx.send_modify(|snapshot| {
                    *snapshot = Some(State::merge(snapshot.take(), &update));
                });
                self.apply_wake_from_snapshot();
                self.bots_changed.notify_one();
            }
            Some(Ok(None) | Err(_)) => {
                self.state.watch_stream = None;
            }
            None => {}
        }
    }

    fn handle_op_done(
        &mut self,
        completed: Option<&Result<OperationCompletion, tokio::task::JoinError>>,
    ) {
        let Some(Ok(completion)) = completed else {
            self.finish_operation();
            return;
        };
        if let Some(next_wake) = completion {
            self.apply_wake_target(*next_wake);
            self.bots_changed.notify_one();
        }
        self.finish_operation();
    }

    fn handle_child_exit(&mut self, generation: u64, pid: u32, exit_code: Option<i32>) {
        let Some(runtime) = self.state.active.as_ref() else {
            return;
        };
        if runtime.generation != generation {
            return;
        }
        let Some(runtime) = self.state.active.take() else {
            return;
        };
        self.active_pid.store(0, Ordering::Release);
        self.state.watch_stream = None;
        self.state.idle_deadline = None;
        runtime.session.close("runtime process exited");
        let exit_class = classify_runtime_exit(runtime.expected_exit, exit_code);
        self.handle_runtime_exit(generation, pid, exit_class, exit_code);
        let steady = runtime.started_at.elapsed() >= RUNTIME_STEADY_AFTER;
        if steady || exit_class == RuntimeExitClass::CleanIdle {
            self.state.crashes_in_a_row = 0;
        }
        if exit_class != RuntimeExitClass::CleanIdle {
            self.state.crashes_in_a_row = self.state.crashes_in_a_row.saturating_add(1);
            if self.has_unfinished_work() {
                self.wake_after_backoff();
            }
        }
        self.bots_changed.notify_one();
    }

    async fn handle_timer(&mut self) {
        let now = Instant::now();
        let wake_due = self
            .state
            .wake_deadline
            .is_some_and(|deadline| deadline <= now);
        if wake_due {
            self.state.wake_deadline = None;
            if !self.state.shutting_down {
                self.trigger_background_wake(RuntimeWakeSource::Schedule)
                    .await;
            }
            return;
        }
        let idle_due = self
            .state
            .idle_deadline
            .is_some_and(|deadline| deadline <= now);
        if idle_due {
            self.state.idle_deadline = None;
            self.try_idle_exit().await;
        }
    }

    async fn trigger_background_wake(&mut self, source: RuntimeWakeSource) {
        let Ok(active) = self.ensure_active(source).await else {
            // Nobody waits for an error here, so what was due must not be forgotten.
            self.wake_after_backoff();
            return;
        };
        self.begin_operation();
        self.ops.spawn(async move {
            let _ = active.internal.wake(source, None, 5_000).await;
            None
        });
    }

    async fn try_idle_exit(&mut self) {
        if self.state.active.is_none() || self.state.in_flight > 0 || self.state.shutting_down {
            return;
        }
        let Some(active) = self.state.active.as_ref().map(ActiveRuntime::handle) else {
            return;
        };
        let check = active
            .internal
            .idle_check(u64::try_from(RUNTIME_IDLE_CHECK_TIMEOUT.as_millis()).unwrap_or(u64::MAX))
            .await;
        if let Some(ref info) = check {
            self.apply_wake_target(info.next_wake_at_ms);
            if !info.idle || self.state.in_flight > 0 {
                self.arm_idle_timer_if_needed();
                return;
            }
        }
        let Some(runtime) = self.state.active.take() else {
            return;
        };
        let pid = runtime.pid;
        self.active_pid.store(0, Ordering::Release);
        self.state.watch_stream = None;
        self.state.idle_deadline = None;
        self.stop_runtime_escalating(runtime, "idle exit").await;
        crate::emit_runtime_lifecycle_notice(&format!("Runtime worker idle; stopped (pid {pid})."));
        tracing::info!(pid, "Runtime worker idle; stopped (pid {pid}).");
    }

    async fn stop_runtime_escalating(&mut self, runtime: ActiveRuntime, reason: &str) {
        let ActiveRuntime {
            pid,
            mut child,
            session,
            internal,
            ..
        } = runtime;
        let drain_timeout = self.drain_timeout;
        let grace = self.sigterm_grace;
        let drain_deadline = Instant::now() + drain_timeout;

        let drain_future =
            internal.drain(u64::try_from(drain_timeout.as_millis()).unwrap_or(u64::MAX));
        tokio::pin!(drain_future);
        let mut child_reaped = false;
        tokio::select! {
            biased;
            () = &mut drain_future => {}
            outcome = tokio::time::timeout_at(drain_deadline, child.wait_code()) => {
                child_reaped = matches!(outcome, Ok(Some(_)));
            }
        }
        if !child_reaped {
            let remaining = drain_deadline.saturating_duration_since(Instant::now());
            if !remaining.is_zero()
                && let Ok(Some(_)) = tokio::time::timeout(remaining, child.wait_code()).await
            {
                child_reaped = true;
            }
        }
        if !child_reaped {
            tracing::warn!(pid, reason, "Runtime ignored Drain; sending SIGTERM");
            child.signal(pid, Signal::Terminate);
            let grace_deadline = Instant::now() + grace;
            if let Ok(Some(_)) = tokio::time::timeout_at(grace_deadline, child.wait_code()).await {
                child_reaped = true;
            }
        }
        if !child_reaped {
            tracing::warn!(pid, reason, "Runtime ignored SIGTERM; sending SIGKILL");
            child.signal(pid, Signal::Kill);
            if tokio::time::timeout(Duration::from_secs(5), child.wait_code())
                .await
                .is_err()
            {
                child.start_kill();
                let _ = child.wait_code().await;
            }
        }
        session.close(reason);
    }

    async fn ensure_active(
        &mut self,
        _source: RuntimeWakeSource,
    ) -> Result<ActiveHandle, RuntimeUnavailable> {
        if self.state.shutting_down {
            return Err(RuntimeUnavailable::Unavailable {
                message: "Host daemon is shutting down.".to_owned(),
                retry_after_ms: None,
            });
        }
        if let Some(runtime) = &mut self.state.active {
            if !runtime.child.has_exited() {
                return Ok(runtime.handle());
            }
            // A request can arrive before the event loop hears of the exit. It goes to the next Runtime.
            let (generation, pid) = (runtime.generation, runtime.pid);
            let exit_code = runtime.child.wait_code().await;
            self.handle_child_exit(generation, pid, exit_code);
        }
        let now = SystemClock.now().0;
        if let Some(not_before) = self.state.retry_not_before_ms
            && now < not_before
        {
            let remaining = not_before.abs_diff(now);
            return Err(RuntimeUnavailable::Unavailable {
                message: format!(
                    "Runtime is backing off after {} consecutive failure(s). Retry in {} ms.",
                    self.state.consecutive_failures, remaining
                ),
                retry_after_ms: Some(remaining),
            });
        }
        self.spawn_runtime_locked().await
    }

    #[cfg(unix)]
    async fn spawn_runtime_locked(&mut self) -> Result<ActiveHandle, RuntimeUnavailable> {
        // The Runtime writes the Environment ID into its rows. While the store that holds the ID
        // has migration drift, a stand-in ID would split those rows, so the Runtime stays down.
        let snapshot = sigo_environment_store::EnvironmentStore::new(&self.config.state_dir)
            .read_link_snapshot()
            .await;
        if let Err(err) = &snapshot
            && let Some(drift) = err.migration_drift()
        {
            return Err(RuntimeUnavailable::Refused(drift.clone().into()));
        }
        let snapshot = snapshot.ok().flatten();
        let environment_id = snapshot.map_or_else(
            || self.config.fallback_environment_id.clone(),
            |snapshot| snapshot.environment_id,
        );
        let (child, session) = crate::launch(&self.config, &environment_id)
            .map_err(|error| self.record_failure(error.to_string(), false))?;
        let pid = child.id().unwrap_or(0);
        let mut child = RuntimeChild::Real(child);
        self.host_requests.spawn(crate::serve_runtime_requests(
            session.clone(),
            self.config.state_dir.clone(),
            self.shutdown.child_token(),
            self.workspace.clone(),
        ));
        let internal = RuntimeClient::new(RpcClient::for_routed_session(session.clone()));

        let boot_ok = internal.wake_on_boot(RUNTIME_BOOT_TIMEOUT).await;
        if !boot_ok {
            session.close("runtime boot failed");
            if pid > 0 {
                child.signal(pid, Signal::Kill);
            }
            let status = tokio::time::timeout(Duration::from_secs(2), child.wait_code())
                .await
                .ok()
                .flatten();
            let fatal = status == Some(2);
            return Err(self.record_failure(
                format!("Runtime process (pid {pid}) failed to become ready (exit: {status:?})."),
                fatal,
            ));
        }

        let watch_stream = internal.watch().await;

        let generation = self
            .state
            .active
            .as_ref()
            .map_or(1, |runtime| runtime.generation.saturating_add(1));
        self.active_pid.store(pid, Ordering::Release);
        let runtime = ActiveRuntime {
            generation,
            pid,
            child,
            session,
            internal,
            expected_exit: false,
            started_at: Instant::now(),
        };
        let handle = runtime.handle();
        // The previous process took its turn with it. This one reports its own state first.
        self.state_tx.send_if_modified(|state| {
            let Some(snapshot) = state.as_mut().filter(|snapshot| snapshot.turn_running()) else {
                return false;
            };
            snapshot.reset_turn();
            true
        });
        self.state.active = Some(runtime);
        self.state.watch_stream = watch_stream;
        self.state.consecutive_failures = 0;
        self.state.retry_not_before_ms = None;
        self.supervision.recover(RUNTIME_MODULE_NAME);
        crate::emit_runtime_lifecycle_notice(&format!("Runtime process active (pid {pid})."));
        tracing::info!(pid, "Runtime process active (pid {pid}).");
        Ok(handle)
    }

    #[cfg(not(unix))]
    async fn spawn_runtime_locked(&mut self) -> Result<ActiveHandle, RuntimeUnavailable> {
        Err(self.record_failure("On-demand Runtime requires Unix socketpairs.", true))
    }

    fn handle_runtime_exit(
        &mut self,
        generation: u64,
        pid: u32,
        exit_class: RuntimeExitClass,
        exit_code: Option<i32>,
    ) {
        let _ = generation;
        if self.state.shutting_down {
            return;
        }
        match exit_class {
            RuntimeExitClass::CleanIdle => {
                self.state.consecutive_failures = 0;
                self.state.retry_not_before_ms = None;
                self.supervision.recover(RUNTIME_MODULE_NAME);
            }
            RuntimeExitClass::FatalConfig => {
                self.state.consecutive_failures = self.state.consecutive_failures.saturating_add(1);
                let delay_ms = self.config.retry_max_ms;
                self.state.retry_not_before_ms =
                    Some(SystemClock.now().0.saturating_add_unsigned(delay_ms));
                self.supervision.degrade(
                    RUNTIME_MODULE_NAME,
                    DegradedCode::RuntimeUnavailable,
                    format!(
                        "Runtime process (pid {pid}) exited with configuration error (code 2)."
                    ),
                    "sigo daemon logs",
                );
            }
            RuntimeExitClass::Crash => {
                self.state.consecutive_failures = self.state.consecutive_failures.saturating_add(1);
                let failures = self.state.consecutive_failures;
                let delay_ms = startup_retry_delay_ms_with_bounds(
                    failures,
                    self.config.retry_base_ms,
                    self.config.retry_max_ms,
                );
                self.state.retry_not_before_ms =
                    (delay_ms > 0).then(|| SystemClock.now().0.saturating_add_unsigned(delay_ms));
                self.supervision.degrade(
                    RUNTIME_MODULE_NAME,
                    DegradedCode::RuntimeUnavailable,
                    format!(
                        "Runtime process (pid {pid}) exited unexpectedly (code: {exit_code:?}, consecutive failures: {failures})."
                    ),
                    "sigo doctor",
                );
                crate::emit_runtime_lifecycle_notice(&format!(
                    "Runtime worker exited (pid {pid})."
                ));
                tracing::warn!(
                    pid,
                    exit_code = ?exit_code,
                    consecutive_failures = failures,
                    retry_delay_ms = delay_ms,
                    "Runtime process crashed; resident daemon unaffected"
                );
            }
        }
    }

    fn record_failure(&mut self, message: String, fatal: bool) -> RuntimeUnavailable {
        self.state.consecutive_failures = self.state.consecutive_failures.saturating_add(1);
        let failures = self.state.consecutive_failures;
        let delay_ms = if fatal {
            self.config.retry_max_ms
        } else {
            startup_retry_delay_ms_with_bounds(
                failures,
                self.config.retry_base_ms,
                self.config.retry_max_ms,
            )
        };
        if delay_ms > 0 {
            self.state.retry_not_before_ms =
                Some(SystemClock.now().0.saturating_add_unsigned(delay_ms));
        }
        self.supervision.degrade(
            RUNTIME_MODULE_NAME,
            DegradedCode::RuntimeUnavailable,
            message.clone(),
            "sigo daemon logs",
        );
        RuntimeUnavailable::Unavailable {
            message,
            retry_after_ms: (delay_ms > 0).then_some(delay_ms),
        }
    }
}

use crate::rpc::first_bot::FirstBotAnswers;
use crate::{Call, Command, OperationCompletion};

struct SupervisorShared {
    state_dir: PathBuf,
    live_preview: LivePreviewBroker,
    bots_changed: Arc<tokio::sync::Notify>,
    active_pid: Arc<AtomicU32>,
    running_rx: watch::Receiver<bool>,
    first_bot: FirstBotAnswers,
    supervision: SupervisionRegistry,
    activity_rx: watch::Receiver<HostActivity>,
    state_rx: watch::Receiver<Option<State>>,
    commands_tx: mpsc::Sender<Command>,
    pending_actor: Mutex<Option<RuntimeSupervisorActor>>,
    tracker: TaskTracker,
    started: AtomicBool,
}

/// On-demand Runtime process supervisor shared by the Host daemon RPC and Relay servers.
#[derive(Clone)]
pub struct RuntimeSupervisor {
    inner: Arc<SupervisorShared>,
}

impl RuntimeSupervisor {
    #[cfg(any(test, feature = "test-support"))]
    pub fn new(config: RuntimeSupervisorConfig, supervision: SupervisionRegistry) -> Self {
        Self::build(config, supervision, None, CancellationToken::new(), None)
    }

    /// Like [`Self::new`] with a stand-in for the look at the coding plans.
    #[cfg(test)]
    pub(crate) fn with_plan_probe(
        config: RuntimeSupervisorConfig,
        supervision: SupervisionRegistry,
        probe: crate::rpc::first_bot::Probe,
    ) -> Self {
        let mut supervisor = Self::new(config, supervision);
        if let Some(inner) = Arc::get_mut(&mut supervisor.inner) {
            inner.first_bot.set_probe(probe);
        }
        supervisor
    }

    /// Builds a supervisor whose Live Preview broker validates device trust against `access`.
    pub fn with_live_preview_access(
        config: RuntimeSupervisorConfig,
        supervision: SupervisionRegistry,
        access: sigo_access::AccessManager,
        shutdown: CancellationToken,
        workspace: Arc<dyn crate::WorkspaceWorkPort>,
    ) -> Self {
        Self::build(config, supervision, Some(access), shutdown, Some(workspace))
    }

    fn build(
        config: RuntimeSupervisorConfig,
        supervision: SupervisionRegistry,
        live_preview_access: Option<sigo_access::AccessManager>,
        shutdown: CancellationToken,
        workspace: Option<Arc<dyn crate::WorkspaceWorkPort>>,
    ) -> Self {
        let state_dir = config.state_dir.clone();
        let first_bot = FirstBotAnswers::new(&state_dir, config.fallback_environment_id.clone());
        // The actor is the sole writer. Subscribers see the latest state, even if
        // several updates arrive before they read it.
        let (state_tx, state_rx) = watch::channel(State::read(&state_dir));
        let bots_changed = Arc::new(tokio::sync::Notify::new());
        // Commands carry replies and forwarded streams. Backpressure preserves
        // order and prevents a slow Runtime from accumulating pending calls.
        let (commands_tx, commands_rx) = mpsc::channel(64);
        let (activity_tx, activity_rx) = watch::channel(HostActivity::Idle);
        let mut actor = RuntimeSupervisorActor::new(
            config,
            supervision.clone(),
            Arc::clone(&bots_changed),
            state_tx,
            activity_tx,
            commands_rx,
            shutdown,
        );
        actor.workspace = workspace;
        let inner = Arc::new(SupervisorShared {
            state_dir,
            live_preview: match live_preview_access {
                Some(access) => LivePreviewBroker::with_access(access),
                None => LivePreviewBroker::new(),
            },
            bots_changed,
            active_pid: Arc::clone(&actor.active_pid),
            running_rx: actor.running_tx.subscribe(),
            first_bot,
            supervision,
            activity_rx,
            state_rx,
            commands_tx,
            pending_actor: Mutex::new(Some(actor)),
            tracker: TaskTracker::new(),
            started: AtomicBool::new(false),
        });
        let supervisor = Self { inner };
        supervisor.ensure_actor_started();
        supervisor
    }

    fn ensure_actor_started(&self) {
        if self.inner.started.load(Ordering::Acquire) {
            return;
        }
        if tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let actor = self.inner.pending_actor.lock_unpoisoned().take();
        if let Some(actor) = actor {
            self.inner.tracker.spawn(actor.run());
            self.inner.started.store(true, Ordering::Release);
        }
    }

    /// Returns the Host daemon's lazily-started Live Preview broker.
    fn state_dir(&self) -> &Path {
        &self.inner.state_dir
    }

    pub fn live_preview(&self) -> &LivePreviewBroker {
        &self.inner.live_preview
    }

    pub fn bot_push(&self) -> sigo_notifications::BotPushFeed {
        let supervisor = self.clone();
        sigo_notifications::BotPushFeed {
            source: State::bot_push_source(move || supervisor.runtime_state()),
            changed: Arc::clone(&self.inner.bots_changed),
        }
    }

    /// The Lent terminals, as the Runtime last reported them.
    pub fn loans(&self) -> Vec<TerminalLoan> {
        self.runtime_state()
            .map(|state| state.loans())
            .unwrap_or_default()
    }

    /// Latest Runtime state snapshot from the WatchRuntimeState push cache or the on-disk file.
    fn runtime_state(&self) -> Option<State> {
        let snapshot = self.inner.state_rx.borrow().clone();
        snapshot.or_else(|| State::read(&self.inner.state_dir))
    }

    /// Flushes E2E-encrypted Bot snapshots if `sigo-runtime` is ALREADY running.
    async fn flush_snapshots_if_active(&self) {
        if self.active_pid().is_none() {
            return;
        }
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .inner
            .commands_tx
            .send(Command::FlushSnapshots { reply: reply_tx })
            .await
            .is_err()
        {
            return;
        }
        let _ = reply_rx.await;
    }

    /// Reconciles durable Runtime demand at daemon startup without spawning Runtime when unused.
    pub async fn reconcile_startup_demand(&self) {
        self.ensure_actor_started();
        let _ = self.inner.commands_tx.send(Command::ReconcileStartup).await;
    }

    /// Returns the PID of the currently running Runtime child process, or `None` when idle.
    pub fn active_pid(&self) -> Option<u32> {
        let pid = self.inner.active_pid.load(Ordering::Acquire);
        (pid != 0).then_some(pid)
    }

    /// Whether a planned stop of the Host daemon would interrupt a Bot turn (ADR-0101).
    pub fn activity(&self) -> watch::Receiver<HostActivity> {
        self.inner.activity_rx.clone()
    }

    /// Returns the earliest scheduled future wake timestamp (epoch ms) without spawning Runtime.
    fn next_wake_at(&self) -> Option<i64> {
        self.runtime_state()
            .and_then(|snapshot| snapshot.next_wake())
    }

    async fn send_command<T>(
        &self,
        build: impl FnOnce(oneshot::Sender<T>) -> Command,
    ) -> Option<T> {
        self.ensure_actor_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        self.inner.commands_tx.send(build(reply_tx)).await.ok()?;
        reply_rx.await.ok()
    }

    fn stopped_error() -> RuntimeUnavailable {
        RuntimeUnavailable::Unavailable {
            message: "Runtime supervisor is stopped.".to_owned(),
            retry_after_ms: None,
        }
    }

    /// Wakes the Runtime for `source`. The snapshot key rotation uses it directly; other wakes go
    /// through the typed operations below.
    pub async fn wake(
        &self,
        source: RuntimeWakeSource,
        detail: Option<String>,
    ) -> Result<(), RuntimeUnavailable> {
        self.send_command(|reply| {
            Command::Call(Call::Wake {
                source,
                detail,
                reply,
            })
        })
        .await
        .unwrap_or_else(|| Err(Self::stopped_error()))
        .map(|_| ())
    }

    /// Wakes Runtime (if stopped) and delivers a Relay `webhook:deliver` JSON payload.
    async fn deliver_relay_webhook(
        &self,
        delivery_json: &str,
    ) -> Result<WebhookResult, RuntimeUnavailable> {
        let delivery_json = delivery_json.to_owned();
        self.send_command(|reply| {
            Command::Call(Call::DeliverWebhook {
                delivery_json,
                reply,
            })
        })
        .await
        .unwrap_or_else(|| Err(Self::stopped_error()))
    }

    /// Wakes Runtime (if stopped) on Relay reconnect to register unsynced webhook routes.
    async fn sync_relay_webhooks(&self) -> Result<Option<i64>, RuntimeUnavailable> {
        self.send_command(|reply| Command::Call(Call::SyncRelayWebhooks { reply }))
            .await
            .unwrap_or_else(|| Err(Self::stopped_error()))
    }

    /// Wakes Runtime (if stopped) to look up the preview of a result before a Live Preview grant.
    pub(crate) async fn prepare_live_preview(
        &self,
        bot_id: &BotId,
        attempt_id: &AttemptId,
        wake: bool,
    ) -> Result<PreviewResult, PreviewError> {
        self.send_command(|reply| {
            Command::Call(Call::PrepareLivePreview {
                bot_id: bot_id.clone(),
                attempt_id: attempt_id.clone(),
                wake,
                reply,
            })
        })
        .await
        .unwrap_or_else(|| Err(Self::stopped_error().into()))
    }

    /// Gracefully drains and stops the active Runtime process (if any) and cancels timers.
    pub async fn shutdown(&self) {
        self.inner.live_preview.close().await;
        self.ensure_actor_started();
        let (reply_tx, reply_rx) = oneshot::channel();
        if let Ok(()) = self
            .inner
            .commands_tx
            .send(Command::Shutdown { reply: reply_tx })
            .await
        {
            let _ = reply_rx.await;
            self.inner.tracker.close();
            let _ = tokio::time::timeout(Duration::from_secs(15), self.inner.tracker.wait()).await;
        } else {
            self.inner.tracker.close();
            let () = self.inner.tracker.wait().await;
        }
    }
}

#[cfg(test)]
mod tests;
