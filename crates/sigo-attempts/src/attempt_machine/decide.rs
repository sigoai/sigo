use super::types::{
    AgentReply, AgentRequest, AnswerStatus, AskedOf, Attempt, AttemptEffect, AttemptEnd, AttemptId,
    AttemptInput, AttemptOrigin, AttemptPlace, AttemptRefused, AttemptStatus, AttemptTerminal,
    BotTerminal, CannotLend, DeliveryRevision, FailureQuestion, Feedback, Judge, LossReason,
    MAX_SEND_BACKS, OwnerCommand, OwnerDecision, RequestClass, RequestId, RequestStatus,
    ReviewStatus, RevisionNumber, StartPlace, Supervision, SupervisorAnswer, SupervisorCommand,
    SupervisorWake, SystemEvent, TaskOutcome, TaskWork, TerminalHold, WorkDirectory,
};

type Decided = Result<Vec<AttemptEffect>, AttemptRefused>;

/// Changes `work` in place. The caller drops `work` when the input is refused.
pub(super) fn decide(
    work: &mut TaskWork,
    input: AttemptInput,
    supervision: Supervision,
) -> Decided {
    if work.outcome != TaskOutcome::Open {
        return Err(AttemptRefused::TaskClosed);
    }
    match input {
        AttemptInput::Supervisor(SupervisorCommand::Answer { .. })
            if supervision != Supervision::Automated =>
        {
            Err(AttemptRefused::StaleRequest)
        }
        AttemptInput::Supervisor(_) | AttemptInput::Owner(OwnerCommand::Lend { .. })
            if supervision != Supervision::Automated =>
        {
            Err(AttemptRefused::NotAskedOfYou)
        }
        // A Bot has nothing to read or type into outside of a terminal.
        AttemptInput::Owner(OwnerCommand::Start {
            attempt,
            place: StartPlace::Outside { .. },
        }) if supervision == Supervision::Automated => Err(AttemptRefused::NoTerminal { attempt }),
        AttemptInput::Owner(OwnerCommand::TakeOver { .. } | OwnerCommand::EndWork { .. })
            if supervision == Supervision::Automated =>
        {
            Err(AttemptRefused::NotAskedOfYou)
        }
        AttemptInput::Supervisor(command) => decide_supervisor(work, command),
        AttemptInput::Owner(command) => decide_owner(work, command),
        AttemptInput::System(event) => decide_system(work, event, supervision),
    }
}

fn decide_supervisor(work: &mut TaskWork, command: SupervisorCommand) -> Decided {
    match command {
        SupervisorCommand::Dispatch { attempt, directory } => {
            no_unfinished(work)?;
            // Work that leaves something to follow up has its own command, with its own limit.
            if work.has_waiting_result() {
                return Err(AttemptRefused::ResultWaiting);
            }
            if work.last_failed().is_some() {
                return Err(AttemptRefused::RestartInstead);
            }
            start_terminal(work, attempt, AttemptOrigin::Dispatched, directory)
        }
        SupervisorCommand::Answer { request, answer } => {
            if work.request(&request).is_some_and(|it| {
                it.status == RequestStatus::Expired
                    && work
                        .unfinished_attempt()
                        .is_some_and(|attempt| attempt.id == it.attempt)
            }) {
                return Err(AttemptRefused::StaleRequest);
            }
            let request = open_request(work, &request, AskedOf::Supervisor)?;
            Ok(match answer {
                SupervisorAnswer::Reply(reply) => {
                    request.status = RequestStatus::Sending;
                    vec![send_reply(request, reply)]
                }
                SupervisorAnswer::PassToOwner => vec![pass_to_owner(request)],
                SupervisorAnswer::Wait => {
                    request.status = RequestStatus::Gone;
                    Vec::new()
                }
            })
        }
        SupervisorCommand::SendBack {
            result,
            attempt,
            feedback,
        } => {
            let terminal = terminal_of(undecided_result(work, &result)?)?;
            if work.send_backs() >= MAX_SEND_BACKS {
                return Err(AttemptRefused::SendBacksUsed);
            }
            continue_in(
                work,
                terminal,
                attempt,
                AttemptOrigin::SentBack(result),
                feedback,
            )
        }
        SupervisorCommand::Present { result } => {
            undecided_result(work, &result)?;
            Ok(vec![present(work, result)])
        }
        SupervisorCommand::Restart { attempt, directory } => {
            no_unfinished(work)?;
            let failed = work
                .last_failed()
                .ok_or(AttemptRefused::NothingFailed)?
                .terminal()
                .cloned();
            if work.restart_used() {
                return Err(AttemptRefused::RestartUsed);
            }
            start_over(work, failed, attempt, directory)
        }
        SupervisorCommand::Stop { terminal } => {
            let terminal = AttemptTerminal::Bot(terminal);
            let stopped = cancel_attempt_in(work, &terminal).ok_or(AttemptRefused::TerminalIdle)?;
            let mut effects: Vec<_> = let_go(work, terminal).into_iter().collect();
            effects.push(leave_to_supervisor(work, stopped));
            Ok(effects)
        }
    }
}

