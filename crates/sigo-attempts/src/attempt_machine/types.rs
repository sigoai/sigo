//! The types with serde derives are stored in `bots.sqlite`: renaming a variant or a field of one
//! needs a migration. `attempts::rows` pins the stored text in a test.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
pub use sigo_tasks::{DeliveryRevision, ReviewStatus, RevisionNumber, TaskOutcome};
pub use sigo_types::id::{AttemptId, EvidenceId};
use sigo_types::id::{BotId, ChatRequestId, CliSessionId, IdError, TerminalRef};
use thiserror::Error;

/// Times the Bot may send work back before a person sees it.
pub const MAX_SEND_BACKS: usize = 2;

/// IDs that only Sigo makes up and that no caller sends.
macro_rules! text_ids {
    ($($(#[$doc:meta])* $name:ident;)+) => {$(
        $(#[$doc])*
        #[derive(
            Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
        )]
        pub struct $name(String);

        impl $name {
            pub fn new(value: impl Into<String>) -> Self {
                Self(value.into())
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }
    )+};
}

text_ids! {
    /// The ID an input carries from its source, so a repeated one does nothing.
    EventId;
}

/// A **Request** from an agent. Named after the request in the terminal, and by its time too when
/// the agent asked the same before.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct RequestId(String);

impl RequestId {
    /// The longest `ChatRequestId` with a time.
    const MAX_BYTES: usize = 1_088;

    pub fn first(chat: &ChatRequestId) -> Self {
        Self(chat.as_str().to_owned())
    }

    pub fn again(chat: &ChatRequestId, now_ms: i64) -> Self {
        Self(format!("{chat}@{now_ms}"))
    }

    /// What the agent of `attempt` said when it stopped at `now_ms`.
    pub fn of_stop(attempt: &AttemptId, now_ms: i64) -> Self {
        Self(format!("stopped:{}@{now_ms}", attempt.as_str()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<&str> for RequestId {
    type Error = IdError;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        let id_type = "RequestId";
        if value.is_empty() {
            return Err(IdError::Empty { id_type });
        }
        if value.len() > Self::MAX_BYTES {
            let max_bytes = Self::MAX_BYTES;
            return Err(IdError::TooLong { id_type, max_bytes });
        }
        if value.contains(char::is_control) {
            return Err(IdError::InvalidFormat { id_type });
        }
        Ok(Self(value.to_owned()))
    }
}

impl TryFrom<String> for RequestId {
    type Error = IdError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::try_from(value.as_str())
    }
}

impl From<RequestId> for String {
    fn from(value: RequestId) -> Self {
        value.0
    }
}

/// What the agent must change. Never blank.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Feedback(String);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("Say what should change.")]
pub struct BlankFeedback;

impl Feedback {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<Feedback> for String {
    fn from(value: Feedback) -> Self {
        value.0
    }
}

impl TryFrom<String> for Feedback {
    type Error = BlankFeedback;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.trim().is_empty() {
            return Err(BlankFeedback);
        }
        Ok(Self(value))
    }
}

/// Where a dispatched agent works. There is no "nowhere", so an Attempt cannot fall back to the
/// owner's checkout or the home directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum WorkDirectory {
    /// A new Worktree of this repository.
    NewWorktree { repository: PathBuf },
    /// A directory the owner named.
    Named(PathBuf),
}

/// A **Bot terminal**, known by the Attempt it was started for, whose ID it carries as a label.
///
/// Only the state machine makes one, and only this type can be stopped:
///
/// ```compile_fail
/// use sigo_attempts::{SupervisorCommand, LentTerminal};
///
/// fn stop(terminal: LentTerminal) -> SupervisorCommand {
///     SupervisorCommand::Stop { terminal }
/// }
/// ```
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct BotTerminal(AttemptId);

impl BotTerminal {
    pub(super) const fn started_for(attempt: AttemptId) -> Self {
        Self(attempt)
    }

    pub const fn label(&self) -> &AttemptId {
        &self.0
    }
}

/// A **Lent terminal**. No command or effect stops one.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct LentTerminal(pub TerminalRef);

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum AttemptTerminal {
    Bot(BotTerminal),
    Lent(LentTerminal),
}

/// Where the agent of an Attempt works (ADR-0132).
///
/// Everything that reads an agent, types for it, answers it or holds its terminal takes an
/// [`AttemptTerminal`], so none of it can be asked of an agent outside:
///
/// ```compile_fail
/// use sigo_attempts::{Attempt, TaskWork};
///
/// fn is_held(work: &TaskWork, attempt: &Attempt) -> bool {
///     work.holds(&attempt.place)
/// }
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AttemptPlace {
    Terminal(AttemptTerminal),
    /// A desktop app, an editor or a terminal that Sigo does not know. Sigo knows the directory that
    /// the agent took the Task in, and not whether the agent still runs.
    Outside {
        directory: PathBuf,
    },
}

/// Whether the Bot may still use a terminal. Not whether it is alive, which core knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum TerminalHold {
    Held,
    /// Stopped, gone or returned.
    LetGo,
}

/// What started an Attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum AttemptOrigin {
    Dispatched,
    Started,
    Lent,
    /// The Bot sent back the result of this Attempt.
    SentBack(AttemptId),
    /// A person asked for changes to this Delivery revision.
    ChangesRequested(RevisionNumber),
    Restarted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum LossReason {
    /// The Worktree or the directory could not be used; says why.
    NoDirectory(String),
    /// The terminal or the agent could not be started; says why.
    StartFailed(String),
    TerminalGone,
    /// An agent of the same person took the Task over.
    TakenOver,
}

/// How an Attempt ended. Never changes afterwards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum AttemptEnd {
    Delivered(EvidenceId),
    GaveUp { summary: String },
    Lost(LossReason),
    Canceled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AttemptStatus {
    /// Waits for a place: a computer runs only so many Attempts in Bot terminals at once.
    Queued,
    Running,
    /// The agent used up its **Agent limit**. The Attempt goes on when the limit resets.
    WaitingForLimit {
        resets_at_ms: i64,
    },
    Ended(AttemptEnd),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attempt {
    pub id: AttemptId,
    pub place: AttemptPlace,
    pub origin: AttemptOrigin,
    pub status: AttemptStatus,
}

/// Who an agent's Request waits for, or who answered it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum AskedOf {
    Supervisor,
    /// A `Question` for the owner.
    OwnerQuestion,
    /// A `Guardrail` for the owner.
    OwnerGuardrail,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum AnswerStatus {
    Open,
    Answered,
    Expired,
}

/// What became of an agent's Request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum RequestStatus {
    Open,
    /// It is answered, and the agent does not have the answer yet.
    Sending,
    /// The agent has the answer.
    Answered,
    /// The Bot answered it, and a person corrected that later.
    Corrected,
    /// It left the terminal without an answer from here: a person was first, or the agent gave up.
    Gone,
    /// The Attempt ended first.
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentRequest {
    pub id: RequestId,
    pub attempt: AttemptId,
    pub asked_of: AskedOf,
    pub status: RequestStatus,
}

/// A `Question` to the owner about an Attempt that failed after the Bot used its restart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailureQuestion {
    pub attempt: AttemptId,
    pub status: AnswerStatus,
}

/// The work done on one Task: everything a transition depends on, and nothing else.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TaskWork {
    pub outcome: TaskOutcome,
    /// Oldest first. At most the last one is unfinished.
    pub attempts: Vec<Attempt>,
    pub terminals: BTreeMap<AttemptTerminal, TerminalHold>,
    pub requests: Vec<AgentRequest>,
    pub failure_questions: Vec<FailureQuestion>,
    pub revisions: Vec<DeliveryRevision>,
    /// Attempts whose agent stopped without a report and was asked for one.
    pub nudged: BTreeSet<AttemptId>,
    pub applied: BTreeSet<EventId>,
}

