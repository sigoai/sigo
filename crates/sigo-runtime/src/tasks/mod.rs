//! Bot Tasks, Delegation, Policy, Inbox projection, and `herdr-core` Run Supervision
//! coordinator for `sigo-runtime` (ADR-0030, ADR-0032, ADR-0072, SIGO-865).

pub mod asked;
pub mod guardrails;
pub mod store;
pub mod supervisor;
pub mod worktrees;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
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
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;
use tokio::sync::watch;
use tokio::task::JoinError;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use self::guardrails::{
    RunAsked, RunInterruptionDecision, answer_to_run, evaluate_run_interruption,
    is_valid_autonomy_level, normalize_guardrails,
};
use self::store::{
    BotDelegatedAnswer, BotTask, BotTaskCriterion, BotTerminalRef, CreateTaskInput,
    InsertDelegatedInput, InsertRunInput, RunPatch, TaskPatch, TaskStore,
    project_bot_tasks_to_inbox,
};
use self::supervisor::{
    RunSupervisor, SpawnRunError, SpawnRunInput, extract_terminal_status, is_terminal_finished,
};
use self::worktrees::ActiveWorktreeEntry;
use crate::presets::is_valid_bot_id;
use crate::proofs::git_diff::{CaptureWorktreeDiffOptions, capture_worktree_diff};
use crate::proofs::store::CommitDeliveryProofInput;
use crate::proofs::{BotLivePreviewSpec, ProofCoordinator};
use crate::store::BotStore;
use crate::turns::store::DecisionCardView;
use crate::turns::{TurnEngine, bot_item_to_json, bot_summary_to_json};
use crate::wake::{ActiveLeaseGuard, RuntimeActivityTracker};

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
    environment_id: String,
    bot_store: BotStore,
    task_store: TaskStore,
    turns: TurnEngine,
    activity: RuntimeActivityTracker,
    supervisor: Arc<RunSupervisor>,
    /// Held whenever >= 1 run in `bot_runs` is `running` or `blocked`.
    active_run_lease: Mutex<Option<ActiveLeaseGuard>>,
    /// Cancel channel for the on-demand 5s duration guardrail checker (only alive when runs are active).
    duration_timer_tx: Mutex<Option<watch::Sender<bool>>>,
    /// Per-task failure history surfaced on `Error` DecisionCards (`tried`).
    run_retry_history: Mutex<HashMap<String, Vec<String>>>,
    /// Optional Delivery Proof coordinator for capturing read-only worktree diffs on run exit 0.
    proofs: Mutex<Option<Weak<ProofCoordinator>>>,
    run_supervisor_token: CancellationToken,
    tracker: TaskTracker,
}

impl TaskCoordinator {
    pub fn new(
        state_dir: PathBuf,
        environment_id: String,
        bot_store: BotStore,
        turns: TurnEngine,
        activity: RuntimeActivityTracker,
    ) -> Arc<Self> {
        Self::new_with_lifecycle(
            state_dir,
            environment_id,
            bot_store,
            turns,
            activity,
            CancellationToken::new(),
            TaskTracker::new(),
        )
    }

    pub fn new_with_lifecycle(
        state_dir: PathBuf,
        environment_id: String,
        bot_store: BotStore,
        turns: TurnEngine,
        activity: RuntimeActivityTracker,
        run_supervisor_token: CancellationToken,
        tracker: TaskTracker,
    ) -> Arc<Self> {
        let task_store = TaskStore::new(bot_store.sqlite().clone(), environment_id.clone());
        let supervisor = RunSupervisor::new_with_lifecycle(
            state_dir,
            run_supervisor_token.clone(),
            tracker.clone(),
        );
        let coordinator = Arc::new(Self {
            environment_id,
            bot_store,
            task_store,
            turns,
            activity,
            supervisor,
            active_run_lease: Mutex::new(None),
            duration_timer_tx: Mutex::new(None),
            run_retry_history: Mutex::new(HashMap::new()),
            proofs: Mutex::new(None),
            run_supervisor_token,
            tracker,
        });

        // Wire supervisor callbacks back into this coordinator via Weak reference (no leak).
        let weak_fact = Arc::downgrade(&coordinator);
        let weak_lost = Arc::downgrade(&coordinator);
        coordinator.supervisor.set_callbacks(
            Arc::new(move |core_id, terminal| {
                let weak = weak_fact.clone();
                Box::pin(async move {
                    if let Some(coord) = weak.upgrade() {
                        coord.handle_terminal_fact(&core_id, terminal).await;
                    }
                })
            }),
            Arc::new(move |core_id, address| {
                let weak = weak_lost.clone();
                Box::pin(async move {
                    if let Some(coord) = weak.upgrade() {
                        coord.handle_terminal_lost(&core_id, &address).await;
                    }
                })
            }),
        );

        coordinator
    }

    pub fn task_store(&self) -> &TaskStore {
        &self.task_store
    }

    pub(crate) fn set_proofs(&self, coordinator: &Arc<ProofCoordinator>) {
        *self.proofs.lock_unpoisoned() = Some(Arc::downgrade(coordinator));
    }

    fn proofs(&self) -> Option<Arc<ProofCoordinator>> {
        self.proofs
            .lock_unpoisoned()
            .as_ref()
            .and_then(Weak::upgrade)
    }

    /// Reconciles any persisted active (`running` | `blocked`) runs from `bots.sqlite` on
    /// `sigo-runtime` startup without booting `herdr-core` connections or timers when idle.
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
                    environment_id: self.environment_id.clone(),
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
        let pending_acceptance = tasks.iter().filter(|t| t.status == "needs_you").count() as u32;
        let active_ids: Vec<String> = tasks
            .iter()
            .filter(|t| t.status == "in_progress" || t.status == "waiting")
            .map(|t| t.id.clone())
            .collect();

