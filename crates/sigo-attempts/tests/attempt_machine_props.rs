//! Random walks over the Attempt state machine (ADR-0104). Every step is checked against rules kept
//! in a [`Ledger`] that learns only from inputs and effects, not from the machine's own helpers.

use std::collections::{BTreeMap, BTreeSet};

use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;
use sigo_attempts::{
    AgentReply, AnswerStatus, AskedOf, Attempt, AttemptEffect as Effect, AttemptEnd as End,
    AttemptId, AttemptInput as Input, AttemptRefused as Refused, AttemptStatus as Status,
    AttemptTerminal, CannotLend, DeliveryRevision, EventId, EvidenceId, Feedback,
    GuardrailDecision, Judge, LentTerminal, OwnerCommand as Owner, OwnerDecision, RequestClass,
    RequestId, RequestStatus, ReviewStatus, RevisionNumber, StartPlace, SupervisorAnswer,
    SupervisorCommand as Bot, SystemEvent as System, TaskDisplay, TaskOutcome, TaskWork,
    WorkDirectory, step_attempt,
};
use sigo_types::id::TerminalRef;
use sigo_types::test_support::PropTier;

/// Inputs tried on a closed Task before the walk goes on with a new one.
const INPUTS_AFTER_CLOSE: u8 = 6;
const LENDABLE_TERMINALS: u8 = 3;

#[derive(Debug, Clone, Copy)]
enum Op {
    Dispatch,
    Answer,
    SendBack,
    Present,
    Restart,
    Stop,
    Lend,
    AnswerQuestion,
    AnswerFailure,
    RestartFailed,
    DecideGuardrail,
    CorrectAnswer,
    Accept,
    RequestChanges,
    ReleaseTerminal,
    StartOutside,
    TakeOver,
    EndWork,
    CancelTask,
    Started,
    StartFailed,
    Asked,
    NotJudged,
    ReplySent,
    ReplyFailed,
    RequestGone,
    WentQuiet,
    SupervisorTurnOver,
    RanLong,
    StoodStill,
    LimitReached,
    LimitReset,
    WentOn,
    ReportedDone,
    ReportedGaveUp,
    TerminalLost,
    /// Delivers an earlier event again.
    Repeat,
}

/// An operation with two picks that choose its target and its details.
type Step = (Op, u8, u8);

fn trace() -> impl Strategy<Value = Vec<Step>> {
    let op = prop_oneof![
        4 => Just(Op::Dispatch),
        5 => Just(Op::Answer),
        5 => Just(Op::SendBack),
        3 => Just(Op::Present),
        4 => Just(Op::Restart),
        1 => Just(Op::Stop),
        3 => Just(Op::Lend),
        2 => Just(Op::AnswerQuestion),
        2 => Just(Op::AnswerFailure),
        2 => Just(Op::DecideGuardrail),
        6 => prop::strategy::Union::new_weighted(vec![
            (3, Just(Op::CorrectAnswer)),
            (4, Just(Op::ReplySent)),
            (3, Just(Op::ReplyFailed)),
            (1, Just(Op::RequestGone)),
            (1, Just(Op::NotJudged)),
        ]),
        1 => Just(Op::Accept),
        3 => Just(Op::RequestChanges),
        2 => Just(Op::ReleaseTerminal),
        1 => prop::strategy::Union::new_weighted(vec![
            (1, Just(Op::CancelTask)),
            (4, Just(Op::WentQuiet)),
            (4, Just(Op::SupervisorTurnOver)),
            (4, Just(Op::RestartFailed)),
            (2, Just(Op::StartOutside)),
            (2, Just(Op::TakeOver)),
            (2, Just(Op::EndWork)),
        ]),
        6 => Just(Op::Started),
        1 => Just(Op::StartFailed),
        8 => Just(Op::Asked),
        3 => prop::strategy::Union::new_weighted(vec![
            (1, Just(Op::RanLong)),
            (1, Just(Op::StoodStill)),
            (3, Just(Op::LimitReached)),
            (2, Just(Op::LimitReset)),
            (1, Just(Op::WentOn)),
        ]),
        8 => Just(Op::ReportedDone),
        2 => Just(Op::ReportedGaveUp),
        2 => Just(Op::TerminalLost),
        2 => Just(Op::Repeat),
    ];
    prop::collection::vec((op, any::<u8>(), any::<u8>()), 1..=200)
}