/// The answer to one of several questions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QuestionReply {
    /// Places of options, counted from 0.
    pub options: Vec<usize>,
    /// Empty without own words.
    pub text: String,
}

/// An answer to an agent: one of the options it showed, counted from 0, or typed text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum AgentReply {
    Option(usize),
    Text(String),
    /// One for each question. Only a person answers a Request with several questions, or with
    /// several choices.
    Each(Vec<QuestionReply>),
}

/// What the Bot does with a Request it was asked to judge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SupervisorAnswer {
    Reply(AgentReply),
    PassToOwner,
    /// The agent stopped and needs nothing: it waits for something that runs. Sigo looks again later.
    Wait,
}

/// Everything a Bot can ask for. Accepting, approving a guardrail and lending are not here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SupervisorCommand {
    Dispatch {
        attempt: AttemptId,
        directory: WorkDirectory,
    },
    Answer {
        request: RequestId,
        answer: SupervisorAnswer,
    },
    /// Starts `attempt` in the terminal that delivered `result`.
    SendBack {
        result: AttemptId,
        attempt: AttemptId,
        feedback: Feedback,
    },
    Present {
        result: AttemptId,
    },
    Restart {
        attempt: AttemptId,
        directory: WorkDirectory,
    },
    Stop {
        terminal: BotTerminal,
    },
}

