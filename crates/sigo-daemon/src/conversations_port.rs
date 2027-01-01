//! What the Conversations domain needs from this computer: terminals, the Inbox, and who calls (ADR-0102).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    CoreErrorKind, InterruptOutcome, InterruptResult, KeysResult, METHOD_TERMINAL_INTERRUPT,
    METHOD_TERMINAL_KEYS, METHOD_TERMINAL_SEND, SendResult, TerminalInterruptParams,
    TerminalKeysParams, TerminalReadParams, TerminalSendParams, TerminalState,
};
use herdr_client::viewer::{TerminalViewer, ViewerOptions};
use sigo_conversations::{CallerContext, CallerConversation, ChatTerminal};
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, EnvironmentId, WorkbenchSession};
use tokio::sync::mpsc;

use sigo_access::AccessManager;
use sigo_conversations::{
    AccessPort, AdapterPaths, AttemptPort, CallerContextPort, InboxPort, InputFailure,
    NativeCallerInput, NativeCallerPane, TerminalFacts, TerminalPort,
};
use sigo_environment_store::EnvironmentStore;
use sigo_inbox::{AgentContext, CallerPane, HandlerHolder, InboxService};
use sigo_runtime_supervisor::RuntimeSupervisor;

use crate::peer::{PeerCredentials, PeerOrigin};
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

use crate::inbox_wiring::holder;

impl ConversationsPort {
    pub(crate) fn paths(&self) -> AdapterPaths {
        AdapterPaths::new(self.claude_home.clone(), self.state_dir.join(REPORTS))
    }

    /// Who is behind a session: a device, a Bot, or this computer itself.
    async fn holder(&self, session: &WorkbenchSession) -> HandlerHolder {
        match session {
            WorkbenchSession::Bot(name) => HandlerHolder::Bot { name: name.clone() },
            _ => holder(&self.access, session.device_id().cloned()).await,
        }
    }
    async fn native_caller_input_for_peer(&self, peer: &PeerCredentials) -> NativeCallerInput {
        let is_native_unix = peer.origin == PeerOrigin::UnixSocket;
        let Some(link) = EnvironmentStore::new(&self.state_dir)
            .read_link_snapshot()
            .await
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
            input.pane = Some(pane_snapshot(&link.environment_id, &pane));
        }
        input
    }

    /// The agents that `Agents` lists, with their titles. Bot and Scratch terminals are not in it.
    async fn agent_terminals(&self) -> Vec<(ChatTerminal, String)> {
        let inbox = self.inbox.ensure_decorated().await;
        inbox
            .map(|inbox| inbox.entries)
            .unwrap_or_default()
            .into_iter()
            .filter(|entry| entry.agent.is_some())
            .map(|entry| {
                let terminal = ChatTerminal {
                    environment_id: entry.reference.environment_id,
                    core_id: entry.reference.core_id,
                    terminal_id: entry.reference.address,
                };
                (terminal, entry.title)
            })
            .collect()
    }

    /// The Remote machine that holds a core. None for a core of this computer.
    async fn machine_of(&self, terminal: &ChatTerminal) -> Option<String> {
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
                    .find(|machine| machine.id == terminal.core_id.as_str())
            });
            if let Some(machine) = machine {
                return Some(machine.name);
            }
        }
        None
    }

    /// The core of a live terminal on this computer.
    async fn live(&self, reference: &ChatTerminal) -> Result<CoreSession, InputFailure> {
        if reference.environment_id != self.environment_id().await
            || reference.terminal_id.as_str().contains('/')
        {
            return Err(InputFailure::Unavailable);
        }
        let (_, session) = self
            .streams
            .find_core_session(&reference.core_id)
            .await
            .ok_or(InputFailure::Unavailable)?;
        match session.terminal_get(reference.terminal_id.as_str()).await {
            Ok(terminal) if terminal.state == TerminalState::Live => Ok(session),
            _ => Err(InputFailure::Unavailable),
        }
    }

    async fn facts_of(&self, reference: &ChatTerminal) -> Option<TerminalFacts> {
        if reference.environment_id != self.environment_id().await {
            return None;
        }
        if reference.terminal_id.as_str().contains('/') {
            return Some(TerminalFacts::remote(None));
        }
        if let Some((_, session)) = self.streams.find_core_session(&reference.core_id).await {
            let term = session
                .terminal_get(reference.terminal_id.as_str())
                .await
                .ok()?;
            return Some(TerminalFacts::from_local_terminal(&term, false));
        }
        for (_, _, session) in self.streams.list_core_sessions().await {
            let Ok(machines) = session.machine_list().await else {
                continue;
            };
            let machine = machines.machines.into_iter().find(|machine| {
                machine.id == reference.core_id.as_str() && !machine.name.is_empty()
            });
            if let Some(machine) = machine {
                let routed = format!("{}/{}", machine.name, reference.terminal_id);
                let term = session.terminal_get(&routed).await.ok()?;
                let app = term.status.and_then(|status| status.app);
                return Some(TerminalFacts::remote(app.filter(|app| !app.is_empty())));
            }
        }
        None
    }

    /// What a new viewer gets first: everything that is on the screen, or nothing.
    async fn first_paint(&self, reference: &ChatTerminal) -> Option<String> {
        let session = self.live(reference).await.ok()?;
        let mut viewer = TerminalViewer::observe(
            &session,
            reference.terminal_id.as_str(),
            ViewerOptions::default(),
        )
        .await
        .ok()?;
        let paint = viewer.first_paint().await;
        viewer.close();
        String::from_utf8(paint?).ok()
    }
}

