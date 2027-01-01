//! Transition table of the Attempt state machine (ADR-0104), one behavior per test.

use sigo_attempts::{
    AgentReply, AttemptEffect as Effect, AttemptEnd as End, AttemptId, AttemptInput as Input,
    AttemptPlace, AttemptRefused as Refused, AttemptStatus as Status, AttemptTerminal, BotTerminal,
    CannotLend, EventId, EvidenceId, Feedback, GuardrailDecision, Judge, LentTerminal, LossReason,
    OwnerCommand as Owner, OwnerDecision as Decision, RequestClass, RequestId, RequestStatus,
    ReviewStatus, RevisionNumber, StartPlace, Supervision, SupervisorAnswer,
    SupervisorCommand as Bot, SupervisorWake as Wake, SystemEvent as System, TaskDisplay,
    TaskOutcome, TaskWork, WorkDirectory, step_attempt,
};
use sigo_types::id::TerminalRef;

fn attempt(id: &str) -> AttemptId {
    AttemptId::try_from(id).unwrap()
}

fn worktree() -> WorkDirectory {
    WorkDirectory::NewWorktree {
        repository: "/repo".into(),
    }
}

struct Driver {
    work: TaskWork,
    events: usize,
    supervision: Supervision,
}

impl Default for Driver {
    fn default() -> Self {
        Self {
            work: TaskWork::default(),
            events: 0,
            supervision: Supervision::Automated,
        }
    }
}

impl Driver {
    fn send(&mut self, input: Input) -> Result<Vec<Effect>, Refused> {
        self.events += 1;
        let id = EventId::new(format!("event-{}", self.events));
        let (next, effects) = step_attempt(&self.work, id, input, self.supervision)?;
        self.work = next;
        Ok(effects)
    }

    fn bot(&mut self, command: Bot) -> Vec<Effect> {
        self.send(Input::Supervisor(command)).expect("bot command")
    }

    fn system(&mut self, event: System) -> Vec<Effect> {
        self.send(Input::System(event)).expect("system event")
    }

    fn owner(&mut self, command: Owner) -> Vec<Effect> {
        self.send(Input::Owner(command)).expect("owner command")
    }

    fn refuse_owner(&mut self, command: Owner) -> Refused {
        self.send(Input::Owner(command)).expect_err("refused")
    }

    fn refuse_bot(&mut self, command: Bot) -> Refused {
        self.send(Input::Supervisor(command)).expect_err("refused")
    }

    fn refuse_system(&mut self, event: System) -> Refused {
        self.send(Input::System(event)).expect_err("refused")
    }

    fn status(&self, id: &str) -> &Status {
        &self.work.attempt(&attempt(id)).expect("attempt").status
    }

    fn bot_terminal(&self, id: &str) -> BotTerminal {
        match &self.work.attempt(&attempt(id)).expect("attempt").place {
            AttemptPlace::Terminal(AttemptTerminal::Bot(terminal)) => terminal.clone(),
            place => panic!("{id} works in {place:?}"),
        }
    }

    fn dispatched() -> Self {
        let mut driver = Self::default();
        driver.bot(dispatch("a1"));
        driver.system(started("a1"));
        driver
    }

    fn personal() -> Self {
        let mut driver = Self {
            supervision: Supervision::Person,
            ..Self::default()
        };
        assert_eq!(
            driver.owner(Owner::Start {
                attempt: attempt("a1"),
                place: StartPlace::Terminal {
                    terminal: lent_terminal("t1"),
                    conversation: "session".parse().unwrap(),
                    directory: "/repo".into(),
                },
            }),
            []
        );
        driver
    }

    fn outside() -> Self {
        let mut driver = Self {
            supervision: Supervision::WorkspaceMember,
            ..Self::default()
        };
        assert_eq!(driver.owner(start_outside("a1")), []);
        driver
    }

    fn lent() -> Self {
        let mut driver = Self::default();
        driver.owner(lend("a1", "t1"));
        driver
    }
}

fn start_outside(id: &str) -> Owner {
    Owner::Start {
        attempt: attempt(id),
        place: StartPlace::Outside {
            directory: "/repo".into(),
        },
    }
}

fn dispatch(id: &str) -> Bot {
    Bot::Dispatch {
        attempt: attempt(id),
        directory: worktree(),
    }
}

fn request(id: &str) -> RequestId {
    RequestId::try_from(id).unwrap()
}

fn lent_terminal(id: &str) -> LentTerminal {
    LentTerminal(TerminalRef {
        core_id: "core".parse().expect("core ID"),
        terminal_id: id.parse().expect("terminal ID"),
    })
}

fn lend(id: &str, terminal: &str) -> Owner {
    Owner::Lend {
        attempt: attempt(id),
        terminal: lent_terminal(terminal),
        lendable: Ok(()),
        needs_draft: false,
    }
}

fn take_back() -> Owner {
    Owner::Assign {
        assignee: sigo_tasks::LocalAssignee::Person,
    }
}

fn lend_again() -> Owner {
    Owner::Assign {
        assignee: sigo_tasks::LocalAssignee::Bot("bot_a".parse().unwrap()),
    }
}

fn asked(id: &str, class: RequestClass, judge: Judge) -> System {
    System::Asked {
        attempt: attempt("a1"),
        request: request(id),
        class,
        judge,
    }
}

fn answer(id: &str, answer: SupervisorAnswer) -> Bot {
    Bot::Answer {
        request: request(id),
        answer,
    }
}

fn answer_question(id: &str) -> Owner {
    Owner::AnswerQuestion {
        request: request(id),
        reply: AgentReply::Text("Use main.".to_owned()),
    }
}

fn decide_guardrail(id: &str) -> Owner {
    Owner::DecideGuardrail {
        request: request(id),
        decision: GuardrailDecision::Decline,
    }
}

fn feedback() -> Feedback {
    Feedback::try_from("Add the missing test.".to_owned()).expect("feedback")
}

fn send_back(result: &str, id: &str) -> Bot {
    Bot::SendBack {
        result: attempt(result),
        attempt: attempt(id),
        feedback: feedback(),
    }
}

fn present(result: &str) -> Bot {
    Bot::Present {
        result: attempt(result),
    }
}

fn restart(id: &str) -> Bot {
    Bot::Restart {
        attempt: attempt(id),
        directory: worktree(),
    }
}

fn accept(revision: u32) -> Owner {
    Owner::Accept {
        revision: RevisionNumber(revision),
    }
}

fn request_changes(revision: u32, id: &str) -> Owner {
    Owner::RequestChanges {
        revision: RevisionNumber(revision),
        attempt: attempt(id),
        feedback: feedback(),
    }
}

fn answer_failure(id: &str) -> Owner {
    Owner::AnswerFailure {
        attempt: attempt(id),
        text: "Try again.".to_owned(),
    }
}