/// Mostly the newest item, sometimes an older one, now and then none.
fn pick<T>(items: &[T], choice: u8) -> Option<&T> {
    match choice % 8 {
        0 => None,
        1 | 2 => items.get(usize::from(choice) % items.len().max(1)),
        _ => items.last(),
    }
}

fn lent_terminal(choice: u8) -> LentTerminal {
    LentTerminal(TerminalRef {
        core_id: "core".parse().expect("core ID"),
        terminal_id: format!("t{}", choice % LENDABLE_TERMINALS)
            .parse()
            .expect("terminal ID"),
    })
}

fn worktree() -> WorkDirectory {
    WorkDirectory::NewWorktree {
        repository: "/repo".into(),
    }
}

fn feedback() -> Feedback {
    Feedback::try_from("Add the missing test.".to_owned()).expect("feedback")
}

/// What must hold, kept apart from the machine.
#[derive(Default)]
struct Ledger {
    /// Terminals on loan right now.
    lent: BTreeSet<LentTerminal>,
    ends: BTreeMap<AttemptId, End>,
    send_backs: u8,
    restarts: u8,
}

#[derive(Default)]
struct Walk {
    work: TaskWork,
    ledger: Ledger,
    sent: Vec<(EventId, Input)>,
    next_id: u32,
    after_close: u8,
    /// Accepted operations and refusals seen, by name.
    seen: BTreeSet<String>,
}

impl Walk {
    fn fresh(&mut self, prefix: &str) -> String {
        self.next_id += 1;
        format!("{prefix}{}", self.next_id)
    }

