//! A Bot on the fake Claude Code or Codex of the test bench, spoken to through its RPC.
#![allow(
    dead_code,
    unused_imports,
    unused_macros,
    reason = "shared by several test targets; each target uses a different subset"
)]

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use sigo_bots::{BotsServiceState, KeepCliProcesses};
use sigo_protocol::bots::v1::{
    BotAvatar, BotsServiceClient, CreateBotRequest, GetBotConversationRequest,
    SaveBotDocumentRequest, SendBotMessageRequest,
};
use sigo_rpc::RpcCallOptions;

use crate::common::{FakeActivity, open_state_keeping, start_rpc};
use crate::test_bench::{Reply, Script, TestBench};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Agent {
    Claude,
    Codex,
}

pub(crate) struct Chat {
    agent: Agent,
    pub(crate) bench: TestBench,
    pub(crate) state: Arc<BotsServiceState>,
    pub(crate) bots: BotsServiceClient,
    pub(crate) activity: FakeActivity,
    _rpc: Box<dyn std::any::Any>,
}

/// What the program was prompted with in a turn.
pub(crate) struct Turn(pub(crate) Value);

impl Turn {
    pub(crate) fn pid(&self) -> u32 {
        u32::try_from(self.0["pid"].as_u64().unwrap()).unwrap()
    }

    /// Its place among the turns of its process.
    pub(crate) fn number(&self) -> u64 {
        self.0["turn"].as_u64().unwrap()
    }

    pub(crate) fn prompt(&self) -> &str {
        self.0["prompt"].as_str().unwrap()
    }

    pub(crate) fn resumes(&self) -> Option<&str> {
        self.0["resumes"].as_str()
    }

    pub(crate) fn is_rebuilt(&self) -> bool {
        self.resumes().is_none() && self.prompt().contains("<system>")
    }
}

impl Chat {
    pub(crate) async fn open(bench: TestBench) -> Self {
        Self::open_with(bench, KeepCliProcesses::default()).await
    }

    pub(crate) async fn open_with(bench: TestBench, keep: KeepCliProcesses) -> Self {
        Self::open_on(Agent::Claude, bench, keep).await
    }

    pub(crate) async fn open_on(agent: Agent, bench: TestBench, keep: KeepCliProcesses) -> Self {
        let activity = FakeActivity::new();
        let program = match agent {
            Agent::Claude => bench.claude_brain_program(),
            Agent::Codex => bench.brain_program(),
        };
        let state = open_state_keeping(&bench.state_dir(), &activity, program, keep).await;
        let (bots, tasks, session, revocation, dispatch) = start_rpc(&state);
        Self {
            agent,
            bench,
            state,
            bots,
            activity,
            _rpc: Box::new((tasks, session, revocation, dispatch)),
        }
    }

    pub(crate) async fn bot(&self) -> String {
        let agent_driver = match self.agent {
            Agent::Claude => "claude-code",
            Agent::Codex => "codex",
        };
        let request = CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            responsibility: String::new(),
            runtime: "local".to_owned(),
            agent_driver: agent_driver.to_owned(),
            imports: None,
        };
        let created = self.bots.create_bot(&request, RpcCallOptions::default());
        created.await.unwrap().bot.unwrap().id
    }

    /// Sends a message and returns its conversation and turn.
    pub(crate) async fn send(&self, request: SendBotMessageRequest) -> (String, String) {
        let sent = self
            .bots
            .send_bot_message(&request, RpcCallOptions::default());
        let sent = sent.await.unwrap();
        (sent.conversation_id, sent.turn_id)
    }

    /// One turn of the Main conversation that ends with an answer.
    pub(crate) async fn say(&self, bot: &str, text: &str) -> Turn {
        self.turn(bot, text, Reply::when(text), Vec::new()).await
    }

    pub(crate) async fn turn(
        &self,
        bot: &str,
        text: &str,
        reply: Reply,
        attachments: Vec<String>,
    ) -> Turn {
        let answer = format!("Re: {text}");
        let script = self.bench.brain_replies(&reply.say(&answer));
        let mut finished = self.state.turns.owner_messages().subscribe();
        self.send(message(bot, text, attachments)).await;
        let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
        assert_eq!(turn.unwrap().unwrap().reply, answer);
        prompted(&script).await
    }

    /// The owner saves `MEMORY.md`.
    pub(crate) async fn remembers(&self, bot: &str, memory: &str) {
        let request = SaveBotDocumentRequest {
            bot_id: bot.to_owned(),
            kind: "memory".to_owned(),
            content: memory.to_owned(),
        };
        let saved = self
            .bots
            .save_bot_document(&request, RpcCallOptions::default());
        saved.await.unwrap();
    }

    /// Another conversation in which the Bot changes its memory.
    pub(crate) async fn side(&self, bot: &str, text: &str, change: Value) {
        let reply = Reply::when(text).call("bot_update_memory", change);
        self.bench.brain_replies(&reply.say("Noted."));
        let mut finished = self.state.turns.owner_messages().subscribe();
        let request = SendBotMessageRequest {
            conversation_id: format!("side_{text}"),
            opens_conversation: true,
            ..message(bot, text, Vec::new())
        };
        self.send(request).await;
        let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
        assert_eq!(turn.unwrap().unwrap().reply, "Noted.");
    }

    /// The items of the Main conversation as the owner reads them.
    pub(crate) async fn transcript(&self, bot: &str) -> String {
        let request = GetBotConversationRequest {
            bot_id: bot.to_owned(),
            conversation_id: bot.to_owned(),
        };
        let read = self
            .bots
            .get_bot_conversation(&request, RpcCallOptions::default());
        let read = read.await.unwrap();
        let items = read.items.into_iter().map(|item| item.payload_json);
        items.collect::<Vec<_>>().join("\n")
    }

    pub(crate) async fn close(self) {
        self.state.shutdown();
        self.state.close().await;
    }
}

pub(crate) fn message(bot: &str, text: &str, attachment_ids: Vec<String>) -> SendBotMessageRequest {
    SendBotMessageRequest {
        conversation_id: bot.to_owned(),
        bot_id: bot.to_owned(),
        text: text.to_owned(),
        operation_id: text.chars().take(64).collect(),
        attachment_ids,
        ..Default::default()
    }
}

pub(crate) async fn prompted(script: &Script) -> Turn {
    Turn(script.event("prompted").await)
}

/// Runs one test with both programs. The owner sees the same with each.
macro_rules! on_both {
    ($body:ident) => {
        mod $body {
            use super::*;

            #[test]
            fn claude() {
                isolated(claude, async |bench| {
                    super::$body(Agent::Claude, bench).await;
                });
            }

            #[test]
            fn codex() {
                isolated(codex, async |bench| {
                    super::$body(Agent::Codex, bench).await;
                });
            }
        }
    };
}
pub(crate) use on_both;