fn decide_owner(work: &mut TaskWork, command: OwnerCommand) -> Decided {
    match command {
        OwnerCommand::Start { attempt, place } => {
            begin(
                work,
                Attempt {
                    id: attempt,
                    place: match place {
                        StartPlace::Terminal { terminal, .. } => {
                            AttemptPlace::Terminal(AttemptTerminal::Lent(terminal))
                        }
                        StartPlace::Outside { directory } => AttemptPlace::Outside { directory },
                    },
                    origin: AttemptOrigin::Started,
                    status: AttemptStatus::Running,
                },
            )?;
            Ok(Vec::new())
        }
        OwnerCommand::TakeOver { attempt } => {
            end_work(work, &attempt, AttemptEnd::Lost(LossReason::TakenOver))
        }
        OwnerCommand::EndWork { attempt } => end_work(work, &attempt, AttemptEnd::Canceled),
        OwnerCommand::Lend {
            attempt,
            terminal,
            lendable,
            needs_draft,
        } => {
            lendable?;
            let terminal = AttemptTerminal::Lent(terminal);
            if work.holds(&terminal) {
                return Err(CannotLend::AlreadyLent.into());
            }
            begin(
                work,
                Attempt {
                    id: attempt.clone(),
                    place: AttemptPlace::Terminal(terminal),
                    origin: AttemptOrigin::Lent,
                    status: AttemptStatus::Running,
                },
            )?;
            let mut effects = Vec::new();
            if needs_draft {
                effects.push(AttemptEffect::WakeSupervisor(SupervisorWake::Lent(
                    attempt.clone(),
                )));
            }
            effects.push(AttemptEffect::GiveRequirements { attempt });
            Ok(effects)
        }
        OwnerCommand::AnswerQuestion { request, reply } => {
            let request = open_request(work, &request, AskedOf::OwnerQuestion)?;
            request.status = RequestStatus::Sending;
            Ok(vec![send_reply(request, reply)])
        }
        OwnerCommand::DecideGuardrail { request, decision } => {
            let request = open_request(work, &request, AskedOf::OwnerGuardrail)?;
            request.status = RequestStatus::Sending;
            Ok(vec![AttemptEffect::SendGuardrailDecision {
                attempt: request.attempt.clone(),
                request: request.id.clone(),
                decision,
            }])
        }
        OwnerCommand::CorrectAnswer { request, text } => {
            let found = find_request(work, &request)?;
            if found.asked_of != AskedOf::Supervisor || found.status != RequestStatus::Answered {
                return Err(AttemptRefused::NothingToCorrect);
            }
            found.status = RequestStatus::Corrected;
            let asked_in = found.attempt.clone();
            // The same agent may be at a later Attempt by now.
            let terminal = terminal_of(find(work, &asked_in)?)?;
            let attempt = work
                .unfinished_attempt()
                .filter(|it| it.terminal() == Some(&terminal))
                .ok_or(AttemptRefused::AttemptNotRunning { attempt: asked_in })?
                .id
                .clone();
            Ok(vec![AttemptEffect::SendCorrection {
                attempt,
                request,
                text,
            }])
        }
        OwnerCommand::Assign { assignee } => {
            let mut effects = Vec::new();
            let personal = assignee == sigo_tasks::LocalAssignee::Person;
            // A Bot has nothing to read or type into there.
            if !personal
                && let Some(outside) = work.unfinished_attempt().filter(|it| it.is_outside())
            {
                let outside = outside.id.clone();
                end(work, &outside, AttemptEnd::Canceled);
            }
            for request in &mut work.requests {
                if request.asked_of == AskedOf::Supervisor && is_undecided(request.status) {
                    if personal {
                        request.status = RequestStatus::Open;
                        effects.push(pass_to_owner(request));
                    } else {
                        // A new Bot must see the live prompt with its own Guardrails.
                        request.status = RequestStatus::Expired;
                    }
                }
            }
            if personal
                && let Some(result) = work.latest_result().map(|it| it.id.clone())
                && undecided_result(work, &result).is_ok()
            {
                effects.push(present(work, result));
            }
            Ok(effects)
        }
        OwnerCommand::ReleaseTerminal { terminal } => {
            let held = AttemptTerminal::Lent(terminal.clone());
            if !work.holds(&held) {
                return Err(AttemptRefused::NotLent { terminal });
            }
            cancel_attempt_in(work, &held);
            Ok(let_go(work, held).into_iter().collect())
        }
        OwnerCommand::AnswerFailure { attempt, text } => {
            answer_failure(work, &attempt)?;
            Ok(vec![AttemptEffect::WakeSupervisor(
                SupervisorWake::OwnerAnsweredFailure { attempt, text },
            )])
        }
        OwnerCommand::RestartFailed {
            failed,
            attempt,
            directory,
        } => {
            no_unfinished(work)?;
            answer_failure(work, &failed)?;
            let terminal = find(work, &failed)?.terminal().cloned();
            start_over(work, terminal, attempt, directory)
        }
        OwnerCommand::Accept { revision } => {
            let reviewed = open_review(work, revision)?;
            reviewed.review = ReviewStatus::Accepted;
            let attempt = reviewed.attempt.clone();
            // The result of a Lent terminal is in the owner's own place and stays there.
            let keep = matches!(
                find(work, &attempt)?.terminal(),
                Some(AttemptTerminal::Bot(_))
            )
            .then_some(AttemptEffect::KeepResult { attempt });
            let ended = close(work, TaskOutcome::Accepted(revision));
            Ok(keep.into_iter().chain(ended).collect())
        }
        OwnerCommand::RequestChanges {
            revision,
            attempt,
            feedback,
        } => {
            let reviewed = open_review(work, revision)?;
            reviewed.review = ReviewStatus::ChangesRequested;
            let result = reviewed.attempt.clone();
            let terminal = terminal_of(find(work, &result)?)?;
            continue_in(
                work,
                terminal,
                attempt,
                AttemptOrigin::ChangesRequested(revision),
                feedback,
            )
        }
        OwnerCommand::CancelTask => Ok(close(work, TaskOutcome::Canceled)),
    }
}

