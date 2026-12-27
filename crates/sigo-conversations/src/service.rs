//! Native caller attribution and Chat actions.

use sigo_types::id::{
    AccountId, ChatPanelId, ChatRequestId, ChatSendId, CliSessionId, EnvironmentId, IdError,
    WorkbenchSession,
};

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::chat::{ChatChoice, ChatQuestionAnswer, ChatRefusal, ChatRefusalCode, Input};
use crate::images::valid_terminal_image;
use crate::ports::{NativeCallerInput, NativeCallerPane, TerminalPort};
use crate::session::Typist;
use crate::{ChatTerminal, Chats};

/// Identity available to a native caller on this computer.
#[derive(Debug, Clone, Default)]
pub struct CallerContext {
    pub environment_id: Option<EnvironmentId>,
    pub account_id: Option<AccountId>,
    pub service_origin: Option<String>,
    pub terminal: Option<ChatTerminal>,
    pub conversation: Option<CallerConversation>,
}

#[derive(Debug, Clone)]
pub struct CallerConversation {
    pub agent: String,
    pub id: CliSessionId,
}

fn gone_request() -> ChatRefusal {
    ChatRefusal {
        code: ChatRefusalCode::Stale,
        text: "This action is no longer available. Refresh the conversation.".to_owned(),
        draft: String::new(),
    }
}

fn forbidden() -> ChatRefusal {
    ChatRefusal {
        code: ChatRefusalCode::Forbidden,
        text: "This device can view this terminal but not type into it.".to_owned(),
        draft: String::new(),
    }
}

impl Chats {
    async fn may_type(&self, session_id: &WorkbenchSession) -> Result<(), ChatRefusal> {
        if self.access.may_type(session_id).await {
            Ok(())
        } else {
            Err(forbidden())
        }
    }

    pub(crate) async fn read_choices(
        &self,
        session_id: &WorkbenchSession,
        terminal: &ChatTerminal,
        setting: &str,
    ) -> Result<(Vec<ChatChoice>, &'static str), ChatRefusal> {
        // Some agents only show them after a command was typed.
        let lease = self.lease(terminal);
        self.may_type(session_id).await?;
        lease
            .with(async |session| session.read_choices(setting).await)
            .await
    }

    pub(crate) async fn put_image(
        &self,
        session_id: &WorkbenchSession,
        terminal: &ChatTerminal,
        media_type: &str,
        data: &[u8],
    ) -> Result<String, ChatRefusal> {
        self.may_type(session_id).await?;
        if !valid_terminal_image(data, media_type) {
            return Err(ChatRefusal {
                code: ChatRefusalCode::NotSent,
                text: "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.".to_owned(),
                draft: String::new(),
            });
        }
        self.host
            .port
            .save_image(terminal, media_type, data)
            .await
            .map_err(Into::into)
    }

    pub(crate) async fn press(
        &self,
        session_id: &WorkbenchSession,
        terminal: &ChatTerminal,
        panel_id: Result<ChatPanelId, IdError>,
        input: Input,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id).await?;
        let panel_id = panel_id.map_err(|_| gone_request())?;
        self.lease(terminal)
            .with(async |session| session.press(&panel_id, input).await)
            .await?;
        self.inbox.typed(terminal, session_id).await;
        Ok(())
    }

    pub(crate) async fn stop(
        &self,
        session_id: &WorkbenchSession,
        terminal: &ChatTerminal,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id).await?;
        self.lease(terminal)
            .with(async |session| session.stop().await)
            .await
    }

    pub(crate) async fn set(
        &self,
        session_id: &WorkbenchSession,
        terminal: &ChatTerminal,
        setting: &str,
        choice: &str,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id).await?;
        self.lease(terminal)
            .with(async |session| session.set(setting, choice).await)
            .await
    }

    pub(crate) async fn send_message(
        &self,
        session_id: &WorkbenchSession,
        terminal: &ChatTerminal,
        send_id: Result<ChatSendId, IdError>,
        text: &str,
        images: &[String],
        by: Typist<'_>,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id).await?;
        let send_id = send_id.map_err(|_| gone_request())?;
        self.lease(terminal)
            .with(async |session| session.send(&send_id, text, images, by).await)
            .await?;
        self.inbox.typed(terminal, session_id).await;
        Ok(())
    }

    /// Without leave to replace a draft it refuses while somebody types another answer.
    pub(crate) async fn answer_request(
        &self,
        session_id: &WorkbenchSession,
        terminal: &ChatTerminal,
        request_id: Result<ChatRequestId, IdError>,
        answers: Result<Vec<ChatQuestionAnswer>, IdError>,
        by: Typist<'_>,
    ) -> Result<(), ChatRefusal> {
        self.may_type(session_id).await?;
        let device = self.access.device_name(session_id).await;
        // A Quick reply to the same request waits, and then finds it gone.
        let _answering = self.inbox.answering(terminal, session_id).await;
        let ended = self
            .lease(terminal)
            .with(async |session| {
                session
                    .answer(
                        &request_id.map_err(|_| gone_request())?,
                        answers.as_deref(),
                        &device,
                        by,
                    )
                    .await
            })
            .await?;
        let since = u64::try_from(ended.since).unwrap_or(0);
        self.inbox
            .answered(terminal, ended.turn, since, session_id)
            .await;
        Ok(())
    }
}

/// Who called, for the `sigo` CLI and Explainers, and when the caller's pane was made.
pub async fn caller_context(
    port: &dyn TerminalPort,
    paths: &AdapterPaths,
    input: NativeCallerInput,
) -> (CallerContext, Option<u64>) {
    let Some(environment_id) = input.environment_id else {
        return (CallerContext::default(), None);
    };
    let mut response = CallerContext {
        environment_id: Some(environment_id.clone()),
        terminal: None,
        conversation: None,
        account_id: input.account_id,
        service_origin: input.service_origin,
    };
    let Some(pane) = input.pane else {
        return (response, None);
    };
    let terminal = ChatTerminal {
        environment_id,
        core_id: pane.core_id.clone(),
        terminal_id: pane.terminal_id.clone(),
    };
    response.conversation = caller_conversation(port, paths, &pane, &terminal).await;
    response.terminal = Some(terminal);
    (response, pane.created_at)
}

/// The conversation of the agent that `pane` runs, when that is still the same process.
pub async fn caller_conversation(
    port: &dyn TerminalPort,
    paths: &AdapterPaths,
    pane: &NativeCallerPane,
    terminal: &ChatTerminal,
) -> Option<CallerConversation> {
    let facts = port.facts(terminal).await?;
    let agent = facts.app.clone()?;
    if facts.remote_machine
        || pane.agent.as_ref() != Some(&agent)
        || pane.foreground_pid != facts.pid
    {
        return None;
    }
    let id = conversation_id(facts, paths.clone()).await?;
    Some(CallerConversation { agent, id })
}

/// The conversation id of a local agent terminal.
pub async fn conversation_id(facts: TerminalFacts, paths: AdapterPaths) -> Option<CliSessionId> {
    crate::worker::run(&tokio_util::sync::CancellationToken::new(), move |stops| {
        facts.conversation_id(&paths, stops)
    })
    .await
    .flatten()
}
