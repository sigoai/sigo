//! Reads the `/` list of a terminal for every client. What is kept between two reads belongs here.

use std::sync::Arc;

use sigo_protocol::chat::v1::{
    ChatCommandsProblem, ChatCommandsProblemReason, ChatServiceReadCommandsResponse,
};
use sigo_protocol::terminals::v1::TerminalRef;

use crate::adapter::{Adapter, TerminalFacts, adapter};
use crate::commands::Listed;
use crate::query::QueryFailed;
use crate::session::Host;

fn no_list(
    reason: ChatCommandsProblemReason,
    text: impl Into<String>,
) -> ChatServiceReadCommandsResponse {
    ChatServiceReadCommandsResponse {
        commands: Vec::new(),
        problem: Some(ChatCommandsProblem {
            reason: reason as i32,
            text: text.into(),
        }),
    }
}

impl Host {
    pub(crate) async fn read_commands(
        self: &Arc<Self>,
        terminal: &TerminalRef,
    ) -> ChatServiceReadCommandsResponse {
        use ChatCommandsProblemReason::{Failed, Unsupported};
        let Some(facts) = self.port.facts(terminal).await else {
            return no_list(Failed, "This terminal is gone.");
        };
        if facts.remote_machine {
            return no_list(
                Unsupported,
                "Commands and skills are not listed on a remote machine yet.",
            );
        }
        let Some(adapter) = facts.app.as_deref().and_then(adapter) else {
            return no_list(Unsupported, "Sigo knows no agent in this terminal.");
        };
        match self.list(adapter, facts).await {
            Ok(commands) => ChatServiceReadCommandsResponse {
                commands,
                problem: None,
            },
            Err(why) => no_list(Failed, why.words(adapter.name)),
        }
    }

    /// Every list of every agent is read here.
    async fn list(self: &Arc<Self>, adapter: &'static Adapter, facts: TerminalFacts) -> Listed {
        let host = Arc::clone(self);
        tokio::task::spawn_blocking(move || (adapter.commands)(&facts, &host.paths, &host.queries))
            .await
            .unwrap_or(Err(QueryFailed::NoAnswer))
    }
}