fn decide_system(work: &mut TaskWork, event: SystemEvent, supervision: Supervision) -> Decided {
    let personal = supervision != Supervision::Automated;
    match event {
        SystemEvent::Started { attempt } => {
            queued(work, &attempt)?.status = AttemptStatus::Running;
            Ok(Vec::new())
        }
        SystemEvent::StartFailed { attempt, reason } => {
            queued(work, &attempt)?;
            Ok(finish(
                supervision,
                work,
                &attempt,
                AttemptEnd::Lost(LossReason::StartFailed(reason)),
            ))
        }
        SystemEvent::NoDirectory { attempt, reason } => {
            queued(work, &attempt)?;
            Ok(finish(
                supervision,
                work,
                &attempt,
                AttemptEnd::Lost(LossReason::NoDirectory(reason)),
            ))
        }
        SystemEvent::WentQuiet { attempt } => {
            watched(work, &attempt)?;
            if personal {
                return Ok(Vec::new());
            }
            let is_first = work.nudged.insert(attempt.clone());
            Ok(is_first
                .then_some(AttemptEffect::Nudge { attempt })
                .into_iter()
                .collect())
        }
        SystemEvent::StoodStill { attempt } => {
            watched(work, &attempt)?;
            if personal {
                return Ok(Vec::new());
            }
            Ok(vec![AttemptEffect::WakeSupervisor(
                SupervisorWake::StoodStill(attempt),
            )])
        }
        SystemEvent::RanLong { attempt } => {
            watched(work, &attempt)?;
            if personal {
                return Ok(Vec::new());
            }
            Ok(vec![AttemptEffect::WakeSupervisor(
                SupervisorWake::RanLong(attempt),
            )])
        }
        SystemEvent::SupervisorTurnOver { attempt } => {
            if personal {
                return Ok(Vec::new());
            }
            Ok(ask_when_left(work, attempt).into_iter().collect())
        }
        // Neither the owner nor the Bot can do anything about a limit, so nobody is told.
        SystemEvent::LimitReached {
            attempt,
            resets_at_ms,
        } => {
            let attempt = with_agent(work, &attempt)?;
            terminal_of(attempt)?;
            attempt.status = AttemptStatus::WaitingForLimit { resets_at_ms };
            Ok(Vec::new())
        }
        SystemEvent::LimitReset { attempt } => {
            let since_ms = end_wait(work, &attempt)?;
            if personal {
                return Ok(Vec::new());
            }
            Ok(vec![AttemptEffect::Continue { attempt, since_ms }])
        }
        SystemEvent::WentOn { attempt } => {
            end_wait(work, &attempt)?;
            Ok(Vec::new())
        }
        SystemEvent::ReportedDone { attempt, evidence } => {
            with_agent(work, &attempt)?;
            Ok(finish(
                supervision,
                work,
                &attempt,
                AttemptEnd::Delivered(evidence),
            ))
        }
        SystemEvent::ReportedGaveUp { attempt, summary } => {
            with_agent(work, &attempt)?;
            Ok(finish(
                supervision,
                work,
                &attempt,
                AttemptEnd::GaveUp { summary },
            ))
        }
        SystemEvent::TerminalLost { attempt } => {
            let lost = find(work, &attempt)?;
            // An agent that waits for a place with its feedback can go away too.
            let waits_with_feedback = lost.status == AttemptStatus::Queued && lost.goes_on();
            if !lost.has_agent() && !waits_with_feedback {
                return Err(AttemptRefused::AttemptNotRunning { attempt });
            }
            let terminal = terminal_of(lost)?;
            work.terminals.insert(terminal, TerminalHold::LetGo);
            Ok(finish(
                supervision,
                work,
                &attempt,
                AttemptEnd::Lost(LossReason::TerminalGone),
            ))
        }
        SystemEvent::Asked {
            attempt,
            request,
            class,
            judge,
        } => {
            terminal_of(with_agent(work, &attempt)?)?;
            if personal {
                return Ok(Vec::new());
            }
            let asked = decide_asked(work, attempt.clone(), request, class, judge)?;
            // It asks, so it works again.
            with_agent(work, &attempt)?.status = AttemptStatus::Running;
            Ok(asked)
        }
        SystemEvent::NotJudged { request } => {
            let request = open_request(work, &request, AskedOf::Supervisor)?;
            Ok(vec![pass_to_owner(request)])
        }
        SystemEvent::ReplySent { request } => {
            let request = find_request(work, &request)?;
            // The Attempt can end between the key press and the look that confirms it.
            if !matches!(
                request.status,
                RequestStatus::Sending | RequestStatus::Expired
            ) {
                return Err(AttemptRefused::NothingSent);
            }
            request.status = RequestStatus::Answered;
            Ok(Vec::new())
        }
        SystemEvent::ReplyFailed { request } => {
            let request = find_request(work, &request)?;
            if request.status != RequestStatus::Sending {
                return Err(AttemptRefused::NothingSent);
            }
            request.status = RequestStatus::Open;
            Ok(vec![match request.asked_of {
                AskedOf::OwnerGuardrail => {
                    AttemptEffect::AskOwner(OwnerDecision::Guardrail(request.id.clone()))
                }
                AskedOf::Supervisor | AskedOf::OwnerQuestion => pass_to_owner(request),
            }])
        }
        SystemEvent::RequestGone { request } => {
            let request = find_request(work, &request)?;
            if !is_undecided(request.status) {
                return Err(AttemptRefused::DecisionClosed);
            }
            request.status = RequestStatus::Gone;
            Ok(Vec::new())
        }
    }
}

