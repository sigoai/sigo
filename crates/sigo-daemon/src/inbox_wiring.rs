//! Host-daemon wiring and narrow Port adapters for the extracted `sigo-inbox` Layer 3 crate
//! (ADR-0082 section 3).

use std::any::Any;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sigo_conversations::AgentScreen;
use sigo_inbox::{
    AgentContext, AgentProjectionManager, AgentScreenPort, ApprovalAuthority, ApprovalOriginPort,
    ApprovalScopePort, CallerClassifierPort, CallerIdentityPort, CallerOrigin, CallerPeer, Config,
    CoreFeedEvent, CoreFeedOrigin, CoreSessionRef, DesktopHandoffTracker, HandlerHolder,
    HeldTerminal, InboxAccessPort, InboxLoan, InboxMarksStore, InboxNotificationsPort,
    InboxPermissionOption, InboxPermissionPrompt, InboxScreen, InboxService, OperationApprovals,
    PortFuture, TerminalCorePort,
};
use sigo_types::id::DeviceId;
use sigo_types::time::SystemClock;
use tokio::sync::{mpsc, watch};
use tokio_util::task::TaskTracker;

use crate::peer::{PeerCredentials, PeerOrigin};
use crate::relay_link::read_environment_snapshot;
use crate::runtime_supervisor::RuntimeSupervisor;
use crate::streams::TerminalStreamManager;
use sigo_access::AccessManager;
use sigo_host_core::SupervisionRegistry;
use sigo_notifications::NotificationsManager;

/// Converts Host daemon peer credentials into the Inbox caller DTO.
pub(crate) fn inbox_peer(peer: &PeerCredentials) -> CallerPeer {
    CallerPeer {
        uid: peer.uid,
        pid: peer.pid,
        start_time_us: peer.start_time_us,
        is_local_owner: peer.is_local_owner,
        origin: match peer.origin {
            PeerOrigin::UnixSocket => CallerOrigin::UnixSocket,
        },
    }
}

/// The Lent terminals as `Agents` shows them. Without a running Runtime no Bot answers, so every
/// request is the person's.
pub(crate) fn held_terminals(runtime: &RuntimeSupervisor) -> Vec<HeldTerminal> {
    let alive = runtime.active_pid().is_some();
    let loans = runtime.runtime_state().map(|state| state.loans);
    loans
        .unwrap_or_default()
        .into_iter()
        .map(|loan| HeldTerminal {
            core_id: loan.core_id,
            address: loan.terminal_id,
            loan: InboxLoan {
                bot_id: loan.bot_id,
                bot_name: loan.bot_name,
                avatar_seed: loan.avatar_seed,
                avatar_tone: loan.avatar_tone,
                task_id: loan.task_id,
                since: loan.since,
                answering: false,
            },
            bot_answers: alive && loan.bot_answers,
            asks_person: loan.asks_person,
        })
        .collect()
}

/// Host daemon narrow terminal-core port over `TerminalStreamManager`.
#[derive(Clone)]
pub(crate) struct DaemonTerminalCorePort {
    streams: TerminalStreamManager,
    tasks: TaskTracker,
}

impl DaemonTerminalCorePort {
    pub(crate) fn new(streams: TerminalStreamManager, tasks: TaskTracker) -> Self {
        Self { streams, tasks }
    }
}

fn map_feed_event(event: sigo_workbench::SharedCoreFeedEvent) -> CoreFeedEvent {
    use sigo_workbench::SharedCoreFeedEvent as E;
    match event {
        E::Snapshot {
            core_id,
            core_name,
            session,
            seq,
            terminals,
            machines,
            machine_ids,
            origin,
        } => CoreFeedEvent::Snapshot {
            core_id,
            core_name,
            session,
            seq,
            terminals,
            machines,
            machine_ids,
            origin: match origin {
                sigo_workbench::SharedFeedOrigin::Initial => CoreFeedOrigin::Initial,
                sigo_workbench::SharedFeedOrigin::Missed => CoreFeedOrigin::Missed,
            },
        },
        E::Event {
            core_id,
            session,
            seq,
            event_type,
            terminal,
            data,
            prefetched,
        } => CoreFeedEvent::Event {
            core_id,
            session,
            seq,
            event_type,
            terminal,
            data,
            prefetched,
        },
        E::Removed { core_id } => CoreFeedEvent::Removed { core_id },
    }
}

