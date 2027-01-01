//! What an agent asked, as Sigo keeps it beside the Attempt state machine.
//!
//! The machine decides who answers and knows a Request by its ID only. Here is what the Request
//! says, what was answered, and what a person said about an answer of the Bot.

use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_store::row_id;
use sigo_types::id::{BotId, ChatQuestionId, ChatRequestId, TaskId};

use super::options::{self, Asks, NotForBot};
use crate::agent_status::{AgentPanel, ShownRequest, ShownRequestKind};
use crate::attempt_machine::{AgentReply, AttemptId, QuestionReply, RequestId};
use crate::attempts::guardrails::RequestText;
use crate::attempts::{AttemptsError, redact_report_tokens};

const MAX_FILES: usize = 40;
const MAX_DIFF_LINES: usize = 400;
const MAX_TEXT_CHARS: usize = 8_000;
const MAX_SCREEN_LINES: usize = 40;
/// The words of Claude Code when nobody is signed in to it.
const NOT_SIGNED_IN: [&str; 2] = ["Not logged in", "Invalid API key"];
const SIGN_IN: &str = "run /login";
/// So many lines with words can stand under them, such as the hints below the message field.
const LINES_UNDER_IT: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AskedKind {
    /// The agent's own words, complete in its transcript.
    Question,
    Permission,
    /// A question of the agent program itself, such as whether to trust a folder.
    List,
    /// Only the agent's screen shows it.
    Screen,
    /// It ended its turn without a report. The question is what it said last, and the answer is the
    /// next message to it.
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskedOption {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskedQuestion {
    /// The ID the answer must name. `None` for an answer from before Local Tasks, which is over.
    #[serde(with = "no_id_is_empty")]
    pub id: Option<ChatQuestionId>,
    pub text: String,
    pub several: bool,
    pub options: Vec<AskedOption>,
    pub own_words: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AskedFile {
    pub path: String,
    pub added: u32,
    pub removed: u32,
    /// A diff, each line with its mark.
    pub lines: Vec<String>,
}

/// One Request in full, or as much of it as Sigo can read. Untrusted text. JSON of it is stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asked {
    pub kind: AskedKind,
    pub about: String,
    pub command: String,
    pub files: Vec<AskedFile>,
    pub questions: Vec<AskedQuestion>,
    /// Something was left out because it is too long.
    pub cut: bool,
}

fn shorten(text: &str, cut: &mut bool) -> String {
    let short: String = text.chars().take(MAX_TEXT_CHARS).collect();
    *cut |= short.len() < text.len();
    redact_report_tokens(&short)
}

impl Asked {
    pub fn of_request(request: &ShownRequest) -> Self {
        let mut cut = request.files.len() > MAX_FILES;
        let mut lines_left = MAX_DIFF_LINES;
        let files = request.files.iter().take(MAX_FILES).map(|file| {
            cut |= file.lines.len() > lines_left;
            let lines: Vec<String> = file
                .lines
                .iter()
                .take(lines_left)
                .map(|line| shorten(line, &mut cut))
                .collect();
            lines_left -= lines.len();
            AskedFile {
                path: file.path.clone(),
                added: file.added,
                removed: file.removed,
                lines,
            }
        });
        let files = files.collect();
        let questions = request
            .questions
            .iter()
            .map(|question| AskedQuestion {
                id: Some(question.question.clone()),
                text: shorten(&question.text, &mut cut),
                several: question.several,
                options: question
                    .options
                    .iter()
                    .map(|option| AskedOption {
                        label: shorten(&option.label, &mut cut),
                        description: shorten(&option.description, &mut cut),
                    })
                    .collect(),
                own_words: question.own_words,
            })
            .collect();
        Self {
            kind: match request.kind {
                ShownRequestKind::Question => AskedKind::Question,
                ShownRequestKind::Permission => AskedKind::Permission,
                ShownRequestKind::List => AskedKind::List,
            },
            about: shorten(&request.about, &mut cut),
            command: shorten(&request.command, &mut cut),
            files,
            questions,
            cut,
        }
    }

    pub fn of_panel(panel: &AgentPanel) -> Self {
        let mut shown: Vec<&str> = panel
            .lines
            .iter()
            .rev()
            .map(|line| line.trim_end())
            .skip_while(|line| line.is_empty())
            .take(MAX_SCREEN_LINES)
            .collect();
        shown.reverse();
        let mut cut = true;
        Self {
            kind: AskedKind::Screen,
            about: shorten(&shown.join("\n"), &mut cut),
            command: String::new(),
            files: Vec::new(),
            questions: Vec::new(),
            cut,
        }
    }

    /// Whether the screen ends with the agent saying that nobody is signed in to it.
    pub fn is_not_signed_in(&self) -> bool {
        let words = |line: &'_ str| {
            let from = line.find(char::is_alphanumeric)?;
            line.get(from..).map(str::to_owned)
        };
        self.kind == AskedKind::Screen
            && self
                .about
                .lines()
                .rev()
                .filter_map(words)
                .take(LINES_UNDER_IT + 1)
                .any(|line| {
                    line.contains(SIGN_IN) && NOT_SIGNED_IN.iter().any(|it| line.starts_with(it))
                })
    }

    /// An agent that ended its turn without a report and `said` this last, if that could be read.
    pub fn of_stop(said: Option<&str>) -> Self {
        let said = match said.map(str::trim) {
            None => "Sigo cannot read what it said last.",
            Some("") => "It said nothing.",
            Some(said) => said,
        };
        // A question stands at the end.
        let skipped = said.chars().count().saturating_sub(MAX_TEXT_CHARS);
        let text: String = said.chars().skip(skipped).collect();
        Self {
            kind: AskedKind::Stopped,
            about: "The agent stopped without a report.".to_owned(),
            command: String::new(),
            files: Vec::new(),
            questions: vec![AskedQuestion {
                id: None,
                text: redact_report_tokens(&text),
                several: false,
                options: Vec::new(),
                own_words: true,
            }],
            cut: skipped > 0,
        }
    }

    pub fn text_for_rules(&self) -> RequestText {
        let mut prose = vec![self.about.clone()];
        for question in &self.questions {
            prose.push(question.text.clone());
            for option in &question.options {
                prose.push(option.label.clone());
                prose.push(option.description.clone());
            }
        }
        prose.retain(|text| !text.is_empty());
        RequestText {
            command: self.command.clone(),
            files: self.files.iter().map(|file| file.path.clone()).collect(),
            prose,
            for_tool: self.kind == AskedKind::Permission,
        }
    }

    /// The question, when there is one alone with one choice to make.
    pub fn only_question(&self) -> Option<&AskedQuestion> {
        match self.questions.as_slice() {
            [question] if !question.several => Some(question),
            _ => None,
        }
    }

    /// Whether the Bot may take the option at `place`.
    pub fn open_to_bot(&self, place: usize) -> Result<(), NotForBot> {
        let Some((question, option)) = self
            .only_question()
            .and_then(|question| Some((question, question.options.get(place)?)))
        else {
            return Err(NotForBot::Unrecognized);
        };
        match self.kind {
            AskedKind::Permission => options::of_permission(&option.label, &option.description),
            AskedKind::Question => {
                options::of_question(asks(question), &option.label, &option.description)
            }
            AskedKind::List | AskedKind::Screen | AskedKind::Stopped => {
                Err(NotForBot::Unrecognized)
            }
        }
    }

    /// Whether the Bot may answer in its own words.
    pub fn text_open_to_bot(&self, text: &str) -> Result<(), NotForBot> {
        let question = self.only_question().ok_or(NotForBot::Unrecognized)?;
        match self.kind {
            // Words decline in a permission dialog.
            AskedKind::Permission => Ok(()),
            AskedKind::Question | AskedKind::Stopped if options::is_lasting(text) => {
                Err(NotForBot::Lasting)
            }
            AskedKind::Question | AskedKind::Stopped if asks(question) == Asks::Work => Ok(()),
            _ => Err(NotForBot::Unrecognized),
        }
    }

    /// The option of a permission dialog that allows this one time.
    pub fn once(&self) -> Option<usize> {
        let question = self.permission()?;
        let mut options = question.options.iter();
        options.position(|it| options::is_once(&it.label, &it.description))
    }

    pub fn decline(&self) -> Option<usize> {
        let question = self.permission()?;
        let mut options = question.options.iter();
        options.position(|it| options::is_decline(&it.label))
    }

    fn permission(&self) -> Option<&AskedQuestion> {
        self.only_question()
            .filter(|_| self.kind == AskedKind::Permission)
    }

    /// The answers of a person as the machine takes them. `None` when they do not fit the questions.
    pub fn reply(&self, answers: Vec<QuestionReply>) -> Option<AgentReply> {
        if self.questions.is_empty() || answers.len() != self.questions.len() {
            return None;
        }
        let fit = self
            .questions
            .iter()
            .zip(&answers)
            .all(|(question, answer)| {
                let has_text = !answer.text.trim().is_empty();
                let count = answer.options.len() + usize::from(has_text);
                answer.options.iter().all(|at| *at < question.options.len())
                    && (!has_text || question.own_words)
                    && if question.several {
                        count > 0
                    } else {
                        count == 1
                    }
            });
        if !fit {
            return None;
        }
        if self.only_question().is_none() {
            return Some(AgentReply::Each(answers));
        }
        let answer = answers.into_iter().next()?;
        Some(match answer.options.first() {
            Some(place) => AgentReply::Option(*place),
            None => AgentReply::Text(answer.text),
        })
    }

    /// `reply` in the words a person reads.
    pub fn words(&self, reply: &AgentReply) -> String {
        let label = |question: &AskedQuestion, place: usize| {
            question.options.get(place).map(|it| it.label.clone())
        };
        let mut words = Vec::new();
        match (reply, self.questions.first()) {
            (AgentReply::Text(text), _) => words.push(text.clone()),
            (AgentReply::Option(place), Some(question)) => words.extend(label(question, *place)),
            (AgentReply::Option(_), None) => {}
            (AgentReply::Each(answers), _) => {
                for (question, answer) in self.questions.iter().zip(answers) {
                    words.extend(answer.options.iter().filter_map(|at| label(question, *at)));
                    if !answer.text.is_empty() {
                        words.push(answer.text.clone());
                    }
                }
            }
        }
        words.join(", ")
    }

    /// One line that names the Request.
    pub fn title(&self) -> &str {
        let question = self.questions.first().map_or("", |it| it.text.as_str());
        if !self.command.is_empty() {
            &self.command
        } else if let Some(file) = self.files.first() {
            &file.path
        } else if question.is_empty() {
            &self.about
        } else if self.kind == AskedKind::Stopped {
            // What it asks stands at the end of what it says.
            question.trim_end().lines().last().unwrap_or(question)
        } else {
            question
        }
    }
}

fn asks(question: &AskedQuestion) -> Asks {
    let options = question.options.iter();
    options::what_it_asks(
        &question.text,
        options.map(|it| (it.label.as_str(), it.description.as_str())),
    )
}

/// One Request with everything Sigo keeps about it.
#[derive(Debug, Clone)]
pub struct Record {
    pub request: RequestId,
    /// The ID the Host daemon knows it by. It can come up again for another Request.
    /// `None` for an answer from before Local Tasks: no terminal shows that Request any more.
    pub chat_id: Option<ChatRequestId>,
    pub asked: Asked,
    /// The label of the Guardrail it hit.
    pub guardrail: Option<String>,
    pub answer: Option<String>,
    pub answered_at: Option<i64>,
    pub correction: Option<String>,
    pub corrected_at: Option<i64>,
    pub asked_at: i64,
    /// Why the Bot answered so, or passed it to its owner, in its own words.
    pub reason: Option<String>,
}

/// The Bot that gives an answer, and why.
#[derive(Debug, Clone, Copy)]
pub struct ByBot<'a> {
    pub bot: &'a BotId,
    pub reason: &'a str,
}