const fn is_undecided(status: RequestStatus) -> bool {
    matches!(status, RequestStatus::Open | RequestStatus::Sending)
}

fn pass_to_owner(request: &mut AgentRequest) -> AttemptEffect {
    request.asked_of = AskedOf::OwnerQuestion;
    AttemptEffect::AskOwner(OwnerDecision::Question(request.id.clone()))
}

fn decide_asked(
    work: &mut TaskWork,
    attempt: AttemptId,
    id: RequestId,
    class: RequestClass,
    judge: Judge,
) -> Decided {
    if work.requests.iter().any(|request| request.id == id) {
        return Err(AttemptRefused::IdTaken {
            id: id.as_str().to_owned(),
        });
    }
    let (asked_of, effect) = match (class, judge) {
        (RequestClass::ReportCommand, _) => {
            return Ok(vec![AttemptEffect::AllowReport {
                attempt,
                request: id,
            }]);
        }
        (RequestClass::Guardrail, _) => (
            AskedOf::OwnerGuardrail,
            AttemptEffect::AskOwner(OwnerDecision::Guardrail(id.clone())),
        ),
        (RequestClass::Judgeable, Judge::Supervisor) => (
            AskedOf::Supervisor,
            AttemptEffect::WakeSupervisor(SupervisorWake::Asked(id.clone())),
        ),
        (RequestClass::Unreadable | RequestClass::SeveralQuestions, _)
        | (RequestClass::Judgeable, Judge::Owner) => (
            AskedOf::OwnerQuestion,
            AttemptEffect::AskOwner(OwnerDecision::Question(id.clone())),
        ),
    };
    work.requests.push(AgentRequest {
        id,
        attempt,
        asked_of,
        status: RequestStatus::Open,
    });
    Ok(vec![effect])
}

