//! Bot Tasks, Delegation, Policy, Inbox projection, and `herdr-core` Run Supervision
//! coordinator for `sigo-bots` (ADR-0030, ADR-0032, ADR-0072, SIGO-865).

pub(crate) mod asked;
pub(crate) mod guardrails;
pub(crate) mod store;
pub(crate) mod supervisor;
pub(crate) mod worktrees;

mod decisions;
mod runs;
mod service;

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use herdr_client::types::{AgentStatusState, Terminal};
use serde_json::Value;
use sigo_protocol::bots::v1::{
    BotSummary, CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse,
    CreateBotTaskRequest, CreateBotTaskResponse, GetBotInboxResponse, ListBotTasksResponse,
    UpdateBotPolicyRequest, UpdateBotPolicyResponse, UpdateBotTaskRequest, UpdateBotTaskResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;
use thiserror::Error;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinError;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use self::guardrails::{
    RunInterruptionDecision, RunRequest, add_release, answer_to_run, evaluate_run_interruption,
    is_valid_autonomy_level, normalize_guardrails,
};
pub(crate) use self::guardrails::{RunPermission, answer_of_reply};
use self::store::{
    BotDelegatedAnswer, BotTask, BotTaskCriterion, BotTerminalRef, CreateTaskInput,
    InsertDelegatedInput, InsertRunInput, RunPatch, TaskPatch, TaskStore,
    project_bot_tasks_to_inbox,
};
use self::supervisor::RunSupervisorEvent;
use self::supervisor::{
    RunSupervisor, SpawnRunError, SpawnRunInput, extract_terminal_status, is_terminal_finished,
};
use self::worktrees::ActiveWorktreeEntry;
use crate::config::ActivityLease;
use crate::core::BotCore;
use crate::presets::is_valid_bot_id;
use crate::proofs::git_diff::{CaptureWorktreeDiffOptions, capture_worktree_diff};
use crate::proofs::store::CommitDeliveryProofInput;
use crate::proofs::{BotLivePreviewSpec, ProofOperationsPort};
use crate::turns::store::DecisionCardView;
use crate::turns::{bot_item_to_json, bot_summary_to_json};

/// Narrow constructor-wired port exposing Task operations used by the Turn engine.
pub(crate) trait TaskOperationsPort: Send + Sync + 'static {
    fn has_terminal_for_card(&self, card: &DecisionCardView) -> bool;
    fn route_decision_reply<'a>(
        &'a self,
        card: &'a DecisionCardView,
        text: &'a str,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>>;
    fn on_decision_answered<'a>(
        self: Arc<Self>,
        card: &'a DecisionCardView,
        answer: &'a Value,
        updated_task: Option<&'a BotTask>,
        bot: &'a BotSummary,
    ) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>>;
    fn create_task_from_tool<'a>(
        self: Arc<Self>,
        bot_id: &'a str,
        title: &'a str,
        acceptance_criteria: Vec<String>,
        command: Option<String>,
    ) -> Pin<Box<dyn Future<Output = Result<BotTask, CreateTaskToolError>> + Send + 'a>>;
}

/// Read-only handle used by the Bots service facade to access Task persistence.
#[derive(Clone)]
pub struct TaskStoreHandle {
    store: TaskStore,
}

impl TaskStoreHandle {
    pub(crate) fn new(store: TaskStore) -> Self {
        Self { store }
    }

    pub fn list_tasks(&self, bot_id: &str) -> Result<Vec<BotTask>, StoreError> {
        self.store.list_tasks(Some(bot_id))
    }

    pub fn list_all_tasks(&self) -> Result<Vec<BotTask>, StoreError> {
        self.store.list_tasks(None)
    }

    pub fn list_delegated_answers(
        &self,
        bot_id: &str,
    ) -> Result<Vec<BotDelegatedAnswer>, StoreError> {
        self.store.list_delegated_answers(bot_id)
    }
}