const COLUMNS: &str = "request_id, chat_id, asked, guardrail, answer, answered_at, correction, corrected_at, asked_at, reason";

/// The requests on one Task.
pub struct Records<'a> {
    pub conn: &'a Connection,
    pub task: &'a TaskId,
}

impl Records<'_> {
    pub fn add(&self, attempt: &AttemptId, record: &Record) -> Result<(), AttemptsError> {
        self.conn.execute(
            "INSERT INTO attempt_asked (task_id, request_id, attempt_id, chat_id, asked,
                guardrail, asked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                self.task.as_str(),
                record.request.as_str(),
                attempt.as_str(),
                record.chat_id.as_ref().map_or(NO_ID, ChatRequestId::as_str),
                json(&record.asked)?,
                record.guardrail,
                record.asked_at
            ],
        )?;
        Ok(())
    }

    pub fn answer(
        &self,
        request: &RequestId,
        answer: &str,
        now_ms: i64,
        by: Option<ByBot<'_>>,
    ) -> Result<(), AttemptsError> {
        self.conn.execute(
            "UPDATE attempt_asked SET answer = ?3, answered_at = ?4, answered_by_bot = ?5,
                reason = ?6
             WHERE task_id = ?1 AND request_id = ?2",
            params![
                self.task.as_str(),
                request.as_str(),
                answer,
                now_ms,
                by.map(|by| by.bot.as_str()),
                by.map(|by| by.reason)
            ],
        )?;
        Ok(())
    }

    /// Records why the Bot passed the Request to the owner or chose to wait.
    pub fn record_reason(&self, request: &RequestId, reason: &str) -> Result<(), AttemptsError> {
        self.conn.execute(
            "UPDATE attempt_asked SET reason = ?3 WHERE task_id = ?1 AND request_id = ?2",
            [self.task.as_str(), request.as_str(), reason],
        )?;
        Ok(())
    }

    pub fn correct(
        &self,
        request: &RequestId,
        correction: &str,
        now_ms: i64,
    ) -> Result<(), AttemptsError> {
        self.conn.execute(
            "UPDATE attempt_asked SET correction = ?3, corrected_at = ?4
             WHERE task_id = ?1 AND request_id = ?2",
            params![self.task.as_str(), request.as_str(), correction, now_ms],
        )?;
        Ok(())
    }

    pub fn find(&self, request: &RequestId) -> Result<Option<Record>, AttemptsError> {
        let sql =
            format!("SELECT {COLUMNS} FROM attempt_asked WHERE task_id = ?1 AND request_id = ?2");
        let mut statement = self.conn.prepare_cached(&sql)?;
        let found = statement.query_row([self.task.as_str(), request.as_str()], record);
        Ok(found.optional()?)
    }

    /// Oldest first.
    pub fn all(&self) -> Result<Vec<Record>, AttemptsError> {
        let sql = format!(
            "SELECT {COLUMNS} FROM attempt_asked WHERE task_id = ?1 ORDER BY asked_at, rowid"
        );
        let mut statement = self.conn.prepare_cached(&sql)?;
        let found = statement.query_map([self.task.as_str()], record)?;
        Ok(found.collect::<Result<_, _>>()?)
    }
}