impl TerminalCorePort for DaemonTerminalCorePort {
    fn local_environment_id(&self) -> String {
        self.streams.local_environment_id()
    }

    fn list_core_sessions(&self) -> PortFuture<'_, Vec<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .list_core_sessions()
                .await
                .into_iter()
                .map(|(core_id, _, session)| CoreSessionRef { core_id, session })
                .collect()
        })
    }

    fn live_core_sessions(&self) -> PortFuture<'_, Vec<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .live_core_sessions()
                .await
                .into_iter()
                .map(|(core_id, _, session)| CoreSessionRef { core_id, session })
                .collect()
        })
    }

    fn find_core_session<'a>(&'a self, core_id: &'a str) -> PortFuture<'a, Option<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .find_core_session(core_id)
                .await
                .map(|(_, session)| CoreSessionRef {
                    core_id: core_id.to_owned(),
                    session,
                })
        })
    }

    fn subscribe_core_feed(
        &self,
        environment_id: String,
        shutdown: watch::Receiver<bool>,
    ) -> PortFuture<'_, mpsc::UnboundedReceiver<CoreFeedEvent>> {
        let streams = self.streams.clone();
        let tasks = self.tasks.clone();
        Box::pin(async move {
            let mut forward_shutdown = shutdown.clone();
            let stream_handle = streams.stream_handle();
            let mut source = streams
                .environment_projection()
                .subscribe_core_feed(&stream_handle, environment_id, shutdown)
                .await;
            let (tx, rx) = mpsc::unbounded_channel();
            tasks.spawn(async move {
                loop {
                    let event = tokio::select! {
                        biased;
                        _ = forward_shutdown.wait_for(|&v| v) => break,
                        event = source.recv() => event,
                    };
                    let Some(event) = event else {
                        break;
                    };
                    if tx.send(map_feed_event(event)).is_err() {
                        break;
                    }
                }
            });
            rx
        })
    }

    fn is_machine_target<'a>(
        &'a self,
        core_id: &'a str,
        terminal_id: &'a str,
    ) -> PortFuture<'a, bool> {
        Box::pin(async move { self.streams.is_machine_target(core_id, terminal_id).await })
    }
}

pub(crate) fn inbox_core_port(
    streams: &TerminalStreamManager,
    tasks: TaskTracker,
) -> Arc<dyn TerminalCorePort> {
    Arc::new(DaemonTerminalCorePort::new(streams.clone(), tasks))
}

struct DaemonCallerClassifier {
    state_dir: PathBuf,
    core: Arc<dyn TerminalCorePort>,
}

impl CallerClassifierPort for DaemonCallerClassifier {
    fn classify(&self, peer: CallerPeer) -> PortFuture<'_, AgentContext> {
        Box::pin(async move {
            let env_id = read_environment_snapshot(&self.state_dir)
                .ok()
                .flatten()
                .map(|snapshot| snapshot.environment_id)
                .filter(|id| !id.is_empty())
                .unwrap_or_else(|| self.core.local_environment_id());
            sigo_inbox::classify_native_caller(&peer, self.core.as_ref(), &env_id).await
        })
    }
}

struct DaemonApprovalOriginPort {
    state_dir: PathBuf,
}

impl ApprovalOriginPort for DaemonApprovalOriginPort {
    fn origin(&self) -> String {
        sigo_host_core::EnvironmentStore::new(&self.state_dir).computer_name()
    }
}

struct DaemonApprovalScopePort {
    state_dir: PathBuf,
}

impl ApprovalScopePort for DaemonApprovalScopePort {
    fn scope(&self) -> String {
        sigo_inbox::account_link_scope(&self.state_dir)
    }
}

/// Identity port converting opaque Local-owner peer tokens into Inbox caller credentials.
pub(crate) struct DaemonCallerIdentityPort;