    fn input(&mut self, (op, target, detail): Step) -> Option<Input> {
        let attempt = || {
            pick(&self.work.attempts, target)
                .map_or(AttemptId::from_static("none"), |a| a.id.clone())
        };
        let request = || {
            pick(&self.work.requests, target)
                .map_or(RequestId::try_from("none").unwrap(), |r| r.id.clone())
        };
        let revision =
            || pick(&self.work.revisions, target).map_or(RevisionNumber(0), |r| r.number);
        let old = attempt();
        // Now and then an ID that is already taken.
        let new = |walk: &mut Self| {
            if detail.is_multiple_of(16) {
                old.clone()
            } else {
                AttemptId::try_from(walk.fresh("a")).unwrap()
            }
        };
        let reply = AgentReply::Option(usize::from(detail % 3));
        let judge = if detail < 192 {
            Judge::Supervisor
        } else {
            Judge::Owner
        };
        Some(match op {
            Op::Dispatch => Input::Supervisor(Bot::Dispatch {
                attempt: new(self),
                directory: worktree(),
            }),
            Op::Answer => Input::Supervisor(Bot::Answer {
                request: request(),
                answer: match detail % 5 {
                    0 | 1 => SupervisorAnswer::PassToOwner,
                    2 => SupervisorAnswer::Wait,
                    _ => SupervisorAnswer::Reply(reply),
                },
            }),
            Op::SendBack => Input::Supervisor(Bot::SendBack {
                result: old.clone(),
                attempt: new(self),
                feedback: feedback(),
            }),
            Op::Present => Input::Supervisor(Bot::Present { result: old }),
            Op::Restart => Input::Supervisor(Bot::Restart {
                attempt: new(self),
                directory: worktree(),
            }),
            Op::Stop => {
                // A Lent terminal has no stop command to send.
                let Some(AttemptTerminal::Bot(terminal)) =
                    pick(&self.work.attempts, target)?.terminal()
                else {
                    return None;
                };
                Input::Supervisor(Bot::Stop {
                    terminal: terminal.clone(),
                })
            }
            Op::Lend => Input::Owner(Owner::Lend {
                attempt: new(self),
                terminal: lent_terminal(target),
                lendable: if detail < 16 {
                    Err(CannotLend::ConversationUnresolved)
                } else {
                    Ok(())
                },
                needs_draft: detail % 2 == 0,
            }),
            Op::AnswerQuestion => Input::Owner(Owner::AnswerQuestion {
                request: request(),
                reply,
            }),
            Op::AnswerFailure => Input::Owner(Owner::AnswerFailure {
                attempt: old,
                text: "Try again.".to_owned(),
            }),
            Op::RestartFailed => Input::Owner(Owner::RestartFailed {
                failed: old.clone(),
                attempt: new(self),
                directory: worktree(),
            }),
            Op::DecideGuardrail => Input::Owner(Owner::DecideGuardrail {
                request: request(),
                decision: GuardrailDecision::Approve,
            }),
            Op::CorrectAnswer => Input::Owner(Owner::CorrectAnswer {
                request: request(),
                text: "Use Redis.".to_owned(),
            }),
            Op::NotJudged => Input::System(System::NotJudged { request: request() }),
            Op::ReplySent | Op::ReplyFailed => {
                let sending = self
                    .work
                    .requests
                    .iter()
                    .find(|it| it.status == RequestStatus::Sending && detail >= 64)
                    .map_or_else(request, |it| it.id.clone());
                Input::System(match op {
                    Op::ReplySent => System::ReplySent { request: sending },
                    _ => System::ReplyFailed { request: sending },
                })
            }
            Op::RequestGone => Input::System(System::RequestGone { request: request() }),
            Op::Accept => Input::Owner(Owner::Accept {
                revision: revision(),
            }),
            Op::RequestChanges => Input::Owner(Owner::RequestChanges {
                revision: revision(),
                attempt: new(self),
                feedback: feedback(),
            }),
            Op::ReleaseTerminal => Input::Owner(Owner::ReleaseTerminal {
                terminal: lent_terminal(target),
            }),
            Op::StartOutside => Input::Owner(Owner::Start {
                attempt: new(self),
                place: StartPlace::Outside {
                    directory: "/repo".into(),
                },
            }),
            Op::TakeOver => Input::Owner(Owner::TakeOver { attempt: old }),
            Op::EndWork => Input::Owner(Owner::EndWork { attempt: old }),
            Op::CancelTask => Input::Owner(Owner::CancelTask),
            Op::Started => Input::System(System::Started { attempt: old }),
            Op::StartFailed => Input::System(System::StartFailed {
                attempt: old,
                reason: "No Worktree.".to_owned(),
            }),
            Op::Asked => Input::System(System::Asked {
                attempt: old,
                request: if detail.is_multiple_of(16) {
                    request()
                } else {
                    RequestId::try_from(self.fresh("q")).unwrap()
                },
                class: match detail % 7 {
                    0 => RequestClass::ReportCommand,
                    1 | 2 => RequestClass::Guardrail,
                    3 => RequestClass::Unreadable,
                    4 => RequestClass::SeveralQuestions,
                    _ => RequestClass::Judgeable,
                },
                judge,
            }),
            Op::WentQuiet => Input::System(System::WentQuiet { attempt: old }),
            Op::SupervisorTurnOver => Input::System(System::SupervisorTurnOver { attempt: old }),
            Op::RanLong => Input::System(System::RanLong { attempt: old }),
            Op::StoodStill => Input::System(System::StoodStill { attempt: old }),
            Op::LimitReached => Input::System(System::LimitReached {
                attempt: old,
                resets_at_ms: i64::from(detail),
            }),
            Op::LimitReset => Input::System(System::LimitReset { attempt: old }),
            Op::WentOn => Input::System(System::WentOn { attempt: old }),
            Op::ReportedDone => Input::System(System::ReportedDone {
                evidence: EvidenceId::try_from(old.as_str()).unwrap(),
                attempt: old,
            }),
            Op::ReportedGaveUp => Input::System(System::ReportedGaveUp {
                attempt: old,
                summary: "No access.".to_owned(),
            }),
            Op::TerminalLost => Input::System(System::TerminalLost { attempt: old }),
            Op::Repeat => return None,
        })
    }

