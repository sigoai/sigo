//! What a person sees and decides of the **Requests** agents make while they work for a Bot.

use rusqlite::Connection;
use sigo_protocol::bots::v1::{
    AgentRequestAnswer, AgentRequestFile, AgentRequestKind, AgentRequestOption,
    AgentRequestQuestion, AgentRequestState, AnswerAgentRequestRequest, AttemptRequest,
    CorrectAgentAnswerRequest, DecideAgentGuardrailRequest, LocalTask,
};
use sigo_rpc::Trailer;
use sigo_types::id::TaskId;

use super::local_tasks::{request_id, task_id};
use super::{invalid_request, trailer};
use crate::attempt_machine::{
    AgentReply, AskedOf, AttemptEffect, AttemptRefused, GuardrailDecision, OwnerCommand,
    QuestionReply, RequestId, RequestStatus, TaskWork,
};
use crate::attempts::{AttemptsError, pending_effects};
use crate::foreman::{Asked, AskedKind, Record, Records};
use crate::local_tasks::{LocalTaskWork, MAX_FEEDBACK_CHARS};

impl LocalTaskWork {
    pub(crate) async fn answer_agent(
        &self,
        request: AnswerAgentRequestRequest,
    ) -> Result<LocalTask, Trailer> {
        let task = task_id(request.task_id)?;
        let id = request_id(&request.request_id)?;
        let (asked_of, asked) = self.asked(&task, &id).await?;
        let answers = request
            .answers
            .into_iter()
            .map(reply)
            .collect::<Option<_>>();
        let reply = answers
            .and_then(|answers| asked.reply(answers))
            .ok_or_else(|| {
                invalid_request("The answer does not fit the question. Read the question again.")
            })?;
        let answer = asked.words(&reply);
        let request_id = id.clone();
        // A question that hit a Guardrail has nothing to approve. For any other request that did,
        // the machine refuses a plain answer.
        let command = if asked_of == AskedOf::OwnerGuardrail
            && matches!(asked.kind, AskedKind::Question | AskedKind::Stopped)
        {
            OwnerCommand::DecideGuardrail {
                request: request_id,
                decision: GuardrailDecision::Reply(reply),
            }
        } else {
            OwnerCommand::AnswerQuestion {
                request: request_id,
                reply,
            }
        };
        self.decide(
            task,
            &request.operation_id,
            command,
            move |conn, task, now_ms| Records { conn, task }.answer(&id, &answer, now_ms, None),
        )
        .await
    }

    pub(crate) async fn decide_guardrail(
        &self,
        request: DecideAgentGuardrailRequest,
    ) -> Result<LocalTask, Trailer> {
        let task = task_id(request.task_id)?;
        let id = request_id(&request.request_id)?;
        let (_, asked) = self.asked(&task, &id).await?;
        let place = if request.approve {
            approvable(&asked)
        } else {
            asked.decline()
        };
        let place = place.ok_or_else(|| {
            invalid_request(
                "Sigo does not know which option of this request does that. Answer it in the \
                 terminal of the agent.",
            )
        })?;
        let answer = asked.words(&AgentReply::Option(place));
        let command = OwnerCommand::DecideGuardrail {
            request: id.clone(),
            decision: if request.approve {
                GuardrailDecision::Approve
            } else {
                GuardrailDecision::Decline
            },
        };
        self.decide(
            task,
            &request.operation_id,
            command,
            move |conn, task, now_ms| Records { conn, task }.answer(&id, &answer, now_ms, None),
        )
        .await
    }

    pub(crate) async fn correct_agent_answer(
        &self,
        request: CorrectAgentAnswerRequest,
    ) -> Result<LocalTask, Trailer> {
        let task = task_id(request.task_id)?;
        let text = request.text.trim().to_owned();
        if text.is_empty() || text.chars().count() > MAX_FEEDBACK_CHARS {
            return Err(invalid_request(format!(
                "Write a correction of 1 to {MAX_FEEDBACK_CHARS} characters."
            )));
        }
        let id = request_id(&request.request_id)?;
        let command = OwnerCommand::CorrectAnswer {
            request: id.clone(),
            text: text.clone(),
        };
        self.decide(
            task,
            &request.operation_id,
            command,
            move |conn, task, now_ms| Records { conn, task }.correct(&id, &text, now_ms),
        )
        .await
    }

    async fn asked(&self, task: &TaskId, id: &RequestId) -> Result<(AskedOf, Asked), Trailer> {
        let (task, id) = (task.clone(), id.clone());
        self.attempts
            .snapshot(move |attempts, conn| {
                let (work, _) = attempts.read_in(conn, &task)?;
                let request = work.request(&id);
                let record = Records { conn, task: &task }.find(&id)?;
                match (request, record) {
                    (Some(request), Some(record)) => Ok((request.asked_of, record.asked)),
                    _ => Err(AttemptRefused::NotFound {
                        id: id.as_str().to_owned(),
                    }
                    .into()),
                }
            })
            .await
            .map_err(trailer)
    }
}

