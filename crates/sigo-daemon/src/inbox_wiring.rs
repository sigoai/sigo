//! Host-daemon wiring and narrow Port adapters for the extracted `sigo-inbox` Layer 3 crate
//! (ADR-0082 section 3).

use std::path::Path;
use std::sync::Arc;

use sigo_conversations::AgentScreen;
use sigo_inbox::{
    AgentContext, AgentProjectionManager, AgentScreenPort, ApprovalAuthority, ApprovalScope,
    CallerClassifierPort, Config, CoreFeedEvent, CoreFeedOrigin, CoreSessionRef,
    DesktopHandoffTracker, HandlerHolder, InboxAccessPort, InboxMarksStore, InboxNotificationsPort,
    InboxPermissionOption, InboxPermissionPrompt, InboxScreen, InboxService, OperationApprovals,
    TerminalCorePort,
};
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, DeviceId, EnvironmentId, TerminalId};
use sigo_types::time::SystemClock;
use tokio::sync::{mpsc, watch};
use tokio_util::task::TaskTracker;

use crate::peer::PeerCredentials;
use crate::streams::TerminalStreamManager;
use sigo_access::AccessManager;
use sigo_host_state::SupervisionRegistry;
use sigo_notifications::NotificationsManager;

/// Computes the account-link scope string used to fence pending Operation Approvals across
/// unlink/re-link transitions (mirrors `daemon-workbench-services.ts`).
pub(crate) async fn account_link_scope(state_dir: &Path) -> String {
    match sigo_environment_store::EnvironmentStore::new(state_dir)
        .read_link_snapshot()
        .await
    {
        Ok(Some(snap)) => format!(
            "{}\0{}\0{}\0{:?}",
            snap.service_origin,
            snap.account_id,
            snap.linked_at,
            snap.ended.map(|ended| ended.at)
        ),
        _ => String::new(),
    }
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
            prefetched,
        } => CoreFeedEvent::Event {
            core_id,
            session,
            seq,
            event_type,
            terminal,
            prefetched,
        },
        E::Removed { core_id } => CoreFeedEvent::Removed { core_id },
    }
}

impl TerminalCorePort for DaemonTerminalCorePort {
    fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(async move { self.streams.local_environment_id().await })
    }

    fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .list_core_sessions()
                .await
                .into_iter()
                .map(|(core_id, _, session)| CoreSessionRef { core_id, session })
                .collect()
        })
    }

    fn live_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .live_core_sessions()
                .await
                .into_iter()
                .map(|(core_id, _, session)| CoreSessionRef { core_id, session })
                .collect()
        })
    }

    fn find_core_session<'a>(
        &'a self,
        core_id: &'a CoreId,
    ) -> BoxFuture<'a, Option<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .find_core_session(core_id)
                .await
                .map(|(_, session)| CoreSessionRef {
                    core_id: core_id.clone(),
                    session,
                })
        })
    }

    fn subscribe_core_feed(
        &self,
        environment_id: EnvironmentId,
        shutdown: watch::Receiver<bool>,
    ) -> BoxFuture<'_, mpsc::Receiver<CoreFeedEvent>> {
        let streams = self.streams.clone();
        let tasks = self.tasks.clone();
        Box::pin(async move {
            let mut forward_shutdown = shutdown.clone();
            let stream_handle = streams.stream_handle();
            let mut source = streams
                .environment_projection()
                .subscribe_core_feed(&stream_handle, environment_id, shutdown)
                .await;
            // Preserve event order. Backpressure lets the source detect lag and
            // recover with a fresh snapshot instead of dropping incremental updates.
            let (tx, rx) = mpsc::channel(64);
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
                    if tokio::select! {
                        biased;
                        _ = forward_shutdown.wait_for(|&v| v) => true,
                        result = tx.send(map_feed_event(event)) => result.is_err(),
                    } {
                        break;
                    }
                }
            });
            rx
        })
    }

    fn is_machine_target<'a>(
        &'a self,
        core_id: &'a CoreId,
        terminal_id: &'a TerminalId,
    ) -> BoxFuture<'a, bool> {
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
    core: Arc<dyn TerminalCorePort>,
}

impl CallerClassifierPort for DaemonCallerClassifier {
    fn classify(&self, peer: PeerCredentials) -> BoxFuture<'_, AgentContext> {
        Box::pin(async move {
            let env_id = self.core.local_environment_id().await;
            sigo_inbox::classify_native_caller(&peer, self.core.as_ref(), &env_id).await
        })
    }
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

pub(crate) async fn holder(access: &AccessManager, device: Option<DeviceId>) -> HandlerHolder {
    let Some(id) = device else {
        return HandlerHolder::Computer;
    };
    HandlerHolder::Device {
        name: access.device_name(&id).await,
    }
}

impl InboxAccessPort for DaemonInboxAccessPort {
    fn holder<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, HandlerHolder> {
        Box::pin(holder(&self.access, session_id.device_id().cloned()))
    }

    fn is_authorized_workbench<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
        context: &'a sigo_rpc::RpcContext,
    ) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            let trusted = match session_id.device_id().cloned() {
                Some(id) => self.access.is_trusted_async(&id).await,
                None => true,
            };
            trusted && !context.is_revoked()
        })
    }

    fn approval_authority<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
        context: &'a sigo_rpc::RpcContext,
    ) -> BoxFuture<'a, ApprovalAuthority> {
        Box::pin(async move {
            let Some(device_id) = session_id.device_id().cloned() else {
                return ApprovalAuthority::local_owner();
            };
            let label = self
                .access
                .device_name(&device_id)
                .await
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| "Trusted device".to_owned());
            let access = self.access.clone();
            let check_ctx = context.clone();
            ApprovalAuthority {
                label,
                revocation_rx: None,
                cancel_token: Some(context.cancellation_token().clone()),
                is_active: Box::new(move || {
                    let access = access.clone();
                    let id = device_id.clone();
                    let ctx = check_ctx.clone();
                    Box::pin(async move { access.is_trusted_async(&id).await && !ctx.is_revoked() })
                }),
            }
        })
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
    fn record_replied(
        &self,
        session_id: &sigo_types::id::WorkbenchSession,
        request: &sigo_inbox::InboxRequest,
    ) {
        if let Some(device_id) = session_id.device_id() {
            self.notifications.record_replied(device_id, request);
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
    environment_id: EnvironmentId,
    origin: String,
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
            core: Arc::clone(&core),
        }),
        origin,
        ApprovalScope::AccountLink(Arc::new({
            let state_dir = state_dir.to_owned();
            move || {
                let state_dir = state_dir.clone();
                Box::pin(async move { account_link_scope(&state_dir).await })
            }
        })),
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
    sigo_inbox::AgentRpcService::new(stack_agents, operation_approvals, allow_remote_writes)
}

/// Wires the Host daemon Inbox stack with the default production notifications manager.
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(crate) fn wire_inbox_default(
    environment_id: EnvironmentId,
    origin: String,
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
        origin,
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
    environment_id: &EnvironmentId,
) -> AgentContext {
    let core = inbox_core_port(streams, TaskTracker::new());
    sigo_inbox::classify_native_caller(peer, core.as_ref(), environment_id).await
}