/// Why a terminal cannot be lent, as the Host daemon sees it across Tasks and computers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum CannotLend {
    #[error("A Bot started this terminal.")]
    StartedByBot,
    #[error("The agent's conversation cannot be found.")]
    ConversationUnresolved,
    #[error("This terminal is not on the Bot's computer.")]
    NotOnThisComputer,
    #[error("This terminal is already lent to a Bot.")]
    AlreadyLent,
    #[error("No agent runs in this terminal any more.")]
    NoAgent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum GuardrailDecision {
    /// Lets the agent do it this one time.
    Approve,
    Decline,
    /// Answers a question that hit a Guardrail, which has nothing to approve.
    Reply(AgentReply),
}

/// Where an agent that takes a Task runs already.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartPlace {
    Terminal {
        terminal: LentTerminal,
        conversation: CliSessionId,
        directory: PathBuf,
    },
    Outside {
        directory: PathBuf,
    },
}

/// What only a person can do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OwnerCommand {
    /// An agent of the person takes the Task where it runs.
    Start {
        attempt: AttemptId,
        place: StartPlace,
    },
    /// Ends the work of an agent that is gone, or that another one replaces.
    TakeOver {
        attempt: AttemptId,
    },
    /// Ends the work because the place that keeps the Task ended it.
    EndWork {
        attempt: AttemptId,
    },
    Lend {
        attempt: AttemptId,
        terminal: LentTerminal,
        lendable: Result<(), CannotLend>,
        /// The Bot has to write the Task first, from what the agent was asked to do so far.
        needs_draft: bool,
    },
    AnswerQuestion {
        request: RequestId,
        reply: AgentReply,
    },
    /// Answers the `Question` about a failed Attempt. The Bot may then restart once more.
    AnswerFailure {
        attempt: AttemptId,
        text: String,
    },
    /// Answers the `Question` about `failed` by starting `attempt` right away.
    RestartFailed {
        failed: AttemptId,
        attempt: AttemptId,
        directory: WorkDirectory,
    },
    DecideGuardrail {
        request: RequestId,
        decision: GuardrailDecision,
    },
    /// Tells the agent that the Bot's answer to `request` was wrong. Once for each answer.
    CorrectAnswer {
        request: RequestId,
        text: String,
    },
    Accept {
        revision: RevisionNumber,
    },
    /// Starts `attempt` in the terminal that delivered `revision`.
    RequestChanges {
        revision: RevisionNumber,
        attempt: AttemptId,
        feedback: Feedback,
    },
    /// Change supervision without releasing the terminal or starting another Attempt.
    Assign {
        assignee: sigo_tasks::LocalAssignee,
    },
    /// End the work on this computer when a Bot moves away.
    ReleaseTerminal {
        terminal: LentTerminal,
    },
    CancelTask,
}

/// A Request as Sigo's code classified it, before the Bot sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestClass {
    /// Exactly this Attempt's report command with its token, and nothing after it.
    ReportCommand,
    Guardrail,
    /// Sigo cannot read it in full.
    Unreadable,
    SeveralQuestions,
    /// Anything else.
    Judgeable,
}

/// Who judges a [`RequestClass::Judgeable`] Request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Judge {
    Supervisor,
    /// `Ask me everything`, the Bot's own model is not `Ready`, or an answer would last.
    Owner,
}