fn reply(answer: AgentRequestAnswer) -> Option<QuestionReply> {
    let options = answer.options.into_iter().map(usize::try_from);
    Some(QuestionReply {
        options: options.collect::<Result<_, _>>().ok()?,
        text: answer.text.trim().to_owned(),
    })
}

/// What waits for an answer, and every answer of the Bot, oldest first.
pub(crate) fn show_requests(
    conn: &Connection,
    task: &TaskId,
    work: &TaskWork,
) -> Result<Vec<AttemptRequest>, AttemptsError> {
    if work.requests.is_empty() {
        return Ok(Vec::new());
    }
    let effects = pending_effects(conn, task)?;
    let corrects = |id: &RequestId| {
        effects.iter().any(|pending| {
            matches!(pending, AttemptEffect::SendCorrection { request, .. } if request == id)
        })
    };
    let mut shown = Vec::new();
    for record in (Records { conn, task }).all()? {
        let Some(request) = work.request(&record.request) else {
            continue;
        };
        let by_bot = request.asked_of == AskedOf::Supervisor;
        let state = match request.status {
            RequestStatus::Open if by_bot => AgentRequestState::WithBot,
            RequestStatus::Open => AgentRequestState::WaitsForOwner,
            RequestStatus::Sending => AgentRequestState::Sending,
            RequestStatus::Answered if by_bot => AgentRequestState::Answered,
            RequestStatus::Corrected => AgentRequestState::Corrected,
            RequestStatus::Answered | RequestStatus::Gone | RequestStatus::Expired => continue,
        };
        shown.push(AttemptRequest {
            attempt_id: request.attempt.as_str().to_owned(),
            answered_by_bot: by_bot
                && matches!(
                    request.status,
                    RequestStatus::Answered | RequestStatus::Corrected
                ),
            correction_waiting: corrects(&request.id),
            ..show_record(for_reader(record, by_bot), state)
        });
    }
    Ok(shown)
}

/// What an agent said when it stopped can be long, so on the card of the owner it stands below a
/// short question. Beside an answer of the Bot it is the question.
fn for_reader(mut record: Record, by_bot: bool) -> Record {
    let asked = &mut record.asked;
    if asked.kind == AskedKind::Stopped
        && !by_bot
        && let Some(question) = asked.questions.first_mut()
    {
        let title = format!("{} How should it go on?", asked.about);
        asked.about = std::mem::replace(&mut question.text, title);
    }
    record
}

/// The option that allows it this one time. Nobody approves what Sigo could not show whole.
fn approvable(asked: &Asked) -> Option<usize> {
    asked.once().filter(|_| !asked.cut)
}

fn show_record(record: Record, state: AgentRequestState) -> AttemptRequest {
    let asked = record.asked;
    let is_settled = matches!(
        state,
        AgentRequestState::Answered | AgentRequestState::Corrected
    );
    AttemptRequest {
        id: record.request.as_str().to_owned(),
        kind: match asked.kind {
            AskedKind::Question | AskedKind::Stopped => AgentRequestKind::Question,
            AskedKind::Permission => AgentRequestKind::Permission,
            AskedKind::List => AgentRequestKind::List,
            AskedKind::Screen => AgentRequestKind::Screen,
        }
        .into(),
        state: state.into(),
        can_approve: approvable(&asked).is_some(),
        cut: asked.cut,
        agent_not_signed_in: asked.is_not_signed_in(),
        about: asked.about,
        command: asked.command,
        files: asked
            .files
            .into_iter()
            .map(|file| AgentRequestFile {
                path: file.path,
                added: file.added,
                removed: file.removed,
                lines: if is_settled { Vec::new() } else { file.lines },
            })
            .collect(),
        questions: asked
            .questions
            .into_iter()
            .map(|question| AgentRequestQuestion {
                text: question.text,
                several: question.several,
                options: question
                    .options
                    .into_iter()
                    .map(|option| AgentRequestOption {
                        label: option.label,
                        description: option.description,
                    })
                    .collect(),
                own_words: question.own_words,
            })
            .collect(),
        guardrail: record.guardrail,
        answer: record.answer.unwrap_or_default(),
        correction: record.correction.unwrap_or_default(),
        asked_at: record.asked_at,
        answered_at: record.answered_at,
        reason: record.reason.unwrap_or_default(),
        ..AttemptRequest::default()
    }
}
