//! What is left of the Tasks before ADR-0103: their stored rows, which clients still read until
//! SIGO-1330 moves them, and a Bot's policy. Nothing starts or supervises an agent here.

#[expect(
    dead_code,
    reason = "SIGO-1325 judges the requests of an Attempt's agent with these rules"
)]
pub(crate) mod guardrails;
pub(crate) mod store;

mod service;

use std::sync::Arc;

use sigo_protocol::bots::v1::{
    BotSummary, CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse, GetBotInboxResponse,
    ListBotTasksResponse, UpdateBotPolicyRequest, UpdateBotPolicyResponse, UpdateBotTaskRequest,
    UpdateBotTaskResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
use sigo_types::error::codes;

pub(crate) use self::guardrails::{RunPermission, answer_of_reply};
use self::guardrails::{is_valid_autonomy_level, normalize_guardrails};
use self::store::{BotDelegatedAnswer, BotTask, BotTaskCriterion, TaskPatch, TaskStore};
use crate::core::BotCore;
use crate::presets::is_valid_bot_id;
use crate::turns::store::DecisionCardView;
use crate::turns::{bot_item_to_json, bot_summary_to_json};

const MAX_CRITERIA_COUNT: usize = 20;
const MAX_CORRECTION_CHARS: usize = 4000;
const MAX_GUARDRAILS_COUNT: usize = 32;

/// Serves the stored Tasks, delegated answers and policy of Bots, and the Bot Inbox.
pub struct TaskCoordinator {
    task_store: TaskStore,
    core: Arc<BotCore>,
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
    pub(crate) fn new(core: Arc<BotCore>) -> Arc<Self> {
        Arc::new(Self {
            task_store: core.task_store.clone(),
            core,
        })
    }

    pub fn task_store(&self) -> &TaskStore {
        &self.task_store
    }

    /// Cancels the Tasks in progress of a Bot that moves away. Those that wait for acceptance stay.
    pub async fn interrupt_active_tasks_for_migration(
        &self,
        bot_id: &str,
    ) -> Result<(Vec<String>, u32), Trailer> {
        let (tasks, bot_id) = (self.task_store.clone(), bot_id.to_owned());
        let now_ms = self.core.now_ms();
        let interrupt = move || {
            let mut interrupted = Vec::new();
            let mut pending_acceptance = 0;
            for task in tasks.list_tasks(Some(&bot_id))? {
                if task.status == "needs_you" {
                    pending_acceptance += 1;
                }
                if matches!(task.status.as_str(), "in_progress" | "waiting")
                    && tasks.cancel_task(&bot_id, &task.id, now_ms)?.is_some()
                {
                    interrupted.push(task.id);
                }
            }
            Ok::<_, StoreError>((interrupted, pending_acceptance))
        };
        tokio::task::spawn_blocking(interrupt)
            .await
            .map_err(internal_err)?
            .map_err(internal_err)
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
}
