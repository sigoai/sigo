//! Host-daemon wiring and narrow Port adapters for the extracted `sigo-inbox` Layer 3 crate
//! (ADR-0082 section 3).

use std::path::Path;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

use sigo_conversations::AgentScreen;
use sigo_inbox::{
    AgentContext, AgentProjectionManager, AgentScreenPort, ApprovalAuthority, ApprovalScope,
    CallerClassifierPort, Config, DesktopHandoffTracker, HandlerHolder, HeldTerminal,
    InboxAccessPort, InboxLoan, InboxMarksStore, InboxNotificationsPort, InboxPermissionOption,
    InboxPermissionPrompt, InboxScreen, InboxService, OperationApprovals, TerminalCorePort,
};
use sigo_types::BoxFuture;
use sigo_types::id::{DeviceId, EnvironmentId};
use sigo_types::time::SystemClock;
use tokio_util::task::TaskTracker;

use crate::peer::PeerCredentials;
use crate::streams::TerminalStreamManager;
use sigo_access::AccessManager;
use sigo_host_state::SupervisionRegistry;
use sigo_notifications::NotificationsManager;
use sigo_runtime_supervisor::RuntimeSupervisor;
use tokio::sync::Notify;

/// The Lent terminals as `Agents` shows them. Without a running Runtime no Bot answers, so every
/// request is the person's.
fn held_terminals(runtime: &RuntimeSupervisor) -> Vec<HeldTerminal> {
    let alive = runtime.active_pid().is_some();
    runtime
        .loans()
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

/// Keeps the Lent terminals in the Inbox up to date. `changed` says that the Runtime reported
/// something. `passed_on` comes after, so that a request that its Bot passes on is in the Inbox when
/// the push looks for it.
pub(crate) async fn follow_loans(
    agents: AgentProjectionManager,
    runtime: RuntimeSupervisor,
    changed: Arc<Notify>,
    passed_on: Arc<Notify>,
    shutdown: CancellationToken,
) {
    loop {
        agents.set_held_terminals(held_terminals(&runtime)).await;
        passed_on.notify_one();
        tokio::select! {
            () = shutdown.cancelled() => return,
            () = changed.notified() => {}
        }
    }
}
pub(crate) fn inbox_core_port(
    streams: &TerminalStreamManager,
    tasks: TaskTracker,
) -> Arc<dyn TerminalCorePort> {
    Arc::new(sigo_environment::InboxCore::new(
        streams.stream_handle(),
        streams.environment_projection().clone(),
        tasks,
    ))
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
    shutdown_rx: CancellationToken,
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
                Box::pin(async move {
                    sigo_environment_store::EnvironmentStore::new(&state_dir)
                        .account_link_scope()
                        .await
                })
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
    shutdown_rx: CancellationToken,
    tasks: TaskTracker,
    bot_push: Option<sigo_notifications::BotPushFeed>,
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
                bot_push,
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

/// Whether a local Unix caller certainly runs in no terminal of a local core.
pub(crate) async fn runs_outside_of_terminals(
    peer: &PeerCredentials,
    streams: &TerminalStreamManager,
    environment_id: &EnvironmentId,
) -> bool {
    let core = inbox_core_port(streams, TaskTracker::new());
    sigo_inbox::runs_outside_of_terminals(peer, core.as_ref(), environment_id).await
}