fn pane_snapshot(environment_id: &EnvironmentId, pane: &CallerPane) -> NativeCallerPane {
    NativeCallerPane {
        environment_id: environment_id.clone(),
        core_id: pane.terminal.core_id.clone(),
        terminal_id: pane.terminal.address.clone(),
        agent: pane.agent.clone(),
        foreground_pid: pane.foreground_pid,
        created_at: pane.created_at,
    }
}

impl sigo_explainers::NativeCallers for ConversationsPort {
    fn classify<'a>(
        &'a self,
        peer: &'a PeerCredentials,
        environment: &'a EnvironmentId,
    ) -> BoxFuture<'a, AgentContext> {
        Box::pin(crate::inbox_wiring::classify_caller(
            peer,
            &self.streams,
            environment,
        ))
    }

    fn caller_context<'a>(
        &'a self,
        peer: &'a PeerCredentials,
    ) -> BoxFuture<'a, (CallerContext, Option<u64>)> {
        Box::pin(async move {
            let input = self.native_caller_input_for_peer(peer).await;
            sigo_conversations::caller_context(self, &self.paths(), input).await
        })
    }

    fn caller_conversation<'a>(
        &'a self,
        pane: &'a CallerPane,
        terminal: &'a ChatTerminal,
    ) -> BoxFuture<'a, Option<CallerConversation>> {
        Box::pin(async move {
            let pane = pane_snapshot(&pane.terminal.environment_id, pane);
            sigo_conversations::caller_conversation(self, &self.paths(), &pane, terminal).await
        })
    }
}

/// The terminals of this computer for the Attempts of its Bots.
pub(crate) struct AttemptWiring {
    pub terminals: Arc<ConversationsPort>,
    pub runtime: RuntimeSupervisor,
}

impl AttemptPort for AttemptWiring {
    fn runtime_pid(&self) -> Option<u32> {
        self.runtime.active_pid()
    }

    fn cores(&self) -> BoxFuture<'_, Vec<(CoreId, CoreSession)>> {
        Box::pin(async {
            let sessions = self.terminals.streams.list_core_sessions().await;
            sessions
                .into_iter()
                .map(|(core, _, session)| (core, session))
                .collect()
        })
    }

    fn core<'a>(&'a self, core: &'a CoreId) -> BoxFuture<'a, Option<CoreSession>> {
        Box::pin(async move {
            let found = self.terminals.streams.find_core_session(core).await;
            found.map(|(_, session)| session)
        })
    }

    fn agents(&self) -> BoxFuture<'_, Vec<(ChatTerminal, String)>> {
        Box::pin(self.terminals.agent_terminals())
    }

    fn machine_of<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Option<String>> {
        Box::pin(self.terminals.machine_of(terminal))
    }
}