/// What Sigo itself saw. An agent's report is one of these, never a verdict.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SystemEvent {
    Started {
        attempt: AttemptId,
    },
    /// There is no place for the agent to work, so it was not started.
    NoDirectory {
        attempt: AttemptId,
        reason: String,
    },
    StartFailed {
        attempt: AttemptId,
        reason: String,
    },
    Asked {
        attempt: AttemptId,
        request: RequestId,
        class: RequestClass,
        judge: Judge,
    },
    /// The Bot cannot judge the Request after all: it does not answer, or its model is not `Ready`.
    NotJudged {
        request: RequestId,
    },
    /// The agent took the answer.
    ReplySent {
        request: RequestId,
    },
    /// The agent still asks, and Sigo does not press again by itself.
    ReplyFailed {
        request: RequestId,
    },
    /// The terminal does not ask it any more, and Sigo did not answer it.
    RequestGone {
        request: RequestId,
    },
    /// The agent ended its turn without a report. When it does so again it is a Request, with its last
    /// words, because it may ask something in plain text.
    WentQuiet {
        attempt: AttemptId,
    },
    /// The agent says that it works, and nothing about it has changed for a long time.
    StoodStill {
        attempt: AttemptId,
    },
    RanLong {
        attempt: AttemptId,
    },
    /// The Bot had its turn after the Attempt ended or was stopped.
    SupervisorTurnOver {
        attempt: AttemptId,
    },
    /// The agent stopped because its own **Agent limit** is used up.
    LimitReached {
        attempt: AttemptId,
        resets_at_ms: i64,
    },
    LimitReset {
        attempt: AttemptId,
    },
    /// The agent works again before the reset: a person had it go on.
    WentOn {
        attempt: AttemptId,
    },
    /// Sent once the evidence is captured.
    ReportedDone {
        attempt: AttemptId,
        evidence: EvidenceId,
    },
    ReportedGaveUp {
        attempt: AttemptId,
        summary: String,
    },
    TerminalLost {
        attempt: AttemptId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AttemptInput {
    Supervisor(SupervisorCommand),
    Owner(OwnerCommand),
    System(SystemEvent),
}

/// A routing fact supplied for this transition by the Task. Never stored on the Attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Supervision {
    Person,
    /// A member supervises the work. The Workspace records the ending without a Delivery revision.
    WorkspaceMember,
    Automated,
}

/// Why the Bot is woken.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum SupervisorWake {
    /// A person lent the terminal of this Attempt, and nobody has written down its Task.
    Lent(AttemptId),
    Asked(RequestId),
    StoodStill(AttemptId),
    RanLong(AttemptId),
    /// The Attempt delivered, gave up or was lost.
    AttemptEnded(AttemptId),
    OwnerAnsweredFailure {
        attempt: AttemptId,
        text: String,
    },
}

/// A decision only the owner can make.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum OwnerDecision {
    Question(RequestId),
    /// A `Question` that names a failure and the next steps.
    Failure(AttemptId),
    Guardrail(RequestId),
    Review(RevisionNumber),
}

/// How a Task's work reads to its owner. Always derived, never stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskDisplay {
    NeedsYou,
    Working,
    /// Open, with nobody working and nothing to decide. The UI must offer a next step.
    NobodyWorking,
    Done,
    Canceled,
}

/// A Bot normally supplies the driver at launch. If it was deleted while the launch
/// waited, the original dispatcher identifies the terminal and supplies the driver.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum DispatchSource {
    Assignee,
    Original { bot: BotId, agent_driver: String },
}