fn send_feedback(id: &str) -> Effect {
    Effect::SendFeedback {
        attempt: attempt(id),
        feedback: feedback(),
    }
}

fn started(id: &str) -> System {
    System::Started {
        attempt: attempt(id),
    }
}

fn done(id: &str) -> System {
    System::ReportedDone {
        attempt: attempt(id),
        evidence: EvidenceId::try_from(format!("evidence-{id}")).unwrap(),
    }
}

fn gave_up(id: &str) -> System {
    System::ReportedGaveUp {
        attempt: attempt(id),
        summary: "No access.".to_owned(),
    }
}

fn lost(id: &str) -> System {
    System::TerminalLost {
        attempt: attempt(id),
    }
}

fn start_failed(id: &str) -> System {
    System::StartFailed {
        attempt: attempt(id),
        reason: "The Worktree could not be made.".to_owned(),
    }
}

fn delivered(id: &str) -> Status {
    Status::Ended(End::Delivered(
        EvidenceId::try_from(format!("evidence-{id}")).unwrap(),
    ))
}

/// The Bot has its turn, and what it leaves undone does not stay so.
fn ended(id: &str) -> [Effect; 2] {
    [
        Effect::WakeSupervisor(Wake::AttemptEnded(attempt(id))),
        Effect::AfterSupervisorTurn {
            attempt: attempt(id),
        },
    ]
}

#[test]
fn a_dispatched_attempt_is_queued_until_its_terminal_started() {
    let mut driver = Driver::default();
    let effects = driver.bot(dispatch("a1"));
    let terminal = driver.bot_terminal("a1");
    assert_eq!(terminal.label(), &attempt("a1"));
    assert_eq!(
        effects,
        [Effect::StartTerminal {
            terminal,
            directory: worktree(),
            dispatch: sigo_attempts::DispatchSource::Assignee,
        }]
    );
    assert_eq!(driver.status("a1"), &Status::Queued);
    assert_eq!(driver.system(started("a1")), []);
    assert_eq!(driver.status("a1"), &Status::Running);
}

#[test]
fn a_failed_start_loses_the_attempt_and_wakes_the_bot() {
    let mut driver = Driver::default();
    driver.bot(dispatch("a1"));
    assert_eq!(driver.system(start_failed("a1")), ended("a1"));
    assert_eq!(
        driver.status("a1"),
        &Status::Ended(End::Lost(LossReason::StartFailed(
            "The Worktree could not be made.".to_owned()
        )))
    );
}

#[test]
fn each_way_a_running_attempt_ends_wakes_the_bot() {
    for (event, status) in [
        (done("a1"), delivered("a1")),
        (
            gave_up("a1"),
            Status::Ended(End::GaveUp {
                summary: "No access.".to_owned(),
            }),
        ),
        (
            lost("a1"),
            Status::Ended(End::Lost(LossReason::TerminalGone)),
        ),
    ] {
        let mut driver = Driver::dispatched();
        assert_eq!(driver.system(event), ended("a1"));
        assert_eq!(driver.status("a1"), &status);
    }
}

#[test]
fn an_attempt_ends_once() {
    for first in [done("a1"), gave_up("a1"), lost("a1")] {
        let mut driver = Driver::dispatched();
        driver.system(first);
        let before = driver.work.clone();
        for second in [done("a1"), gave_up("a1"), lost("a1")] {
            assert_eq!(
                driver.refuse_system(second),
                Refused::AttemptNotRunning {
                    attempt: attempt("a1")
                }
            );
        }
        assert_eq!(
            driver.refuse_system(started("a1")),
            Refused::AttemptNotQueued {
                attempt: attempt("a1")
            }
        );
        assert_eq!(driver.work, before);
    }
}

#[test]
fn a_quiet_agent_is_asked_for_its_report_once() {
    let mut driver = Driver::dispatched();
    let quiet = |id: &str| System::WentQuiet {
        attempt: attempt(id),
    };
    let nudge = |id: &str| Effect::Nudge {
        attempt: attempt(id),
    };
    assert_eq!(driver.system(quiet("a1")), [nudge("a1")]);
    assert_eq!(driver.system(quiet("a1")), []);
    assert_eq!(driver.status("a1"), &Status::Running);

    // Work that was sent back has its own report to give.
    driver.system(System::ReportedDone {
        attempt: attempt("a1"),
        evidence: EvidenceId::from_static("e1"),
    });
    driver.bot(send_back("a1", "a2"));
    driver.system(started("a2"));
    assert_eq!(driver.system(quiet("a2")), [nudge("a2")]);
}

#[test]
fn the_bot_can_leave_a_stopped_agent_alone() {
    let mut driver = Driver::dispatched();
    driver.system(asked("q1", RequestClass::Judgeable, Judge::Supervisor));
    let wait = Bot::Answer {
        request: request("q1"),
        answer: SupervisorAnswer::Wait,
    };
    assert_eq!(driver.bot(wait), []);
    assert_eq!(driver.work.requests[0].status, RequestStatus::Gone);
    assert_eq!(driver.work.open_decisions(), []);
}

fn bot_turn_over(id: &str) -> System {
    System::SupervisorTurnOver {
        attempt: attempt(id),
    }
}

#[test]
fn a_failure_that_the_bot_leaves_goes_to_the_owner() {
    for event in [gave_up("a1"), lost("a1")] {
        let mut driver = Driver::dispatched();
        assert_eq!(driver.system(event), ended("a1"));
        assert_eq!(driver.work.open_decisions(), []);
        let question = Decision::Failure(attempt("a1"));
        assert_eq!(
            driver.system(bot_turn_over("a1")),
            [Effect::AskOwner(question.clone())]
        );
        assert_eq!(driver.work.open_decisions(), [question]);
        assert_eq!(driver.system(bot_turn_over("a1")), [], "asked once");

        // The Bot may still use its restart, and then nobody has to answer.
        driver.bot(restart("a2"));
        assert_eq!(driver.work.open_decisions(), []);
        assert_eq!(driver.system(bot_turn_over("a1")), []);
    }
}

#[test]
fn a_failure_that_the_bot_takes_care_of_does_not_reach_the_owner() {
    let mut driver = Driver::dispatched();
    driver.system(gave_up("a1"));
    driver.bot(restart("a2"));
    assert_eq!(driver.system(bot_turn_over("a1")), []);
    assert_eq!(driver.work.open_decisions(), []);
}

