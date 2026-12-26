use super::{
    BotTaskCriterion, CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse,
    GetBotInboxResponse, ListBotTasksResponse, MAX_CORRECTION_CHARS, MAX_CRITERIA_COUNT,
    MAX_GUARDRAILS_COUNT, TaskCoordinator, TaskPatch, Trailer, UpdateBotPolicyRequest,
    UpdateBotPolicyResponse, UpdateBotTaskRequest, UpdateBotTaskResponse, bot_item_to_json,
    bot_not_found, bot_summary_to_json, delegated_answer_not_found, internal_err, invalid_request,
    is_valid_autonomy_level, is_valid_bot_id, is_valid_task_status, normalize_guardrails,
    store::project_bot_tasks_to_inbox, task_not_found,
};
use sigo_types::patch::Patch;

impl TaskCoordinator {
    pub fn list_tasks(&self, bot_id: &str) -> Result<ListBotTasksResponse, Trailer> {
        let bot_id = bot_id.trim();
        if !is_valid_bot_id(bot_id) {
            return Err(invalid_request("Invalid botId."));
        }
        if self
            .core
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
            .core
            .turn_store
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

    pub async fn update_task(
        &self,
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
        let now_ms = self.core.now_ms();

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
        &self,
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
        self.core.emit_bots_updated();

        let delegated_answer_json =
            serde_json::to_string(&outcome.delegated_answer).map_err(internal_err)?;
        Ok(CorrectDelegatedAnswerResponse {
            bot: Some(outcome.bot),
            delegated_answer_json,
            routed_to_terminal: false,
        })
    }

    pub fn update_policy(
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
            .map_err(internal_err)?
        else {
            return Err(bot_not_found());
        };
        self.core.emit_bots_updated();
        Ok(UpdateBotPolicyResponse { bot: Some(bot) })
    }

    /// The Bot Inbox as task ID and JSON of each entry, in Inbox order.
    pub(crate) fn inbox_entries(&self) -> Result<Vec<(String, String)>, Trailer> {
        let bots = self.core.bot_store.list_bots().map_err(internal_err)?;
        let tasks = self.task_store.list_tasks(None).map_err(internal_err)?;
        let pending_cards = self
            .core
            .turn_store
            .list_all_pending_decision_cards()
            .map_err(internal_err)?;
        Ok(project_bot_tasks_to_inbox(&bots, &tasks, &pending_cards)
            .into_iter()
            .filter_map(|entry| {
                let json = serde_json::to_string(&entry).ok()?;
                Some((entry.task_id, json))
            })
            .collect())
    }

    pub fn get_inbox(&self) -> Result<GetBotInboxResponse, Trailer> {
        let entries = self.inbox_entries()?;
        Ok(GetBotInboxResponse {
            environment_id: self.core.environment_id.clone(),
            revision: self.core.current_revision(),
            entries_json: entries.into_iter().map(|(_, json)| json).collect(),
            local_tasks: None,
        })
    }
}