/// How a Request without a chat ID is stored. Migration 11 wrote it, and the column is `NOT NULL`.
const NO_ID: &str = "";

fn chat_id(row: &Row<'_>, index: usize) -> rusqlite::Result<Option<ChatRequestId>> {
    if row.get_ref(index)?.as_str()? == NO_ID {
        return Ok(None);
    }
    row_id(row, index).map(Some)
}

/// The same for the ID of a question in the stored JSON.
mod no_id_is_empty {
    use serde::{Deserialize, Deserializer, Serializer, de::Error};
    use sigo_types::id::ChatQuestionId;

    use super::NO_ID;

    #[expect(clippy::ref_option, reason = "serde passes the field by reference")]
    pub(super) fn serialize<S: Serializer>(
        id: &Option<ChatQuestionId>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(id.as_ref().map_or(NO_ID, ChatQuestionId::as_str))
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<ChatQuestionId>, D::Error> {
        let stored = String::deserialize(deserializer)?;
        if stored == NO_ID {
            return Ok(None);
        }
        ChatQuestionId::try_from(stored)
            .map(Some)
            .map_err(D::Error::custom)
    }
}

fn record(row: &Row<'_>) -> rusqlite::Result<Record> {
    let asked: String = row.get(2)?;
    Ok(Record {
        request: row_id(row, 0)?,
        chat_id: chat_id(row, 1)?,
        asked: serde_json::from_str(&asked).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(2, Type::Text, Box::new(error))
        })?,
        guardrail: row.get(3)?,
        answer: row.get(4)?,
        answered_at: row.get(5)?,
        correction: row.get(6)?,
        corrected_at: row.get(7)?,
        asked_at: row.get(8)?,
        reason: row.get(9)?,
    })
}

fn json(asked: &Asked) -> Result<String, AttemptsError> {
    serde_json::to_string(asked)
        .map_err(|error| AttemptsError::Store(std::io::Error::other(error).into()))
}