/// Failure while creating a task from the `bot_create_task` tool. The text is shown to the model.
#[derive(Debug, Error)]
pub enum CreateTaskToolError {
    #[error("{}", .0.message)]
    Rejected(Trailer),
    #[error(transparent)]
    Decode(#[from] serde_json::Error),
}

/// Failure while starting a run for an existing task.
#[derive(Debug, Error)]
pub enum StartRunError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Task(#[from] JoinError),
    #[error(transparent)]
    Spawn(#[from] SpawnRunError),
}

const DURATION_CHECK_INTERVAL: Duration = Duration::from_secs(5);
const MAX_TASK_TITLE_CHARS: usize = 200;
const MAX_TASK_SOURCE_CHARS: usize = 80;
const MAX_CRITERION_CHARS: usize = 400;
const MAX_CRITERIA_COUNT: usize = 20;
const MAX_COMMAND_CHARS: usize = 1000;
const MAX_CWD_CHARS: usize = 4096;
const MAX_CORRECTION_CHARS: usize = 4000;
const MAX_GUARDRAILS_COUNT: usize = 32;

/// Coordinates Bot Tasks, Delegation, Policy updates, Bot Inbox projection, and live
/// `herdr-core` Run supervision with active-lease and crash-recovery guarantees.
pub struct TaskCoordinator {
    task_store: TaskStore,
    core: Arc<BotCore>,
    supervisor: Arc<RunSupervisor>,
    /// Held whenever >= 1 run in `bot_runs` is `running` or `blocked`.
    active_run_lease: Mutex<Option<ActivityLease>>,
    /// Cancel channel for the on-demand 5s duration guardrail checker (only alive when runs are active).
    duration_timer_tx: Mutex<Option<watch::Sender<bool>>>,
    /// Per-task failure history surfaced on `Error` DecisionCards (`tried`).
    run_retry_history: Mutex<HashMap<String, Vec<String>>>,
    /// Constructor-wired Delivery Proof port for capturing read-only worktree diffs on run exit 0.
    proofs: Arc<dyn ProofOperationsPort>,
    run_supervisor_token: CancellationToken,
    tracker: TaskTracker,
}

impl TaskOperationsPort for TaskCoordinator {
    fn has_terminal_for_card(&self, card: &DecisionCardView) -> bool {
        TaskCoordinator::has_terminal_for_card(self, card)
    }

    fn route_decision_reply<'a>(
        &'a self,
        card: &'a DecisionCardView,
        text: &'a str,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
        let coord = self;
        Box::pin(async move {
            let task_term = card
                .task_id
                .as_deref()
                .and_then(|tid| coord.task_store.get_task(tid).ok().flatten())
                .and_then(|t| t.active_terminal);
            let Some(terminal) = extract_terminal_ref(&card.payload).or(task_term) else {
                return false;
            };
            coord.supervisor.send_run_input(&terminal, text).await
        })
    }

    fn on_decision_answered<'a>(
        self: Arc<Self>,
        card: &'a DecisionCardView,
        answer: &'a Value,
        updated_task: Option<&'a BotTask>,
        bot: &'a BotSummary,
    ) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            TaskCoordinator::on_decision_answered(&self, card, answer, updated_task, bot).await;
        })
    }

    fn create_task_from_tool<'a>(
        self: Arc<Self>,
        bot_id: &'a str,
        title: &'a str,
        acceptance_criteria: Vec<String>,
        command: Option<String>,
    ) -> Pin<Box<dyn Future<Output = Result<BotTask, CreateTaskToolError>> + Send + 'a>> {
        Box::pin(async move {
            self.create_task_from_tool_impl(bot_id, title, acceptance_criteria, command)
                .await
        })
    }
}

pub(crate) fn extract_terminal_ref(payload: &Value) -> Option<BotTerminalRef> {
    let val = payload.get("terminalRef")?;
    serde_json::from_value(val.clone()).ok()
}

pub(crate) fn list_bot_tasks_for_snapshot(
    task_store: &TaskStore,
    bot_id: &str,
) -> (Vec<BotTask>, Vec<BotDelegatedAnswer>) {
    let tasks = task_store.list_tasks(Some(bot_id)).unwrap_or_default();
    let delegated = task_store
        .list_delegated_answers(bot_id)
        .unwrap_or_default();
    (tasks, delegated)
}

fn is_valid_task_status(status: &str) -> bool {
    matches!(
        status,
        "planned" | "in_progress" | "waiting" | "needs_you" | "done" | "failed" | "canceled"
    )
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

fn invalid_request(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

fn bot_not_found() -> Trailer {
    Trailer::error(StatusCode::NotFound, codes::BOT_NOT_FOUND, "Bot not found.")
}

fn task_not_found() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::TASK_NOT_FOUND,
        "Bot task not found.",
    )
}

