use super::{
    Arc, BotDelegatedAnswer, BotSummary, BotTask, BotTaskCriterion, CreateTaskInput,
    CreateTaskToolError, DecisionCardView, MAX_COMMAND_CHARS, MAX_CORRECTION_CHARS,
    MAX_CRITERIA_COUNT, MAX_CRITERION_CHARS, MAX_CWD_CHARS, MAX_TASK_SOURCE_CHARS,
    MAX_TASK_TITLE_CHARS, TaskCoordinator, TaskError, TaskPatch, bot_item_to_json,
    bot_summary_to_json, normalize_guardrails, project_bot_tasks_to_inbox,
};
use crate::records::BotGuardrailRule;
use crate::stream_inbox::InboxEntries;
use sigo_types::error::DomainError;
use sigo_types::id::{BotId, DelegatedAnswerId, TaskId};
use sigo_types::patch::Patch;

pub(super) struct TaskList {
    pub tasks: Vec<BotTask>,
    pub cards: Vec<DecisionCardView>,
    pub delegated: Vec<BotDelegatedAnswer>,
}

pub(super) struct NewTask {
    pub bot_id: BotId,
    pub title: String,
    pub source: String,
    pub acceptance_criteria: Vec<String>,
    pub start_session: bool,
    pub command: String,
    pub cwd: String,
}

pub(super) enum TaskAction {
    MarkRead,
    Cancel,
    SetStatus {
        status: Option<String>,
        criteria: Option<Vec<BotTaskCriterion>>,
    },
}

impl TaskCoordinator {
    pub(super) async fn load_tasks(&self, bot_id: &BotId) -> Result<TaskList, TaskError> {
        if self.core.bot_store.get_bot(bot_id).await?.is_none() {
            return Err(TaskError::BotNotFound);
        }
        let tasks = self.task_store.list_tasks(Some(bot_id)).await?;
        let cards = self.core.turn_store.list_decision_cards(bot_id).await?;
        let delegated = self.task_store.list_delegated_answers(bot_id).await?;
        Ok(TaskList {
            tasks,
            cards,
            delegated,
        })
    }

    pub(super) async fn create(
        self: &Arc<Self>,
        req: NewTask,
    ) -> Result<(BotTask, BotSummary), TaskError> {
        let title = req.title.trim().to_owned();
        if title.is_empty() || title.chars().count() > MAX_TASK_TITLE_CHARS {
            return Err(TaskError::InvalidRequest("Invalid CreateBotTaskRequest."));
        }

        let source = if req.source.trim().is_empty() {
            "conversation".to_owned()
        } else {
            let s = req.source.trim().to_owned();
            if s.chars().count() > MAX_TASK_SOURCE_CHARS {
                return Err(TaskError::InvalidRequest(
                    "Task source exceeds 80 characters.",
                ));
            }
            s
        };
        if req.acceptance_criteria.len() > MAX_CRITERIA_COUNT {
            return Err(TaskError::InvalidRequest("Too many acceptance criteria."));
        }
        let mut criteria = Vec::with_capacity(req.acceptance_criteria.len());
        for (idx, raw) in req.acceptance_criteria.iter().enumerate() {
            let text = raw.trim();
            if text.is_empty() || text.chars().count() > MAX_CRITERION_CHARS {
                return Err(TaskError::InvalidRequest("Invalid acceptance criterion."));
            }
            criteria.push(BotTaskCriterion {
                id: format!("ac_{}", idx + 1).parse()?,
                text: text.to_owned(),
                status: "pending".to_owned(),
                note: None,
            });
        }
        let command = (!req.command.trim().is_empty()).then(|| req.command.trim().to_owned());
        if let Some(ref c) = command
            && c.chars().count() > MAX_COMMAND_CHARS
        {
            return Err(TaskError::InvalidRequest(
                "Task command exceeds 1000 characters.",
            ));
        }
        let cwd = (!req.cwd.trim().is_empty()).then(|| req.cwd.trim().to_owned());
        if let Some(ref d) = cwd
            && d.chars().count() > MAX_CWD_CHARS
        {
            return Err(TaskError::InvalidRequest(
                "Task cwd exceeds 4096 characters.",
            ));
        }
        let start_session = req.start_session;
        let now_ms = self.core.now_ms();
        let initial_status = if start_session {
            "in_progress"
        } else {
            "planned"
        };
        let ts = &self.task_store;

        let created = ts
            .create_task(CreateTaskInput {
                bot_id: req.bot_id,
                title,
                source,
                acceptance_criteria: criteria,
                status: initial_status.to_owned(),
                max_retries: 2,
                now_ms,
            })
            .await?;

        let Some((mut task, mut bot)) = created else {
            return Err(TaskError::BotNotFound);
        };

        if start_session
            && let Ok(Some((started_task, started_bot))) = self
                .start_run_for_task(&task.id, command.as_deref(), cwd.as_deref(), None)
                .await
        {
            task = started_task;
            bot = started_bot;
        } else {
            self.emit_bot_and_task(&bot, &task).await;
        }

        Ok((task, bot))
    }

