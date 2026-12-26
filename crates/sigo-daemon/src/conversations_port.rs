//! What the Conversations domain needs from this computer: terminals, the Inbox, and who calls (ADR-0102).

use std::any::Any;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    CoreErrorKind, InterruptOutcome, InterruptResult, KeysResult, METHOD_TERMINAL_INTERRUPT,
    METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult, TerminalInterruptParams,
    TerminalKeysParams, TerminalSendParams, TerminalState,
};
use herdr_client::viewer::{TerminalViewer, ViewerEvent, ViewerOptions};
use sigo_protocol::conversations::v1::{CallerConversation, GetCallerContextResponse};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::id::EnvironmentId;
use tokio::sync::mpsc;

use sigo_access::AccessManager;
use sigo_conversations::{
    AccessPort, AdapterPaths, CallerContextPort, InboxPort, InputFailure, NativeCallerInput,
    NativeCallerPane, PortFuture, TerminalFacts, TerminalPort,
};
use sigo_host_core::EnvironmentStore;
use sigo_inbox::{AgentContext, CallerPane, HandlerHolder, InboxService};

use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_link::read_environment_snapshot;
use crate::streams::TerminalStreamManager;

const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(15);
const INTERRUPT_WATCH_SECONDS: f64 = 5.0;
const CORE_FILE_CHUNK_BYTES: usize = 64 * 1024;
const CORE_PUT_TIMEOUT: Duration = Duration::from_secs(10);
const PAINT_TIMEOUT: Duration = Duration::from_secs(2);
/// Where the hooks of launched agents write, in the state folder.
pub(crate) const REPORTS: &str = "codex-chat";

#[derive(Clone)]
pub(crate) struct ConversationsPort {
    pub state_dir: PathBuf,
    pub claude_home: PathBuf,
    pub streams: TerminalStreamManager,
    pub inbox: InboxService,
    pub access: AccessManager,
    pub allow_remote_writes: bool,
}

fn write_options() -> CoreRpcCallOptions {
    CoreRpcCallOptions {
        timeout: Some(CORE_INPUT_TIMEOUT),
        write: true,
    }
}

fn input_failure(error: &CoreError) -> InputFailure {
    if error.is_write_outcome_unknown() {
        return InputFailure::Unknown;
    }
    match error {
        CoreError::Rpc(rpc) if rpc.kind == CoreErrorKind::Blocked => InputFailure::Blocked,
        _ => InputFailure::Unavailable,
    }
}

fn device_of(session_id: &str) -> Option<&str> {
    session_id.strip_prefix("relay:")
}

/// What stands for a Bot where Chat expects the session of a person. No client has such an ID.
const BOT_SESSION: &str = "bot:";

pub(crate) fn bot_session(name: &str) -> String {
    format!("{BOT_SESSION}{name}")
}

impl ConversationsPort {
    pub(crate) fn paths(&self) -> AdapterPaths {
        AdapterPaths::new(self.claude_home.clone(), self.state_dir.join(REPORTS))
    }

    /// Who is behind a session: a device, a Bot, or this computer itself.
    fn holder(&self, session_id: &str) -> HandlerHolder {
        if let Some(name) = session_id.strip_prefix(BOT_SESSION) {
            return HandlerHolder::Bot {
                name: name.to_owned(),
            };
        }
        let Some(id) = device_of(session_id) else {
            return HandlerHolder::Computer;
        };
        let name = self
            .access
            .list_trusted_devices()
            .into_iter()
            .find(|device| device.id.as_str() == id)
            .and_then(|device| device.name);
        HandlerHolder::Device { name }
    }

    /// Who called, and when the caller's pane was made.
    pub(crate) async fn caller_context(
        &self,
        peer: &PeerCredentials,
    ) -> (GetCallerContextResponse, Option<u64>) {
        let input = self.native_caller_input_for_peer(peer).await;
        sigo_conversations::caller_context(self, &self.paths(), input).await
    }

    pub(crate) async fn caller_conversation(
        &self,
        pane: &CallerPane,
        terminal: &TerminalRef,
    ) -> Option<CallerConversation> {
        let pane = pane_snapshot(pane.terminal.environment_id.as_str(), pane)?;
        sigo_conversations::caller_conversation(self, &self.paths(), &pane, terminal).await
    }

    async fn native_caller_input_for_peer(&self, peer: &PeerCredentials) -> NativeCallerInput {
        let is_native_unix = peer.origin == PeerOrigin::UnixSocket;
        let Some(link) = read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .filter(|link| link.ended.is_none())
        else {
            return NativeCallerInput {
                is_native_unix,
                ..NativeCallerInput::default()
            };
        };
        let mut input = NativeCallerInput {
            is_native_unix,
            environment_id: Some(link.environment_id.clone()),
            account_id: Some(link.account_id.clone()),
            service_origin: Some(link.service_origin.clone()),
            pane: None,
        };
        if let AgentContext::Agent(pane) =
            crate::inbox_wiring::classify_caller(peer, &self.streams, &link.environment_id).await
        {
            input.pane = pane_snapshot(&link.environment_id, &pane);
        }
        input
    }

