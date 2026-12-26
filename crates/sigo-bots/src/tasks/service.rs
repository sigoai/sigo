use super::{
    Arc, BotTask, BotTaskCriterion, CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse,
    CreateBotTaskRequest, CreateBotTaskResponse, CreateTaskInput, CreateTaskToolError,
    GetBotInboxResponse, ListBotTasksResponse, MAX_COMMAND_CHARS, MAX_CORRECTION_CHARS,
    MAX_CRITERIA_COUNT, MAX_CRITERION_CHARS, MAX_CWD_CHARS, MAX_GUARDRAILS_COUNT,
    MAX_TASK_SOURCE_CHARS, MAX_TASK_TITLE_CHARS, TaskCoordinator, TaskPatch, Trailer,
    UpdateBotPolicyRequest, UpdateBotPolicyResponse, UpdateBotTaskRequest, UpdateBotTaskResponse,
    bot_item_to_json, bot_not_found, bot_summary_to_json, delegated_answer_not_found, internal_err,
    invalid_request, is_valid_autonomy_level, is_valid_bot_id, is_valid_task_status,
    normalize_guardrails, project_bot_tasks_to_inbox, task_not_found,
};
use crate::stream_inbox::InboxEntries;
use sigo_types::patch::Patch;

impl TaskCoordinator {
    pub async fn list_tasks(&self, bot_id: &str) -> Result<ListBotTasksResponse, Trailer> {
        let bot_id = bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        if self
            .core
            .bot_store
            .get_bot(bot_id)
            .await
            .map_err(internal_err)?
            .is_none()
        {
            return Err(bot_not_found());
        }
        let tasks = self
            .task_store
            .list_tasks(Some(bot_id))
            .await
            .map_err(internal_err)?;
        let cards = self
            .core
            .turn_store
            .list_decision_cards(bot_id)
            .await
            .map_err(internal_err)?;
        let delegated = self
            .task_store
            .list_delegated_answers(bot_id)
            .await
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

        let now_ms = self.core.now_ms();
        let initial_status = if start_session {
            "in_progress"
        } else {
            "planned"
        };
        let ts = &self.task_store;
        let bid = bot_id.clone();
        let created = async {
            ts.create_task(CreateTaskInput {
                bot_id: bid,
                title,
                source,
                acceptance_criteria: criteria,
                status: initial_status.to_owned(),
                max_retries: 2,
                now_ms,
            })
            .await
        }
        .await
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
            self.emit_bot_and_task(&bot, &task).await;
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

        let Some(existing) = self
            .task_store
            .get_task(&task_id)
            .await
            .map_err(internal_err)?
        else {
            return Err(task_not_found());
        };
        if existing.bot_id != bot_id {
            return Err(task_not_found());
        }
        let now_ms = self.core.now_ms();

        match req.action.as_str() {
            "mark_read" => {
                let ts = &self.task_store;
                let tid = task_id.clone();
                let res = async {
                    ts.update_task(
                        &tid,
                        TaskPatch {
                            read: Some(true),
                            updated_at: now_ms,
                            ..Default::default()
                        },
                    )
                    .await
                }
                .await
                .map_err(internal_err)?;
                let Some((task, bot)) = res else {
                    return Err(task_not_found());
                };
                self.emit_bot_and_task(&bot, &task).await;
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
                let ts = &self.task_store;
                let bid = bot_id.clone();
                let tid = task_id.clone();
                let res = ts
                    .cancel_task(&bid, &tid, now_ms)
                    .await
                    .map_err(internal_err)?;
                let Some(outcome) = res else {
                    return Err(task_not_found());
                };
                for card in &outcome.expired_cards {
                    self.emit_decision_card_updated(&outcome.bot, card);
                }
                self.emit_bot_and_task(&outcome.bot, &outcome.task).await;
                self.refresh_active_lease().await;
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
                let ts = &self.task_store;
                let tid = task_id.clone();
                let res = async {
                    ts.update_task(
                        &tid,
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
                        },
                    )
                    .await
                }
                .await
                .map_err(internal_err)?;
                let Some((task, bot)) = res else {
                    return Err(task_not_found());
                };
                self.emit_bot_and_task(&bot, &task).await;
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

        let now_ms = self.core.now_ms();
        let ts = &self.task_store;
        let bid = bot_id.clone();
        let did = del_id.clone();
        let corr = correction.clone();
        let outcome = async { ts.correct_delegated_answer(&bid, &did, &corr, now_ms).await }
            .await
            .map_err(internal_err)?;

        let Some(outcome) = outcome else {
            return Err(delegated_answer_not_found());
        };

        let mut routed_to_terminal = false;
        if let Ok(Some(task)) = self
            .task_store
            .get_task(&outcome.delegated_answer.task_id)
            .await
            && let Some(ref term) = task.active_terminal
        {
            routed_to_terminal = self.supervisor.send_run_input(term, &correction).await;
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

        let delegated_answer_json =
            serde_json::to_string(&outcome.delegated_answer).map_err(internal_err)?;
        Ok(CorrectDelegatedAnswerResponse {
            bot: Some(outcome.bot),
            delegated_answer_json,
            routed_to_terminal,
        })
    }

    pub async fn update_policy(
        &self,
        req: &UpdateBotPolicyRequest,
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
            .update_bot_policy(bot_id, autonomy, guardrails.as_deref(), self.core.now_ms())
            .await
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        self.core.emit_bots_updated().await;
        Ok(UpdateBotPolicyResponse { bot: Some(bot) })
    }

    /// The Bot Inbox as task ID and JSON of each entry, in Inbox order.
    pub(crate) async fn inbox_entries(&self) -> Result<InboxEntries, Trailer> {
        let bots = self
            .core
            .bot_store
            .list_bots()
            .await
            .map_err(internal_err)?;
        let tasks = self
            .task_store
            .list_tasks(None)
            .await
            .map_err(internal_err)?;
        let pending_cards = self
            .core
            .turn_store
            .list_all_pending_decision_cards()
            .await
            .map_err(internal_err)?;
        Ok(project_bot_tasks_to_inbox(&bots, &tasks, &pending_cards)
            .into_iter()
            .filter_map(|entry| {
                let json = serde_json::to_string(&entry).ok()?;
                Some((entry.task_id, json))
            })
            .collect())
    }

    pub async fn get_inbox(&self) -> Result<GetBotInboxResponse, Trailer> {
        let entries = self.inbox_entries().await?;
        Ok(GetBotInboxResponse {
            environment_id: self.core.environment_id.clone(),
            revision: self.core.current_revision(),
            entries_json: entries.into_iter().map(|(_, json)| json).collect(),
        })
    }

    pub(super) async fn create_task_from_tool_impl(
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
        Ok(serde_json::from_str::<BotTask>(&resp.task_json)?)
    }
}