fn delegated_answer_not_found() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::DELEGATED_ANSWER_NOT_FOUND,
        "Delegated answer not found.",
    )
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}

impl TaskCoordinator {
    pub(crate) fn new(
        core: Arc<BotCore>,
        proofs: Arc<dyn ProofOperationsPort>,
        run_supervisor_token: CancellationToken,
        tracker: TaskTracker,
    ) -> Arc<Self> {
        let task_store = core.task_store.clone();
        let state_dir = core.state_dir.clone();
        let (events_tx, events_rx) = mpsc::unbounded_channel();
        let supervisor = RunSupervisor::new_with_lifecycle(
            state_dir,
            run_supervisor_token.clone(),
            &tracker,
            events_tx,
        );
        let coordinator = Arc::new(Self {
            task_store,
            core,
            supervisor,
            active_run_lease: Mutex::new(None),
            duration_timer_tx: Mutex::new(None),
            run_retry_history: Mutex::new(HashMap::new()),
            proofs,
            run_supervisor_token,
            tracker,
        });
        let coord = Arc::clone(&coordinator);
        let token = coordinator.run_supervisor_token.clone();
        coordinator.tracker.spawn(async move {
            coord.run_supervisor_events(events_rx, token).await;
        });
        coordinator
    }

    async fn run_supervisor_events(
        self: Arc<Self>,
        mut events_rx: mpsc::UnboundedReceiver<RunSupervisorEvent>,
        token: CancellationToken,
    ) {
        loop {
            let event = tokio::select! {
                biased;
                () = token.cancelled() => break,
                event = events_rx.recv() => match event {
                    Some(event) => event,
                    None => break,
                },
            };
            match event {
                RunSupervisorEvent::Fact { core_id, terminal } => {
                    self.handle_terminal_fact(&core_id, *terminal).await;
                }
                RunSupervisorEvent::Lost { core_id, address } => {
                    self.handle_terminal_lost(&core_id, &address).await;
                }
            }
        }
    }

    pub fn task_store(&self) -> &TaskStore {
        &self.task_store
    }

    /// Reconciles any persisted active (`running` | `blocked`) runs from `bots.sqlite` on
    /// Runtime startup without booting `herdr-core` connections or timers when idle.
    pub fn recover_on_startup(self: &Arc<Self>) {
        let Ok(active_runs) = self.task_store.list_active_runs() else {
            return;
        };
        if active_runs.is_empty() {
            return;
        }
        let mut pairs = Vec::with_capacity(active_runs.len());
        for run in &active_runs {
            if let (Some(wt), Some(rr)) = (&run.worktree_path, &run.repo_root) {
                self.supervisor.retrack_worktree(
                    &run.core_id,
                    &run.terminal_address,
                    ActiveWorktreeEntry {
                        bot_id: run.bot_id.clone(),
                        run_id: run.id.clone(),
                        repo_root: PathBuf::from(rr),
                        worktree_path: PathBuf::from(wt),
                    },
                );
            }
            pairs.push((run.core_id.clone(), run.terminal_address.clone()));
        }
        self.refresh_active_lease();
        let coord = Arc::clone(self);
        let token = self.run_supervisor_token.clone();
        self.tracker.spawn(async move {
            tokio::select! {
                biased;
                () = token.cancelled() => {}
                () = async {
                    coord.supervisor.reconcile_recovered_runs(&pairs).await;
                    coord.refresh_active_lease();
                } => {}
            }
        });
    }

    /// Stops timers, releases leases, and closes `herdr-core` sessions on Runtime shutdown.
    pub fn shutdown(&self) {
        self.run_supervisor_token.cancel();
        if let Some(tx) = self.duration_timer_tx.lock_unpoisoned().take() {
            tx.send_replace(true);
        }
        *self.active_run_lease.lock_unpoisoned() = None;
        self.supervisor.shutdown();
    }