fn find_request<'a>(
    work: &'a mut TaskWork,
    id: &RequestId,
) -> Result<&'a mut AgentRequest, AttemptRefused> {
    work.requests
        .iter_mut()
        .find(|request| request.id == *id)
        .ok_or_else(|| AttemptRefused::NotFound {
            id: id.as_str().to_owned(),
        })
}

fn open_request<'a>(
    work: &'a mut TaskWork,
    id: &RequestId,
    asked_of: AskedOf,
) -> Result<&'a mut AgentRequest, AttemptRefused> {
    let request = find_request(work, id)?;
    if request.asked_of != asked_of {
        return Err(AttemptRefused::NotAskedOfYou);
    }
    if request.status != RequestStatus::Open {
        return Err(AttemptRefused::DecisionClosed);
    }
    Ok(request)
}

fn send_reply(request: &AgentRequest, reply: AgentReply) -> AttemptEffect {
    AttemptEffect::SendReply {
        attempt: request.attempt.clone(),
        request: request.id.clone(),
        reply,
    }
}

/// Ends the Bot's use of a terminal: its own is stopped, a lent one goes back and keeps running.
/// Does nothing for one the Bot no longer has.
fn let_go(work: &mut TaskWork, terminal: AttemptTerminal) -> Option<AttemptEffect> {
    let hold = work.terminals.get_mut(&terminal)?;
    if *hold == TerminalHold::LetGo {
        return None;
    }
    *hold = TerminalHold::LetGo;
    Some(match terminal {
        AttemptTerminal::Bot(terminal) => AttemptEffect::StopTerminal(terminal),
        AttemptTerminal::Lent(terminal) => AttemptEffect::ReturnTerminal(terminal),
    })
}

