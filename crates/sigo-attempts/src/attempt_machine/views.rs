use super::types::{
    AgentRequest, AnswerStatus, AskedOf, Attempt, AttemptEffect, AttemptEnd, AttemptId,
    AttemptOrigin, AttemptPlace, AttemptStatus, AttemptTerminal, OwnerDecision, RequestId,
    RequestStatus, ReviewStatus, TaskDisplay, TaskOutcome, TaskWork, TerminalHold,
};

impl Attempt {
    /// The terminal its agent works in. `None` for an agent outside of one.
    pub const fn terminal(&self) -> Option<&AttemptTerminal> {
        match &self.place {
            AttemptPlace::Terminal(terminal) => Some(terminal),
            AttemptPlace::Outside { .. } => None,
        }
    }

    pub const fn is_outside(&self) -> bool {
        self.terminal().is_none()
    }

    pub const fn is_unfinished(&self) -> bool {
        !matches!(self.status, AttemptStatus::Ended(_))
    }

    /// Whether it goes on in the Bot terminal of an earlier Attempt, whose agent is still there.
    pub fn goes_on(&self) -> bool {
        matches!(self.terminal(), Some(AttemptTerminal::Bot(at)) if *at.label() != self.id)
    }

    /// Whether an agent is at it, also one that waits for its limit.
    pub const fn has_agent(&self) -> bool {
        matches!(
            self.status,
            AttemptStatus::Running | AttemptStatus::WaitingForLimit { .. }
        )
    }
}

impl AttemptEffect {
    /// The Attempt whose agent it starts or types for. The effects that end something, and those
    /// for the Bot or the owner, have none.
    pub fn attempt(&self) -> Option<&AttemptId> {
        match self {
            Self::StartTerminal { terminal, .. } => Some(terminal.label()),
            Self::GiveRequirements { attempt }
            | Self::SendFeedback { attempt, .. }
            | Self::Nudge { attempt }
            | Self::Continue { attempt, .. }
            | Self::AllowReport { attempt, .. }
            | Self::SendReply { attempt, .. }
            | Self::SendGuardrailDecision { attempt, .. }
            | Self::SendCorrection { attempt, .. } => Some(attempt),
            Self::KeepResult { .. }
            | Self::StopTerminal(_)
            | Self::ReturnTerminal(_)
            | Self::AfterSupervisorTurn { .. }
            | Self::WakeSupervisor(_)
            | Self::AskOwner(_) => None,
        }
    }
}

impl TaskWork {
    pub fn attempt(&self, id: &AttemptId) -> Option<&Attempt> {
        self.attempts.iter().find(|attempt| attempt.id == *id)
    }

    pub fn request(&self, id: &RequestId) -> Option<&AgentRequest> {
        self.requests.iter().find(|request| request.id == *id)
    }

    pub fn unfinished_attempt(&self) -> Option<&Attempt> {
        self.attempts.iter().find(|attempt| attempt.is_unfinished())
    }

    /// Whether the Bot may still use `terminal`.
    pub fn holds(&self, terminal: &AttemptTerminal) -> bool {
        self.terminals.get(terminal) == Some(&TerminalHold::Held)
    }

    /// The result handed in last, whatever happened to it since.
    pub fn latest_result(&self) -> Option<&Attempt> {
        self.attempts.iter().rev().find(|attempt| {
            matches!(
                attempt.status,
                AttemptStatus::Ended(AttemptEnd::Delivered(_))
            )
        })
    }

    /// Times the Bot sent work back since a person last asked for changes.
    pub fn send_backs(&self) -> usize {
        self.attempts
            .iter()
            .rev()
            .take_while(|attempt| !matches!(attempt.origin, AttemptOrigin::ChangesRequested(_)))
            .filter(|attempt| matches!(attempt.origin, AttemptOrigin::SentBack(_)))
            .count()
    }

    /// Whether the Bot restarted since the owner last answered a failure `Question`.
    pub fn restart_used(&self) -> bool {
        self.attempts
            .iter()
            .rev()
            .take_while(|attempt| !self.owner_answered_failure(&attempt.id))
            .any(|attempt| attempt.origin == AttemptOrigin::Restarted)
    }

    fn owner_answered_failure(&self, id: &AttemptId) -> bool {
        self.failure_questions
            .iter()
            .any(|question| question.attempt == *id && question.status == AnswerStatus::Answered)
    }

    /// The last Attempt, if it gave up, was lost or was stopped by the Bot. A stop counts as a try,
    /// or a Bot could start over without a limit.
    pub(super) fn last_failed(&self) -> Option<&Attempt> {
        self.attempts
            .last()
            .filter(|attempt| match &attempt.status {
                AttemptStatus::Ended(AttemptEnd::GaveUp { .. } | AttemptEnd::Lost(_)) => true,
                // The owner alone ends a loan, and that is no try of the Bot.
                AttemptStatus::Ended(AttemptEnd::Canceled) => {
                    matches!(attempt.terminal(), Some(AttemptTerminal::Bot(_)))
                }
                AttemptStatus::Ended(AttemptEnd::Delivered(_))
                | AttemptStatus::Queued
                | AttemptStatus::Running
                | AttemptStatus::WaitingForLimit { .. } => false,
            })
    }

    pub fn was_sent_back(&self, result: &AttemptId) -> bool {
        self.attempts.iter().any(
            |attempt| matches!(&attempt.origin, AttemptOrigin::SentBack(sent) if sent == result),
        )
    }

    pub fn was_presented(&self, result: &AttemptId) -> bool {
        self.revisions
            .iter()
            .any(|revision| revision.attempt == *result)
    }

    /// Whether a result waits for the Bot's check or a person's review.
    pub(super) fn has_waiting_result(&self) -> bool {
        self.revisions
            .iter()
            .any(|revision| revision.review == ReviewStatus::Open)
            || self.latest_result().is_some_and(|result| {
                !self.was_sent_back(&result.id) && !self.was_presented(&result.id)
            })
    }

    /// What waits for the owner.
    pub fn open_decisions(&self) -> Vec<OwnerDecision> {
        let requests = self
            .requests
            .iter()
            .filter(|request| request.status == RequestStatus::Open)
            .filter_map(|request| match request.asked_of {
                AskedOf::Supervisor => None,
                AskedOf::OwnerQuestion => Some(OwnerDecision::Question(request.id.clone())),
                AskedOf::OwnerGuardrail => Some(OwnerDecision::Guardrail(request.id.clone())),
            });
        let failures = self
            .failure_questions
            .iter()
            .filter(|question| question.status == AnswerStatus::Open)
            .map(|question| OwnerDecision::Failure(question.attempt.clone()));
        let reviews = self
            .revisions
            .iter()
            .filter(|revision| revision.review == ReviewStatus::Open)
            .map(|revision| OwnerDecision::Review(revision.number));
        requests.chain(failures).chain(reviews).collect()
    }

    pub fn display(&self) -> TaskDisplay {
        match self.outcome {
            TaskOutcome::Accepted(_) => TaskDisplay::Done,
            TaskOutcome::Canceled => TaskDisplay::Canceled,
            TaskOutcome::Open if !self.open_decisions().is_empty() => TaskDisplay::NeedsYou,
            TaskOutcome::Open if self.unfinished_attempt().is_some() => TaskDisplay::Working,
            TaskOutcome::Open => TaskDisplay::NobodyWorking,
        }
    }
}