impl CallerIdentityPort for DaemonCallerIdentityPort {
    fn identify(&self, peer: Arc<dyn Any + Send + Sync>) -> Option<CallerPeer> {
        let peer = peer.downcast_ref::<PeerCredentials>()?;
        Some(inbox_peer(peer))
    }
}

fn session_device_id(session_id: &str) -> Option<DeviceId> {
    let raw = session_id.strip_prefix("relay:")?;
    DeviceId::try_from(raw.to_owned()).ok()
}

/// Workbench access-authority port backed by `AccessManager` and the caller `session_id`.
pub(crate) struct DaemonInboxAccessPort {
    access: AccessManager,
}

impl DaemonInboxAccessPort {
    pub(crate) fn new(access: AccessManager) -> Self {
        Self { access }
    }
}

impl InboxAccessPort for DaemonInboxAccessPort {
    fn holder(&self, session_id: &str) -> HandlerHolder {
        let Some(device_id) = session_device_id(session_id) else {
            return HandlerHolder::Computer;
        };
        let name = self
            .access
            .list_trusted_devices()
            .into_iter()
            .find(|device| device.id == device_id)
            .and_then(|device| device.name);
        HandlerHolder::Device { name }
    }

    fn is_authorized_workbench(&self, session_id: &str, context: &sigo_rpc::RpcContext) -> bool {
        if context.is_revoked() {
            return false;
        }
        match session_device_id(session_id) {
            Some(device_id) => self.access.is_trusted(&device_id),
            None => true,
        }
    }

    fn approval_authority(
        &self,
        session_id: &str,
        context: &sigo_rpc::RpcContext,
    ) -> ApprovalAuthority {
        let Some(device_id) = session_device_id(session_id) else {
            return ApprovalAuthority::local_owner();
        };
        let holder = self.holder(session_id);
        let label = match holder {
            HandlerHolder::Device { name: Some(name) } if !name.is_empty() => name,
            _ => "Trusted device".to_owned(),
        };
        let access = self.access.clone();
        let check_id = device_id;
        let check_ctx = context.clone();
        ApprovalAuthority {
            label,
            revocation_rx: None,
            cancel_token: Some(context.cancellation_token().clone()),
            is_active: Box::new(move || !check_ctx.is_revoked() && access.is_trusted(&check_id)),
        }
    }
}

/// Notifications reply hook port backed by `NotificationsManager`.
pub(crate) struct DaemonNotificationsPort {
    notifications: NotificationsManager,
}

impl DaemonNotificationsPort {
    pub(crate) fn new(notifications: NotificationsManager) -> Self {
        Self { notifications }
    }
}

impl InboxNotificationsPort for DaemonNotificationsPort {
    fn record_replied(&self, session_id: &str, request: &sigo_inbox::InboxRequest) {
        if let Some(raw) = session_id.strip_prefix("relay:")
            && let Ok(device_id) = DeviceId::try_from(raw.to_owned())
        {
            self.notifications.record_replied(&device_id, request);
        }
    }
}

/// Reads agents' screens for the Inbox with the reader that Chat uses.
struct AgentScreens;

impl AgentScreenPort for AgentScreens {
    fn asks_silently(&self, app: &str) -> bool {
        sigo_conversations::asks_silently(app)
    }

    fn read(&self, app: &str, text: &str) -> Option<InboxScreen> {
        Some(match sigo_conversations::read_agent_screen(app, text)? {
            AgentScreen::Open => InboxScreen::Open,
            AgentScreen::Other => InboxScreen::Other,
            AgentScreen::Asks(prompt) => InboxScreen::Asks(InboxPermissionPrompt {
                question: prompt.question,
                command: prompt.command,
                options: prompt
                    .options
                    .into_iter()
                    .map(|(key, text)| InboxPermissionOption { key, text })
                    .collect(),
                escape: prompt.escape,
            }),
        })
    }
}

/// Host-daemon owned Inbox stack wired with narrow ports.
pub(crate) struct InboxStack {
    pub agents: AgentProjectionManager,
    pub marks: InboxMarksStore,
    pub operation_approvals: OperationApprovals,
    pub notifications: NotificationsManager,
    pub inbox: InboxService,
}