    /// Stops any active runs and cleans up isolated Git worktrees for a deleted Bot.
    pub async fn cleanup_bot(self: &Arc<Self>, bot_id: &str) {
        if let Ok(runs) = self.task_store.list_active_runs_for_bot(bot_id) {
            for run in runs {
                let term = BotTerminalRef {
                    environment_id: self.core.environment_id.clone(),
                    core_id: run.core_id,
                    address: run.terminal_address,
                    space_id: run.space_id,
                };
                self.supervisor.stop_run(&term).await;
            }
        }
        self.supervisor.cleanup_bot_worktrees(bot_id).await;
        self.refresh_active_lease();
    }

    /// Cancels all active (`in_progress` | `waiting`) tasks and their live runs for Bot migration,
    /// preserving `needs_you` (pending acceptance) tasks untouched.
    pub async fn interrupt_active_tasks_for_migration(
        self: &Arc<Self>,
        bot_id: &str,
    ) -> Result<(Vec<String>, u32), Trailer> {
        let tasks = self
            .task_store
            .list_tasks(Some(bot_id))
            .map_err(internal_err)?;
        let pending_acceptance =
            u32::try_from(tasks.iter().filter(|t| t.status == "needs_you").count())
                .unwrap_or(u32::MAX);
        let active_ids: Vec<String> = tasks
            .iter()
            .filter(|t| t.status == "in_progress" || t.status == "waiting")
            .map(|t| t.id.clone())
            .collect();

        if let Ok(runs) = self.task_store.list_active_runs_for_bot(bot_id) {
            for run in runs {
                let term = BotTerminalRef {
                    environment_id: self.core.environment_id.clone(),
                    core_id: run.core_id,
                    address: run.terminal_address,
                    space_id: run.space_id,
                };
                self.supervisor.stop_run(&term).await;
            }
        }
        self.supervisor.cleanup_bot_worktrees(bot_id).await;

        let now_ms = self.core.now_ms();
        let mut interrupted = Vec::with_capacity(active_ids.len());
        for task_id in active_ids {
            let ts = self.task_store.clone();
            let bid = bot_id.to_owned();
            let tid = task_id.clone();
            let cancelled = tokio::task::spawn_blocking(move || ts.cancel_task(&bid, &tid, now_ms))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;
            if cancelled.is_some() {
                interrupted.push(task_id);
            }
        }
        self.refresh_active_lease();
        Ok((interrupted, pending_acceptance))
    }

    fn emit_bot_and_task(&self, bot: &BotSummary, task: &BotTask) {
        let rev = self.core.next_revision();
        self.core.emit_event(
            "task_updated",
            rev,
            Some(&bot.id),
            &serde_json::json!({
                "kind": "task_updated",
                "revision": rev,
                "botId": bot.id,
                "task": task,
                "bot": bot_summary_to_json(bot),
            }),
        );
        self.core.emit_bots_updated();
    }

    fn emit_decision_card_updated(&self, bot: &BotSummary, card: &DecisionCardView) {
        let rev = self.core.next_revision();
        self.core.emit_event(
            "decision_card_updated",
            rev,
            Some(&bot.id),
            &serde_json::json!({
                "kind": "decision_card_updated",
                "revision": rev,
                "botId": bot.id,
                "card": card,
                "bot": bot_summary_to_json(bot),
            }),
        );
    }

    fn refresh_active_lease(self: &Arc<Self>) {
        let has_active = self
            .task_store
            .list_active_runs()
            .is_ok_and(|runs| !runs.is_empty());
        let mut lease_slot = self.active_run_lease.lock_unpoisoned();
        let mut timer_slot = self.duration_timer_tx.lock_unpoisoned();
        if has_active {
            if lease_slot.is_none() {
                *lease_slot = Some(self.core.activity.acquire_lease());
            }
            if timer_slot.is_none() {
                let (tx, mut rx) = watch::channel(false);
                *timer_slot = Some(tx);
                let coord = Arc::clone(self);
                let token = self.run_supervisor_token.clone();
                self.tracker.spawn(async move {
                    let mut interval = tokio::time::interval(DURATION_CHECK_INTERVAL);
                    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    interval.tick().await;
                    loop {
                        tokio::select! {
                            biased;
                            () = token.cancelled() => break,
                            () = async { let _ = rx.wait_for(|&stop| stop).await; } => break,
                            _ = interval.tick() => {
                                coord.check_active_run_durations().await;
                            }
                        }
                    }
                });
            }
        } else {
            *lease_slot = None;
            if let Some(tx) = timer_slot.take() {
                tx.send_replace(true);
            }
        }
    }
}