/// Something to carry out after the transition is stored. Each can be checked before it is
/// repeated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum AttemptEffect {
    /// Start an agent with the Task's requirements, once the computer has a place for it. The
    /// Attempt is `Queued` until then.
    StartTerminal {
        terminal: BotTerminal,
        directory: WorkDirectory,
        dispatch: DispatchSource,
    },
    /// Type the Task's requirements at the agent's next empty input.
    GiveRequirements {
        attempt: AttemptId,
    },
    /// Type what must change, with a new report token, in the same Conversation. In a Bot terminal
    /// this too waits for a place.
    SendFeedback {
        attempt: AttemptId,
        feedback: Feedback,
    },
    /// Ask the agent, which stopped without a report, to go on or to report. Once in an Attempt.
    Nudge {
        attempt: AttemptId,
    },
    /// Look once the Bot's turn is over whether anybody goes on after this Attempt, which has ended.
    AfterSupervisorTurn {
        attempt: AttemptId,
    },
    /// Have the agent go on after its limit was reset at `since_ms`.
    Continue {
        attempt: AttemptId,
        since_ms: i64,
    },
    /// Let the report command through this one time. Not a **Delegated answer**.
    AllowReport {
        attempt: AttemptId,
        request: RequestId,
    },
    SendReply {
        attempt: AttemptId,
        request: RequestId,
        reply: AgentReply,
    },
    SendGuardrailDecision {
        attempt: AttemptId,
        request: RequestId,
        decision: GuardrailDecision,
    },
    /// Type what the owner says about an answer of the Bot. Nothing is stopped or undone.
    SendCorrection {
        attempt: AttemptId,
        request: RequestId,
        text: String,
    },
    /// Put the accepted result of `attempt`, which worked in a Bot terminal, on a branch.
    KeepResult {
        attempt: AttemptId,
    },
    StopTerminal(BotTerminal),
    /// End the loan. The terminal and its agent keep running.
    ReturnTerminal(LentTerminal),
    WakeSupervisor(SupervisorWake),
    AskOwner(OwnerDecision),
}

/// Refused inputs. A refusal changes nothing.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum AttemptRefused {
    #[error("This Task is closed.")]
    TaskClosed,
    #[error("Nothing here has the ID {id}.")]
    NotFound { id: String },
    #[error("The ID {id} is already in use.")]
    IdTaken { id: String },
    #[error("Attempt {} is not finished yet.", .attempt.as_str())]
    AttemptUnfinished { attempt: AttemptId },
    #[error("Attempt {} is not queued.", .attempt.as_str())]
    AttemptNotQueued { attempt: AttemptId },
    #[error("Attempt {} is not running.", .attempt.as_str())]
    AttemptNotRunning { attempt: AttemptId },
    #[error("The agent of Attempt {} does not run in a terminal that Sigo knows.", .attempt.as_str())]
    NoTerminal { attempt: AttemptId },
    #[error("Attempt {} does not wait for a limit.", .attempt.as_str())]
    NotAtLimit { attempt: AttemptId },
    #[error("No unfinished Attempt works in this terminal.")]
    TerminalIdle,
    #[error("The Bot no longer has this terminal.")]
    TerminalLetGo,
    /// The loan ended, or never began. Only a person can lend the terminal again.
    #[error("This terminal is not lent to the Bot. Lend it again or cancel the Task.")]
    NotLent { terminal: LentTerminal },
    #[error(transparent)]
    CannotLend(#[from] CannotLend),
    #[error("The latest result must be reviewed, presented or sent back first.")]
    ResultWaiting,
    #[error("The last Attempt failed or was stopped: restart it instead.")]
    RestartInstead,
    #[error("The last Attempt did not fail.")]
    NothingFailed,
    #[error("The Bot already restarted once. The owner decides what happens next.")]
    RestartUsed,
    #[error("Attempt {} has no result, or a newer result replaced it.", .attempt.as_str())]
    NotLatestResult { attempt: AttemptId },
    #[error("This result was already sent back.")]
    AlreadySentBack,
    #[error("This result was already presented.")]
    AlreadyPresented,
    #[error("The Bot already sent work back {MAX_SEND_BACKS} times. Present the result.")]
    SendBacksUsed,
    #[error("Stale request. The Task changed hands or the request is no longer open.")]
    StaleRequest,
    #[error("This decision belongs to someone else.")]
    NotAskedOfYou,
    #[error("This decision is no longer open.")]
    DecisionClosed,
    #[error("The Bot did not answer this request, or the answer was corrected already.")]
    NothingToCorrect,
    #[error("This request has no answer on its way.")]
    NothingSent,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_named_after_the_longest_chat_request_and_its_time() {
        let chat = ChatRequestId::try_from("q".repeat(1_024)).unwrap();
        let again = RequestId::again(&chat, i64::MAX);
        assert_eq!(RequestId::try_from(again.as_str()), Ok(again));
        for id in ["", "q\n1", &"q".repeat(1_089)] {
            RequestId::try_from(id).unwrap_err();
        }
    }
}