#[test]
fn an_agent_that_the_bot_stopped_is_not_left_without_a_successor() {
    let mut driver = Driver::dispatched();
    let terminal = driver.bot_terminal("a1");
    assert_eq!(
        driver.bot(Bot::Stop {
            terminal: terminal.clone()
        }),
        [
            Effect::StopTerminal(terminal),
            Effect::AfterSupervisorTurn {
                attempt: attempt("a1")
            }
        ]
    );
    assert_eq!(
        driver.system(bot_turn_over("a1")),
        [Effect::AskOwner(Decision::Failure(attempt("a1")))]
    );
}

#[test]
fn a_result_that_the_bot_leaves_goes_to_the_owner_unchecked() {
    let mut driver = Driver::dispatched();
    driver.system(done("a1"));
    let review = Decision::Review(RevisionNumber(1));
    assert_eq!(
        driver.system(bot_turn_over("a1")),
        [Effect::AskOwner(review.clone())]
    );
    assert_eq!(driver.work.open_decisions(), [review]);
    assert_eq!(driver.system(bot_turn_over("a1")), []);

    let mut driver = Driver::dispatched();
    driver.system(done("a1"));
    driver.bot(send_back("a1", "a2"));
    assert_eq!(driver.system(bot_turn_over("a1")), []);
}

#[test]
fn a_long_attempt_wakes_the_bot_and_stays_running() {
    let mut driver = Driver::dispatched();
    assert_eq!(
        driver.system(System::RanLong {
            attempt: attempt("a1")
        }),
        [Effect::WakeSupervisor(Wake::RanLong(attempt("a1")))]
    );
    assert_eq!(driver.status("a1"), &Status::Running);
}

#[test]
fn an_agent_that_shows_no_progress_wakes_the_bot_and_is_told_nothing() {
    let mut driver = Driver::dispatched();
    assert_eq!(
        driver.system(System::StoodStill {
            attempt: attempt("a1")
        }),
        [Effect::WakeSupervisor(Wake::StoodStill(attempt("a1")))]
    );
    assert_eq!(driver.status("a1"), &Status::Running);
}

fn limit_reached(resets_at_ms: i64) -> System {
    System::LimitReached {
        attempt: attempt("a1"),
        resets_at_ms,
    }
}

fn limit_reset() -> System {
    System::LimitReset {
        attempt: attempt("a1"),
    }
}

#[test]
fn an_agent_at_its_limit_waits_in_silence_and_goes_on_after_the_reset() {
    let mut driver = Driver::dispatched();
    assert_eq!(driver.system(limit_reached(5_000)), [], "nobody is told");
    assert_eq!(
        driver.status("a1"),
        &Status::WaitingForLimit {
            resets_at_ms: 5_000
        }
    );
    assert_eq!(driver.work.display(), TaskDisplay::Working);
    assert_eq!(driver.work.open_decisions(), []);
    for event in [
        System::WentQuiet {
            attempt: attempt("a1"),
        },
        System::StoodStill {
            attempt: attempt("a1"),
        },
        System::RanLong {
            attempt: attempt("a1"),
        },
    ] {
        assert_eq!(
            driver.refuse_system(event),
            Refused::AttemptNotRunning {
                attempt: attempt("a1")
            }
        );
    }

    // The agent reported a later reset.
    assert_eq!(driver.system(limit_reached(9_000)), []);
    assert_eq!(
        driver.system(limit_reset()),
        [Effect::Continue {
            attempt: attempt("a1"),
            since_ms: 9_000,
        }]
    );
    assert_eq!(driver.status("a1"), &Status::Running);
    assert_eq!(
        driver.refuse_system(limit_reset()),
        Refused::NotAtLimit {
            attempt: attempt("a1")
        }
    );
    // The wait used up neither the question for its report nor a restart.
    assert_eq!(
        driver.system(System::WentQuiet {
            attempt: attempt("a1")
        }),
        [Effect::Nudge {
            attempt: attempt("a1")
        }]
    );
}

#[test]
fn an_agent_that_goes_on_before_the_reset_gets_no_message() {
    let went_on = System::WentOn {
        attempt: attempt("a1"),
    };
    let mut driver = Driver::dispatched();
    driver.system(limit_reached(5_000));
    assert_eq!(driver.system(went_on), []);
    assert_eq!(driver.status("a1"), &Status::Running);

    driver.system(limit_reached(5_000));
    assert_eq!(
        driver.system(asked("q1", RequestClass::Judgeable, Judge::Supervisor)),
        [Effect::WakeSupervisor(Wake::Asked(request("q1")))]
    );
    assert_eq!(driver.status("a1"), &Status::Running);
}

#[test]
fn an_attempt_that_waits_for_its_limit_ends_like_a_running_one() {
    for event in [done("a1"), gave_up("a1"), lost("a1")] {
        let mut driver = Driver::dispatched();
        driver.system(limit_reached(5_000));
        assert_eq!(driver.system(event), ended("a1"));
    }
    let mut driver = Driver::dispatched();
    driver.system(limit_reached(5_000));
    let terminal = driver.bot_terminal("a1");
    assert_eq!(
        driver.owner(Owner::CancelTask),
        [Effect::StopTerminal(terminal)]
    );
}

#[test]
fn only_a_running_attempt_reaches_its_limit() {
    let mut driver = Driver::default();
    driver.bot(dispatch("a1"));
    assert_eq!(
        driver.refuse_system(limit_reached(5_000)),
        Refused::AttemptNotRunning {
            attempt: attempt("a1")
        }
    );
}

#[test]
fn an_agent_can_go_away_while_its_next_attempt_waits_for_a_place() {
    let mut driver = Driver::dispatched();
    driver.system(done("a1"));
    driver.bot(send_back("a1", "a2"));
    assert_eq!(driver.system(lost("a2")), ended("a2"));

    let mut driver = Driver::default();
    driver.bot(dispatch("a1"));
    assert_eq!(
        driver.refuse_system(lost("a1")),
        Refused::AttemptNotRunning {
            attempt: attempt("a1")
        },
        "it has no terminal yet"
    );
}

#[test]
fn a_repeated_event_changes_nothing() {
    let id = EventId::new("source-7");
    let input = Input::Supervisor(dispatch("a1"));
    let (first, effects) = step_attempt(
        &TaskWork::default(),
        id.clone(),
        input.clone(),
        Supervision::Automated,
    )
    .expect("first");
    assert_eq!(effects.len(), 1);
    assert_eq!(
        step_attempt(&first, id, input, Supervision::Automated),
        Ok((first, vec![]))
    );
}

#[test]
fn a_second_agent_is_not_dispatched_while_one_works() {
    let mut driver = Driver::dispatched();
    assert_eq!(
        driver.refuse_bot(dispatch("a2")),
        Refused::AttemptUnfinished {
            attempt: attempt("a1")
        }
    );
}