    /// Helper invoked by the built-in `bot_create_task` turn tool.
    pub async fn create_task_from_tool(
        self: &Arc<Self>,
        bot_id: &BotId,
        title: &str,
        acceptance_criteria: Vec<String>,
        command: Option<String>,
    ) -> Result<BotTask, CreateTaskToolError> {
        let (task, _) = self
            .create(NewTask {
                bot_id: bot_id.clone(),
                title: title.to_owned(),
                source: "conversation".to_owned(),
                acceptance_criteria,
                start_session: true,
                command: command.unwrap_or_default(),
                cwd: String::new(),
            })
            .await?;
        Ok(task)
    }

    pub(super) async fn owned_task(
        &self,
        bot_id: &BotId,
        task_id: &TaskId,
    ) -> Result<BotTask, TaskError> {
        self.task_store
            .get_task(task_id)
            .await?
            .filter(|task| &task.bot_id == bot_id)
            .ok_or(TaskError::TaskNotFound)
    }

    pub(super) async fn apply_action(
        self: &Arc<Self>,
        existing: BotTask,
        action: TaskAction,
    ) -> Result<(BotTask, BotSummary), TaskError> {
        let now_ms = self.core.now_ms();
        let patch = match action {
            TaskAction::MarkRead => TaskPatch {
                read: Some(true),
                updated_at: now_ms,
                ..Default::default()
            },
            TaskAction::Cancel => {
                if let Some(ref term) = existing.active_terminal {
                    self.supervisor.stop_run(term).await;
                }
                let outcome = self
                    .task_store
                    .cancel_task(&existing.bot_id, &existing.id, now_ms)
                    .await?
                    .ok_or(TaskError::TaskNotFound)?;
                for card in &outcome.expired_cards {
                    self.emit_decision_card_updated(&outcome.bot, card);
                }
                self.emit_bot_and_task(&outcome.bot, &outcome.task).await;
                self.refresh_active_lease().await;
                return Ok((outcome.task, outcome.bot));
            }
            TaskAction::SetStatus { status, criteria } => {
                let next_status = status.unwrap_or(existing.status);
                let is_done = next_status == "done";
                TaskPatch {
                    status: Some(next_status),
                    acceptance_criteria: criteria,
                    completed_at: if is_done {
                        Patch::Set(Some(now_ms))
                    } else {
                        Patch::Keep
                    },
                    read: is_done.then_some(false),
                    updated_at: now_ms,
                    ..Default::default()
                }
            }
        };
        let (task, bot) = self
            .task_store
            .update_task(&existing.id, patch)
            .await?
            .ok_or(TaskError::TaskNotFound)?;
        self.emit_bot_and_task(&bot, &task).await;
        Ok((task, bot))
    }

    pub(super) async fn correct_answer(
        self: &Arc<Self>,
        bot_id: BotId,
        del_id: DelegatedAnswerId,
        correction: &str,
    ) -> Result<(BotDelegatedAnswer, BotSummary, bool), TaskError> {
        let correction = correction.trim();
        if correction.is_empty() || correction.chars().count() > MAX_CORRECTION_CHARS {
            return Err(TaskError::InvalidRequest(
                "Invalid CorrectDelegatedAnswerRequest.",
            ));
        }

        let now_ms = self.core.now_ms();
        let ts = &self.task_store;

        let outcome = ts
            .correct_delegated_answer(&bot_id, &del_id, correction, now_ms)
            .await?;

        let Some(outcome) = outcome else {
            return Err(TaskError::DelegatedAnswerNotFound);
        };

        let mut routed_to_terminal = false;
        if let Ok(Some(task)) = self
            .task_store
            .get_task(&outcome.delegated_answer.task_id)
            .await
            && let Some(ref term) = task.active_terminal
        {
            routed_to_terminal = self.supervisor.send_run_input(term, correction).await;
        }

        let rev = self.core.next_revision();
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
        self.core
            .emit_event("delegated_answer_updated", rev, Some(&bot_id), &evt);
        self.core.emit_bots_updated().await;

        Ok((outcome.delegated_answer, outcome.bot, routed_to_terminal))
    }

    pub(super) async fn set_policy(
        &self,
        bot_id: BotId,
        autonomy: Option<&str>,
        guardrails: Option<Vec<BotGuardrailRule>>,
    ) -> Result<BotSummary, TaskError> {
        let guardrails = guardrails.as_deref().map(normalize_guardrails);
        let Some(bot) = self
            .task_store
            .update_bot_policy(&bot_id, autonomy, guardrails.as_deref(), self.core.now_ms())
            .await?
        else {
            return Err(TaskError::BotNotFound);
        };
        self.core.emit_bots_updated().await;
        Ok(bot)
    }

    /// The Bot Inbox as task ID and JSON of each entry, in Inbox order.
    pub(crate) async fn inbox_entries(&self) -> Result<InboxEntries, DomainError> {
        let bots = self
            .core
            .bot_store
            .list_bots()
            .await
            .map_err(TaskError::Store)?;
        let tasks = self
            .task_store
            .list_tasks(None)
            .await
            .map_err(TaskError::Store)?;
        let pending_cards = self
            .core
            .turn_store
            .list_all_pending_decision_cards()
            .await
            .map_err(TaskError::Store)?;
        Ok(project_bot_tasks_to_inbox(&bots, &tasks, &pending_cards)
            .into_iter()
            .filter_map(|entry| {
                let json = serde_json::to_string(&entry).ok()?;
                Some((entry.task_id, json))
            })
            .collect())
    }
}