/// Starts an Attempt in the terminal and Conversation of an earlier one. In a Bot terminal it needs a
/// place like any other, so it is `Queued` first.
fn continue_in(
    work: &mut TaskWork,
    terminal: AttemptTerminal,
    attempt: AttemptId,
    origin: AttemptOrigin,
    feedback: Feedback,
) -> Decided {
    if !work.holds(&terminal) {
        return Err(match terminal {
            AttemptTerminal::Bot(_) => AttemptRefused::TerminalLetGo,
            AttemptTerminal::Lent(terminal) => AttemptRefused::NotLent { terminal },
        });
    }
    let status = match terminal {
        AttemptTerminal::Bot(_) => AttemptStatus::Queued,
        AttemptTerminal::Lent(_) => AttemptStatus::Running,
    };
    begin(
        work,
        Attempt {
            id: attempt.clone(),
            place: AttemptPlace::Terminal(terminal),
            origin,
            status,
        },
    )?;
    Ok(vec![AttemptEffect::SendFeedback { attempt, feedback }])
}

/// The latest result, when it was neither sent back nor presented.
fn undecided_result<'a>(work: &'a TaskWork, id: &AttemptId) -> Result<&'a Attempt, AttemptRefused> {
    let result = work
        .latest_result()
        .filter(|result| result.id == *id)
        .ok_or_else(|| AttemptRefused::NotLatestResult {
            attempt: id.clone(),
        })?;
    if work.was_sent_back(id) {
        return Err(AttemptRefused::AlreadySentBack);
    }
    if work.was_presented(id) {
        return Err(AttemptRefused::AlreadyPresented);
    }
    Ok(result)
}

fn open_review(
    work: &mut TaskWork,
    number: RevisionNumber,
) -> Result<&mut DeliveryRevision, AttemptRefused> {
    let revision = work
        .revisions
        .iter_mut()
        .find(|revision| revision.number == number)
        .ok_or_else(|| AttemptRefused::NotFound {
            id: format!("r{}", number.0),
        })?;
    if revision.review != ReviewStatus::Open {
        return Err(AttemptRefused::DecisionClosed);
    }
    Ok(revision)
}

fn answer_failure(work: &mut TaskWork, attempt: &AttemptId) -> Result<(), AttemptRefused> {
    let question = work
        .failure_questions
        .iter_mut()
        .find(|question| question.attempt == *attempt)
        .ok_or_else(|| AttemptRefused::NotFound {
            id: attempt.as_str().to_owned(),
        })?;
    if question.status != AnswerStatus::Open {
        return Err(AttemptRefused::DecisionClosed);
    }
    question.status = AnswerStatus::Answered;
    Ok(())
}

/// Starts a new agent in place of the one in `failed`. That one may still be running after it gave
/// up, and two must not work one Task.
fn start_over(
    work: &mut TaskWork,
    failed: Option<AttemptTerminal>,
    attempt: AttemptId,
    directory: WorkDirectory,
) -> Decided {
    let mut effects: Vec<_> = failed
        .and_then(|failed| let_go(work, failed))
        .into_iter()
        .collect();
    effects.extend(start_terminal(
        work,
        attempt,
        AttemptOrigin::Restarted,
        directory,
    )?);
    Ok(effects)
}

fn close_reviews(work: &mut TaskWork, status: ReviewStatus) {
    for revision in &mut work.revisions {
        if revision.review == ReviewStatus::Open {
            revision.review = status;
        }
    }
}

fn expire_failure_questions(work: &mut TaskWork) {
    for question in &mut work.failure_questions {
        if question.status == AnswerStatus::Open {
            question.status = AnswerStatus::Expired;
        }
    }
}

/// Finishes the Task: nothing stays unfinished, open or held.
fn close(work: &mut TaskWork, outcome: TaskOutcome) -> Vec<AttemptEffect> {
    let unfinished = work.unfinished_attempt().map(|attempt| attempt.id.clone());
    if let Some(attempt) = unfinished {
        end(work, &attempt, AttemptEnd::Canceled);
    }
    expire_failure_questions(work);
    close_reviews(work, ReviewStatus::Expired);
    work.outcome = outcome;
    let terminals: Vec<_> = work.terminals.keys().cloned().collect();
    terminals
        .into_iter()
        .filter_map(|terminal| let_go(work, terminal))
        .collect()
}

