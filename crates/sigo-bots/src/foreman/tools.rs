//! The commands a Bot has for its Tasks.

use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTextError, TaskTitle};
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::{AttachmentId, BotId, TaskId, TurnId};
use thiserror::Error;
use uuid::Uuid;

use super::named_places::{Naming, naming};
use super::requests::{BadAnswer, ToBot, Took, answer_of_bot};
use super::state;
use super::terminals::TerminalCallError;
use crate::attachments::{
    MAX_TASK_ATTACHMENTS, NotNamed, also_name_for_task_tx, conversation_of_turn, name_for_task_tx,
};
use crate::attempt_machine::{
    AttemptId, AttemptInput, AttemptTerminal, CannotLend, EventId, Feedback, MAX_SEND_BACKS,
    RequestId, SupervisorCommand, TaskWork, WorkDirectory,
};
use crate::attempts::{AttemptsError, MAX_PLACES, check_directory, is_sigos, new_attempt_id};
use crate::evidence::{CheckRefused, Finding, GivenCheck, ItemCheck, judge};
use crate::lending::Draft;
use crate::local_tasks::{LocalTaskWork, MAX_FEEDBACK_CHARS, of_task};
use crate::records::BotConversationItem;
use crate::turns::provider::BrainToolSpec;
use crate::turns::store;

/// Names the Decision card that asks the owner where a Task belongs.
pub(crate) const PLACE_QUESTION: &str = "task_place";

/// More than this is no choice any more.
pub(super) const MAX_OFFERED: usize = 6;

const REPOSITORY: &str = "Full path of the Git repository to work on. The agent gets a new Worktree of it, and nothing in the owner's checkout changes. Give this one unless the owner asked for a certain directory.";
const DIRECTORY: &str = "Full path of a directory. The agent works right in it, so Sigo refuses one that the owner did not name with its full path in this conversation or in the answer to your question. Do not give it together with repository.";

/// What a tool call came to.
pub(crate) struct ForemanAnswer {
    pub text: String,
    pub details: Option<Value>,
    /// Whether `text` holds untrusted content.
    pub untrusted: bool,
    /// The Task that has no place to work in yet, with its title.
    pub place_missing: Option<(TaskId, String)>,
    /// What the owner now reads in one of their conversations.
    pub told: Option<BotConversationItem>,
}

impl ForemanAnswer {
    fn plain(text: String, details: Value) -> Self {
        Self {
            text,
            details: Some(details),
            untrusted: false,
            place_missing: None,
            told: None,
        }
    }
}

/// A few sentences in the conversation.
const MAX_CONCLUSION_CHARS: usize = 1_500;
/// One sentence on a card and in the next prompt.
const MAX_REASON_CHARS: usize = 300;