    /// The agents that `Agents` lists, with their titles. Bot and Scratch terminals are not in it.
    pub(crate) async fn agent_terminals(&self) -> Vec<(TerminalRef, String)> {
        let inbox = self.inbox.ensure_decorated().await;
        inbox
            .map(|inbox| inbox.entries)
            .unwrap_or_default()
            .into_iter()
            .filter(|entry| entry.agent.is_some())
            .map(|entry| {
                let terminal = TerminalRef {
                    environment_id: entry.reference.environment_id.to_string(),
                    core_id: entry.reference.core_id.to_string(),
                    terminal_id: entry.reference.address.to_string(),
                };
                (terminal, entry.title)
            })
            .collect()
    }

    /// What `Agents` calls a terminal. Empty when it does not list it.
    pub(crate) async fn agent_title(&self, terminal: &TerminalRef) -> String {
        self.agent_terminals()
            .await
            .into_iter()
            .find(|(agent, _)| {
                agent.core_id == terminal.core_id && agent.terminal_id == terminal.terminal_id
            })
            .map(|(_, title)| title)
            .unwrap_or_default()
    }

    /// The Remote machine that holds a core. None for a core of this computer.
    pub(crate) async fn machine_of(&self, terminal: &TerminalRef) -> Option<String> {
        if self
            .streams
            .find_core_session(&terminal.core_id)
            .await
            .is_some()
        {
            return None;
        }
        for (_, _, session) in self.streams.list_core_sessions().await {
            let machines = session.machine_list().await.ok();
            let machine = machines.and_then(|listed| {
                listed
                    .machines
                    .into_iter()
                    .find(|machine| machine.id == terminal.core_id)
            });
            if let Some(machine) = machine {
                return Some(machine.name);
            }
        }
        None
    }

    /// The core of a live terminal on this computer.
    async fn live(&self, reference: &TerminalRef) -> Result<CoreSession, InputFailure> {
        if reference.environment_id != self.environment_id() || reference.terminal_id.contains('/')
        {
            return Err(InputFailure::Unavailable);
        }
        let (_, session) = self
            .streams
            .find_core_session(&reference.core_id)
            .await
            .ok_or(InputFailure::Unavailable)?;
        match session.terminal_get(&reference.terminal_id).await {
            Ok(terminal) if terminal.state == TerminalState::Live => Ok(session),
            _ => Err(InputFailure::Unavailable),
        }
    }

    async fn facts_of(&self, reference: &TerminalRef) -> Option<TerminalFacts> {
        if reference.environment_id != self.environment_id()
            || reference.core_id.is_empty()
            || reference.terminal_id.is_empty()
        {
            return None;
        }
        if reference.terminal_id.contains('/') {
            return Some(TerminalFacts::remote(None));
        }
        if let Some((_, session)) = self.streams.find_core_session(&reference.core_id).await {
            let term = session.terminal_get(&reference.terminal_id).await.ok()?;
            return Some(TerminalFacts::from_local_terminal(&term, false));
        }
        for (_, _, session) in self.streams.list_core_sessions().await {
            let Ok(machines) = session.machine_list().await else {
                continue;
            };
            let machine = machines
                .machines
                .into_iter()
                .find(|machine| machine.id == reference.core_id && !machine.name.is_empty());
            if let Some(machine) = machine {
                let routed = format!("{}/{}", machine.name, reference.terminal_id);
                let term = session.terminal_get(&routed).await.ok()?;
                let app = term.status.and_then(|status| status.app);
                return Some(TerminalFacts::remote(app.filter(|app| !app.is_empty())));
            }
        }
        None
    }

    /// What a new viewer gets first: everything that is on the screen.
    async fn first_paint(&self, reference: &TerminalRef) -> Option<String> {
        let session = self.live(reference).await.ok()?;
        let mut viewer = TerminalViewer::observe(
            &session,
            reference.terminal_id.as_str(),
            ViewerOptions::default(),
        )
        .await
        .ok()?;
        let screen = loop {
            match viewer.next_event().await?.ok()? {
                ViewerEvent::Data(bytes) => break String::from_utf8_lossy(&bytes).into_owned(),
                ViewerEvent::Resize(_) => {}
            }
        };
        viewer.close();
        Some(screen)
    }
}