    fn run(&mut self, step: Step) {
        if self.work.outcome != TaskOutcome::Open {
            self.after_close += 1;
            if self.after_close > INPUTS_AFTER_CLOSE {
                self.work = TaskWork::default();
                self.ledger = Ledger::default();
                self.sent.clear();
                self.after_close = 0;
            }
        }
        if matches!(step.0, Op::Repeat) {
            if let Some((id, input)) = pick(&self.sent, step.1) {
                assert_eq!(
                    step_attempt(
                        &self.work,
                        id.clone(),
                        input.clone(),
                        sigo_attempts::Supervision::Automated
                    ),
                    Ok((self.work.clone(), vec![])),
                    "a repeated event did something"
                );
                self.seen
                    .insert(format!("Repeat {:?}", self.work.display()));
            }
            return;
        }
        let Some(input) = self.input(step) else {
            return;
        };
        let id = EventId::new(self.fresh("e"));
        match step_attempt(
            &self.work,
            id.clone(),
            input.clone(),
            sigo_attempts::Supervision::Automated,
        ) {
            Ok((next, effects)) => {
                assert_eq!(
                    self.work.outcome,
                    TaskOutcome::Open,
                    "a closed Task took {input:?}"
                );
                self.ledger.check_input(&self.work, &input);
                self.ledger
                    .check_effects(&self.work, &next, &input, &effects);
                self.ledger.check_ends(&next);
                check_state(&self.work, &next, &input);
                self.work = next;
                self.sent.push((id, input));
                self.seen.insert(format!("{:?}", step.0));
                self.seen.insert(format!("{:?}", self.work.display()));
                let superseded =
                    |r: &DeliveryRevision| matches!(r.review, ReviewStatus::Superseded { .. });
                if self.work.revisions.iter().any(superseded) {
                    self.seen.insert("Superseded".to_owned());
                }
            }
            Err(refused) => {
                if self.work.outcome != TaskOutcome::Open {
                    assert_eq!(refused, Refused::TaskClosed);
                }
                self.ledger.check_refusal(&refused);
                let name = format!("{refused:?}");
                let name = name.split([' ', '(']).next().unwrap_or_default();
                self.seen.insert(name.to_owned());
            }
        }
    }
}

impl Ledger {
    /// Limits and ownership an accepted input had to respect.
    fn check_input(&mut self, before: &TaskWork, input: &Input) {
        let last_end = before
            .attempts
            .last()
            .and_then(|attempt| self.ends.get(&attempt.id));
        let last_failed = match last_end {
            Some(End::GaveUp { .. } | End::Lost(_)) => true,
            // The Bot stopped it itself. A loan ends as the owner wants.
            Some(End::Canceled) => before
                .attempts
                .last()
                .is_some_and(|attempt| matches!(attempt.terminal(), Some(AttemptTerminal::Bot(_)))),
            Some(End::Delivered(_)) | None => false,
        };
        match input {
            Input::Supervisor(Bot::Dispatch { .. }) => {
                assert!(!last_failed, "a dispatch went around the restart limit");
                assert!(
                    !matches!(last_end, Some(End::Delivered(_))),
                    "a dispatch went around a waiting result"
                );
            }
            Input::Supervisor(Bot::SendBack { .. }) => {
                self.send_backs += 1;
                assert!(self.send_backs <= 2, "sent back more than twice");
            }
            Input::Supervisor(Bot::Restart { .. }) => {
                assert!(last_failed, "restarted without a failure");
                self.restarts += 1;
                assert!(self.restarts <= 1, "restarted more than once");
            }
            Input::Owner(Owner::RequestChanges { .. }) => self.send_backs = 0,
            Input::Owner(Owner::AnswerFailure { .. }) => self.restarts = 0,
            // The owner spent the restart that the answer gives.
            Input::Owner(Owner::RestartFailed { .. }) => {
                assert!(last_failed, "restarted without a failure");
                self.restarts = 1;
            }
            Input::Owner(Owner::Lend { terminal, .. }) => {
                assert!(self.lent.insert(terminal.clone()), "lent twice");
            }
            Input::Owner(Owner::ReleaseTerminal { terminal }) => {
                assert!(self.lent.contains(terminal), "took back what is not lent");
            }
            Input::System(System::TerminalLost { attempt }) => {
                if let Some(AttemptTerminal::Lent(terminal)) =
                    before.attempt(attempt).and_then(Attempt::terminal)
                {
                    self.lent.remove(terminal);
                }
            }
            _ => {}
        }
    }

    fn check_refusal(&self, refused: &Refused) {
        match refused {
            Refused::SendBacksUsed => assert_eq!(self.send_backs, 2),
            Refused::RestartUsed => assert_eq!(self.restarts, 1),
            Refused::NotLent { terminal } => assert!(!self.lent.contains(terminal)),
            _ => {}
        }
    }