        if let Ok(runs) = self.task_store.list_active_runs_for_bot(bot_id) {
            for run in runs {
                let term = BotTerminalRef {
                    environment_id: self.environment_id.clone(),
                    core_id: run.core_id,
                    address: run.terminal_address,
                    space_id: run.space_id,
                };
                self.supervisor.stop_run(&term).await;
            }
        }
        self.supervisor.cleanup_bot_worktrees(bot_id).await;

        let now_ms = SystemClock.now().0;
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

    // ---- Public Protobuf RPC Implementations ----

    pub fn list_tasks(&self, bot_id: &str) -> Result<ListBotTasksResponse, Trailer> {
        let bot_id = bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        if self
            .bot_store
            .get_bot(bot_id)
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }
        let tasks = self
            .task_store
            .list_tasks(Some(bot_id))
            .map_err(internal_err)?;
        let cards = self
            .turns
            .turn_store()
            .list_decision_cards(bot_id)
            .map_err(internal_err)?;
        let delegated = self
            .task_store
            .list_delegated_answers(bot_id)
            .map_err(internal_err)?;
        Ok(ListBotTasksResponse {
            tasks_json: tasks
                .iter()
                .filter_map(|t| serde_json::to_string(t).ok())
                .collect(),
            decision_cards_json: cards
                .iter()
                .filter_map(|c| serde_json::to_string(c).ok())
                .collect(),
            delegated_answers_json: delegated
                .iter()
                .filter_map(|d| serde_json::to_string(d).ok())
                .collect(),
        })
    }

    pub async fn create_task(
        self: &Arc<Self>,
        req: CreateBotTaskRequest,
    ) -> Result<CreateBotTaskResponse, Trailer> {
        let bot_id = req.bot_id.trim().to_owned();
        let title = req.title.trim().to_owned();
        if !is_valid_bot_id(&bot_id)
            || title.is_empty()
            || title.chars().count() > MAX_TASK_TITLE_CHARS
        {
            return Err(invalid_request("Invalid CreateBotTaskRequest."));
        }
        let source = if req.source.trim().is_empty() {
            "conversation".to_owned()
        } else {
            let s = req.source.trim().to_owned();
            if s.chars().count() > MAX_TASK_SOURCE_CHARS {
                return Err(invalid_request("Task source exceeds 80 characters."));
            }
            s
        };
        if req.acceptance_criteria.len() > MAX_CRITERIA_COUNT {
            return Err(invalid_request("Too many acceptance criteria."));
        }
        let mut criteria = Vec::with_capacity(req.acceptance_criteria.len());
        for (idx, raw) in req.acceptance_criteria.iter().enumerate() {
            let text = raw.trim();
            if text.is_empty() || text.chars().count() > MAX_CRITERION_CHARS {
                return Err(invalid_request("Invalid acceptance criterion."));
            }
            criteria.push(BotTaskCriterion {
                id: format!("ac_{}", idx + 1),
                text: text.to_owned(),
                status: "pending".to_owned(),
                note: None,
            });
        }
        let command = (!req.command.trim().is_empty()).then(|| req.command.trim().to_owned());
        if let Some(ref c) = command
            && c.chars().count() > MAX_COMMAND_CHARS
        {
            return Err(invalid_request("Task command exceeds 1000 characters."));
        }
        let cwd = (!req.cwd.trim().is_empty()).then(|| req.cwd.trim().to_owned());
        if let Some(ref d) = cwd
            && d.chars().count() > MAX_CWD_CHARS
        {
            return Err(invalid_request("Task cwd exceeds 4096 characters."));
        }
        let start_session = if req.has_start_session {
            req.start_session
        } else {
            true
        };

        let now_ms = SystemClock.now().0;
        let initial_status = if start_session {
            "in_progress"
        } else {
            "planned"
        };
        let ts = self.task_store.clone();
        let bid = bot_id.clone();
        let created = tokio::task::spawn_blocking(move || {
            ts.create_task(CreateTaskInput {
                bot_id: bid,
                title,
                source,
                acceptance_criteria: criteria,
                status: initial_status.to_owned(),
                max_retries: 2,
                now_ms,
            })
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let Some((mut task, mut bot)) = created else {
            return Err(bot_not_found());
        };

        if start_session
            && let Ok(Some((started_task, started_bot))) = self
                .start_run_for_task(&task.id, command.as_deref(), cwd.as_deref(), None)
                .await
        {
            task = started_task;
            bot = started_bot;
        } else {
            self.emit_bot_and_task(&bot, &task);
        }

        let task_json = serde_json::to_string(&task).map_err(internal_err)?;
        Ok(CreateBotTaskResponse {
            bot: Some(bot),
            task_json,
        })
    }

    /// Helper invoked by the built-in `bot_create_task` turn tool.
    pub async fn create_task_from_tool(
        self: &Arc<Self>,
        bot_id: &str,
        title: &str,
        acceptance_criteria: Vec<String>,
        command: Option<String>,
    ) -> Result<BotTask, CreateTaskToolError> {
        let resp = self
            .create_task(CreateBotTaskRequest {
                bot_id: bot_id.to_owned(),
                title: title.to_owned(),
                source: "conversation".to_owned(),
                acceptance_criteria,
                has_start_session: true,
                start_session: true,
                command: command.unwrap_or_default(),
                cwd: String::new(),
            })
            .await
            .map_err(CreateTaskToolError::Rejected)?;
        Ok(serde_json::from_str(&resp.task_json)?)
    }

    pub async fn update_task(
        self: &Arc<Self>,
        req: UpdateBotTaskRequest,
    ) -> Result<UpdateBotTaskResponse, Trailer> {
        let bot_id = req.bot_id.trim().to_owned();
        let task_id = req.task_id.trim().to_owned();
        if !is_valid_bot_id(&bot_id) || task_id.is_empty() || task_id.len() > 128 {
            return Err(invalid_request("Invalid UpdateBotTaskRequest."));
        }

        let Some(existing) = self.task_store.get_task(&task_id).map_err(internal_err)? else {
            return Err(task_not_found());
        };
        if existing.bot_id != bot_id {
            return Err(task_not_found());
        }
        let now_ms = SystemClock.now().0;

        match req.action.as_str() {
            "mark_read" => {
                let ts = self.task_store.clone();
                let tid = task_id.clone();
                let res = tokio::task::spawn_blocking(move || {
                    ts.update_task(
                        &tid,
                        TaskPatch {
                            read: Some(true),
                            updated_at: now_ms,
                            ..Default::default()
                        },
                    )
                })
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;
                let Some((task, bot)) = res else {
                    return Err(task_not_found());
                };
                self.emit_bot_and_task(&bot, &task);
                let task_json = serde_json::to_string(&task).map_err(internal_err)?;
                Ok(UpdateBotTaskResponse {
                    bot: Some(bot),
                    task_json,
                })
            }
            "cancel" => {
                if let Some(ref term) = existing.active_terminal {
                    self.supervisor.stop_run(term).await;
                }
                let ts = self.task_store.clone();
                let bid = bot_id.clone();
                let tid = task_id.clone();
                let res = tokio::task::spawn_blocking(move || ts.cancel_task(&bid, &tid, now_ms))
                    .await
                    .map_err(internal_err)?
                    .map_err(internal_err)?;
                let Some(outcome) = res else {
                    return Err(task_not_found());
                };
                for card in &outcome.expired_cards {
                    self.emit_decision_card_updated(&outcome.bot, card);
                }
                self.emit_bot_and_task(&outcome.bot, &outcome.task);
                self.refresh_active_lease();
                let task_json = serde_json::to_string(&outcome.task).map_err(internal_err)?;
                Ok(UpdateBotTaskResponse {
                    bot: Some(outcome.bot),
                    task_json,
                })
            }
            "set_status" => {
                let next_status = if req.status.trim().is_empty() {
                    existing.status.clone()
                } else {
                    let s = req.status.trim();
                    if !is_valid_task_status(s) {
                        return Err(invalid_request("Invalid BotTask status."));
                    }
                    s.to_owned()
                };
                let criteria = if req.has_criteria {
                    if req.criteria_json.len() > MAX_CRITERIA_COUNT {
                        return Err(invalid_request("Too many criteria."));
                    }
                    let mut parsed = Vec::with_capacity(req.criteria_json.len());
                    for raw in &req.criteria_json {
                        let c: BotTaskCriterion = serde_json::from_str(raw)
                            .map_err(|_| invalid_request("Invalid task criterion JSON."))?;
                        parsed.push(c);
                    }
                    Some(parsed)
                } else {
                    None
                };
                let is_done = next_status == "done";
                let ts = self.task_store.clone();
                let tid = task_id.clone();
                let res = tokio::task::spawn_blocking(move || {
                    ts.update_task(
                        &tid,
                        TaskPatch {
                            status: Some(next_status),
                            acceptance_criteria: criteria,
                            completed_at: is_done.then_some(Some(now_ms)),
                            read: is_done.then_some(false),
                            updated_at: now_ms,
                            ..Default::default()
                        },
                    )
                })
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?;
                let Some((task, bot)) = res else {
                    return Err(task_not_found());
                };
                self.emit_bot_and_task(&bot, &task);
                let task_json = serde_json::to_string(&task).map_err(internal_err)?;
                Ok(UpdateBotTaskResponse {
                    bot: Some(bot),
                    task_json,
                })
            }
            _ => Err(invalid_request("Invalid UpdateBotTask action.")),
        }
    }

    pub async fn correct_delegated_answer(
        self: &Arc<Self>,
        req: CorrectDelegatedAnswerRequest,
    ) -> Result<CorrectDelegatedAnswerResponse, Trailer> {
        let bot_id = req.bot_id.trim().to_owned();
        let del_id = req.delegated_answer_id.trim().to_owned();
        let correction = req.correction.trim().to_owned();
        if !is_valid_bot_id(&bot_id)
            || del_id.is_empty()
            || del_id.len() > 128
            || correction.is_empty()
            || correction.chars().count() > MAX_CORRECTION_CHARS
        {
            return Err(invalid_request("Invalid CorrectDelegatedAnswerRequest."));
        }

        let now_ms = SystemClock.now().0;
        let ts = self.task_store.clone();
        let bid = bot_id.clone();
        let did = del_id.clone();
        let corr = correction.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            ts.correct_delegated_answer(&bid, &did, &corr, now_ms)
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let Some(outcome) = outcome else {
            return Err(delegated_answer_not_found());
        };

        let mut routed_to_terminal = false;
        if let Ok(Some(task)) = self.task_store.get_task(&outcome.delegated_answer.task_id)
            && let Some(ref term) = task.active_terminal
        {
            routed_to_terminal = self.supervisor.send_run_input(term, &correction).await;
        }

        let rev = self.turns.next_revision();
        let mut evt = serde_json::json!({
            "kind": "delegated_answer_updated",
            "revision": rev,
            "botId": bot_id,
            "delegatedAnswer": outcome.delegated_answer,
            "bot": bot_summary_to_json(&outcome.bot),
        });
        if let Some(ref item) = outcome.updated_item
            && let Some(obj) = evt.as_object_mut()
        {
            obj.insert("updatedItem".to_owned(), bot_item_to_json(item));
        }
        self.turns
            .emit_raw_event("delegated_answer_updated", rev, Some(&bot_id), &evt);
        self.turns.emit_bots_updated();

        let delegated_answer_json =
            serde_json::to_string(&outcome.delegated_answer).map_err(internal_err)?;
        Ok(CorrectDelegatedAnswerResponse {
            bot: Some(outcome.bot),
            delegated_answer_json,
            routed_to_terminal,
        })
    }

    pub fn update_policy(
        &self,
        req: UpdateBotPolicyRequest,
    ) -> Result<UpdateBotPolicyResponse, Trailer> {
        let bot_id = req.bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        let autonomy = if req.autonomy_level.trim().is_empty() {
            None
        } else {
            let level = req.autonomy_level.trim();
            if !is_valid_autonomy_level(level) {
                return Err(invalid_request("Invalid autonomyLevel."));
            }
            Some(level)
        };
        let guardrails = if req.has_guardrails {
            if req.guardrails.len() > MAX_GUARDRAILS_COUNT {
                return Err(invalid_request("Too many guardrail rules."));
            }
            Some(normalize_guardrails(&req.guardrails))
        } else {
            None
        };
        let Some(bot) = self
            .task_store
            .update_bot_policy(bot_id, autonomy, guardrails.as_deref(), SystemClock.now().0)
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        self.turns.emit_bots_updated();
        Ok(UpdateBotPolicyResponse { bot: Some(bot) })
    }

    pub fn get_inbox(&self) -> Result<GetBotInboxResponse, Trailer> {
        let bots = self.bot_store.list_bots().map_err(internal_err)?;
        let tasks = self.task_store.list_tasks(None).map_err(internal_err)?;
        let pending_cards = self
            .turns
            .turn_store()
            .list_all_pending_decision_cards()
            .map_err(internal_err)?;
        let entries = project_bot_tasks_to_inbox(&bots, &tasks, &pending_cards);
        Ok(GetBotInboxResponse {
            environment_id: self.environment_id.clone(),
            revision: self.turns.current_revision(),
            entries_json: entries
                .iter()
                .filter_map(|e| serde_json::to_string(e).ok())
                .collect(),
        })
    }

    // ---- DecisionCard Hooks (invoked by TurnEngine on answer / reply) ----

    /// Routes post-commit side effects of answering a task-linked DecisionCard back to the
    /// coding terminal / run lifecycle.
    pub async fn on_decision_answered(
        self: &Arc<Self>,
        card: &DecisionCardView,
        answer: &Value,
        updated_task: Option<&BotTask>,
        bot: &BotSummary,
    ) {
        if let Some(task) = updated_task {
            let rev = self.turns.next_revision();
            self.turns.emit_raw_event(
                "task_updated",
                rev,
                Some(&card.bot_id),
                &serde_json::json!({
                    "kind": "task_updated",
                    "revision": rev,
                    "botId": card.bot_id,
                    "task": task,
                    "bot": bot_summary_to_json(bot),
                }),
            );
        }

        let terminal = extract_terminal_ref(&card.payload)
            .or_else(|| updated_task.and_then(|t| t.active_terminal.clone()));
        let decision = answer.get("decision").and_then(Value::as_str);

        if card.kind == "delivery" && decision == Some("request_changes") {
            let note = answer
                .get("note")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !note.is_empty() {
                let prefix = match card.task_number {
                    Some(n) => format!("Changes requested on #{n}: "),
                    None => "Changes requested: ".to_owned(),
                };
                let feedback_line = format!("{prefix}{note}");
                let mut delivered = false;
                if let Some(ref term) = terminal {
                    delivered = self.supervisor.send_run_input(term, &feedback_line).await;
                }
                if !delivered
                    && let Some(task) = updated_task
                    && let Ok(Some((started_task, _))) =
                        self.start_run_for_task(&task.id, None, None, None).await
                    && let Some(ref term) = started_task.active_terminal
                {
                    let _ = self.supervisor.send_run_input(term, &feedback_line).await;
                }
            }
            return;
        }

        if card.kind == "error" && decision == Some("cancel_task") {
            if let Some(ref term) = terminal {
                self.supervisor.stop_run(term).await;
            }
            self.refresh_active_lease();
            return;
        }

        if card.kind == "error"
            && decision == Some("retry_direction")
            && let Some(task) = updated_task
        {
            let last_run = self
                .task_store
                .list_runs_for_task(&task.id)
                .ok()
                .and_then(|mut v| v.pop());
            let cmd = last_run.as_ref().and_then(|r| r.command.as_deref());
            let cwd = last_run
                .as_ref()
                .and_then(|r| r.repo_root.as_deref().or(r.worktree_path.as_deref()));
            let branch = last_run.as_ref().and_then(|r| r.branch.as_deref());
            if let Err(err) = self.start_run_for_task(&task.id, cmd, cwd, branch).await {
                tracing::warn!(task_id = %task.id, %err, "Task Run could not be restarted after a retry decision");
            }
            return;
        }

        if let Some(ref term) = terminal
            && let Some(reply) = answer_to_run(&card.kind, &card.payload, answer)
        {
            let _ = match reply.keys {
                Some(ref keys) => {
                    self.supervisor
                        .send_run_keys(term, keys, reply.text.as_deref())
                        .await
                }
                None => {
                    self.supervisor
                        .send_run_input(term, reply.text.as_deref().unwrap_or(""))
                        .await
                }
            };
            if let Some(run_id) = card.payload.get("runId").and_then(Value::as_str) {
                let _ = self.task_store.update_run(
                    run_id,
                    RunPatch {
                        status: Some("running".to_owned()),
                        ..Default::default()
                    },
                );
            }
        }
    }

    /// Returns true when the card or its linked task points to an active terminal reference.
    pub fn has_terminal_for_card(&self, card: &DecisionCardView) -> bool {
        let task_term = card
            .task_id
            .as_deref()
            .and_then(|tid| self.task_store.get_task(tid).ok().flatten())
            .and_then(|t| t.active_terminal);
        extract_terminal_ref(&card.payload).or(task_term).is_some()
    }

    /// Attempts to route a quoted DecisionCard reply directly to the live coding terminal PTY.
    pub async fn route_decision_reply(
        self: &Arc<Self>,
        card: &DecisionCardView,
        text: &str,
    ) -> bool {
        let task_term = card
            .task_id
            .as_deref()
            .and_then(|tid| self.task_store.get_task(tid).ok().flatten())
            .and_then(|t| t.active_terminal);
        let Some(terminal) = extract_terminal_ref(&card.payload).or(task_term) else {
            return false;
        };
        self.supervisor.send_run_input(&terminal, text).await
    }

    // ---- Run Supervision Lifecycle ----

    pub async fn start_run_for_task(
        self: &Arc<Self>,
        task_id: &str,
        command: Option<&str>,
        cwd: Option<&str>,
        branch: Option<&str>,
    ) -> Result<Option<(BotTask, BotSummary)>, StartRunError> {
        let Some(task) = self.task_store.get_task(task_id)? else {
            return Ok(None);
        };
        let Some(bot) = self.bot_store.get_bot(&task.bot_id)? else {
            return Ok(None);
        };

        let attempt = task.attempt_count + 1;
        let run_id = format!("run_{}", short_hex_12());
        let started_at = SystemClock.now().0;

        let spawned = Box::pin(self.supervisor.spawn_run(SpawnRunInput {
            bot_id: bot.id.clone(),
            task_id: task.id.clone(),
            task_number: task.number,
            run_id: run_id.clone(),
            title: task.title.clone(),
            agent_driver: bot.agent_driver.clone(),
            command: command.map(ToOwned::to_owned),
            cwd: cwd.map(ToOwned::to_owned),
            branch: branch.map(ToOwned::to_owned),
        }))
        .await?;

        let core_id = spawned.core_id.clone();
        let address = spawned.terminal_address.clone();
        let terminal_ref = BotTerminalRef {
            environment_id: self.environment_id.clone(),
            core_id: core_id.clone(),
            address: address.clone(),
            space_id: None,
        };

        let ts = self.task_store.clone();
        let run_input = InsertRunInput {
            id: run_id,
            task_id: task.id.clone(),
            bot_id: bot.id.clone(),
            attempt,
            core_id: core_id.clone(),
            terminal_address: address.clone(),
            space_id: None,
            worktree_path: spawned.worktree_path,
            repo_root: spawned.repo_root,
            branch: spawned.branch,
            command: Some(spawned.command),
            started_at,
        };
        let (updated_task, _run, updated_bot) =
            tokio::task::spawn_blocking(move || ts.attach_spawned_run(run_input, terminal_ref))
                .await??;

        self.emit_bot_and_task(&updated_bot, &updated_task);
        self.refresh_active_lease();

        // Probe immediately after SQLite commit so ultra-fast commands (e.g. `exit 2`) can never
        // race ahead of `attach_spawned_run` and lose their `Finished` event!
        let sup = Arc::clone(&self.supervisor);
        self.tracker.spawn(async move {
            sup.reconcile_terminal(&core_id, &address).await;
        });

        Ok(Some((updated_task, updated_bot)))
    }

    async fn handle_terminal_fact(self: &Arc<Self>, core_id: &str, terminal: Terminal) {
        let Ok(Some(run)) = self
            .task_store
            .find_run_by_terminal(core_id, &terminal.address)
        else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }

        if is_terminal_finished(&terminal) {
            if terminal.exit_code == Some(0) {
                self.handle_run_succeeded(&run.id, None).await;
            } else {
                let reason = match terminal.exit_code {
                    Some(code) => format!("Task process exited with code {code}"),
                    None => "Task process exited unexpectedly".to_owned(),
                };
                self.handle_run_failure(&run.id, &reason, None).await;
            }
            return;
        }

        let (state_opt, msg_opt, status_ms) = extract_terminal_status(&terminal);
        match state_opt {
            Some(AgentStatusState::Blocked) => {
                let mut prompt_text = msg_opt.map(str::trim).unwrap_or("").to_owned();
                if prompt_text.is_empty() {
                    let tail = self
                        .supervisor
                        .read_run_tail(core_id, &terminal.address, 8)
                        .await;
                    let non_empty: Vec<&str> = tail
                        .iter()
                        .map(String::as_str)
                        .filter(|l| !l.trim().is_empty())
                        .collect();
                    let start = non_empty.len().saturating_sub(3);
                    prompt_text = non_empty[start..].join("\n").trim().to_owned();
                }
                if prompt_text.is_empty() {
                    prompt_text = "Waiting for confirmation to continue.".to_owned();
                }
                let prefix: String = prompt_text.chars().take(160).collect();
                let prompt_key = format!("{status_ms}:{prefix}");
                if run.last_prompt_key.as_deref() == Some(prompt_key.as_str()) {
                    return;
                }
                let asked = self
                    .supervisor
                    .read_run_asked(
                        core_id,
                        &terminal.address,
                        msg_opt.map(str::trim).filter(|s| !s.is_empty()),
                        (status_ms > 0).then_some(status_ms as i64),
                    )
                    .await;
                let (full_prompt, run_asked) = match asked {
                    Some((asked_q, a)) => {
                        let combined = if prompt_text.contains(&asked_q) {
                            prompt_text
                        } else {
                            format!("{asked_q}\n{prompt_text}")
                        };
                        (combined, Some(a))
                    }
                    None => (prompt_text, None),
                };
                self.handle_run_interruption(&run.id, &full_prompt, &prompt_key, None, run_asked)
                    .await;
            }
            Some(AgentStatusState::Error) => {
                let reason = msg_opt
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Coding agent reported an error");
                self.handle_run_failure(&run.id, reason, None).await;
            }
            _ => {}
        }
    }

    async fn handle_terminal_lost(self: &Arc<Self>, core_id: &str, address: &str) {
        let Ok(Some(run)) = self.task_store.find_run_by_terminal(core_id, address) else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }
        self.handle_run_failure(
            &run.id,
            "Task terminal exited or was removed while disconnected",
            None,
        )
        .await;
    }

    pub async fn handle_run_interruption(
        self: &Arc<Self>,
        run_id: &str,
        prompt_text: &str,
        prompt_key: &str,
        action_command: Option<&str>,
        asked: Option<RunAsked>,
    ) {
        let Ok(Some(run)) = self.task_store.get_run(run_id) else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }
        if run.last_prompt_key.as_deref() == Some(prompt_key) {
            return;
        }
        let Ok(Some(task)) = self.task_store.get_task(&run.task_id) else {
            return;
        };
        let Ok(Some(bot)) = self.bot_store.get_bot(&run.bot_id) else {
            return;
        };

        let now_ms = SystemClock.now().0;
        let run_elapsed_ms = (now_ms - run.started_at).max(0);
        let _ = self.task_store.update_run(
            &run.id,
            RunPatch {
                status: Some("blocked".to_owned()),
                last_prompt_key: Some(Some(prompt_key.to_owned())),
                ..Default::default()
            },
        );

        let terminal_ref = BotTerminalRef {
            environment_id: self.environment_id.clone(),
            core_id: run.core_id.clone(),
            address: run.terminal_address.clone(),
            space_id: run.space_id.clone(),
        };

        let approve_keys = asked.as_ref().and_then(|a| {
            a.options
                .iter()
                .find(|opt| opt.key == "1")
                .and_then(|opt| opt.keys.clone())
        });
        let decline_keys = asked.as_ref().and_then(|a| {
            a.options
                .iter()
                .find(|opt| opt.key == "esc")
                .and_then(|opt| opt.keys.clone())
        });

        let decision = evaluate_run_interruption(
            &bot.autonomy_level,
            &bot.guardrails,
            prompt_text,
            run_elapsed_ms,
            action_command,
            asked.as_ref(),
        );

        match decision {
            RunInterruptionDecision::Delegate {
                answer,
                keys,
                policy_reason,
            } => {
                let _ = match keys {
                    Some(ref seq) => {
                        self.supervisor
                            .send_run_keys(&terminal_ref, seq, None)
                            .await
                    }
                    None => self.supervisor.send_run_input(&terminal_ref, &answer).await,
                };
                let _ = self.task_store.update_run(
                    &run.id,
                    RunPatch {
                        status: Some("running".to_owned()),
                        ..Default::default()
                    },
                );

                let ts = self.task_store.clone();
                let del_input = InsertDelegatedInput {
                    bot_id: bot.id.clone(),
                    task_id: task.id.clone(),
                    task_number: task.number,
                    run_id: Some(run.id.clone()),
                    question: prompt_text.to_owned(),
                    answer,
                    policy_reason,
                    created_at: now_ms,
                };
                if let Ok(Ok(Some((delegated, item, latest_bot)))) =
                    tokio::task::spawn_blocking(move || {
                        ts.record_delegated_answer(del_input, run_elapsed_ms)
                    })
                    .await
                {
                    let rev = self.turns.next_revision();
                    self.turns.emit_raw_event(
                        "conversation_item",
                        rev,
                        Some(&bot.id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot.id,
                            "item": bot_item_to_json(&item),
                        }),
                    );
                    let rev2 = self.turns.next_revision();
                    self.turns.emit_raw_event(
                        "delegated_answer_updated",
                        rev2,
                        Some(&bot.id),
                        &serde_json::json!({
                            "kind": "delegated_answer_updated",
                            "revision": rev2,
                            "botId": bot.id,
                            "delegatedAnswer": delegated,
                            "bot": bot_summary_to_json(&latest_bot),
                        }),
                    );
                    self.turns.emit_bots_updated();
                }
            }
            RunInterruptionDecision::Guardrail {
                rule_id,
                rule_label,
                action_command: cmd_excerpt,
                detail,
            } => {
                let mut payload = serde_json::json!({
                    "taskId": task.id,
                    "taskNumber": task.number,
                    "title": task.title,
                    "ruleId": rule_id,
                    "ruleLabel": rule_label,
                    "actionCommand": cmd_excerpt,
                    "detail": detail,
                    "terminalRef": terminal_ref,
                    "runId": run.id,
                });
                if let (Some(approve), Some(decline)) = (approve_keys, decline_keys)
                    && let Some(obj) = payload.as_object_mut()
                {
                    obj.insert("approveKeys".to_owned(), serde_json::json!(approve));
                    obj.insert("declineKeys".to_owned(), serde_json::json!(decline));
                }
                let intent_key = format!("{}:{prompt_key}:{rule_id}", run.id);
                self.open_and_broadcast_card(&bot.id, "guardrail", &intent_key, payload, now_ms)
                    .await;
            }
            RunInterruptionDecision::Question { prompt, options } => {
                let mut payload = serde_json::json!({
                    "taskId": task.id,
                    "taskNumber": task.number,
                    "title": task.title,
                    "prompt": prompt,
                    "options": options,
                    "allowFreeText": true,
                    "terminalRef": terminal_ref,
                    "runId": run.id,
                });
                if let Some(a) = asked
                    && let Some(obj) = payload.as_object_mut()
                {
                    if let Some(header) = a.header {
                        obj.insert("header".to_owned(), Value::String(header));
                    }
                    if let Some(questions) = a.questions {
                        obj.insert("questions".to_owned(), serde_json::json!(questions));
                    }
                    if let Some(start) = a.start {
                        obj.insert("start".to_owned(), serde_json::json!(start));
                    }
                    if let Some(next) = a.next {
                        obj.insert("next".to_owned(), serde_json::json!(next));
                    }
                    if let Some(submit) = a.submit {
                        obj.insert("submit".to_owned(), serde_json::json!(submit));
                    }
                }
                let intent_key = format!("{}:{prompt_key}:question", run.id);
                self.open_and_broadcast_card(&bot.id, "question", &intent_key, payload, now_ms)
                    .await;
            }
        }
    }

    pub async fn handle_run_failure(
        self: &Arc<Self>,
        run_id: &str,
        reason: &str,
        detail: Option<&str>,
    ) {
        let Ok(Some(run)) = self.task_store.get_run(run_id) else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }
        let Ok(Some(task)) = self.task_store.get_task(&run.task_id) else {
            return;
        };
        let Ok(Some(bot)) = self.bot_store.get_bot(&run.bot_id) else {
            return;
        };

        let now_ms = SystemClock.now().0;
        let _ = self.task_store.update_run(
            &run.id,
            RunPatch {
                status: Some("failed".to_owned()),
                finished_at: Some(Some(now_ms)),
                exit_summary: Some(Some(reason.to_owned())),
                ..Default::default()
            },
        );

        let tried_tail = {
            let mut map = self.run_retry_history.lock_unpoisoned();
            let entry = map.entry(task.id.clone()).or_default();
            let line = match detail {
                Some(d) => format!("Attempt {}: {reason} ({d})", run.attempt),
                None => format!("Attempt {}: {reason}", run.attempt),
            };
            entry.push(line);
            let start = entry.len().saturating_sub(5);
            entry[start..].to_vec()
        };

        if task.retry_count < task.max_retries {
            let next_retry = task.retry_count + 1;
            let ts = self.task_store.clone();
            let tid = task.id.clone();
            if let Ok(Ok(Some((updated_task, updated_bot)))) =
                tokio::task::spawn_blocking(move || {
                    ts.update_task(
                        &tid,
                        TaskPatch {
                            retry_count: Some(next_retry),
                            status: Some("in_progress".to_owned()),
                            updated_at: now_ms,
                            ..Default::default()
                        },
                    )
                })
                .await
            {
                self.emit_bot_and_task(&updated_bot, &updated_task);
            }

            let activity_entry = serde_json::json!({
                "kind": "task_event",
                "id": format!("act_{}", short_hex_12()),
                "taskId": task.id,
                "taskNumber": task.number,
                "summary": format!(
                    "Attempt {} failed ({reason}); retrying ({next_retry}/{})",
                    run.attempt, task.max_retries
                ),
                "createdAt": now_ms,
            });
            let ts2 = self.task_store.clone();
            let bid = bot.id.clone();
            let retry_turn_id = format!("retry_{}", run.id);
            let elapsed = (now_ms - run.started_at).max(1000);
            if let Ok(Ok(Some((item, _)))) = tokio::task::spawn_blocking(move || {
                ts2.append_activity_entry(&bid, &retry_turn_id, activity_entry, elapsed, now_ms)
            })
            .await
            {
                let rev = self.turns.next_revision();
                self.turns.emit_raw_event(
                    "conversation_item",
                    rev,
                    Some(&bot.id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot.id,
                        "item": bot_item_to_json(&item),
                    }),
                );
                self.turns.emit_bots_updated();
            }

            let retry_cwd = run.repo_root.as_deref().or(run.worktree_path.as_deref());
            let _ = self
                .start_run_for_task(
                    &task.id,
                    run.command.as_deref(),
                    retry_cwd,
                    run.branch.as_deref(),
                )
                .await;
            return;
        }

        let terminal_ref = BotTerminalRef {
            environment_id: self.environment_id.clone(),
            core_id: run.core_id.clone(),
            address: run.terminal_address.clone(),
            space_id: run.space_id.clone(),
        };
        let summary = match detail {
            Some(d) => format!("{reason}: {d}"),
            None => reason.to_owned(),
        };
        let meta = format!(
            "Stopped after {} {}",
            task.retry_count,
            if task.retry_count == 1 {
                "retry"
            } else {
                "retries"
            }
        );
        let payload = serde_json::json!({
            "taskId": task.id,
            "taskNumber": task.number,
            "title": task.title,
            "summary": summary,
            "meta": meta,
            "tried": tried_tail,
            "terminalRef": terminal_ref,
            "runId": run.id,
        });
        let intent_key = format!("{}:error:{}", task.id, run.attempt);
        self.open_and_broadcast_card(&bot.id, "error", &intent_key, payload, now_ms)
            .await;
        self.refresh_active_lease();
    }

    pub async fn handle_run_succeeded(self: &Arc<Self>, run_id: &str, summary: Option<&str>) {
        let Ok(Some(run)) = self.task_store.get_run(run_id) else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "canceled") {
            return;
        }
        let Ok(Some(task)) = self.task_store.get_task(&run.task_id) else {
            return;
        };

        let now_ms = SystemClock.now().0;

        // Capture read-only git worktree changes before marking run succeeded or cleaning up.
        if let (Some(wt_path), Some(proofs)) = (run.worktree_path.as_deref(), self.proofs()) {
            let captured =
                capture_worktree_diff(Path::new(wt_path), CaptureWorktreeDiffOptions::default())
                    .await;
            if !captured.unavailable && captured.total_files > 0 {
                let _ = self.task_store.update_run(
                    &run.id,
                    RunPatch {
                        status: Some("succeeded".to_owned()),
                        finished_at: Some(Some(now_ms)),
                        exit_summary: summary.map(|s| Some(s.to_owned())),
                        ..Default::default()
                    },
                );
                let terminal_ref = BotTerminalRef {
                    environment_id: self.environment_id.clone(),
                    core_id: run.core_id.clone(),
                    address: run.terminal_address.clone(),
                    space_id: run.space_id.clone(),
                };
                let summary_headline = summary
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("Completed work on {}", task.title));
                let file_word = if captured.total_files == 1 {
                    "file"
                } else {
                    "files"
                };
                let diff_line = format!(
                    "Changed {} {file_word} (+{} −{})",
                    captured.total_files, captured.additions, captured.deletions
                );
                let proof_input = CommitDeliveryProofInput {
                    bot_id: task.bot_id.clone(),
                    task_id: task.id.clone(),
                    run_id: Some(run.id.clone()),
                    title: Some(task.title.clone()),
                    elapsed_ms: Some((now_ms - task.created_at).max(1_000)),
                    summary: vec![summary_headline, diff_line],
                    criteria: Some(task.acceptance_criteria.clone()),
                    checks: vec!["Changes captured".to_owned()],
                    media: Vec::new(),
                    preview: Some(BotLivePreviewSpec {
                        state: "unavailable".to_owned(),
                        title: None,
                        note: Some("No live preview server detected for this task".to_owned()),
                        target_url: None,
                        environment_kind: None,
                        wake_estimate_seconds: None,
                    }),
                    files: captured.files,
                    additions: Some(captured.additions),
                    deletions: Some(captured.deletions),
                    total_files: Some(captured.total_files),
                    pr_url: None,
                    pr_label: None,
                    terminal_ref: Some(terminal_ref),
                    now_ms,
                };
                let _ = tokio::task::spawn_blocking(move || {
                    proofs.submit_captured_run_proof(proof_input)
                })
                .await;
                self.refresh_active_lease();
                return;
            }
        }

        let ts = self.task_store.clone();
        let rid = run_id.to_owned();
        let sum = summary.map(ToOwned::to_owned);
        if let Ok(Ok(Some((task, bot)))) = tokio::task::spawn_blocking(move || {
            ts.mark_run_and_task_succeeded(&rid, sum.as_deref(), now_ms)
        })
        .await
        {
            self.emit_bot_and_task(&bot, &task);
        }
        self.refresh_active_lease();
    }

    pub async fn check_active_run_durations(self: &Arc<Self>) {
        let Ok(active_runs) = self.task_store.list_active_runs() else {
            return;
        };
        let now_ms = SystemClock.now().0;
        for run in active_runs {
            if run.status != "running" {
                continue;
            }
            let Ok(Some(bot)) = self.bot_store.get_bot(&run.bot_id) else {
                continue;
            };
            let Some(rule) = bot
                .guardrails
                .iter()
                .find(|r| r.id == "max_run_duration" && r.enabled)
            else {
                continue;
            };
            if !rule.has_max_duration_ms || rule.max_duration_ms <= 0 {
                continue;
            }
            let elapsed = (now_ms - run.started_at).max(0);
            if elapsed >= rule.max_duration_ms {
                let bucket = elapsed / rule.max_duration_ms;
                let prompt_key = format!("max_run_duration:{bucket}");
                self.handle_run_interruption(
                    &run.id,
                    "Single-session duration limit reached. Continue?",
                    &prompt_key,
                    None,
                    None,
                )
                .await;
            }
        }
    }

    // ---- Internal Helpers ----

    async fn open_and_broadcast_card(
        &self,
        bot_id: &str,
        kind: &str,
        intent_key: &str,
        payload: Value,
        now_ms: i64,
    ) {
        let ts = self.task_store.clone();
        let bid = bot_id.to_owned();
        let kind_s = kind.to_owned();
        let ikey = intent_key.to_owned();
        let Ok(Ok(Some(outcome))) = tokio::task::spawn_blocking(move || {
            ts.open_task_decision_card(&bid, &kind_s, &ikey, payload, None, now_ms)
        })
        .await
        else {
            return;
        };

        if let Some(ref item) = outcome.item {
            let rev = self.turns.next_revision();
            self.turns.emit_raw_event(
                "conversation_item",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(item),
                }),
            );
        }
        self.emit_decision_card_updated(&outcome.bot, &outcome.card);
        if let Some(ref task) = outcome.task {
            let rev = self.turns.next_revision();
            self.turns.emit_raw_event(
                "task_updated",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "task_updated",
                    "revision": rev,
                    "botId": bot_id,
                    "task": task,
                    "bot": bot_summary_to_json(&outcome.bot),
                }),
            );
        }
        self.turns.emit_bots_updated();
    }

    fn emit_bot_and_task(&self, bot: &BotSummary, task: &BotTask) {
        let rev = self.turns.next_revision();
        self.turns.emit_raw_event(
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
        self.turns.emit_bots_updated();
    }

    fn emit_decision_card_updated(&self, bot: &BotSummary, card: &DecisionCardView) {
        let rev = self.turns.next_revision();
        self.turns.emit_raw_event(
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
                *lease_slot = Some(self.activity.acquire_lease());
            }
            if timer_slot.is_none() {
                let (tx, mut rx) = watch::channel(false);
                *timer_slot = Some(tx);
                let weak = Arc::downgrade(self);
                let token = self.run_supervisor_token.clone();
                self.tracker.spawn(async move {
                    let mut interval = tokio::time::interval(DURATION_CHECK_INTERVAL);
                    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    interval.tick().await;
                    loop {
                        tokio::select! {
                            biased;
                            () = token.cancelled() => break,
                            _ = async { let _ = rx.wait_for(|&stop| stop).await; } => break,
                            _ = interval.tick() => {
                                let Some(coord) = weak.upgrade() else {
                                    break;
                                };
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

pub fn extract_terminal_ref(payload: &Value) -> Option<BotTerminalRef> {
    let val = payload.get("terminalRef")?;
    serde_json::from_value(val.clone()).ok()
}

pub fn list_bot_tasks_for_snapshot(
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