#[test]
fn a_guardrail_goes_to_the_owner_and_only_the_owner_decides_it() {
    for judge in [Judge::Supervisor, Judge::Owner] {
        let mut driver = Driver::dispatched();
        assert_eq!(
            driver.system(asked("q1", RequestClass::Guardrail, judge)),
            [Effect::AskOwner(Decision::Guardrail(request("q1")))]
        );
        assert_eq!(driver.work.display(), TaskDisplay::NeedsYou);
        for bot_answer in [
            SupervisorAnswer::Reply(AgentReply::Option(0)),
            SupervisorAnswer::PassToOwner,
        ] {
            assert_eq!(
                driver.refuse_bot(answer("q1", bot_answer)),
                Refused::NotAskedOfYou
            );
        }
        assert_eq!(
            driver.refuse_owner(answer_question("q1")),
            Refused::NotAskedOfYou
        );
        assert_eq!(
            driver.owner(decide_guardrail("q1")),
            [Effect::SendGuardrailDecision {
                attempt: attempt("a1"),
                request: request("q1"),
                decision: GuardrailDecision::Decline,
            }]
        );
        assert_eq!(driver.work.display(), TaskDisplay::Working);
        assert_eq!(
            driver.refuse_owner(decide_guardrail("q1")),
            Refused::DecisionClosed
        );
    }
}

#[test]
fn requests_the_bot_may_not_judge_go_to_the_owner() {
    for (class, judge) in [
        (RequestClass::Unreadable, Judge::Supervisor),
        (RequestClass::SeveralQuestions, Judge::Supervisor),
        (RequestClass::Judgeable, Judge::Owner),
    ] {
        let mut driver = Driver::dispatched();
        assert_eq!(
            driver.system(asked("q1", class, judge)),
            [Effect::AskOwner(Decision::Question(request("q1")))]
        );
        assert_eq!(
            driver.owner(answer_question("q1")),
            [Effect::SendReply {
                attempt: attempt("a1"),
                request: request("q1"),
                reply: AgentReply::Text("Use main.".to_owned()),
            }]
        );
    }
}

#[test]
fn the_bot_answers_what_it_can_judge_or_passes_it_on() {
    let mut driver = Driver::dispatched();
    for id in ["q1", "q2"] {
        assert_eq!(
            driver.system(asked(id, RequestClass::Judgeable, Judge::Supervisor)),
            [Effect::WakeSupervisor(Wake::Asked(request(id)))]
        );
    }
    assert_eq!(driver.work.display(), TaskDisplay::Working);
    let reply = SupervisorAnswer::Reply(AgentReply::Option(1));
    assert_eq!(
        driver.bot(answer("q1", reply.clone())),
        [Effect::SendReply {
            attempt: attempt("a1"),
            request: request("q1"),
            reply: AgentReply::Option(1),
        }]
    );
    assert_eq!(
        driver.refuse_bot(answer("q1", reply)),
        Refused::DecisionClosed
    );
    assert_eq!(
        driver.bot(answer("q2", SupervisorAnswer::PassToOwner)),
        [Effect::AskOwner(Decision::Question(request("q2")))]
    );
    assert_eq!(
        driver.refuse_bot(answer("q2", SupervisorAnswer::PassToOwner)),
        Refused::NotAskedOfYou
    );
    assert_eq!(driver.work.display(), TaskDisplay::NeedsYou);
    assert_eq!(
        driver.refuse_system(asked("q2", RequestClass::Judgeable, Judge::Supervisor)),
        Refused::IdTaken {
            id: "q2".to_owned()
        }
    );
}

#[test]
fn the_report_command_is_let_through_without_asking_anyone() {
    for judge in [Judge::Supervisor, Judge::Owner] {
        let mut driver = Driver::dispatched();
        assert_eq!(
            driver.system(asked("q1", RequestClass::ReportCommand, judge)),
            [Effect::AllowReport {
                attempt: attempt("a1"),
                request: request("q1"),
            }]
        );
        assert_eq!(driver.work.display(), TaskDisplay::Working);
        assert_eq!(driver.work.open_decisions(), []);
    }
}

fn sent(id: &str) -> System {
    System::ReplySent {
        request: request(id),
    }
}

fn failed(id: &str) -> System {
    System::ReplyFailed {
        request: request(id),
    }
}

fn gone(id: &str) -> System {
    System::RequestGone {
        request: request(id),
    }
}

fn correct(id: &str) -> Owner {
    Owner::CorrectAnswer {
        request: request(id),
        text: "Use Redis.".to_owned(),
    }
}

/// A Request the Bot has answered, with the answer on its way.
fn answered_by_bot(id: &str) -> Driver {
    let mut driver = Driver::dispatched();
    driver.system(asked(id, RequestClass::Judgeable, Judge::Supervisor));
    driver.bot(answer(id, SupervisorAnswer::Reply(AgentReply::Option(0))));
    driver
}

#[test]
fn an_answer_counts_once_the_agent_has_it() {
    let mut driver = answered_by_bot("q1");
    let status = |driver: &Driver| driver.work.request(&request("q1")).map(|it| it.status);
    assert_eq!(status(&driver), Some(RequestStatus::Sending));
    assert_eq!(driver.system(sent("q1")), []);
    assert_eq!(status(&driver), Some(RequestStatus::Answered));
    assert_eq!(driver.refuse_system(sent("q1")), Refused::NothingSent);
    assert_eq!(driver.refuse_system(failed("q1")), Refused::NothingSent);
    assert_eq!(driver.refuse_system(gone("q1")), Refused::DecisionClosed);
}

#[test]
fn an_answer_the_agent_did_not_take_waits_for_the_owner() {
    let mut driver = answered_by_bot("q1");
    assert_eq!(
        driver.system(failed("q1")),
        [Effect::AskOwner(Decision::Question(request("q1")))]
    );
    assert_eq!(driver.work.display(), TaskDisplay::NeedsYou);
    driver.owner(answer_question("q1"));
    assert_eq!(driver.work.display(), TaskDisplay::Working);

    let mut driver = Driver::dispatched();
    driver.system(asked("q1", RequestClass::Guardrail, Judge::Supervisor));
    driver.owner(decide_guardrail("q1"));
    assert_eq!(
        driver.system(failed("q1")),
        [Effect::AskOwner(Decision::Guardrail(request("q1")))]
    );
    assert_eq!(
        driver.refuse_bot(answer("q1", SupervisorAnswer::PassToOwner)),
        Refused::NotAskedOfYou
    );
}