    fn check_effects(
        &mut self,
        before: &TaskWork,
        after: &TaskWork,
        input: &Input,
        effects: &[Effect],
    ) {
        if matches!(input, Input::System(System::LimitReached { .. })) {
            assert_eq!(effects, [], "somebody was told of a limit");
        }
        for effect in effects {
            match effect {
                Effect::StopTerminal(terminal) => assert!(
                    before
                        .attempts
                        .iter()
                        .any(|a| a.terminal() == Some(&AttemptTerminal::Bot(terminal.clone()))),
                    "stopped a terminal the Bot never had"
                ),
                Effect::ReturnTerminal(terminal) => {
                    assert!(self.lent.remove(terminal), "returned what is not lent");
                }
                Effect::GiveRequirements { attempt }
                | Effect::SendFeedback { attempt, .. }
                | Effect::Nudge { attempt }
                | Effect::Continue { attempt, .. }
                | Effect::AllowReport { attempt, .. }
                | Effect::SendReply { attempt, .. }
                | Effect::SendGuardrailDecision { attempt, .. }
                | Effect::SendCorrection { attempt, .. } => {
                    let attempt = after
                        .attempt(attempt)
                        .expect("typed for an unknown Attempt");
                    assert!(attempt.is_unfinished(), "typed for an ended Attempt");
                    assert!(!attempt.is_outside(), "typed for an agent outside");
                    if let Some(AttemptTerminal::Lent(terminal)) = attempt.terminal() {
                        assert!(
                            self.lent.contains(terminal),
                            "typed into a terminal that was taken back"
                        );
                    }
                }
                Effect::KeepResult { attempt } => {
                    let attempt = after.attempt(attempt).expect("kept an unknown result");
                    assert!(
                        matches!(attempt.terminal(), Some(AttemptTerminal::Bot(_))),
                        "touched the owner's own directory"
                    );
                }
                Effect::AfterSupervisorTurn { attempt } => {
                    let attempt = after.attempt(attempt).expect("an unknown Attempt ended");
                    assert!(!attempt.is_unfinished(), "it is still worked on");
                }
                Effect::StartTerminal { .. } | Effect::WakeSupervisor(_) | Effect::AskOwner(_) => {}
            }
        }
        // No end of an Attempt is left to nobody.
        if after.outcome == TaskOutcome::Open
            && let Some(last) = after.attempts.last()
            && matches!(
                last.status,
                Status::Ended(End::GaveUp { .. } | End::Lost(_))
            )
            && before.attempt(&last.id).is_some_and(Attempt::is_unfinished)
        {
            let after_turn = Effect::AfterSupervisorTurn {
                attempt: last.id.clone(),
            };
            assert!(
                effects.contains(&after_turn) || !after.open_decisions().is_empty(),
                "nobody looks after {last:?}"
            );
        }
        // Everything newly put to the owner is announced once, and nothing else is.
        let known = before.open_decisions();
        let new: Vec<_> = after
            .open_decisions()
            .into_iter()
            .filter(|decision| !known.contains(decision))
            .collect();
        let announced: Vec<OwnerDecision> = effects
            .iter()
            .filter_map(|effect| match effect {
                Effect::AskOwner(decision) => Some(decision.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(announced, new, "after {input:?}");
        if after.outcome != TaskOutcome::Open {
            assert!(self.lent.is_empty(), "a closed Task kept a loan");
        }
    }

    /// An Attempt ends once, and how it ended never changes.
    fn check_ends(&mut self, after: &TaskWork) {
        for attempt in &after.attempts {
            match &attempt.status {
                Status::Ended(end) => {
                    let first = self.ends.entry(attempt.id.clone()).or_insert(end.clone());
                    assert_eq!(first, end, "an ended Attempt changed");
                }
                Status::Queued | Status::Running | Status::WaitingForLimit { .. } => assert!(
                    !self.ends.contains_key(&attempt.id),
                    "an ended Attempt came back"
                ),
            }
        }
    }
}

fn check_state(before: &TaskWork, after: &TaskWork, input: &Input) {
    let unfinished: Vec<_> = after
        .attempts
        .iter()
        .filter(|attempt| !matches!(attempt.status, Status::Ended(_)))
        .collect();
    let terminals: BTreeSet<_> = unfinished
        .iter()
        .filter_map(|attempt| attempt.terminal())
        .collect();
    let outside = unfinished.iter().filter(|attempt| attempt.is_outside());
    assert_eq!(
        terminals.len() + outside.count(),
        unfinished.len(),
        "a terminal is shared"
    );
    assert!(unfinished.len() <= 1, "two agents work one Task");
    let ids: BTreeSet<_> = after.attempts.iter().map(|attempt| &attempt.id).collect();
    assert_eq!(ids.len(), after.attempts.len(), "an Attempt ID is shared");

    let mut asks_owner = false;
    for request in &after.requests {
        let undecided = matches!(request.status, RequestStatus::Open | RequestStatus::Sending);
        if undecided {
            assert!(
                unfinished.iter().any(|a| a.id == request.attempt),
                "an ended Attempt still asks"
            );
            asks_owner |=
                request.status == RequestStatus::Open && request.asked_of != AskedOf::Supervisor;
        }
        let was = before.requests.iter().find(|r| r.id == request.id);
        if was.is_some_and(|was| was.asked_of != AskedOf::Supervisor) {
            assert_ne!(
                request.asked_of,
                AskedOf::Supervisor,
                "the owner's decision went to the Bot"
            );
        }
        if was.map(|was| was.status) == Some(request.status) {
            continue;
        }
        let allowed = match request.status {
            RequestStatus::Open => matches!(
                input,
                Input::System(System::Asked { .. } | System::ReplyFailed { .. })
            ),
            RequestStatus::Sending => match request.asked_of {
                AskedOf::Supervisor => matches!(input, Input::Supervisor(Bot::Answer { .. })),
                AskedOf::OwnerQuestion => {
                    matches!(input, Input::Owner(Owner::AnswerQuestion { .. }))
                }
                AskedOf::OwnerGuardrail => {
                    matches!(input, Input::Owner(Owner::DecideGuardrail { .. }))
                }
            },
            RequestStatus::Answered => matches!(input, Input::System(System::ReplySent { .. })),
            RequestStatus::Corrected => {
                request.asked_of == AskedOf::Supervisor
                    && matches!(input, Input::Owner(Owner::CorrectAnswer { .. }))
            }
            RequestStatus::Gone => matches!(
                input,
                Input::System(System::RequestGone { .. })
                    | Input::Supervisor(Bot::Answer {
                        answer: SupervisorAnswer::Wait,
                        ..
                    })
            ),
            RequestStatus::Expired => unfinished.iter().all(|a| a.id != request.attempt),
        };
        assert!(allowed, "{input:?} led to {request:?}");
    }
    asks_owner |= after
        .failure_questions
        .iter()
        .any(|question| question.status == AnswerStatus::Open);

    for (number, revision) in (1..).zip(&after.revisions) {
        assert_eq!(revision.number, RevisionNumber(number));
        if revision.review == ReviewStatus::Open {
            assert_eq!(
                Some(revision),
                after.revisions.last(),
                "an old Review is open"
            );
            asks_owner = true;
        }
        let delivered = after.attempt(&revision.attempt).map(|a| &a.status);
        assert!(matches!(delivered, Some(Status::Ended(End::Delivered(_)))));
    }

    match after.outcome {
        TaskOutcome::Open => {}
        TaskOutcome::Accepted(revision) => {
            assert_eq!(input, &Input::Owner(Owner::Accept { revision }));
        }
        TaskOutcome::Canceled => assert_eq!(input, &Input::Owner(Owner::CancelTask)),
    }
    if after.outcome != TaskOutcome::Open {
        assert!(unfinished.is_empty(), "a closed Task is still worked on");
        assert!(!asks_owner, "a closed Task still asks");
        assert!(
            after
                .attempts
                .iter()
                .all(|a| a.terminal().is_none_or(|it| !after.holds(it))),
            "a closed Task kept a terminal"
        );
    }

    let display = match (after.outcome, asks_owner, unfinished.is_empty()) {
        (TaskOutcome::Accepted(_), ..) => TaskDisplay::Done,
        (TaskOutcome::Canceled, ..) => TaskDisplay::Canceled,
        (TaskOutcome::Open, true, _) => TaskDisplay::NeedsYou,
        (TaskOutcome::Open, false, false) => TaskDisplay::Working,
        (TaskOutcome::Open, false, true) => TaskDisplay::NobodyWorking,
    };
    assert_eq!(after.display(), display);
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]
    #[test]
    fn prop_personal_work_never_delegates_or_restarts(trace in trace()) {
        let mut walk = Walk::default();
        let start = Input::Owner(Owner::Start {
            attempt: AttemptId::from_static("a0"),
            place: StartPlace::Terminal {
                terminal: lent_terminal(1),
                conversation: "session".parse().unwrap(),
                directory: "/repo".into(),
            },
        });
        walk.work = step_attempt(&walk.work, EventId::new("start"), start, sigo_attempts::Supervision::Person).unwrap().0;
        for step in trace {
            let Some(input) = walk.input(step) else { continue; };
            let id = EventId::new(walk.fresh("event"));
            let Ok((next, effects)) = step_attempt(&walk.work, id.clone(), input.clone(), sigo_attempts::Supervision::Person) else { continue; };
            assert!(!matches!(input, Input::Supervisor(_)));
            assert_eq!(next.requests, []);
            assert_eq!(next.failure_questions, []);
            let about_outside = |effect: &Effect| {
                effect.attempt().and_then(|id| next.attempt(id)).is_some_and(Attempt::is_outside)
            };
            assert!(!effects.iter().any(about_outside));
            assert!(next.attempts.iter().filter(|it| it.is_unfinished()).count() <= 1);
            assert_eq!(next.revisions.len(), next.attempts.iter().filter(|it| matches!(it.status, Status::Ended(End::Delivered(_)))).count());
            assert!(effects.iter().all(|effect| matches!(effect, Effect::ReturnTerminal(_) | Effect::AskOwner(OwnerDecision::Review(_)) | Effect::SendFeedback { .. })));
            assert_eq!(step_attempt(&next, id, input, sigo_attempts::Supervision::Person), Ok((next.clone(), vec![])));
            walk.work = next;
        }
    }

    #[test]
    fn prop_every_step_keeps_every_rule(trace in trace()) {
        let mut walk = Walk::default();
        for step in trace {
            walk.run(step);
        }
    }
}

/// The walks above prove a rule only if they reach it. Fixed seed, so it cannot be flaky.
#[test]
fn prop_walks_reach_every_transition_and_refusal() {
    let mut runner = TestRunner::deterministic();
    let mut seen = BTreeSet::new();
    for _ in 0..600 {
        let mut walk = Walk::default();
        for step in trace().new_tree(&mut runner).expect("trace").current() {
            walk.run(step);
        }
        seen.append(&mut walk.seen);
    }
    let missing: Vec<_> = [
        "Dispatch",
        "Answer",
        "SendBack",
        "Present",
        "Restart",
        "Stop",
        "Lend",
        "AnswerQuestion",
        "AnswerFailure",
        "RestartFailed",
        "DecideGuardrail",
        "CorrectAnswer",
        "NotJudged",
        "ReplySent",
        "ReplyFailed",
        "RequestGone",
        "NothingToCorrect",
        "NothingSent",
        "Accept",
        "RequestChanges",
        "ReleaseTerminal",
        "CancelTask",
        "Started",
        "StartFailed",
        "Asked",
        "WentQuiet",
        "SupervisorTurnOver",
        "RanLong",
        "StoodStill",
        "LimitReached",
        "LimitReset",
        "WentOn",
        "NotAtLimit",
        "ReportedDone",
        "ReportedGaveUp",
        "TerminalLost",
        "NeedsYou",
        "Working",
        "NobodyWorking",
        "Done",
        "Canceled",
        "Repeat Working",
        "Repeat Done",
        "Superseded",
        "TaskClosed",
        "NotFound",
        "IdTaken",
        "AttemptUnfinished",
        "AttemptNotQueued",
        "AttemptNotRunning",
        "TerminalIdle",
        "NotLent",
        "CannotLend",
        "ResultWaiting",
        "RestartInstead",
        "NothingFailed",
        "RestartUsed",
        "NotLatestResult",
        "AlreadySentBack",
        "AlreadyPresented",
        "SendBacksUsed",
        "NotAskedOfYou",
        "DecisionClosed",
    ]
    .into_iter()
    .filter(|name| !seen.contains(*name))
    .collect();
    assert_eq!(missing, Vec::<&str>::new(), "never reached");
}