impl TerminalPort for ConversationsPort {
    fn environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(self.streams.local_environment_id())
    }

    fn facts<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Option<TerminalFacts>> {
        Box::pin(self.facts_of(terminal))
    }

    fn paint<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            tokio::time::timeout(PAINT_TIMEOUT, self.first_paint(terminal))
                .await
                .ok()?
        })
    }

    fn text<'a>(&'a self, terminal: &'a ChatTerminal, lines: u32) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            let params = TerminalReadParams {
                caller: None,
                lines: Some(lines.into()),
                terminal: terminal.terminal_id.to_string(),
            };
            let session = self.live(terminal).await.ok()?;
            Some(session.terminal_read(params).await.ok()?.text)
        })
    }

    fn keys<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        keys: Vec<String>,
    ) -> BoxFuture<'a, Result<(), InputFailure>> {
        Box::pin(async move {
            self.live(terminal)
                .await?
                .call_typed::<_, KeysResult>(
                    METHOD_TERMINAL_KEYS,
                    &TerminalKeysParams {
                        caller: None,
                        keys,
                        terminal: terminal.terminal_id.to_string(),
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
        terminal: &'a ChatTerminal,
        text: String,
        force: bool,
    ) -> BoxFuture<'a, Result<Option<bool>, InputFailure>> {
        Box::pin(async move {
            self.live(terminal)
                .await?
                .call_typed::<_, SendResult>(
                    METHOD_TERMINAL_SEND,
                    &TerminalSendParams {
                        caller: None,
                        condition: None,
                        force: Some(force),
                        terminal: terminal.terminal_id.to_string(),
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

    fn stop<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Result<bool, InputFailure>> {
        Box::pin(async move {
            self.live(terminal)
                .await?
                .call_typed::<_, InterruptResult>(
                    METHOD_TERMINAL_INTERRUPT,
                    &TerminalInterruptParams {
                        terminal: terminal.terminal_id.to_string(),
                        timeout: Some(INTERRUPT_WATCH_SECONDS),
                    },
                    write_options(),
                )
                .await
                .map(|stopped| stopped.outcome == InterruptOutcome::Stopped)
                .map_err(|error| input_failure(&error))
        })
    }

    fn changes<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, mpsc::Receiver<()>> {
        Box::pin(async move {
            self.streams
                .environment_projection()
                .terminal_changes(&terminal.core_id, &terminal.terminal_id)
        })
    }

    fn save_image<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        media_type: &'a str,
        data: &'a [u8],
    ) -> BoxFuture<'a, Result<String, InputFailure>> {
        Box::pin(async move {
            let session = self.live(terminal).await?;
            let extension = sigo_conversations::terminal_image_extension(media_type)
                .ok_or(InputFailure::Unavailable)?;
            let name = format!("sigo-chat.{extension}");
            let (path, foreground) =
                put_terminal_file(&session, terminal.terminal_id.as_str(), &name, data)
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
        terminal: &'a ChatTerminal,
        session_id: &'a WorkbenchSession,
    ) -> BoxFuture<'a, Box<dyn Send + 'a>> {
        Box::pin(async move {
            let guard: Box<dyn Send + 'a> = Box::new(
                self.inbox
                    .hold_replies(&terminal.core_id, &terminal.terminal_id, session_id)
                    .await,
            );
            guard
        })
    }

    fn typed<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        session_id: &'a WorkbenchSession,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let holder = self.holder(session_id).await;
            self.inbox
                .credit_chat_handler(&terminal.core_id, &terminal.terminal_id, holder);
        })
    }

    fn answered<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        turn: u64,
        blocked_at: u64,
        session_id: &'a WorkbenchSession,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let holder = self.holder(session_id).await;
            self.inbox.credit_chat_handler(
                &terminal.core_id,
                &terminal.terminal_id,
                holder.clone(),
            );
            self.inbox.record_answered_request(
                &terminal.core_id,
                &terminal.terminal_id,
                (turn, blocked_at),
                holder,
                None,
            );
        })
    }
}

impl AccessPort for ConversationsPort {
    fn may_type<'a>(&'a self, session_id: &'a WorkbenchSession) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            match session_id.device_id().cloned() {
                Some(id) => self.allow_remote_writes && self.access.is_trusted_async(&id).await,
                None => matches!(
                    session_id,
                    WorkbenchSession::Local | WorkbenchSession::Bot(_)
                ),
            }
        })
    }

    fn device_name<'a>(&'a self, session_id: &'a WorkbenchSession) -> BoxFuture<'a, String> {
        Box::pin(async move {
            if let WorkbenchSession::Bot(name) = session_id {
                return name.clone();
            }
            let Some(device_id) = session_id.device_id().cloned() else {
                return EnvironmentStore::new(&self.state_dir).computer_name().await;
            };
            self.access
                .device_name(&device_id)
                .await
                .unwrap_or_default()
        })
    }
}

impl CallerContextPort for ConversationsPort {
    fn native_caller_input(&self, peer: PeerCredentials) -> BoxFuture<'_, NativeCallerInput> {
        Box::pin(async move { self.native_caller_input_for_peer(&peer).await })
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
