//! What the Host daemon answers itself while the computer has no Bot and no Runtime runs: that there
//! is a first Bot, and whether a model is ready for it (ADR-0118). Opening the Bots page would start
//! a Runtime otherwise, only to hear that there is nothing.
//!
//! A `StreamBots` that is open when a Runtime starts goes on from the Runtime, which owns the Bots.

use std::path::{Path, PathBuf};
use std::time::Duration;

use prost::Message as _;
use serde_json::{Value, json};
use sigo_channel::session::MuxStream;
use sigo_coding_plans::{
    DetectedCliAgent, LimitedPlan, StoredModelFacts, first_bot_readiness, model_readiness_to_json,
    probe_host_runtimes, undiscovered_host_runtimes,
};
use sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION;
use sigo_protocol::bots::v1::{
    BotInboxChange, GetBotInboxResponse, ListBotsResponse, LocalTaskInbox, StreamBotsRequest,
    StreamBotsResponse, bots_service,
};
use sigo_protocol::first_bot;
use sigo_protocol::runtime_state::read_runtime_state;
use sigo_protocol::tasks::v1::tasks_service;
use sigo_rpc::{Trailer, encode_message_frame};
use sigo_types::BoxFuture;
use sigo_types::id::EnvironmentId;
use sigo_types::time::{Clock as _, SystemClock};
use tokio::sync::{Mutex, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::send_trailer_and_close;

const HEARTBEAT: Duration = Duration::from_secs(15);
/// Clients that ask at the same time share one look at the coding plans.
const PLANS_FRESH_FOR: Duration = Duration::from_secs(5);
/// Lower than any revision of the Runtime.
const REVISION: i64 = 0;

pub(crate) type Probe = fn() -> BoxFuture<'static, Option<Vec<DetectedCliAgent>>>;

/// The calls that opening a client makes before anybody uses a Bot.
#[derive(Clone, Copy)]
pub(crate) enum Question {
    ListBots,
    StreamBots,
    BotInbox,
}

impl Question {
    pub(crate) fn of(method: &str) -> Option<Self> {
        match method {
            bots_service::methods::LIST_BOTS => Some(Self::ListBots),
            bots_service::methods::STREAM_BOTS => Some(Self::StreamBots),
            tasks_service::methods::GET_BOT_INBOX => Some(Self::BotInbox),
            _ => None,
        }
    }
}

pub(crate) enum Answer {
    Given,
    /// The Runtime answers the call, whose request was already read.
    LeftToRuntime {
        incoming: MuxStream,
        request: Vec<u8>,
    },
}

pub(crate) struct FirstBotAnswers {
    state_dir: PathBuf,
    fallback_environment_id: EnvironmentId,
    plans: Mutex<Option<(Instant, Vec<DetectedCliAgent>)>>,
    probe: Probe,
}

impl FirstBotAnswers {
    pub(crate) fn new(state_dir: &Path, fallback_environment_id: EnvironmentId) -> Self {
        Self {
            state_dir: state_dir.to_owned(),
            fallback_environment_id,
            plans: Mutex::new(None),
            probe: || Box::pin(probe_host_runtimes()),
        }
    }

    #[cfg(test)]
    pub(crate) fn set_probe(&mut self, probe: Probe) {
        self.probe = probe;
    }

    pub(crate) async fn answer(
        &self,
        question: Question,
        incoming: MuxStream,
        running: watch::Receiver<bool>,
        call_token: &CancellationToken,
    ) -> Answer {
        let request = tokio::select! {
            biased;
            () = call_token.cancelled() => None,
            request = incoming.recv() => request.ok().flatten(),
        };
        let Some(request) = request else {
            incoming.reset();
            return Answer::Given;
        };
        // Without its ID the Runtime does not start either, and says why.
        let Some(environment_id) = self.environment_id().await else {
            return Answer::LeftToRuntime { incoming, request };
        };
        let reply = async {
            match question {
                Question::ListBots => {
                    let readiness = self.model_readiness().await;
                    let list = ListBotsResponse {
                        environment_id: environment_id.to_string(),
                        revision: REVISION,
                        bots: Vec::new(),
                        first_bot: Some(first_bot::message(Some(&readiness))),
                    };
                    Some(list.encode_to_vec())
                }
                Question::BotInbox => {
                    let inbox = GetBotInboxResponse {
                        environment_id: environment_id.to_string(),
                        revision: REVISION,
                        local_tasks: Some(LocalTaskInbox::default()),
                    };
                    Some(inbox.encode_to_vec())
                }
                Question::StreamBots => None,
            }
        };
        let reply = tokio::select! {
            biased;
            () = call_token.cancelled() => {
                incoming.reset();
                return Answer::Given;
            }
            () = incoming.cancelled() => return Answer::Given,
            reply = reply => reply,
        };
        let Some(reply) = reply else {
            return self
                .stream(&environment_id, incoming, request, running, call_token)
                .await;
        };
        if incoming.send(encode_message_frame(&reply)).await.is_ok() {
            send_trailer_and_close(&incoming, &Trailer::ok()).await;
        }
        Answer::Given
    }

    async fn stream(
        &self,
        environment_id: &EnvironmentId,
        incoming: MuxStream,
        request: Vec<u8>,
        mut running: watch::Receiver<bool>,
        call_token: &CancellationToken,
    ) -> Answer {
        let Some(asked) = StreamBotsRequest::decode(request.as_slice())
            .ok()
            .filter(|asked| {
                asked.bot_id.trim().is_empty()
                    && asked.protocol_version == BOT_CONVERSATION_PROTOCOL_VERSION
            })
        else {
            return Answer::LeftToRuntime { incoming, request };
        };
        let mut snapshot = event(
            "snapshot",
            json!({
                "protocolVersion": BOT_CONVERSATION_PROTOCOL_VERSION,
                "environmentId": environment_id,
                "bots": [],
                "firstBot": first_bot::json(None),
            }),
        );
        snapshot.protocol_version = BOT_CONVERSATION_PROTOCOL_VERSION;
        snapshot.inbox = asked.include_inbox.then(|| BotInboxChange {
            reset: true,
            local_tasks: Some(LocalTaskInbox::default()),
        });
        if send(&incoming, &snapshot).await.is_err() {
            return Answer::Given;
        }

        let mut heartbeat = tokio::time::interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
        let readiness = self.model_readiness();
        tokio::pin!(readiness);
        let mut told = false;
        loop {
            let frame = tokio::select! {
                biased;
                () = call_token.cancelled() => {
                    incoming.reset();
                    return Answer::Given;
                }
                () = incoming.cancelled() => return Answer::Given,
                started = running.wait_for(|running| *running) => {
                    drop(started);
                    return Answer::LeftToRuntime { incoming, request };
                }
                readiness = &mut readiness, if !told => {
                    told = true;
                    event("bots_updated", json!({
                        "bots": [],
                        "firstBot": first_bot::json(Some(readiness)),
                    }))
                }
                _ = heartbeat.tick() => event("heartbeat", json!({ "at": SystemClock.now().0 })),
            };
            if send(&incoming, &frame).await.is_err() {
                return Answer::Given;
            }
        }
    }

    /// As the Runtime would have it, or `None` when the store that holds the ID cannot be used.
    async fn environment_id(&self) -> Option<EnvironmentId> {
        let link = sigo_environment_store::EnvironmentStore::new(&self.state_dir)
            .read_link_snapshot()
            .await;
        match link {
            Ok(Some(link)) => Some(link.environment_id),
            Err(error) if error.migration_drift().is_some() => None,
            Ok(None) | Err(_) => Some(self.fallback_environment_id.clone()),
        }
    }

    async fn model_readiness(&self) -> Value {
        let now_ms = SystemClock.now().0;
        let plans = {
            let mut known = self.plans.lock().await;
            match known.as_ref() {
                Some((at, plans)) if at.elapsed() < PLANS_FRESH_FOR => plans.clone(),
                _ => {
                    let plans = (self.probe)()
                        .await
                        .unwrap_or_else(|| undiscovered_host_runtimes(now_ms));
                    *known = Some((Instant::now(), plans.clone()));
                    plans
                }
            }
        };
        let stored = stored_model_facts(&self.state_dir, now_ms);
        model_readiness_to_json(&first_bot_readiness(&plans, &stored))
    }
}

/// What the last Runtime knew. A limit whose time is over is none.
fn stored_model_facts(state_dir: &Path, now_ms: i64) -> StoredModelFacts {
    let facts = read_runtime_state(state_dir)
        .ok()
        .flatten()
        .and_then(|state| state.model_facts)
        .unwrap_or_default();
    StoredModelFacts {
        limited: facts
            .limited_plans
            .into_iter()
            .filter(|plan| plan.resets_at.is_none_or(|resets_at| resets_at > now_ms))
            .map(|plan| LimitedPlan {
                coding_plan: plan.coding_plan,
                resets_at: plan.resets_at,
            })
            .collect(),
        key_ready: facts.key_ready,
    }
}

fn event(kind: &str, mut fields: Value) -> StreamBotsResponse {
    if let Some(fields) = fields.as_object_mut() {
        fields.insert("kind".to_owned(), json!(kind));
        fields.insert("revision".to_owned(), json!(REVISION));
    }
    StreamBotsResponse {
        kind: kind.to_owned(),
        revision: REVISION,
        event_json: fields.to_string(),
        ..Default::default()
    }
}

async fn send(
    stream: &MuxStream,
    frame: &StreamBotsResponse,
) -> Result<(), sigo_channel::error::MuxError> {
    stream
        .send(encode_message_frame(&frame.encode_to_vec()))
        .await
}

#[cfg(test)]
mod tests;