/// Builds the Host daemon Inbox stack with constructor-injected immutable dependencies.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn build_inbox_stack(
    environment_id: String,
    state_dir: &Path,
    streams: &TerminalStreamManager,
    supervision: SupervisionRegistry,
    snooze_ms: u64,
    access: AccessManager,
    shutdown_rx: watch::Receiver<bool>,
    tasks: TaskTracker,
    make_notifications: impl FnOnce(
        &AgentProjectionManager,
        &InboxMarksStore,
        &AccessManager,
        &DesktopHandoffTracker,
    ) -> NotificationsManager,
) -> InboxStack {
    let config = Config::new(environment_id, state_dir, tasks).with_clock(Arc::new(SystemClock));
    let core = inbox_core_port(streams, config.tasks.clone());
    let agents = AgentProjectionManager::new(config.clone(), Arc::clone(&core));
    let marks = InboxMarksStore::with_snooze_ms(config.clone(), supervision, snooze_ms);
    let handoff = DesktopHandoffTracker::new(config.clone(), agents.clone(), Arc::clone(&core));
    let operation_approvals = OperationApprovals::new(
        config.clone(),
        Arc::new(DaemonCallerClassifier {
            state_dir: state_dir.to_path_buf(),
            core: Arc::clone(&core),
        }),
        Arc::new(DaemonApprovalOriginPort {
            state_dir: state_dir.to_path_buf(),
        }),
        Arc::new(DaemonApprovalScopePort {
            state_dir: state_dir.to_path_buf(),
        }),
        shutdown_rx,
    );
    let notifications = make_notifications(&agents, &marks, &access, &handoff);
    let access_port = Arc::new(DaemonInboxAccessPort::new(access));
    let notifications_port = Arc::new(DaemonNotificationsPort::new(notifications.clone()));
    let inbox = InboxService::new(
        config,
        agents.clone(),
        marks.clone(),
        handoff,
        operation_approvals.clone(),
        access_port,
        notifications_port,
        Arc::new(AgentScreens),
    );
    InboxStack {
        agents,
        marks,
        operation_approvals,
        notifications,
        inbox,
    }
}

/// Builds an `AgentRpcService` from daemon-owned Inbox handles.
pub(crate) fn agent_rpc_service(
    stack_agents: AgentProjectionManager,
    operation_approvals: OperationApprovals,
    allow_remote_writes: bool,
) -> sigo_inbox::AgentRpcService {
    sigo_inbox::AgentRpcService::new(
        stack_agents,
        operation_approvals,
        Arc::new(DaemonCallerIdentityPort),
        allow_remote_writes,
    )
}

/// Wires the Host daemon Inbox stack with the default production notifications manager.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn wire_inbox_default(
    environment_id: String,
    state_dir: &Path,
    streams: &TerminalStreamManager,
    supervision: SupervisionRegistry,
    snooze_ms: u64,
    access: AccessManager,
    shutdown_rx: watch::Receiver<bool>,
    tasks: TaskTracker,
) -> InboxStack {
    let streams_for_notifications = streams.clone();
    let state_dir_for_notifications = state_dir.to_path_buf();
    let tasks_for_notifications = tasks.clone();
    let shutdown_for_notifications = shutdown_rx.clone();
    build_inbox_stack(
        environment_id,
        state_dir,
        streams,
        supervision,
        snooze_ms,
        access,
        shutdown_rx,
        tasks,
        move |agents, marks, access, handoff| {
            crate::notifications_wiring::build_notifications_manager(
                &state_dir_for_notifications,
                tasks_for_notifications.clone(),
                shutdown_for_notifications.clone(),
                agents.clone(),
                marks.clone(),
                access.clone(),
                streams_for_notifications.clone(),
                handoff.clone(),
            )
        },
    )
}

/// Classifies a local Unix caller against live core facts using a one-shot Inbox core port.
pub(crate) async fn classify_caller(
    peer: &PeerCredentials,
    streams: &TerminalStreamManager,
    environment_id: &str,
) -> AgentContext {
    let core = inbox_core_port(streams, TaskTracker::new());
    let peer = inbox_peer(peer);
    sigo_inbox::classify_native_caller(&peer, core.as_ref(), environment_id).await
}