/// Why a command did nothing. The text goes to the model.
#[derive(Debug, Error)]
pub(crate) enum ForemanError {
    #[error("The arguments are not valid: {0}.")]
    Arguments(#[from] serde_json::Error),
    #[error(transparent)]
    Text(#[from] TaskTextError),
    #[error("Give either repository or directory, not both.")]
    TwoPlaces,
    #[error(
        "Say where the agent works: give repository or directory. Ask the owner if you do not know."
    )]
    NoPlace,
    #[error("You have no Task with the ID {0}. Read your Tasks with bot_read_tasks.")]
    UnknownTask(TaskId),
    #[error("Attempt {0} has no result that you can check.")]
    NoResult(String),
    #[error(transparent)]
    Check(#[from] CheckRefused),
    #[error(
        "Item {0} is not met. Send the result back with bot_send_back, so that the agent can finish it."
    )]
    NotMetYet(usize),
    #[error("Say in at most {MAX_FEEDBACK_CHARS} characters what should change.")]
    Feedback,
    #[error("No agent that you started works on this Task.")]
    NothingToStop,
    /// The text names the next step.
    #[error("{0}")]
    Directory(String),
    #[error(
        "Sigo starts an agent right in {} only when the owner named it with its full path in this \
         conversation. Give it as repository to work in a new Worktree of it, or ask the owner where \
         to work.",
        .0.display()
    )]
    NotNamed(PathBuf),
    #[error("The owner must name this directory on a trusted device. Sigo has asked them.")]
    NeedsDevice(PathBuf),
    #[error("{0}")]
    Refused(#[from] AttemptsError),
    #[error("Give exactly one of option, reply, passToOwner and wait.")]
    OneAnswer,
    #[error("No agent waits for an answer to the request {0} on this Task.")]
    UnknownRequest(String),
    #[error("The request has no option with this number.")]
    UnknownOption,
    #[error(
        "Write a reply of one sentence. If this request takes no reply in words, take an option or pass \
         it to the owner."
    )]
    NoReply,
    #[error("Give your reason in one short sentence of at most {MAX_REASON_CHARS} characters.")]
    NoReason,
    #[error(
        "Give a conclusion of one to three sentences and at most {MAX_CONCLUSION_CHARS} characters."
    )]
    NoConclusion,
    #[error(
        "This agent stands still until it gets an answer. Take an option, reply, or pass it to the \
         owner."
    )]
    CannotWait,
    #[error(
        "The Task {0} waits for no words of yours: the owner has written it, or took the terminal back."
    )]
    NothingToWrite(TaskId),
    #[error("Sigo cannot look at the terminals now: {0}")]
    Terminals(#[from] TerminalCallError),
    #[error("There is no agent in a terminal {0}. Read the terminals with bot_read_terminals.")]
    UnknownTerminal(String),
    #[error("{0} cannot be lent. {1}")]
    CannotOffer(String, CannotLend),
    #[error("No such tool.")]
    UnknownTool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    checklist: Vec<String>,
    repository: Option<PathBuf>,
    directory: Option<PathBuf>,
    #[serde(default)]
    attachments: Vec<AttachmentId>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WriteTask {
    task_id: TaskId,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    checklist: Vec<String>,
    #[serde(default)]
    attachments: Vec<AttachmentId>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Start {
    task_id: TaskId,
    repository: Option<PathBuf>,
    directory: Option<PathBuf>,
    /// Beside those that the Task names already.
    #[serde(default)]
    attachments: Vec<AttachmentId>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Present {
    task_id: TaskId,
    attempt_id: AttemptId,
    /// Items without a finding count as not verified.
    #[serde(default)]
    checks: Vec<GivenCheck>,
    conclusion: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendBack {
    task_id: TaskId,
    attempt_id: AttemptId,
    feedback: String,
    #[serde(default)]
    checks: Vec<GivenCheck>,
    /// Beside those that the Task names already.
    #[serde(default)]
    attachments: Vec<AttachmentId>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stop {
    task_id: TaskId,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Read {
    task_id: Option<TaskId>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Answer {
    task_id: TaskId,
    request_id: RequestId,
    option: Option<usize>,
    reply: Option<String>,
    #[serde(default)]
    pass_to_owner: bool,
    #[serde(default)]
    wait: bool,
    reason: String,
}

pub(crate) fn tool_specs() -> Vec<BrainToolSpec> {
    let text =
        |description: &str| json!({ "type": "string", "minLength": 1, "description": description });
    let spec =
        |name: &str, description: &str, properties: Value, required: &[&str]| BrainToolSpec {
            name: name.to_owned(),
            description: description.to_owned(),
            parameters: json!({
                "type": "object",
                "properties": properties,
                "required": required,
                "additionalProperties": false,
            }),
        };
    vec![
        spec(
            "bot_create_task",
            "Create a Task and start a coding agent on it. The agent sees only the title, the description, the checklist and the attachments you name, so write down everything it needs. If you do not know where the work belongs, give neither repository nor directory: Sigo then asks the owner. Never guess a path.",
            json!({
                "title": { "type": "string", "minLength": 1, "maxLength": 200, "description": "One line that names the work." },
                "description": { "type": "string", "maxLength": 20000, "description": "What to do and why, in Markdown." },
                "checklist": {
                    "type": "array",
                    "items": { "type": "string", "minLength": 1 },
                    "maxItems": 30,
                    "description": "What must be true when the work is done, one line each."
                },
                "repository": text(REPOSITORY),
                "directory": text(DIRECTORY),
                "attachments": attachments(),
            }),
            &["title"],
        ),
        spec(
            "bot_read_tasks",
            "Read your Tasks, their Attempts, what the agents reported, and which results wait for the owner.",
            json!({ "taskId": text("Read only this Task.") }),
            &[],
        ),
        spec(
            "bot_dispatch_task",
            "Start a coding agent on an open Task that nobody works on, as when the owner has said where the work belongs. After a failed Attempt use bot_restart_task instead.",
            json!({
                "taskId": text("The Task."),
                "repository": text(REPOSITORY),
                "directory": text(DIRECTORY),
                "attachments": more_attachments(),
            }),
            &["taskId"],
        ),
        spec(
            "bot_present_result",
            "Give the owner the latest result of a Task to review, with what you found for each checklist item. Read the result with bot_read_result first. While you can still send work back, a result with an item that is not met is refused. The owner alone can accept it.",
            json!({
                "taskId": text("The Task."),
                "attemptId": text("The Attempt that delivered the result."),
                "checks": checks(),
                "conclusion": text("What the owner wanted to know or have, in one to three sentences in the language of the Task: the answer first, then what they have to decide. It is shown where they asked for the Task."),
            }),
            &["taskId", "attemptId", "checks", "conclusion"],
        ),
        spec(
            "bot_read_result",
            "Read what Sigo captured of a result: the checklist with its numbers, the changed files, and the commands the agent ran with how they ended. Give file for the change of one file, or command for the longer output of one command.",
            json!({
                "taskId": text("The Task."),
                "attemptId": text("The Attempt that delivered the result."),
                "file": text("A changed file from the list."),
                "command": text("A command from the list, such as c3."),
            }),
            &["taskId", "attemptId"],
        ),
        spec(
            "bot_send_back",
            "Send the latest result back to the same agent, which goes on in its conversation. You can do this twice; then present what there is. Say exactly what is missing or wrong.",
            json!({
                "taskId": text("The Task."),
                "attemptId": text("The Attempt that delivered the result."),
                "feedback": { "type": "string", "minLength": 1, "maxLength": MAX_FEEDBACK_CHARS, "description": "What the agent must change, and how you noticed." },
                "checks": checks(),
                "attachments": more_attachments(),
            }),
            &["taskId", "attemptId", "feedback", "checks"],
        ),
        spec(
            "bot_restart_task",
            "Start a new agent after the last Attempt failed: it gave up, did not start, its terminal is gone, or you stopped it. You can do this once; after another failure the owner decides. It goes on with the work that is there, in the same place as before unless you give another. bot_read_tasks says whether that work was still there.",
            json!({
                "taskId": text("The Task."),
                "repository": text(REPOSITORY),
                "directory": text(DIRECTORY),
                "attachments": more_attachments(),
            }),
            &["taskId"],
        ),
        spec(
            "bot_stop_task",
            "Stop the agent you started on a Task and its terminal, as when the work is not needed any more or goes the wrong way. The Task stays open, and starting again uses your one restart.",
            json!({ "taskId": text("The Task.") }),
            &["taskId"],
        ),
        spec(
            "bot_answer_request",
            "Answer what an agent asks while it works on a Task, or one that stopped without a report: take one of its options, reply in one sentence, pass it to the owner, or leave a stopped agent alone for now. Sigo gives the agent the answer for this one time only. The owner sees every answer and can correct it.",
            json!({
                "taskId": text("The Task."),
                "requestId": text("The request, from Sigo's message about it."),
                "option": { "type": "integer", "minimum": 1, "description": "The number of the option to take." },
                "reply": text("One sentence for the agent, when no option is right. For a permission it refuses and says why."),
                "passToOwner": { "type": "boolean", "description": "True when the owner has to decide." },
                "wait": { "type": "boolean", "description": "Only for an agent that stopped: true when it waits for something that still runs, or for its usage limit." },
                "reason": text("Why, in one short sentence. The owner reads it beside your answer."),
            }),
            &["taskId", "requestId", "reason"],
        ),
        spec(
            "bot_write_task",
            "Write down the Task of an agent whose terminal the owner just lent you. You can do this once, when Sigo asks for it. The owner can change it afterwards.",
            json!({
                "taskId": text("The Task."),
                "title": { "type": "string", "minLength": 1, "maxLength": 200, "description": "One line that names the work." },
                "description": { "type": "string", "maxLength": 20000, "description": "What the agent was asked to do and why, in Markdown." },
                "checklist": {
                    "type": "array",
                    "items": { "type": "string", "minLength": 1 },
                    "maxItems": 30,
                    "description": "What must be true when the work is done, one line each."
                },
                "attachments": attachments(),
            }),
            &["taskId", "title", "checklist"],
        ),
        spec(
            "bot_read_terminals",
            "Read the agents that run in the owner's terminals on this computer, as when the owner asks you to look after one of them. You cannot type there: only the owner can lend you a terminal.",
            json!({}),
            &[],
        ),
        spec(
            "bot_propose_terminals",
            "Show the owner a card with terminals to lend you. Give the ones that fit what the owner asked for, best first, or none when none fits. Nothing is lent until the owner chooses.",
            json!({
                "terminals": {
                    "type": "array",
                    "items": { "type": "string", "minLength": 1 },
                    "maxItems": MAX_OFFERED,
                    "description": "The IDs from bot_read_terminals."
                },
            }),
            &["terminals"],
        ),
    ]
}

/// The Attachments that a Task hands to its agents.
pub(crate) fn attachments() -> Value {
    ids_of_attachments(
        "The ids of images and files of this conversation that the agent needs, also of files that you cannot open yourself. Every agent on the Task gets its own copies, outside its working directory.",
    )
}

fn more_attachments() -> Value {
    ids_of_attachments(
        "The ids of images and files of this conversation that the agent needs beside those the Task already has, such as a screenshot that came later. The Task keeps them.",
    )
}

fn ids_of_attachments(description: &str) -> Value {
    json!({
        "type": "array",
        "maxItems": MAX_TASK_ATTACHMENTS,
        "items": { "type": "string", "minLength": 1 },
        "description": description,
    })
}

/// The findings for the checklist of a Task.
fn checks() -> Value {
    json!({
        "type": "array",
        "maxItems": 200,
        "description": "One finding for each checklist item. An item without one counts as not verified.",
        "items": {
            "type": "object",
            "properties": {
                "item": { "type": "integer", "minimum": 1, "description": "The number of the item in bot_read_result." },
                "finding": { "type": "string", "enum": ["met", "not_met", "not_verified"], "description": "met only when a command or a changed file shows it. The agent's own words show nothing." },
                "command": { "type": "string", "description": "The command that shows it, such as c3. For met it must have run without an error." },
                "file": { "type": "string", "description": "Instead of a command, the changed file that shows it." },
                "note": { "type": "string", "maxLength": 1000, "description": "One sentence for the owner. For not_met, what is missing." },
            },
            "required": ["item", "finding"],
            "additionalProperties": false,
        },
    })
}

/// Runs the tool `name` for `bot` in `turn`. `call` identifies the tool call, which changes a Task once.
pub(crate) async fn run_tool(
    work: &LocalTaskWork,
    state_dir: &Path,
    bot: &BotId,
    (turn, call): (&TurnId, &str),
    name: &str,
    args: &Value,
) -> Result<ForemanAnswer, ForemanError> {
    let foreman = Foreman {
        work,
        bot,
        turn,
        call,
    };
    match name {
        "bot_create_task" => foreman.create(state_dir, parse(args)?).await,
        "bot_read_tasks" => foreman.read(&parse(args)?).await,
        "bot_dispatch_task" => {
            let start: Start = parse(args)?;
            let directory = place(start.repository, start.directory)
                .await?
                .ok_or(ForemanError::NoPlace)?;
            foreman
                .start(
                    state_dir,
                    &start.task_id,
                    Some(directory),
                    start.attachments,
                    |attempt, directory| SupervisorCommand::Dispatch { attempt, directory },
                )
                .await
        }
        "bot_restart_task" => {
            let start: Start = parse(args)?;
            let directory = place(start.repository, start.directory).await?;
            foreman
                .start(
                    state_dir,
                    &start.task_id,
                    directory,
                    start.attachments,
                    |attempt, directory| SupervisorCommand::Restart { attempt, directory },
                )
                .await
        }
        "bot_present_result" => foreman.present(parse(args)?).await,
        "bot_send_back" => foreman.send_back(parse(args)?).await,
        "bot_stop_task" => foreman.stop(&parse(args)?).await,
        "bot_answer_request" => foreman.answer(parse(args)?).await,
        "bot_write_task" => foreman.write(parse(args)?).await,
        _ => Err(ForemanError::UnknownTool),
    }
}

pub(super) fn parse<T: DeserializeOwned>(args: &Value) -> Result<T, ForemanError> {
    Ok(T::deserialize(args)?)
}

/// Where the model wants the agent to work. A bad path is refused here, before it costs an Attempt.
async fn place(
    repository: Option<PathBuf>,
    directory: Option<PathBuf>,
) -> Result<Option<WorkDirectory>, ForemanError> {
    let place = match (repository, directory) {
        (None, None) => return Ok(None),
        (Some(_), Some(_)) => return Err(ForemanError::TwoPlaces),
        (Some(repository), None) => WorkDirectory::NewWorktree { repository },
        (None, Some(directory)) => WorkDirectory::Named(directory),
    };
    check_directory(&place)
        .await
        .map_err(|why| ForemanError::Directory(why.to_string()))?;
    Ok(Some(place))
}

/// So that the Bot does not tell the owner that a queued agent works.
const MAY_WAIT: &str = "Sigo runs 3 agents at once, so it begins when a place is free.";
/// A lent agent runs anyway, so it needs no place.
const WHEN_IT_WAITS: &str = "It gets your message when it next waits for one.";
const _: () = assert!(MAX_PLACES == 3, "MAY_WAIT names the number");

struct Foreman<'a> {
    work: &'a LocalTaskWork,
    bot: &'a BotId,
    turn: &'a TurnId,
    call: &'a str,
}

/// Outside readers can see the work and its result IDs. The owner's answers, the agent's
/// Requests, Review notes and the paths chosen by the owner belong to the owner conversation.
pub(crate) async fn read_outside_tasks(
    work: &LocalTaskWork,
    bot: &BotId,
    args: &Value,
) -> Result<String, ForemanError> {
    use std::fmt::Write;
    let read: Read = parse(args)?;
    let bot = bot.clone();
    let work = work.clone();
    let attempts = work.attempts.clone();
    Ok(attempts
        .snapshot(move |attempts, conn| {
            let mut text = String::new();
            for id in LocalTaskWork::tasks_of(conn, &bot)? {
                if read.task_id.as_ref().is_some_and(|task| *task != id) {
                    continue;
                }
                let task = work.tasks.read(conn, &id).map_err(of_task)?;
                let (state, _) = attempts.read_in(conn, &id)?;
                let _ = writeln!(
                    text,
                    "Task: {}\nTask ID: {id}\n{}",
                    task.requirements.title.as_str(),
                    task.requirements.description.as_str()
                );
                for attempt in &state.attempts {
                    let status = match &attempt.status {
                        crate::AttemptStatus::Queued => "queued",
                        crate::AttemptStatus::Running
                        | crate::AttemptStatus::WaitingForLimit { .. } => "working",
                        crate::AttemptStatus::Ended(crate::AttemptEnd::Delivered(_)) => "delivered",
                        crate::AttemptStatus::Ended(_) => "ended",
                    };
                    let _ = writeln!(text, "Attempt {}: {status}", attempt.id.as_str());
                }
            }
            if text.is_empty() {
                text.push_str("No matching Task.");
            }
            Ok(state::fence(&text, "sigo:tasks"))
        })
        .await?)
}

pub(crate) fn new_task(
    bot: &BotId,
    title: &str,
    description: &str,
    checklist: &[String],
) -> Result<NewLocalTask, ForemanError> {
    Ok(NewLocalTask {
        id: TaskId::try_from(Uuid::new_v4().to_string())
            .map_err(|error| AttemptsError::Task(error.into()))?,
        title: TaskTitle::try_from(title)?,
        description: TaskDescription::with_checklist(description, checklist)?,
        created_by: TaskAuthor::Bot(bot.clone()),
    })
}

pub(crate) fn create_task_in(
    tx: &rusqlite::Transaction<'_>,
    tasks: sigo_tasks::LocalTasks,
    bot: &BotId,
    new: &NewLocalTask,
    now: i64,
) -> Result<(), AttemptsError> {
    tasks.create(tx, new, now).map_err(of_task)?;
    LocalTaskWork::take_on_in(tx, bot, &new.id, now)
}

/// The result of `task` is shown where the owner asked for it: in the conversation of `turn`, or where the Task
/// that `turn` is about was asked for.
fn note_where_asked(
    tx: &rusqlite::Transaction<'_>,
    bot: &BotId,
    task: &TaskId,
    turn: &TurnId,
) -> Result<(), AttemptsError> {
    let here = conversation_of_turn(tx, turn)?.ok_or(AttemptsError::NotFound)?;
    let asked_in = match store::task_of(tx, &here)? {
        Some(parent) => store::task_conversation(tx, bot, &parent)?.and_then(|it| it.asked_in),
        None => Some(here),
    };
    if let Some(asked_in) = asked_in {
        store::asked_in_tx(tx, bot, task, &asked_in)?;
    }
    Ok(())
}

/// Has `task` name `ids`, in the transaction that creates or changes it. `turn` can name only what came
/// to its own conversation, and about a Task also what came where the owner asked for it.
pub(crate) fn name_attachments_in(
    tx: &rusqlite::Transaction<'_>,
    task: &TaskId,
    turn: &TurnId,
    ids: &[AttachmentId],
) -> Result<(), AttemptsError> {
    let conversation = conversation_of_turn(tx, turn)?.ok_or(AttemptsError::NotFound)?;
    name_for_task_tx(tx, task, &conversation, ids).map_err(|error| not_named(&error))
}

/// The same for ones that come after those that the Task names already.
fn also_name_attachments_in(
    tx: &rusqlite::Transaction<'_>,
    task: &TaskId,
    turn: &TurnId,
    ids: &[AttachmentId],
) -> Result<(), AttemptsError> {
    if ids.is_empty() {
        return Ok(());
    }
    let conversation = conversation_of_turn(tx, turn)?.ok_or(AttemptsError::NotFound)?;
    also_name_for_task_tx(tx, task, &conversation, ids).map_err(|error| not_named(&error))
}

/// The text goes to the model.
fn not_named(error: &NotNamed) -> AttemptsError {
    let (kind, code) = match error {
        NotNamed::Unknown(_) => (ErrorKind::NotFound, codes::ATTACHMENT_NOT_FOUND),
        NotNamed::TooMany | NotNamed::Full(_) => {
            (ErrorKind::InvalidArgument, codes::TOO_MANY_ATTACHMENTS)
        }
        NotNamed::Store(_) => (ErrorKind::Internal, codes::INTERNAL_ERROR),
    };
    AttemptsError::Task(DomainError::new(kind, code, error.to_string()))
}

pub(crate) fn place_question(task: &TaskId, title: &str) -> (String, Value) {
    let payload = json!({
        "title": "Where should this be done?",
        "prompt": format!("Give the full path of the repository or directory for \"{title}\"."),
        "options": [],
        "allowFreeText": true,
        "answerableOn": crate::QuestionAccess::TrustedDevice,
        "taskId": task.as_str(),
    });
    (format!("{PLACE_QUESTION}:{task}"), payload)
}

/// The Task `id`, if `bot` works it.
pub(super) async fn own(
    work: &LocalTaskWork,
    bot: &BotId,
    id: &TaskId,
) -> Result<TaskId, ForemanError> {
    let task = id.clone();
    let worked_by = work
        .attempts
        .snapshot(move |_, conn| LocalTaskWork::bot_of(conn, &task))
        .await;
    match worked_by {
        Ok(worked_by) if worked_by == *bot => Ok(id.clone()),
        Ok(_) | Err(AttemptsError::NotFound) => Err(ForemanError::UnknownTask(id.clone())),
        Err(error) => Err(error.into()),
    }
}

impl Foreman<'_> {
    async fn own(&self, id: &TaskId) -> Result<TaskId, ForemanError> {
        own(self.work, self.bot, id).await
    }

    fn event(&self) -> EventId {
        EventId::new(format!("bot:{}", self.call))
    }

    /// Refuses a directory of the owner that the owner did not name. A Worktree of Sigo is none.
    async fn may_work_in(
        &self,
        state_dir: &Path,
        place: &WorkDirectory,
    ) -> Result<(), ForemanError> {
        let WorkDirectory::Named(directory) = place else {
            return Ok(());
        };
        if is_sigos(state_dir, directory).await {
            return Ok(());
        }
        match naming(&self.work.attempts, self.bot, directory).await? {
            Naming::Trusted => Ok(()),
            Naming::NeedsDevice => Err(ForemanError::NeedsDevice(directory.clone())),
            Naming::Missing => Err(ForemanError::NotNamed(directory.clone())),
        }
    }

    async fn create(
        &self,
        state_dir: &Path,
        create: Create,
    ) -> Result<ForemanAnswer, ForemanError> {
        let place = place(create.repository, create.directory).await?;
        if let Some(place) = &place {
            self.may_work_in(state_dir, place).await?;
        }
        let new = new_task(
            self.bot,
            &create.title,
            &create.description,
            &create.checklist,
        )?;
        let task = new.id.clone();
        let title = new.title.clone();
        let attempt = new_attempt_id();
        let started = place.is_some();
        let (tasks, bot, event) = (self.work.tasks, self.bot.clone(), self.event());
        let (turn, attachments) = (self.turn.clone(), create.attachments);
        let (id, dispatched) = (task.clone(), attempt.clone());
        self.work
            .attempts
            .transaction(move |attempts, tx, now_ms| {
                create_task_in(tx, tasks, &bot, &new, now_ms)?;
                note_where_asked(tx, &bot, &id, &turn)?;
                name_attachments_in(tx, &id, &turn, &attachments)?;
                if let Some(directory) = place {
                    let dispatch = AttemptInput::Supervisor(SupervisorCommand::Dispatch {
                        attempt: dispatched,
                        directory,
                    });
                    attempts.apply_in(tx, &id, event, dispatch, now_ms)?;
                }
                Ok(())
            })
            .await?;
        if started {
            return Ok(ForemanAnswer::plain(
                format!(
                    "Created Task {task} and gave it to an agent. {MAY_WAIT} Sigo wakes you when the \
                     agent is finished, so do not wait for it now."
                ),
                json!({ "taskId": task.as_str(), "attemptId": attempt.as_str() }),
            ));
        }
        Ok(ForemanAnswer {
            place_missing: Some((task.clone(), title.as_str().to_owned())),
            ..ForemanAnswer::plain(
                format!(
                    "Created Task {task}. No agent works on it yet: Sigo asks the owner where the \
                     work belongs. You get the answer as a message; then use bot_dispatch_task."
                ),
                json!({ "taskId": task.as_str() }),
            )
        })
    }

    async fn write(&self, write: WriteTask) -> Result<ForemanAnswer, ForemanError> {
        let task = self.own(&write.task_id).await?;
        let title = TaskTitle::try_from(write.title.as_str())?;
        let description = TaskDescription::with_checklist(&write.description, &write.checklist)?;
        let words = Some(Draft {
            title,
            description,
            turn: self.turn.clone(),
            attachments: write.attachments,
        });
        if !self.work.write_draft(&task, words).await? {
            return Err(ForemanError::NothingToWrite(write.task_id));
        }
        Ok(ForemanAnswer::plain(
            "The owner sees this Task now, and the agent gets it when it next waits for a message."
                .to_owned(),
            json!({ "taskId": task.as_str() }),
        ))
    }

    async fn read(&self, read: &Read) -> Result<ForemanAnswer, ForemanError> {
        let task = match &read.task_id {
            Some(id) => Some(self.own(id).await?),
            None => None,
        };
        let (work, bot) = (self.work.clone(), self.bot.clone());
        let text = self.work.attempts.snapshot(move |_, conn| match &task {
            Some(task) => state::describe_task(&work, conn, task),
            None => state::describe_tasks(&work, conn, &bot),
        });
        let text = text.await?;
        Ok(ForemanAnswer {
            text,
            details: None,
            untrusted: true,
            place_missing: None,
            told: None,
        })
    }

    /// Starts an agent in `directory`, or where the last Attempt was asked to work.
    async fn start(
        &self,
        state_dir: &Path,
        task: &TaskId,
        directory: Option<WorkDirectory>,
        attachments: Vec<AttachmentId>,
        command: fn(AttemptId, WorkDirectory) -> SupervisorCommand,
    ) -> Result<ForemanAnswer, ForemanError> {
        let task = self.own(task).await?;
        let directory = if let Some(directory) = directory {
            directory
        } else {
            let (_, records) = self.work.attempts.read(&task).await?;
            let last = records.into_iter().rev().find_map(|it| it.directory);
            last.ok_or(ForemanError::NoPlace)?
        };
        self.may_work_in(state_dir, &directory).await?;
        let attempt = new_attempt_id();
        self.apply(&task, command(attempt.clone(), directory), attachments)
            .await?;
        Ok(ForemanAnswer::plain(
            format!(
                "Gave Task {task} to an agent. {MAY_WAIT} Sigo wakes you when it is finished, so \
                 do not wait for it now."
            ),
            json!({ "taskId": task.as_str(), "attemptId": attempt.as_str() }),
        ))
    }

    async fn present(&self, present: Present) -> Result<ForemanAnswer, ForemanError> {
        let conclusion = present.conclusion.trim().to_owned();
        if conclusion.is_empty() || conclusion.chars().count() > MAX_CONCLUSION_CHARS {
            return Err(ForemanError::NoConclusion);
        }
        let task = self.own(&present.task_id).await?;
        let result = present.attempt_id;
        let (work, checks) = self.check(&task, &result, present.checks).await?;
        let not_met = checks
            .iter()
            .position(|check| matches!(check.finding, Finding::NotMet { .. }));
        let can_go_on = work.send_backs() < MAX_SEND_BACKS
            && work
                .attempt(&result)
                .and_then(|attempt| attempt.terminal())
                .is_some_and(|terminal| work.holds(terminal));
        if let Some(place) = not_met
            && can_go_on
        {
            return Err(ForemanError::NotMetYet(place + 1));
        }
        let work = self.decide(
            &task,
            &result,
            checks,
            SupervisorCommand::Present {
                result: result.clone(),
            },
            Vec::new(),
            Some(conclusion),
        );
        let (work, told) = work.await?;
        let number = work.revisions.last().map_or(0, |it| it.number.0);
        Ok(ForemanAnswer {
            told,
            ..ForemanAnswer::plain(
                format!("The owner now has result r{number} of Task {task} to review."),
                json!({ "taskId": task.as_str(), "revision": number }),
            )
        })
    }

    async fn send_back(&self, back: SendBack) -> Result<ForemanAnswer, ForemanError> {
        let task = self.own(&back.task_id).await?;
        if back.feedback.chars().count() > MAX_FEEDBACK_CHARS {
            return Err(ForemanError::Feedback);
        }
        let feedback = Feedback::try_from(back.feedback).map_err(|_| ForemanError::Feedback)?;
        let result = back.attempt_id;
        let (_, checks) = self.check(&task, &result, back.checks).await?;
        let attempt = new_attempt_id();
        let work = self.decide(
            &task,
            &result,
            checks,
            SupervisorCommand::SendBack {
                result: result.clone(),
                attempt: attempt.clone(),
                feedback,
            },
            back.attachments,
            None,
        );
        let (work, _) = work.await?;
        let lent = work
            .attempt(&attempt)
            .is_some_and(|it| matches!(it.terminal(), Some(AttemptTerminal::Lent(_))));
        let when = if lent { WHEN_IT_WAITS } else { MAY_WAIT };
        Ok(ForemanAnswer::plain(
            format!(
                "Sent the result of Task {task} back to its agent. {when} Sigo wakes you when \
                 the agent is finished, so do not wait for it now."
            ),
            json!({ "taskId": task.as_str(), "attemptId": attempt.as_str() }),
        ))
    }

    /// Holds the findings against what Sigo captured for `result`.
    async fn check(
        &self,
        task: &TaskId,
        result: &AttemptId,
        given: Vec<GivenCheck>,
    ) -> Result<(TaskWork, Vec<ItemCheck>), ForemanError> {
        let attempts = &self.work.attempts;
        let (of_task, attempt) = (task.clone(), result.clone());
        let read = attempts.snapshot(move |attempts, conn| {
            let (work, _) = attempts.read_in(conn, &of_task)?;
            // The ID may name an Attempt on a Task of another Bot.
            let evidence = match work.attempt(&attempt) {
                Some(_) => sigo_tasks::LocalTasks::evidence(conn, &attempt)?,
                None => None,
            };
            Ok((work, evidence))
        });
        let (work, evidence) = read.await?;
        let evidence =
            evidence.ok_or_else(|| ForemanError::NoResult(result.as_str().to_owned()))?;
        let asked = attempts.requirements_of(task, result).await?;
        let checks = judge(&asked.description.checklist(), &evidence, given)?;
        Ok((work, checks))
    }

    /// Applies `command` and stores what the Bot found and what the Task names more, or nothing.
    async fn decide(
        &self,
        task: &TaskId,
        result: &AttemptId,
        checks: Vec<ItemCheck>,
        command: SupervisorCommand,
        attachments: Vec<AttachmentId>,
        conclusion: Option<String>,
    ) -> Result<(TaskWork, Option<BotConversationItem>), ForemanError> {
        let (task, result, event) = (task.clone(), result.clone(), self.event());
        let (bot, turn, tasks) = (self.bot.clone(), self.turn.clone(), self.work.tasks);
        let input = AttemptInput::Supervisor(command);
        let decided = self
            .work
            .attempts
            .transaction(move |attempts, tx, now_ms| {
                if attempts.supervisor(tx, &task)? != sigo_tasks::LocalAssignee::Bot(bot.clone()) {
                    return Err(crate::AttemptRefused::NotAskedOfYou.into());
                }
                also_name_attachments_in(tx, &task, &turn, &attachments)?;
                let work = attempts.apply_in(tx, &task, event, input, now_ms)?;
                sigo_tasks::LocalTasks::set_checks(tx, &result, &checks)?;
                let Some(conclusion) = conclusion else {
                    return Ok((work, None));
                };
                sigo_tasks::LocalTasks::set_conclusion(tx, &result, &conclusion)?;
                let title = tasks.read(tx, &task).map_err(of_task)?.requirements.title;
                let number = work.revisions.last().map_or(0, |it| it.number.0);
                let told = store::tell_result_tx(
                    tx,
                    &bot,
                    &task,
                    title.as_str(),
                    number,
                    &conclusion,
                    now_ms,
                )?;
                Ok((work, Some(told)))
            })
            .await?;
        Ok(decided)
    }

    async fn stop(&self, stop: &Stop) -> Result<ForemanAnswer, ForemanError> {
        let task = self.own(&stop.task_id).await?;
        let (work, _) = self.work.attempts.read(&task).await?;
        let unfinished = work
            .unfinished_attempt()
            .and_then(|it| it.terminal().cloned());
        let Some(AttemptTerminal::Bot(terminal)) = unfinished else {
            return Err(ForemanError::NothingToStop);
        };
        self.apply(&task, SupervisorCommand::Stop { terminal }, Vec::new())
            .await?;
        Ok(ForemanAnswer::plain(
            format!("Stopped the agent on Task {task}. The Task is still open."),
            json!({ "taskId": task.as_str() }),
        ))
    }

    async fn answer(&self, answer: Answer) -> Result<ForemanAnswer, ForemanError> {
        let wants = match (
            answer.option,
            answer.reply,
            answer.pass_to_owner,
            answer.wait,
        ) {
            (Some(number), None, false, false) => ToBot::Option(number),
            (None, Some(text), false, false) => ToBot::Reply(text),
            (None, None, true, false) => ToBot::PassToOwner,
            (None, None, false, true) => ToBot::Wait,
            _ => return Err(ForemanError::OneAnswer),
        };
        let reason = answer
            .reason
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if reason.is_empty() || reason.chars().count() > MAX_REASON_CHARS {
            return Err(ForemanError::NoReason);
        }
        let task = answer.task_id;
        // The answer transaction checks the current assignee, including a handover
        // that happened while the Bot was deciding.
        let (attempts, request) = (&self.work.attempts, answer.request_id.clone());
        let took = answer_of_bot(
            attempts,
            self.bot,
            &task,
            self.event(),
            request,
            wants,
            reason,
        )
        .await?;
        let text = match took {
            Ok(Took::Sending) => "Sigo gives the agent this answer now.",
            Ok(Took::Passed) => "The owner decides this now.",
            Ok(Took::LeftAlone) => {
                "Sigo leaves the agent alone, and asks you again later if it still rests."
            }
            Ok(Took::Refused) => {
                "You may not take this: it allows something from now on, or Sigo does not know that it \
                 allows it only this one time. The owner decides it now, so do nothing more about it."
            }
            Err(BadAnswer::UnknownRequest) => {
                return Err(ForemanError::UnknownRequest(
                    answer.request_id.as_str().to_owned(),
                ));
            }
            Err(BadAnswer::UnknownOption) => return Err(ForemanError::UnknownOption),
            Err(BadAnswer::Reply) => return Err(ForemanError::NoReply),
            Err(BadAnswer::CannotWait) => return Err(ForemanError::CannotWait),
        };
        Ok(ForemanAnswer::plain(
            text.to_owned(),
            json!({ "taskId": task.as_str(), "requestId": answer.request_id.as_str() }),
        ))
    }

    /// Applies `command` and has the Task name `attachments` too, or neither.
    async fn apply(
        &self,
        task: &TaskId,
        command: SupervisorCommand,
        attachments: Vec<AttachmentId>,
    ) -> Result<TaskWork, ForemanError> {
        let input = AttemptInput::Supervisor(command);
        let (bot, task, event) = (self.bot.clone(), task.clone(), self.event());
        let turn = self.turn.clone();
        Ok(self
            .work
            .attempts
            .transaction(move |attempts, tx, now_ms| {
                if attempts.supervisor(tx, &task)? != sigo_tasks::LocalAssignee::Bot(bot) {
                    return Err(crate::AttemptRefused::NotAskedOfYou.into());
                }
                also_name_attachments_in(tx, &task, &turn, &attachments)?;
                attempts.apply_in(tx, &task, event, input, now_ms)
            })
            .await?)
    }
}