#[test]
fn a_request_a_person_answered_in_the_terminal_takes_no_other_answer() {
    let mut driver = Driver::dispatched();
    driver.system(asked("q1", RequestClass::Judgeable, Judge::Supervisor));
    assert_eq!(driver.system(gone("q1")), []);
    assert_eq!(
        driver.refuse_bot(answer("q1", SupervisorAnswer::Reply(AgentReply::Option(0)))),
        Refused::DecisionClosed
    );
    driver.system(asked("q2", RequestClass::Guardrail, Judge::Supervisor));
    driver.system(gone("q2"));
    assert_eq!(driver.work.display(), TaskDisplay::Working);
    // The person was faster than the key press.
    driver.system(asked("q3", RequestClass::Judgeable, Judge::Supervisor));
    driver.bot(answer("q3", SupervisorAnswer::Reply(AgentReply::Option(0))));
    assert_eq!(driver.system(gone("q3")), []);
    assert_eq!(
        driver.refuse_owner(correct("q3")),
        Refused::NothingToCorrect
    );
}

#[test]
fn a_request_the_bot_does_not_judge_goes_to_the_owner() {
    let mut driver = Driver::dispatched();
    driver.system(asked("q1", RequestClass::Judgeable, Judge::Supervisor));
    let not_judged = || System::NotJudged {
        request: request("q1"),
    };
    assert_eq!(
        driver.system(not_judged()),
        [Effect::AskOwner(Decision::Question(request("q1")))]
    );
    assert_eq!(driver.refuse_system(not_judged()), Refused::NotAskedOfYou);
    assert_eq!(
        driver.refuse_bot(answer("q1", SupervisorAnswer::PassToOwner)),
        Refused::NotAskedOfYou
    );
}

#[test]
fn the_owner_corrects_an_answer_of_the_bot_once() {
    let mut driver = answered_by_bot("q1");
    assert_eq!(
        driver.refuse_owner(correct("q1")),
        Refused::NothingToCorrect
    );
    driver.system(sent("q1"));
    assert_eq!(
        driver.owner(correct("q1")),
        [Effect::SendCorrection {
            attempt: attempt("a1"),
            request: request("q1"),
            text: "Use Redis.".to_owned(),
        }]
    );
    assert_eq!(
        driver.refuse_owner(correct("q1")),
        Refused::NothingToCorrect
    );

    driver.system(asked("q2", RequestClass::Judgeable, Judge::Owner));
    driver.owner(answer_question("q2"));
    driver.system(sent("q2"));
    assert_eq!(
        driver.refuse_owner(correct("q2")),
        Refused::NothingToCorrect,
        "the owner's own answer"
    );
}

#[test]
fn a_correction_reaches_the_agent_at_its_next_attempt_and_not_a_new_agent() {
    let mut driver = answered_by_bot("q1");
    driver.system(sent("q1"));
    driver.system(done("a1"));
    assert_eq!(
        driver.refuse_owner(correct("q1")),
        Refused::AttemptNotRunning {
            attempt: attempt("a1")
        }
    );
    driver.bot(Bot::SendBack {
        result: attempt("a1"),
        attempt: attempt("a2"),
        feedback: feedback(),
    });
    assert_eq!(
        driver.owner(correct("q1")),
        [Effect::SendCorrection {
            attempt: attempt("a2"),
            request: request("q1"),
            text: "Use Redis.".to_owned(),
        }]
    );
}

#[test]
fn unanswered_requests_expire_with_their_attempt() {
    let mut driver = Driver::dispatched();
    driver.system(asked("q1", RequestClass::Judgeable, Judge::Supervisor));
    driver.system(asked("q2", RequestClass::Judgeable, Judge::Owner));
    driver.system(asked("q3", RequestClass::Guardrail, Judge::Supervisor));
    driver.system(done("a1"));
    assert_eq!(driver.work.open_decisions(), []);
    assert_eq!(
        driver.refuse_bot(answer("q1", SupervisorAnswer::PassToOwner)),
        Refused::DecisionClosed
    );
    assert_eq!(
        driver.refuse_owner(answer_question("q2")),
        Refused::DecisionClosed
    );
    assert_eq!(
        driver.refuse_owner(decide_guardrail("q3")),
        Refused::DecisionClosed
    );
}

#[test]
fn a_loan_takes_effect_at_once() {
    let mut driver = Driver::default();
    assert_eq!(
        driver.owner(lend("a1", "t1")),
        [Effect::GiveRequirements {
            attempt: attempt("a1")
        }]
    );
    assert_eq!(driver.status("a1"), &Status::Running);
    assert_eq!(
        driver.system(asked("q1", RequestClass::Judgeable, Judge::Supervisor)),
        [Effect::WakeSupervisor(Wake::Asked(request("q1")))]
    );
}

/// A Task that a person wrote needs no words of the Bot.
#[test]
fn the_bot_writes_the_task_of_a_loan_before_the_agent_gets_it() {
    let mut driver = Driver::default();
    let effects = driver.owner(Owner::Lend {
        attempt: attempt("a1"),
        terminal: lent_terminal("t1"),
        lendable: Ok(()),
        needs_draft: true,
    });
    assert_eq!(
        effects,
        [
            Effect::WakeSupervisor(Wake::Lent(attempt("a1"))),
            Effect::GiveRequirements {
                attempt: attempt("a1")
            }
        ]
    );
    assert_eq!(driver.status("a1"), &Status::Running);
}

#[test]
fn a_terminal_that_cannot_be_lent_says_why() {
    for reason in [
        CannotLend::StartedByBot,
        CannotLend::ConversationUnresolved,
        CannotLend::NotOnThisComputer,
        CannotLend::AlreadyLent,
        CannotLend::NoAgent,
    ] {
        let refused = Driver::default().refuse_owner(Owner::Lend {
            attempt: attempt("a1"),
            terminal: lent_terminal("t1"),
            lendable: Err(reason),
            needs_draft: false,
        });
        assert_eq!(refused, Refused::CannotLend(reason));
    }
    let mut driver = Driver::lent();
    driver.system(done("a1"));
    assert_eq!(
        driver.refuse_owner(lend("a2", "t1")),
        Refused::CannotLend(CannotLend::AlreadyLent)
    );
}

#[test]
fn a_terminal_taken_back_keeps_running_and_can_be_lent_again() {
    let mut driver = Driver::lent();
    driver.system(asked("q1", RequestClass::Guardrail, Judge::Supervisor));
    driver.system(asked("q2", RequestClass::Judgeable, Judge::Owner));
    driver.system(asked("q3", RequestClass::Judgeable, Judge::Supervisor));
    let mut decisions = driver.work.open_decisions();
    decisions.push(Decision::Question(request("q3")));
    assert_eq!(
        driver.owner(take_back()),
        [Effect::AskOwner(Decision::Question(request("q3")))]
    );
    driver.supervision = Supervision::Person;
    assert_eq!(driver.status("a1"), &Status::Running);
    assert_eq!(driver.work.open_decisions(), decisions);
    assert_eq!(
        driver.refuse_bot(answer("q3", SupervisorAnswer::Reply(AgentReply::Option(0)))),
        Refused::StaleRequest
    );
    assert_eq!(driver.owner(lend_again()), []);
    driver.supervision = Supervision::Automated;
    assert_eq!(driver.work.attempts.len(), 1);
    assert_eq!(driver.work.open_decisions(), decisions);
    assert_eq!(
        driver.refuse_bot(answer("q3", SupervisorAnswer::Reply(AgentReply::Option(0)))),
        Refused::NotAskedOfYou
    );
    assert_eq!(
        driver.system(asked("q4", RequestClass::Judgeable, Judge::Supervisor)),
        [Effect::WakeSupervisor(Wake::Asked(request("q4")))]
    );
    assert_eq!(
        driver.owner(Owner::CancelTask),
        [Effect::ReturnTerminal(lent_terminal("t1"))]
    );
}