fn pane_snapshot(environment_id: &str, pane: &CallerPane) -> Option<NativeCallerPane> {
    Some(NativeCallerPane {
        environment_id: EnvironmentId::try_from(environment_id.to_owned()).ok()?,
        core_id: pane.terminal.core_id.clone(),
        terminal_id: pane.terminal.address.clone(),
        agent: pane.agent.clone(),
        foreground_pid: pane.foreground_pid,
        created_at: pane.created_at,
    })
}

impl TerminalPort for ConversationsPort {
    fn environment_id(&self) -> String {
        read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .map(|snapshot| snapshot.environment_id)
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| self.streams.local_environment_id())
    }

    fn facts<'a>(&'a self, terminal: &'a TerminalRef) -> PortFuture<'a, Option<TerminalFacts>> {
        Box::pin(self.facts_of(terminal))
    }

    fn paint<'a>(&'a self, terminal: &'a TerminalRef) -> PortFuture<'a, Option<String>> {
        Box::pin(async move {
            tokio::time::timeout(PAINT_TIMEOUT, self.first_paint(terminal))
                .await
                .ok()?
        })
    }

    fn keys<'a>(
        &'a self,
        terminal: &'a TerminalRef,
        keys: Vec<String>,
    ) -> PortFuture<'a, Result<(), InputFailure>> {
        Box::pin(async move {
            self.live(terminal)
                .await?
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &TerminalKeysParams {
                        caller: None,
                        keys,
                        terminal: terminal.terminal_id.clone(),
                    },
                    write_options(),
                )
                .await
                .map(drop)
                .map_err(|error| input_failure(&error))
        })
    }

    fn send<'a>(
        &'a self,
        terminal: &'a TerminalRef,
        text: String,
        force: bool,
    ) -> PortFuture<'a, Result<Option<bool>, InputFailure>> {
        Box::pin(async move {
            self.live(terminal)
                .await?
                .call_typed::<_, SendResult>(
                    METHOD_TERMINAL_SEND,
                    &TerminalSendParams {
                        caller: None,
                        condition: None,
                        force: Some(force),
                        terminal: terminal.terminal_id.clone(),
                        text,
                        timeout: None,
                        wait: Some(false),
                    },
                    write_options(),
                )
                .await
                .map(|sent| sent.started)
                .map_err(|error| input_failure(&error))
        })
    }

    fn stop<'a>(&'a self, terminal: &'a TerminalRef) -> PortFuture<'a, Result<bool, InputFailure>> {
        Box::pin(async move {
            self.live(terminal)
                .await?
                .call_typed::<_, InterruptResult>(
                    METHOD_TERMINAL_INTERRUPT,
                    &TerminalInterruptParams {
                        terminal: terminal.terminal_id.clone(),
                        timeout: Some(INTERRUPT_WATCH_SECONDS),
                    },
                    write_options(),
                )
                .await
                .map(|stopped| stopped.outcome == InterruptOutcome::Stopped)
                .map_err(|error| input_failure(&error))
        })
    }

    fn changes<'a>(
        &'a self,
        terminal: &'a TerminalRef,
    ) -> PortFuture<'a, mpsc::UnboundedReceiver<()>> {
        Box::pin(async move {
            self.streams
                .environment_projection()
                .terminal_changes(&terminal.core_id, &terminal.terminal_id)
        })
    }

    fn save_image<'a>(
        &'a self,
        terminal: &'a TerminalRef,
        media_type: &'a str,
        data: &'a [u8],
    ) -> PortFuture<'a, Result<String, InputFailure>> {
        Box::pin(async move {
            let session = self.live(terminal).await?;
            let extension = sigo_conversations::terminal_image_extension(media_type)
                .ok_or(InputFailure::Unavailable)?;
            let name = format!("sigo-chat.{extension}");
            let (path, foreground) =
                put_terminal_file(&session, &terminal.terminal_id, &name, data)
                    .await
                    .ok_or(InputFailure::Unavailable)?;
            sigo_conversations::terminal_image_path_argument(&path, foreground.as_deref())
                .ok_or(InputFailure::Unavailable)
        })
    }
}

impl InboxPort for ConversationsPort {
    fn answering<'a>(
        &'a self,
        terminal: &'a TerminalRef,
        session_id: &'a str,
    ) -> PortFuture<'a, Box<dyn Send + 'a>> {
        Box::pin(async move {
            let guard: Box<dyn Send + 'a> = Box::new(
                self.inbox
                    .hold_replies(&terminal.core_id, &terminal.terminal_id, session_id)
                    .await,
            );
            guard
        })
    }

    fn typed(&self, terminal: &TerminalRef, session_id: &str) {
        self.inbox.credit_chat_handler(
            &terminal.core_id,
            &terminal.terminal_id,
            self.holder(session_id),
        );
    }

    fn answered(&self, terminal: &TerminalRef, turn: u64, blocked_at: u64, session_id: &str) {
        self.typed(terminal, session_id);
        self.inbox.record_answered_request(
            &terminal.core_id,
            &terminal.terminal_id,
            (turn, blocked_at),
            self.holder(session_id),
            None,
        );
    }
}