/// Cancels the unfinished Attempt in `terminal` and names it, if there is one.
fn cancel_attempt_in(work: &mut TaskWork, terminal: &AttemptTerminal) -> Option<AttemptId> {
    let unfinished = work
        .unfinished_attempt()
        .filter(|attempt| attempt.terminal() == Some(terminal))
        .map(|attempt| attempt.id.clone());
    if let Some(attempt) = &unfinished {
        end(work, attempt, AttemptEnd::Canceled);
    }
    unfinished
}

/// Ends the unfinished Attempt `id` as `how`, and gives back its terminal if it has one.
fn end_work(work: &mut TaskWork, id: &AttemptId, how: AttemptEnd) -> Decided {
    let attempt = work
        .unfinished_attempt()
        .filter(|attempt| attempt.id == *id)
        .ok_or_else(|| AttemptRefused::AttemptNotRunning {
            attempt: id.clone(),
        })?;
    let terminal = attempt.terminal().cloned();
    end(work, id, how);
    Ok(terminal
        .and_then(|terminal| let_go(work, terminal))
        .into_iter()
        .collect())
}

/// Opens a new Bot terminal for `attempt`, which stays `Queued` until the agent started.
fn start_terminal(
    work: &mut TaskWork,
    attempt: AttemptId,
    origin: AttemptOrigin,
    directory: WorkDirectory,
) -> Decided {
    let terminal = BotTerminal::started_for(attempt.clone());
    begin(
        work,
        Attempt {
            id: attempt,
            place: AttemptPlace::Terminal(AttemptTerminal::Bot(terminal.clone())),
            origin,
            status: AttemptStatus::Queued,
        },
    )?;
    Ok(vec![AttemptEffect::StartTerminal {
        terminal,
        directory,
        dispatch: super::types::DispatchSource::Assignee,
    }])
}

fn begin(work: &mut TaskWork, attempt: Attempt) -> Result<(), AttemptRefused> {
    no_unfinished(work)?;
    if work.attempt(&attempt.id).is_some() {
        return Err(AttemptRefused::IdTaken {
            id: attempt.id.as_str().to_owned(),
        });
    }
    expire_failure_questions(work);
    if let Some(terminal) = attempt.terminal() {
        work.terminals.insert(terminal.clone(), TerminalHold::Held);
    }
    work.attempts.push(attempt);
    Ok(())
}

fn finish(
    supervision: Supervision,
    work: &mut TaskWork,
    id: &AttemptId,
    how: AttemptEnd,
) -> Vec<AttemptEffect> {
    let delivered = matches!(how, AttemptEnd::Delivered(_));
    end(work, id, how);
    if supervision != Supervision::Automated {
        return if delivered && supervision == Supervision::Person {
            vec![present(work, id.clone())]
        } else {
            Vec::new()
        };
    }
    vec![
        AttemptEffect::WakeSupervisor(SupervisorWake::AttemptEnded(id.clone())),
        leave_to_supervisor(work, id.clone()),
    ]
}

/// Gives the Bot its turn to go on after `ended`. When it may not start over again the owner is asked
/// at once: nobody else could move the Task on.
fn leave_to_supervisor(work: &mut TaskWork, ended: AttemptId) -> AttemptEffect {
    if work.last_failed().is_some() && work.restart_used() {
        ask_about_failure(work, ended)
    } else {
        AttemptEffect::AfterSupervisorTurn { attempt: ended }
    }
}

/// Puts what the Bot left undone before the owner. Nothing is left when somebody works again or the
/// owner was asked already.
fn ask_when_left(work: &mut TaskWork, ended: AttemptId) -> Option<AttemptEffect> {
    let is_last = work.attempts.last().is_some_and(|it| it.id == ended);
    if !is_last {
        return None;
    }
    if undecided_result(work, &ended).is_ok() {
        // Nobody checked it, and the Review says so.
        return Some(present(work, ended));
    }
    let was_asked = work.failure_questions.iter().any(|it| it.attempt == ended);
    (work.last_failed().is_some() && !was_asked).then(|| ask_about_failure(work, ended))
}