#[test]
fn a_result_sent_back_continues_in_the_same_terminal_at_most_twice() {
    let mut driver = Driver::dispatched();
    let terminal = driver.bot_terminal("a1");
    for (result, next) in [("a1", "a2"), ("a2", "a3")] {
        driver.system(done(result));
        assert_eq!(driver.bot(send_back(result, next)), [send_feedback(next)]);
        assert_eq!(driver.status(next), &Status::Queued, "it needs a place too");
        assert_eq!(driver.bot_terminal(next), terminal);
        driver.system(started(next));
    }
    driver.system(done("a3"));
    assert_eq!(
        driver.refuse_bot(send_back("a3", "a4")),
        Refused::SendBacksUsed
    );
    assert_eq!(
        driver.bot(present("a3")),
        [Effect::AskOwner(Decision::Review(RevisionNumber(1)))],
        "results that were sent back get no number"
    );
}

#[test]
fn only_the_latest_unpresented_result_is_sent_back_or_presented() {
    let mut driver = Driver::dispatched();
    let not_latest = |id: &str| Refused::NotLatestResult {
        attempt: attempt(id),
    };
    assert_eq!(driver.refuse_bot(present("a1")), not_latest("a1"));
    driver.system(done("a1"));
    driver.bot(send_back("a1", "a2"));
    assert_eq!(driver.refuse_bot(present("a1")), Refused::AlreadySentBack);
    driver.system(started("a2"));
    driver.system(done("a2"));
    assert_eq!(driver.refuse_bot(send_back("a1", "a3")), not_latest("a1"));
    driver.bot(present("a2"));
    assert_eq!(driver.refuse_bot(present("a2")), Refused::AlreadyPresented);
    assert_eq!(
        driver.refuse_bot(send_back("a2", "a3")),
        Refused::AlreadyPresented
    );
    assert_eq!(driver.refuse_bot(dispatch("a3")), Refused::ResultWaiting);
}

#[test]
fn accepting_returns_a_lent_terminal_and_never_stops_it() {
    let mut driver = Driver::lent();
    driver.system(done("a1"));
    driver.bot(present("a1"));
    let effects = driver.owner(accept(1));
    assert!(effects.contains(&Effect::ReturnTerminal(lent_terminal("t1"))));
    assert!(
        !effects
            .iter()
            .any(|effect| matches!(effect, Effect::StopTerminal(_) | Effect::KeepResult { .. })),
        "{effects:?}"
    );
}

#[test]
fn accepting_finishes_the_task_and_stops_the_bot_terminal() {
    let mut driver = Driver::dispatched();
    let terminal = driver.bot_terminal("a1");
    driver.system(done("a1"));
    assert_eq!(driver.work.display(), TaskDisplay::NobodyWorking);
    driver.bot(present("a1"));
    assert_eq!(driver.work.display(), TaskDisplay::NeedsYou);
    // The result is safe before anything can take its Worktree away.
    assert_eq!(
        driver.owner(accept(1)),
        [
            Effect::KeepResult {
                attempt: attempt("a1")
            },
            Effect::StopTerminal(terminal)
        ]
    );
    assert_eq!(
        driver.work.outcome,
        TaskOutcome::Accepted(RevisionNumber(1))
    );
    assert_eq!(driver.work.display(), TaskDisplay::Done);
}

#[test]
fn a_closed_task_refuses_every_new_input_and_still_ignores_a_repeated_one() {
    let mut accepted = Driver::dispatched();
    accepted.system(done("a1"));
    accepted.bot(present("a1"));
    accepted.owner(accept(1));
    let mut canceled = Driver::dispatched();
    canceled.owner(Owner::CancelTask);
    assert_eq!(canceled.work.display(), TaskDisplay::Canceled);
    for mut driver in [accepted, canceled] {
        let before = driver.work.clone();
        let stop = Bot::Stop {
            terminal: driver.bot_terminal("a1"),
        };
        for command in [
            dispatch("a9"),
            answer("q1", SupervisorAnswer::PassToOwner),
            send_back("a1", "a9"),
            present("a1"),
            restart("a9"),
            stop,
        ] {
            assert_eq!(driver.refuse_bot(command), Refused::TaskClosed);
        }
        for command in [
            lend("a9", "t9"),
            answer_question("q1"),
            answer_failure("a1"),
            decide_guardrail("q1"),
            accept(1),
            request_changes(1, "a9"),
            take_back(),
            Owner::CancelTask,
        ] {
            assert_eq!(driver.refuse_owner(command), Refused::TaskClosed);
        }
        for event in [started("a1"), start_failed("a1"), done("a1"), lost("a1")] {
            assert_eq!(driver.refuse_system(event), Refused::TaskClosed);
        }
        assert_eq!(
            step_attempt(
                &driver.work,
                EventId::new("event-1"),
                Input::Supervisor(dispatch("a1")),
                Supervision::Automated
            ),
            Ok((before, vec![]))
        );
    }
}

#[test]
fn requested_changes_continue_in_the_same_terminal_and_reset_the_send_backs() {
    let mut driver = Driver::dispatched();
    let terminal = driver.bot_terminal("a1");
    driver.system(done("a1"));
    driver.bot(send_back("a1", "a2"));
    driver.system(started("a2"));
    driver.system(done("a2"));
    driver.bot(send_back("a2", "a3"));
    driver.system(started("a3"));
    driver.system(done("a3"));
    driver.bot(present("a3"));
    assert_eq!(
        driver.owner(request_changes(1, "a4")),
        [send_feedback("a4")]
    );
    assert_eq!(driver.bot_terminal("a4"), terminal);
    assert_eq!(
        driver.work.revisions[0].review,
        ReviewStatus::ChangesRequested
    );
    assert_eq!(driver.refuse_owner(accept(1)), Refused::DecisionClosed);
    for (result, next) in [("a4", "a5"), ("a5", "a6")] {
        driver.system(started(result));
        driver.system(done(result));
        driver.bot(send_back(result, next));
    }
    driver.system(started("a6"));
    driver.system(done("a6"));
    assert_eq!(
        driver.refuse_bot(send_back("a6", "a7")),
        Refused::SendBacksUsed
    );
}

