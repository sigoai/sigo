//! Protobuf and JSON projections for Tasks, delegated answers, policy and Inbox.

use std::str::FromStr;
use std::sync::Arc;

use serde::Serialize;
use sigo_protocol::bots::v1::{
    CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse, CreateBotTaskRequest,
    CreateBotTaskResponse, GetBotInboxResponse, ListBotTasksResponse, UpdateBotPolicyRequest,
    UpdateBotPolicyResponse, UpdateBotTaskRequest, UpdateBotTaskResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::{DomainError, IntoDomainError};
use sigo_types::id::{BotId, IdError};

use super::service::{NewTask, TaskAction};
use super::{
    MAX_CRITERIA_COUNT, MAX_GUARDRAILS_COUNT, TaskCoordinator, TaskError, is_valid_autonomy_level,
    is_valid_task_status,
};

fn parse_id<T: FromStr<Err = IdError>>(raw: &str, message: &'static str) -> Result<T, Trailer> {
    raw.trim().parse().map_err(|source| {
        TaskError::InvalidId { message, source }
            .into_domain_error()
            .into()
    })
}

fn encode(value: &impl Serialize) -> Result<String, Trailer> {
    serde_json::to_string(value)
        .map_err(|err| Trailer::error(StatusCode::Internal, "", err.to_string()))
}

fn encode_list(values: &[impl Serialize]) -> Vec<String> {
    values
        .iter()
        .filter_map(|value| serde_json::to_string(value).ok())
        .collect()
}

impl TaskCoordinator {
    pub async fn list_tasks(&self, bot_id: &BotId) -> Result<ListBotTasksResponse, Trailer> {
        let list = self.load_tasks(bot_id).await.map_err(DomainError::from)?;
        Ok(ListBotTasksResponse {
            tasks_json: encode_list(&list.tasks),
            decision_cards_json: encode_list(&list.cards),
            delegated_answers_json: encode_list(&list.delegated),
        })
    }

    pub async fn create_task(
        self: &Arc<Self>,
        req: CreateBotTaskRequest,
    ) -> Result<CreateBotTaskResponse, Trailer> {
        let bot_id = parse_id(&req.bot_id, "Invalid CreateBotTaskRequest.")?;
        let (task, bot) = self
            .create(NewTask {
                bot_id,
                title: req.title,
                source: req.source,
                acceptance_criteria: req.acceptance_criteria,
                start_session: !req.has_start_session || req.start_session,
                command: req.command,
                cwd: req.cwd,
            })
            .await
            .map_err(DomainError::from)?;
        Ok(CreateBotTaskResponse {
            bot: Some(bot.into()),
            task_json: encode(&task)?,
        })
    }

    pub async fn update_task(
        self: &Arc<Self>,
        req: UpdateBotTaskRequest,
    ) -> Result<UpdateBotTaskResponse, Trailer> {
        let message = "Invalid UpdateBotTaskRequest.";
        let bot_id = parse_id(&req.bot_id, message)?;
        let task_id = parse_id(&req.task_id, message)?;
        // Resolve ownership before validating the action, including malformed criteria.
        let existing = self
            .owned_task(&bot_id, &task_id)
            .await
            .map_err(DomainError::from)?;
        let action = parse_action(&req).map_err(DomainError::from)?;
        let (task, bot) = self
            .apply_action(existing, action)
            .await
            .map_err(DomainError::from)?;
        Ok(UpdateBotTaskResponse {
            bot: Some(bot.into()),
            task_json: encode(&task)?,
        })
    }

    pub async fn correct_delegated_answer(
        self: &Arc<Self>,
        req: CorrectDelegatedAnswerRequest,
    ) -> Result<CorrectDelegatedAnswerResponse, Trailer> {
        let message = "Invalid CorrectDelegatedAnswerRequest.";
        let bot_id = parse_id(&req.bot_id, message)?;
        let answer_id = parse_id(&req.delegated_answer_id, message)?;
        let (answer, bot, routed_to_terminal) = self
            .correct_answer(bot_id, answer_id, &req.correction)
            .await
            .map_err(DomainError::from)?;
        Ok(CorrectDelegatedAnswerResponse {
            bot: Some(bot.into()),
            delegated_answer_json: encode(&answer)?,
            routed_to_terminal,
        })
    }

    pub async fn update_policy(
        &self,
        req: &UpdateBotPolicyRequest,
    ) -> Result<UpdateBotPolicyResponse, Trailer> {
        let bot_id = parse_id(&req.bot_id, "Invalid botId.")?;
        let level = req.autonomy_level.trim();
        if !level.is_empty() && !is_valid_autonomy_level(level) {
            return Err(
                DomainError::from(TaskError::InvalidRequest("Invalid autonomyLevel.")).into(),
            );
        }
        let guardrails = if req.has_guardrails {
            if req.guardrails.len() > MAX_GUARDRAILS_COUNT {
                return Err(DomainError::from(TaskError::InvalidRequest(
                    "Too many guardrail rules.",
                ))
                .into());
            }
            let rules = req
                .guardrails
                .iter()
                .cloned()
                .map(TryInto::try_into)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|source| TaskError::InvalidId {
                    message: "Invalid guardrail ID.",
                    source,
                })
                .map_err(DomainError::from)?;
            Some(rules)
        } else {
            None
        };
        let bot = self
            .set_policy(bot_id, (!level.is_empty()).then_some(level), guardrails)
            .await
            .map_err(DomainError::from)?;
        Ok(UpdateBotPolicyResponse {
            bot: Some(bot.into()),
        })
    }

    pub async fn get_inbox(&self) -> Result<GetBotInboxResponse, Trailer> {
        let entries = self.inbox_entries().await?;
        Ok(GetBotInboxResponse {
            environment_id: self.core.environment_id.to_string(),
            revision: self.core.current_revision(),
            entries_json: entries.into_iter().map(|(_, json)| json).collect(),
        })
    }
}

fn parse_action(req: &UpdateBotTaskRequest) -> Result<TaskAction, TaskError> {
    match req.action.as_str() {
        "mark_read" => Ok(TaskAction::MarkRead),
        "cancel" => Ok(TaskAction::Cancel),
        "set_status" => {
            let status = req.status.trim();
            if !status.is_empty() && !is_valid_task_status(status) {
                return Err(TaskError::InvalidRequest("Invalid BotTask status."));
            }
            let criteria = if req.has_criteria {
                if req.criteria_json.len() > MAX_CRITERIA_COUNT {
                    return Err(TaskError::InvalidRequest("Too many criteria."));
                }
                Some(
                    req.criteria_json
                        .iter()
                        .map(|raw| serde_json::from_str(raw))
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(TaskError::InvalidCriterion)?,
                )
            } else {
                None
            };
            Ok(TaskAction::SetStatus {
                status: (!status.is_empty()).then(|| status.to_owned()),
                criteria,
            })
        }
        _ => Err(TaskError::InvalidRequest("Invalid UpdateBotTask action.")),
    }
}

#[cfg(test)]
mod tests;