fn ask_about_failure(work: &mut TaskWork, ended: AttemptId) -> AttemptEffect {
    work.failure_questions.push(FailureQuestion {
        attempt: ended.clone(),
        status: AnswerStatus::Open,
    });
    AttemptEffect::AskOwner(OwnerDecision::Failure(ended))
}

/// Hands `result` in for a Review, in place of an earlier one.
fn present(work: &mut TaskWork, result: AttemptId) -> AttemptEffect {
    let revision = DeliveryRevision::next(
        work.revisions.last().map(|revision| revision.number),
        result,
    );
    let number = revision.number;
    close_reviews(work, ReviewStatus::Superseded { by: number });
    work.revisions.push(revision);
    AttemptEffect::AskOwner(OwnerDecision::Review(number))
}

fn end(work: &mut TaskWork, id: &AttemptId, how: AttemptEnd) {
    if let Some(attempt) = work.attempts.iter_mut().find(|attempt| attempt.id == *id) {
        attempt.status = AttemptStatus::Ended(how);
    }
    for request in &mut work.requests {
        if request.attempt == *id && is_undecided(request.status) {
            request.status = RequestStatus::Expired;
        }
    }
}

fn no_unfinished(work: &TaskWork) -> Result<(), AttemptRefused> {
    work.unfinished_attempt().map_or(Ok(()), |attempt| {
        Err(AttemptRefused::AttemptUnfinished {
            attempt: attempt.id.clone(),
        })
    })
}

fn find<'a>(work: &'a mut TaskWork, id: &AttemptId) -> Result<&'a mut Attempt, AttemptRefused> {
    work.attempts
        .iter_mut()
        .find(|attempt| attempt.id == *id)
        .ok_or_else(|| AttemptRefused::NotFound {
            id: id.as_str().to_owned(),
        })
}

/// Refuses what only makes sense for an agent in a terminal.
fn terminal_of(attempt: &Attempt) -> Result<AttemptTerminal, AttemptRefused> {
    attempt
        .terminal()
        .cloned()
        .ok_or_else(|| AttemptRefused::NoTerminal {
            attempt: attempt.id.clone(),
        })
}

fn queued<'a>(work: &'a mut TaskWork, id: &AttemptId) -> Result<&'a mut Attempt, AttemptRefused> {
    let attempt = find(work, id)?;
    if attempt.status != AttemptStatus::Queued {
        return Err(AttemptRefused::AttemptNotQueued {
            attempt: id.clone(),
        });
    }
    Ok(attempt)
}

/// A running Attempt whose agent Sigo watches in its terminal.
fn watched<'a>(work: &'a mut TaskWork, id: &AttemptId) -> Result<&'a mut Attempt, AttemptRefused> {
    let attempt = find(work, id)?;
    terminal_of(attempt)?;
    if attempt.status != AttemptStatus::Running {
        return Err(AttemptRefused::AttemptNotRunning {
            attempt: id.clone(),
        });
    }
    Ok(attempt)
}

/// An Attempt with an agent at it, also one that waits for its limit.
fn with_agent<'a>(
    work: &'a mut TaskWork,
    id: &AttemptId,
) -> Result<&'a mut Attempt, AttemptRefused> {
    let attempt = find(work, id)?;
    if !attempt.has_agent() {
        return Err(AttemptRefused::AttemptNotRunning {
            attempt: id.clone(),
        });
    }
    Ok(attempt)
}

/// Has an Attempt that waits for a limit run again. Returns when the limit resets.
fn end_wait(work: &mut TaskWork, id: &AttemptId) -> Result<i64, AttemptRefused> {
    let attempt = find(work, id)?;
    let AttemptStatus::WaitingForLimit { resets_at_ms } = attempt.status else {
        return Err(AttemptRefused::NotAtLimit {
            attempt: id.clone(),
        });
    };
    attempt.status = AttemptStatus::Running;
    Ok(resets_at_ms)
}