#[test]
fn feedback_is_never_blank() {
    assert!(Feedback::try_from("  \n".to_owned()).is_err());
}

#[test]
fn a_newer_revision_supersedes_an_open_review() {
    let mut driver = Driver::dispatched();
    driver.system(done("a1"));
    driver.bot(present("a1"));
    driver.owner(lend("a2", "t1"));
    driver.system(done("a2"));
    assert_eq!(
        driver.work.revisions[0].review,
        ReviewStatus::Open,
        "a result alone does not close the review"
    );
    driver.bot(present("a2"));
    assert_eq!(
        driver.work.revisions[0].review,
        ReviewStatus::Superseded {
            by: RevisionNumber(2)
        }
    );
    assert_eq!(
        driver.work.open_decisions(),
        [Decision::Review(RevisionNumber(2))]
    );
    assert_eq!(driver.refuse_owner(accept(1)), Refused::DecisionClosed);
    assert_eq!(
        driver.refuse_owner(request_changes(1, "a3")),
        Refused::DecisionClosed
    );
}

#[test]
fn a_failed_attempt_restarts_once_in_a_new_terminal_then_the_owner_decides() {
    for failure in [lost("a1"), gave_up("a1")] {
        let mut driver = Driver::dispatched();
        assert_eq!(
            driver.refuse_bot(restart("a2")),
            Refused::AttemptUnfinished {
                attempt: attempt("a1")
            }
        );
        driver.system(failure);
        assert_eq!(driver.refuse_bot(dispatch("a2")), Refused::RestartInstead);
        driver.bot(restart("a2"));
        assert_ne!(driver.bot_terminal("a1"), driver.bot_terminal("a2"));
        assert_eq!(
            driver.system(start_failed("a2")),
            [
                Effect::WakeSupervisor(Wake::AttemptEnded(attempt("a2"))),
                Effect::AskOwner(Decision::Failure(attempt("a2")))
            ]
        );
        assert_eq!(driver.work.display(), TaskDisplay::NeedsYou);
        assert_eq!(driver.refuse_bot(restart("a3")), Refused::RestartUsed);

        assert_eq!(
            driver.owner(answer_failure("a2")),
            [Effect::WakeSupervisor(Wake::OwnerAnsweredFailure {
                attempt: attempt("a2"),
                text: "Try again.".to_owned(),
            })]
        );
        driver.bot(restart("a3"));
        driver.system(started("a3"));
        driver.system(gave_up("a3"));
        assert_eq!(driver.refuse_bot(restart("a4")), Refused::RestartUsed);
    }
}

#[test]
fn only_a_failure_is_restarted() {
    let mut driver = Driver::default();
    assert_eq!(driver.refuse_bot(restart("a1")), Refused::NothingFailed);
    driver.bot(dispatch("a1"));
    driver.system(started("a1"));
    driver.system(done("a1"));
    assert_eq!(driver.refuse_bot(restart("a2")), Refused::NothingFailed);
}

#[test]
fn restarting_stops_the_bot_terminal_of_an_agent_that_gave_up() {
    let mut driver = Driver::dispatched();
    let old = driver.bot_terminal("a1");
    driver.system(gave_up("a1"));
    let effects = driver.bot(restart("a2"));
    assert_eq!(
        effects,
        [
            Effect::StopTerminal(old),
            Effect::StartTerminal {
                terminal: driver.bot_terminal("a2"),
                directory: worktree(),
                dispatch: sigo_attempts::DispatchSource::Assignee,
            }
        ]
    );
}

#[test]
fn restarting_returns_a_lent_terminal_and_never_stops_it() {
    let mut driver = Driver::lent();
    driver.system(gave_up("a1"));
    let effects = driver.bot(restart("a2"));
    assert_eq!(
        effects,
        [
            Effect::ReturnTerminal(lent_terminal("t1")),
            Effect::StartTerminal {
                terminal: driver.bot_terminal("a2"),
                directory: worktree(),
                dispatch: sigo_attempts::DispatchSource::Assignee,
            }
        ]
    );
    let bot_terminal = driver.bot_terminal("a2");
    assert_eq!(
        driver.owner(Owner::CancelTask),
        [Effect::StopTerminal(bot_terminal)],
        "the returned terminal is left alone"
    );
}

#[test]
fn the_bot_stops_its_own_terminal() {
    let mut driver = Driver::dispatched();
    let terminal = driver.bot_terminal("a1");
    let stop = Bot::Stop {
        terminal: terminal.clone(),
    };
    assert_eq!(driver.bot(stop.clone())[0], Effect::StopTerminal(terminal));
    assert_eq!(driver.status("a1"), &Status::Ended(End::Canceled));
    assert_eq!(driver.refuse_bot(stop), Refused::TerminalIdle);
}

#[test]
fn an_agent_the_bot_stopped_counts_as_a_try() {
    let stop = |driver: &Driver, id: &str| Bot::Stop {
        terminal: driver.bot_terminal(id),
    };
    let mut driver = Driver::dispatched();
    driver.bot(stop(&driver, "a1"));
    assert_eq!(driver.work.open_decisions(), []);
    assert_eq!(driver.refuse_bot(dispatch("a2")), Refused::RestartInstead);
    driver.bot(restart("a2"));
    // Without a question for the owner nobody could move the Task on.
    let effects = driver.bot(stop(&driver, "a2"));
    assert_eq!(
        effects,
        [
            Effect::StopTerminal(driver.bot_terminal("a2")),
            Effect::AskOwner(Decision::Failure(attempt("a2")))
        ]
    );
    assert_eq!(driver.refuse_bot(dispatch("a3")), Refused::RestartInstead);
    assert_eq!(driver.refuse_bot(restart("a3")), Refused::RestartUsed);
    driver.owner(answer_failure("a2"));
    driver.bot(restart("a3"));
}

#[test]
fn supervision_changes_keep_the_limits_until_the_owner_requests_changes() {
    let mut driver = Driver::lent();
    for (result, next) in [("a1", "a2"), ("a2", "a3")] {
        driver.system(done(result));
        driver.bot(send_back(result, next));
    }
    driver.owner(take_back());
    driver.owner(lend_again());
    assert_eq!(driver.work.send_backs(), 2);
    driver.system(done("a3"));
    assert_eq!(
        driver.refuse_bot(send_back("a3", "a4")),
        Refused::SendBacksUsed
    );
    driver.owner(take_back());
    assert_eq!(driver.work.revisions.len(), 1);
    driver.owner(request_changes(1, "a4"));
    assert_eq!(driver.work.send_backs(), 0);

    let mut driver = Driver::lent();
    driver.system(gave_up("a1"));
    driver.bot(restart("a2"));
    driver.owner(take_back());
    driver.owner(lend_again());
    assert!(driver.work.restart_used());
}