impl AccessPort for ConversationsPort {
    fn may_type(&self, session_id: &str) -> bool {
        if session_id == "local" || session_id.starts_with(BOT_SESSION) {
            return true;
        }
        device_of(session_id)
            .and_then(|id| sigo_types::id::DeviceId::try_from(id.to_owned()).ok())
            .is_some_and(|id| self.allow_remote_writes && self.access.is_trusted(&id))
    }

    fn device_name(&self, session_id: &str) -> String {
        match self.holder(session_id) {
            HandlerHolder::Computer => EnvironmentStore::new(&self.state_dir).computer_name(),
            HandlerHolder::Device { name } => name.unwrap_or_default(),
            HandlerHolder::Bot { name } => name,
        }
    }
}

impl CallerContextPort for ConversationsPort {
    fn native_caller_input(
        &self,
        peer: Arc<dyn Any + Send + Sync>,
    ) -> PortFuture<'_, NativeCallerInput> {
        Box::pin(async move {
            let Some(peer) = peer.downcast_ref::<PeerCredentials>() else {
                return NativeCallerInput::default();
            };
            self.native_caller_input_for_peer(peer).await
        })
    }
}

#[derive(serde::Deserialize)]
struct PutBeginReply {
    transfer: String,
}

#[derive(serde::Deserialize)]
struct PutChunkReply {
    bytes: usize,
}

#[derive(serde::Deserialize)]
struct PutFinishReply {
    bytes: usize,
    path: String,
}

/// Saves `bytes` where the programs of a live terminal can read them, and names the program in front.
// shortcut: an upload whose client gives up halfway leaves its part to core, abort it from a drop guard if core keeps it.
async fn put_terminal_file(
    session: &CoreSession,
    address: &str,
    name: &str,
    bytes: &[u8],
) -> Option<(String, Option<String>)> {
    let before = session.terminal_get(address).await.ok()?;
    let transfer = uuid::Uuid::new_v4().simple().to_string();
    let saved = put_chunks(session, address, name, bytes, &transfer).await;
    // The terminal may have ended meanwhile, and another one may have its address now.
    let after = session
        .terminal_get(address)
        .await
        .ok()
        .filter(|after| (after.pid, after.created_ms) == (before.pid, before.created_ms));
    let finished = if let (Some(()), Some(_)) = (saved, &after) {
        session
            .call_typed::<_, PutFinishReply>(
                "terminal.put_finish",
                &serde_json::json!({ "transfer": transfer }),
                put_options(),
            )
            .await
            .ok()
            .filter(|reply| reply.bytes == bytes.len() && !reply.path.is_empty())
    } else {
        None
    };
    let Some(finished) = finished else {
        abort_core_transfer(session, &transfer).await;
        return None;
    };
    let foreground = after
        .and_then(|terminal| terminal.foreground)
        .map(|process| process.name)
        .filter(|name| !name.is_empty());
    Some((finished.path, foreground))
}

fn put_options() -> CoreRpcCallOptions {
    CoreRpcCallOptions {
        timeout: Some(CORE_PUT_TIMEOUT),
        write: true,
    }
}

async fn put_chunks(
    session: &CoreSession,
    address: &str,
    name: &str,
    bytes: &[u8],
    transfer: &str,
) -> Option<()> {
    use base64::Engine as _;

    let begin: PutBeginReply = session
        .call_typed(
            "terminal.put_begin",
            &serde_json::json!({
                "terminal": address,
                "name": name,
                "bytes": bytes.len(),
                "transfer": transfer,
            }),
            put_options(),
        )
        .await
        .ok()?;
    if begin.transfer != transfer {
        return None;
    }
    let mut offset = 0;
    for chunk in bytes.chunks(CORE_FILE_CHUNK_BYTES) {
        let reply: PutChunkReply = session
            .call_typed(
                "terminal.put_chunk",
                &serde_json::json!({
                    "transfer": transfer,
                    "offset": offset,
                    "data": base64::engine::general_purpose::STANDARD.encode(chunk),
                }),
                put_options(),
            )
            .await
            .ok()?;
        offset += chunk.len();
        if reply.bytes != offset {
            return None;
        }
    }
    Some(())
}

async fn abort_core_transfer(session: &CoreSession, transfer: &str) {
    let _: Result<serde_json::Value, _> = session
        .call_typed(
            "terminal.put_abort",
            &serde_json::json!({ "transfer": transfer }),
            CoreRpcCallOptions {
                timeout: Some(Duration::from_secs(2)),
                write: true,
            },
        )
        .await;
}
