//! What the Host daemon serves to the Bots of this computer: their Attempts' terminals, in the messages of Chat
//! (ADR-0104). A Bot goes through the same checks and keys as a person, but it never replaces what a person typed.

use sigo_protocol::chat::v1 as wire;
use sigo_protocol::runtime::v1 as runtime;
use sigo_types::id::{ChatRequestId, ChatSendId, CliSessionId, IdError, WorkbenchSession};

use crate::ChatTerminal;
use crate::chat::{ChatQuestionAnswer, ChatStatus};
use crate::chats::{Chats, View};
use crate::record::{AttemptCommand, AttemptRecord, CommandOutcome, NoRecord};
use crate::session::Typist;

impl Chats {
    /// Looks at the terminal now. With `only`, as in every call here, another conversation in the
    /// terminal counts as no agent.
    pub async fn status(
        &self,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
    ) -> wire::ChatStatus {
        self.lease(terminal)
            .with(async |session| {
                session.refresh().await;
                session.snapshot().status_in(only)
            })
            .await
            .into()
    }

    /// What the agent did since `since`, a Unix time in milliseconds. An error says why it cannot be read.
    pub async fn record(
        &self,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
        since: i64,
    ) -> Result<runtime::AttemptRecord, NoRecord> {
        self.lease(terminal)
            .with(async |session| session.record(since, only).await)
            .await
            .map(Into::into)
    }

    pub fn watch_status(&self, terminal: &ChatTerminal, only: Option<CliSessionId>) -> StatusWatch {
        StatusWatch {
            view: self.view(terminal, 0),
            only,
            last: None,
        }
    }

    /// Sends a message for the Bot behind `bot`. It refuses while the message field holds text.
    pub async fn send_for_bot(
        &self,
        bot: &WorkbenchSession,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
        send_id: Result<ChatSendId, IdError>,
        text: &str,
    ) -> Result<(), wire::ChatRefusal> {
        self.send_message(bot, terminal, send_id, text, &[], Typist::Bot { only })
            .await
            .map_err(Into::into)
    }

    /// Answers for the Bot behind `bot`. It refuses while somebody types another answer.
    pub async fn answer_for_bot(
        &self,
        bot: &WorkbenchSession,
        terminal: &ChatTerminal,
        only: Option<&CliSessionId>,
        request_id: Result<ChatRequestId, IdError>,
        answers: Vec<wire::ChatQuestionAnswer>,
    ) -> Result<(), wire::ChatRefusal> {
        let answers = answers
            .into_iter()
            .map(ChatQuestionAnswer::try_from)
            .collect();
        self.answer_request(bot, terminal, request_id, answers, Typist::Bot { only })
            .await
            .map_err(Into::into)
    }
}

/// What the agent in a terminal does, as it changes.
pub struct StatusWatch {
    view: View,
    only: Option<CliSessionId>,
    last: Option<ChatStatus>,
}

impl StatusWatch {
    /// The next status that differs from the last one. `None` when Chat has ended.
    pub async fn next(&mut self) -> Option<wire::ChatStatus> {
        loop {
            let now = self.view.shown.borrow_and_update().clone();
            let now = now.map(|now| now.status_in(self.only.as_ref()));
            if let Some(now) = now
                && self.last.as_ref() != Some(&now)
            {
                self.last = Some(now.clone());
                return Some(now.into());
            }
            self.view.shown.changed().await.ok()?;
        }
    }
}

impl From<AttemptRecord> for runtime::AttemptRecord {
    fn from(value: AttemptRecord) -> Self {
        Self {
            commands: value.commands.into_iter().map(Into::into).collect(),
            commands_left_out: value.commands_left_out,
            messages: value.messages,
            last_words: value.last_words,
            cut_off: value.cut_off,
        }
    }
}

impl From<AttemptCommand> for runtime::AttemptCommand {
    fn from(value: AttemptCommand) -> Self {
        Self {
            command: value.command,
            outcome: match value.outcome {
                CommandOutcome::Done => runtime::AttemptCommandOutcome::Done,
                CommandOutcome::Failed => runtime::AttemptCommandOutcome::Failed,
                CommandOutcome::Interrupted => runtime::AttemptCommandOutcome::Interrupted,
                CommandOutcome::Unfinished => runtime::AttemptCommandOutcome::Unfinished,
            }
            .into(),
            exit_code: value.exit_code,
            output: value.output,
            output_cut: value.output_cut,
            started_at: value.started_at,
        }
    }
}