#[test]
fn taking_back_a_result_under_review_presents_it_once() {
    let mut driver = Driver::lent();
    driver.system(done("a1"));
    assert_eq!(
        driver.owner(take_back()),
        [Effect::AskOwner(Decision::Review(RevisionNumber(1)))]
    );
    assert_eq!(driver.status("a1"), &delivered("a1"));
    assert_eq!(driver.refuse_bot(present("a1")), Refused::AlreadyPresented);
    assert_eq!(driver.owner(take_back()), []);
    assert_eq!(driver.work.revisions.len(), 1);
}

#[test]
fn canceling_ends_everything_and_returns_a_lent_terminal() {
    let mut driver = Driver::lent();
    driver.system(asked("q1", RequestClass::Guardrail, Judge::Supervisor));
    assert_eq!(
        driver.owner(Owner::CancelTask),
        [Effect::ReturnTerminal(lent_terminal("t1"))]
    );
    assert_eq!(driver.status("a1"), &Status::Ended(End::Canceled));
    assert_eq!(driver.work.open_decisions(), []);

    let mut driver = Driver::dispatched();
    driver.system(done("a1"));
    driver.bot(present("a1"));
    driver.owner(Owner::CancelTask);
    assert_eq!(driver.work.revisions[0].review, ReviewStatus::Expired);
}

#[test]
fn personal_work_ends_once_without_a_supervisor_turn() {
    for event in [lost("a1"), gave_up("a1")] {
        let mut driver = Driver::personal();
        assert_eq!(driver.system(event), []);
        assert_eq!(driver.work.display(), TaskDisplay::NobodyWorking);
        assert_eq!(driver.work.open_decisions(), []);
        assert!(driver.work.unfinished_attempt().is_none());
        assert_eq!(driver.work.attempts.len(), 1);
    }
    let mut driver = Driver::personal();
    assert_eq!(driver.system(lost("a1")), []);
    assert_eq!(
        driver.status("a1"),
        &Status::Ended(End::Lost(LossReason::TerminalGone))
    );
    assert_eq!(
        driver.refuse_system(lost("a1")),
        Refused::AttemptNotRunning {
            attempt: attempt("a1")
        }
    );
}

#[test]
fn a_person_handles_the_terminal_and_receives_an_unchecked_result() {
    let mut driver = Driver::personal();
    for class in [
        RequestClass::Guardrail,
        RequestClass::Judgeable,
        RequestClass::ReportCommand,
    ] {
        assert_eq!(driver.system(asked("q1", class, Judge::Supervisor)), []);
    }
    assert_eq!(driver.work.requests, []);
    assert_eq!(
        driver.system(System::WentQuiet {
            attempt: attempt("a1")
        }),
        []
    );
    assert_eq!(
        driver.system(System::StoodStill {
            attempt: attempt("a1")
        }),
        []
    );
    assert_eq!(
        driver.system(System::RanLong {
            attempt: attempt("a1")
        }),
        []
    );
    assert_eq!(
        driver.system(System::LimitReached {
            attempt: attempt("a1"),
            resets_at_ms: 123
        }),
        []
    );
    assert_eq!(
        driver.system(System::LimitReset {
            attempt: attempt("a1")
        }),
        []
    );
    assert_eq!(
        driver.system(done("a1")),
        [Effect::AskOwner(Decision::Review(RevisionNumber(1)))]
    );
    assert_eq!(driver.work.revisions[0].attempt, attempt("a1"));
    assert_eq!(driver.work.revisions[0].review, ReviewStatus::Open);
    assert_eq!(driver.work.display(), TaskDisplay::NeedsYou);
    assert_eq!(driver.system(bot_turn_over("a1")), []);
    assert_eq!(
        driver.refuse_bot(send_back("a1", "a2")),
        Refused::NotAskedOfYou
    );
    assert_eq!(
        driver.owner(accept(1)),
        [Effect::ReturnTerminal(lent_terminal("t1"))]
    );
}

/// Sigo sees nothing of it, so nothing that needs a terminal is taken, and nobody is asked or told.
#[test]
fn an_agent_outside_has_no_terminal_no_requests_and_no_hold() {
    let mut driver = Driver::outside();
    assert_eq!(driver.work.terminals.len(), 0);
    let a1 = || attempt("a1");
    for event in [
        System::WentQuiet { attempt: a1() },
        System::StoodStill { attempt: a1() },
        System::RanLong { attempt: a1() },
        System::TerminalLost { attempt: a1() },
        System::LimitReached {
            attempt: a1(),
            resets_at_ms: 1,
        },
        asked("q1", RequestClass::Judgeable, Judge::Owner),
    ] {
        assert_eq!(
            driver.refuse_system(event),
            Refused::NoTerminal { attempt: a1() }
        );
    }
    assert_eq!(driver.status("a1"), &Status::Running);
    assert_eq!(driver.system(done("a1")), []);
    assert!(matches!(
        driver.status("a1"),
        Status::Ended(End::Delivered(_))
    ));
}

#[test]
fn a_bot_never_supervises_an_agent_outside() {
    let mut driver = Driver::default();
    assert_eq!(
        driver.refuse_owner(start_outside("a1")),
        Refused::NoTerminal {
            attempt: attempt("a1")
        }
    );
    let mut driver = Driver::outside();
    let to_bot = Owner::Assign {
        assignee: sigo_tasks::LocalAssignee::Bot("bot_a".parse().unwrap()),
    };
    assert_eq!(driver.owner(to_bot), []);
    assert_eq!(driver.status("a1"), &Status::Ended(End::Canceled));
}

#[test]
fn taking_over_loses_the_former_work_wherever_it_ran() {
    let take_over = |id: &str| Owner::TakeOver {
        attempt: attempt(id),
    };
    let taken = Status::Ended(End::Lost(LossReason::TakenOver));
    let mut driver = Driver::outside();
    assert_eq!(driver.owner(take_over("a1")), []);
    assert_eq!(driver.status("a1"), &taken);
    assert_eq!(
        driver.refuse_owner(take_over("a1")),
        Refused::AttemptNotRunning {
            attempt: attempt("a1")
        }
    );
    assert_eq!(driver.owner(start_outside("a2")), []);

    // The terminal of a person is left alone.
    let mut driver = Driver::personal();
    assert_eq!(
        driver.owner(take_over("a1")),
        [Effect::ReturnTerminal(lent_terminal("t1"))]
    );
    assert_eq!(driver.status("a1"), &taken);
}
