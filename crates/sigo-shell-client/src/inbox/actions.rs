//! Inbox operations use the requesting Computer's connection and the shared workbench projection.

use crate::{
    HandoffSnapshot, InboxTarget, LayoutShellIntent, LayoutTarget, LocalTaskTarget, TerminalTarget,
    WorkbenchProjection, bot_route,
    computers::{ComputerError, ComputersManager},
    local_task_route, shown_agent_state,
};
use sigo_environment_client::{
    EnvironmentClient, EnvironmentClientError, InboxEntryDetail, InboxMarkActionKind,
    InboxMarkTarget, ReachableComputer,
};
use sigo_layout_client::AgentState as LayoutAgentState;
use sigo_types::{
    BoxFuture,
    id::{BotId, CoreId, DeviceId, EnvironmentId, PaneId, TabId, TerminalId},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Display,
    path::{Path, PathBuf},
};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;

pub const PEEK_PANE_ID: &str = "__sigo_peek__";

pub enum Peek {
    Closed,
    OpenWithoutTarget,
    Open(TerminalTarget),
}

/// Typed projection of just the parts of a mounted layout used by Inbox.
pub struct Layout {
    pub focused: Option<(TerminalId, PaneId)>,
    pub peek: Peek,
    pub visible: Vec<TerminalTarget>,
}

pub enum Jump {
    Bot(LocalTaskTarget),
    LocalTask(LocalTaskTarget),
    Pane(TerminalTarget, PaneId),
    Peek(TerminalTarget),
}

pub struct ReviewedDevice {
    pub environment_id: EnvironmentId,
    pub device_id: DeviceId,
    pub code: String,
    pub expires_at_ms: i64,
}

pub struct DeviceApproval {
    pub environment_id: EnvironmentId,
    pub device_id: DeviceId,
    pub name: String,
    pub code: String,
    pub expires_at_ms: i64,
}

/// An approval is bound to the exact local Host whose identity was checked.
pub trait LocalApprovalHost {
    type Error;
    fn identity(&self) -> BoxFuture<'_, Result<EnvironmentId, Self::Error>>;
    fn approve(&self, approval: ReviewedDevice) -> BoxFuture<'_, Result<bool, Self::Error>>;
}

pub trait InboxPort: Clone + Send + Sync + 'static {
    type Error: From<ComputerError> + Display;
    type Host: LocalApprovalHost<Error = Self::Error> + Send + Sync;

    fn projection(&self) -> &WorkbenchProjection;
    fn computers(&self) -> &ComputersManager;
    fn local_environment(&self) -> Option<EnvironmentClient>;
    fn state_dir(&self) -> PathBuf;
    fn connect_local<'a>(
        &'a self,
        path: &'a Path,
    ) -> BoxFuture<'a, Result<Self::Host, Self::Error>>;
    fn layout(&self) -> Layout;
    fn dispatch(&self, intent: LayoutShellIntent) -> BoxFuture<'_, Result<Layout, Self::Error>>;
    fn focus(&self, pane_id: &PaneId);
    fn begin_navigation(&self) -> u64;
    fn complete_navigation(&self, epoch: u64);
    /// Shows a Web page in its own tab, or in the one that is open for it already.
    fn show_page(&self, tab: Option<TabId>, route: &str, title: Option<String>);
    fn close_bot(&self, bot: &BotId);
    fn end_placed<'a>(
        &'a self,
        place: LayoutTarget,
        terminal: &'a TerminalId,
    ) -> BoxFuture<'a, Result<bool, Self::Error>>;
    fn reachable<'a>(
        &'a self,
        environment: &'a EnvironmentId,
    ) -> BoxFuture<'a, Result<ReachableComputer, Self::Error>>;
    fn environment_error(&self, computer: &str, error: EnvironmentClientError) -> Self::Error;
}

pub struct SeenSources<L, W> {
    pub foreground: watch::Receiver<bool>,
    pub handoff: watch::Receiver<HandoffSnapshot>,
    pub layout: watch::Receiver<L>,
    pub web: watch::Receiver<W>,
    pub visible: fn(&L) -> Layout,
    pub shows_terminals: fn(&W) -> bool,
}

type SettledTurns = BTreeMap<TerminalTarget, u64>;

#[derive(Clone)]
pub struct InboxActions<P> {
    port: P,
    // Only the running watcher needs explicit read/unread acknowledgements. Before the
    // window starts watching, there is no automatic read to suppress.
    settlement: watch::Sender<Option<mpsc::Sender<(TerminalTarget, u64)>>>,
}

impl<P: InboxPort> InboxActions<P> {
    pub fn new(port: P) -> Self {
        Self {
            port,
            settlement: watch::Sender::new(None),
        }
    }

    pub fn port(&self) -> &P {
        &self.port
    }

    pub async fn read_device_approvals(&self) -> Result<Vec<DeviceApproval>, P::Error> {
        let Some(env) = self.port.local_environment() else {
            return Ok(Vec::new());
        };
        let connection = env.snapshot();
        let Some(environment_id) = connection.environment_id.filter(|_| connection.connected)
        else {
            return Ok(Vec::new());
        };
        let devices = env
            .list_devices()
            .await
            .map_err(ComputerError::Environment)?;
        Ok(devices
            .approvals
            .into_iter()
            .map(|approval| DeviceApproval {
                environment_id: environment_id.clone(),
                device_id: approval.device_id,
                name: approval.name.unwrap_or_default(),
                code: approval.code,
                expires_at_ms: approval.expires_at_ms,
            })
            .collect())
    }

    pub async fn approve_device(&self, approval: ReviewedDevice) -> Result<bool, P::Error> {
        let state_dir = self.port.state_dir();
        let host = self.port.connect_local(&state_dir).await?;
        if host.identity().await? != approval.environment_id || self.port.state_dir() != state_dir {
            return Ok(false);
        }
        host.approve(approval).await
    }

    pub async fn open(&self, target: &InboxTarget) -> Result<Jump, P::Error> {
        match target {
            InboxTarget::Terminal(terminal) => {
                let epoch = self.port.begin_navigation();
                let result = self.open_terminal(terminal).await?;
                self.port.complete_navigation(epoch);
                Ok(result)
            }
            InboxTarget::BotConversation(task) => {
                self.open_bot(&task.environment_id, &task.bot_id).await;
                Ok(Jump::Bot(task.clone()))
            }
            InboxTarget::LocalTask(task) => {
                self.open_local_task(task).await;
                Ok(Jump::LocalTask(task.clone()))
            }
        }
    }

    async fn close_peek(&self) {
        if !matches!(self.port.layout().peek, Peek::Closed) {
            let _ = self.port.dispatch(LayoutShellIntent::ClosePeek).await;
        }
    }

    /// Shows the card of a Local Task over what is on the screen.
    async fn open_local_task(&self, task: &LocalTaskTarget) {
        self.close_peek().await;
        self.port.show_page(
            format!("task:{}", task.task_id).parse().ok(),
            &local_task_route(task),
            self.port
                .projection()
                .bot_name(&task.environment_id, &task.bot_id),
        );
    }

    pub async fn open_bot(&self, environment_id: &EnvironmentId, bot_id: &BotId) {
        self.close_peek().await;
        self.port.show_page(
            format!("bot:{bot_id}").parse().ok(),
            &bot_route(bot_id, environment_id),
            self.port.projection().bot_name(environment_id, bot_id),
        );
    }

    pub async fn delete_bot(
        &self,
        environment_id: &EnvironmentId,
        bot_id: &BotId,
    ) -> Result<(), P::Error> {
        let computer = self.port.reachable(environment_id).await?;
        computer
            .env
            .delete_bot(bot_id)
            .await
            .map_err(|error| self.port.environment_error(&computer.name, error))?;
        self.port.close_bot(bot_id);
        Ok(())
    }

    async fn open_terminal(&self, target: &TerminalTarget) -> Result<Jump, P::Error> {
        let entry = self.port.projection().inbox_entry(target);
        let layout = self
            .port
            .dispatch(LayoutShellIntent::FocusTerminal {
                target: Some(place(target)),
                terminal_id: target.terminal_id.clone(),
            })
            .await?;
        let result = if let Some((terminal, pane)) = layout.focused
            && terminal == target.terminal_id
        {
            self.port.focus(&pane);
            Jump::Pane(target.clone(), pane)
        } else {
            // A failed focus must never fall back to the same terminal ID on another Computer.
            self.port
                .dispatch(peek_intent(&target.terminal_id, entry.as_ref()))
                .await?;
            self.port.focus(&PaneId::from_static(PEEK_PANE_ID));
            Jump::Peek(target.clone())
        };
        if let Some(entry) = entry {
            let _ = self
                .mark_entry(InboxMarkActionKind::Read, target, &entry)
                .await;
        }
        Ok(result)
    }

    pub async fn end_terminal(&self, target: &TerminalTarget) -> Result<(), P::Error> {
        if !self
            .port
            .end_placed(place(target), &target.terminal_id)
            .await?
        {
            let computer = self.port.reachable(&target.environment_id).await?;
            computer
                .env
                .end_terminal(&target.environment_id, &target.core_id, &target.terminal_id)
                .await
                .map_err(|error| self.port.environment_error(&computer.name, error))?;
        }
        self.port.projection().remove_inbox_entry(target);
        if should_close_peek(target, &self.port.layout().peek) {
            let _ = self.port.dispatch(LayoutShellIntent::ClosePeek).await;
        }
        Ok(())
    }

    pub async fn mark_terminal(&self, target: &TerminalTarget, raw: &str) -> Result<(), P::Error> {
        let action = parse_mark_action(raw)
            .ok_or_else(|| ComputerError::InvalidIntent(format!("unknown inbox mark: {raw}")))?;
        let entry = self.port.projection().inbox_entry(target).ok_or_else(|| {
            ComputerError::Workbench(format!(
                "inbox entry not found: {}/{}/{}",
                target.environment_id, target.core_id, target.terminal_id
            ))
        })?;
        self.mark_entry(action, target, &entry).await
    }

    async fn mark_entry(
        &self,
        action: InboxMarkActionKind,
        target: &TerminalTarget,
        entry: &InboxEntryDetail,
    ) -> Result<(), P::Error> {
        let host = self
            .port
            .computers()
            .connected_client(&target.environment_id)?;
        // A user's unread mark must reach the watcher before the Host can publish it.
        if matches!(action, InboxMarkActionKind::Unread) {
            self.settle(target, entry.turn).await;
        }
        self.send_mark(&host, action, target, entry).await?;
        if matches!(action, InboxMarkActionKind::Read) {
            self.settle(target, entry.turn).await;
        }
        Ok(())
    }

    async fn settle(&self, target: &TerminalTarget, turn: u64) {
        let sender = self.settlement.borrow().clone();
        if let Some(sender) = sender {
            // Backpressure preserves explicit marks. There is no lock held across this await.
            let _ = sender.send((target.clone(), turn)).await;
        }
    }

    async fn send_mark(
        &self,
        host: &EnvironmentClient,
        action: InboxMarkActionKind,
        target: &TerminalTarget,
        entry: &InboxEntryDetail,
    ) -> Result<(), P::Error> {
        let mark = InboxMarkTarget {
            environment_id: target.environment_id.clone(),
            core_id: entry.core_id.clone(),
            terminal_id: entry.terminal_id.clone(),
            created_at: entry.created_at,
            turn: entry.turn,
            state: entry.state.clone(),
            since: entry.since,
        };
        host.mark_inbox(action, mark)
            .await
            .map_err(ComputerError::Environment)?;
        self.port
            .projection()
            .mark_inbox_entry(target, entry.turn, action);
        Ok(())
    }

    pub fn seen_watcher<L: Send + Sync + 'static, W: Send + Sync + 'static>(
        &self,
        sources: SeenSources<L, W>,
        shutdown: CancellationToken,
    ) -> impl Future<Output = ()> + Send + 'static {
        let SeenSources {
            mut foreground,
            mut handoff,
            mut layout,
            mut web,
            visible,
            shows_terminals,
        } = sources;
        let (tx, mut incoming) = mpsc::channel(16);
        self.settlement.send_replace(Some(tx));
        let controller = self.clone();
        let mut inbox = self.port.projection().subscribe_sidebar_inbox();
        async move {
            let mut settled = SettledTurns::new();
            loop {
                let _ = inbox.borrow_and_update_clone();
                let foreground_now = *foreground.borrow_and_update();
                let at_computer = !handoff.borrow_and_update().phase.is_away();
                let terminals_shown = shows_terminals(&web.borrow_and_update());
                let in_front = foreground_now && at_computer && terminals_shown;
                let layout_now = visible(&layout.borrow_and_update());
                while let Ok((target, turn)) = incoming.try_recv() {
                    settled.insert(target, turn);
                }
                let targets = if in_front {
                    layout_now.visible
                } else {
                    Vec::new()
                };
                for (target, entry) in
                    seen_targets(controller.port.projection(), &mut settled, targets)
                {
                    let Ok(host) = controller
                        .port
                        .computers()
                        .connected_client(&target.environment_id)
                    else {
                        continue;
                    };
                    let result = tokio::select! {
                        () = shutdown.cancelled() => return,
                        result = controller.send_mark(&host, InboxMarkActionKind::Read, &target, &entry) => result,
                    };
                    match result {
                        Ok(()) => {
                            settled.insert(target, entry.turn);
                        }
                        Err(error) => {
                            tracing::debug!(%error, "a finished turn on screen stayed unread");
                        }
                    }
                }
                let changed = tokio::select! {
                    () = shutdown.cancelled() => return,
                    command = incoming.recv() => {
                        let Some((target, turn)) = command else { return };
                        settled.insert(target, turn);
                        continue;
                    }
                    changed = inbox.changed() => changed,
                    changed = layout.changed() => changed,
                    changed = web.changed() => changed,
                    changed = foreground.changed() => changed,
                    changed = handoff.changed() => changed,
                };
                if changed.is_err() {
                    return;
                }
            }
        }
    }
}

fn place(target: &TerminalTarget) -> LayoutTarget {
    LayoutTarget {
        environment_id: target.environment_id.clone(),
        core_id: target.core_id.clone(),
    }
}

fn should_close_peek(target: &TerminalTarget, peek: &Peek) -> bool {
    matches!(peek, Peek::Open(open) if open == target)
}

/// What opens a terminal that a page asks for, in the order to try: its pane, then a peek for one
/// that has no pane, as the terminal of a Bot (Design Decision 0083). `peek` skips the pane.
pub fn terminal_intents(
    projection: &WorkbenchProjection,
    place: Option<(EnvironmentId, CoreId)>,
    terminal_id: &TerminalId,
    peek: bool,
) -> Vec<LayoutShellIntent> {
    let target = place.map(|(environment_id, core_id)| TerminalTarget {
        environment_id,
        core_id,
        terminal_id: terminal_id.clone(),
    });
    let entry = target
        .as_ref()
        .and_then(|target| projection.inbox_entry(target));
    let focus = (!peek).then(|| LayoutShellIntent::FocusTerminal {
        target: target.as_ref().map(self::place),
        terminal_id: terminal_id.clone(),
    });
    focus
        .into_iter()
        .chain([peek_intent(terminal_id, entry.as_ref())])
        .collect()
}

fn peek_intent(terminal_id: &TerminalId, entry: Option<&InboxEntryDetail>) -> LayoutShellIntent {
    let title = entry
        .map(|entry| entry.title.clone())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| terminal_id.to_string());
    let status = entry.map_or(LayoutAgentState::InProgress, |entry| {
        parse_layout_agent_state(shown_agent_state(entry).unwrap_or("Idle"))
    });
    LayoutShellIntent::OpenPeek {
        terminal_id: terminal_id.clone(),
        title: Some(title),
        parent_terminal_id: entry.and_then(|entry| entry.parent_terminal_id.clone()),
        parent_title: None,
        status: Some(status),
        initial_cols: None,
        initial_rows: None,
        helpers: None,
    }
}

pub fn seen_targets(
    inbox: &WorkbenchProjection,
    settled: &mut SettledTurns,
    visible: Vec<TerminalTarget>,
) -> Vec<(TerminalTarget, InboxEntryDetail)> {
    settled.retain(|target, _| inbox.inbox_entry(target).is_some());
    visible
        .into_iter()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|target| {
            let entry = inbox.inbox_entry(&target)?;
            let unsettled = settled.get(&target) != Some(&entry.turn);
            (entry.group == "Done" && !entry.mark.read && unsettled).then_some((target, entry))
        })
        .collect()
}

fn parse_mark_action(raw: &str) -> Option<InboxMarkActionKind> {
    match raw {
        "read" => Some(InboxMarkActionKind::Read),
        "unread" => Some(InboxMarkActionKind::Unread),
        "snooze" => Some(InboxMarkActionKind::Snooze),
        "unsnooze" => Some(InboxMarkActionKind::Unsnooze),
        "mute" => Some(InboxMarkActionKind::Mute),
        "unmute" => Some(InboxMarkActionKind::Unmute),
        "pin" => Some(InboxMarkActionKind::Pin),
        "unpin" => Some(InboxMarkActionKind::Unpin),
        _ => None,
    }
}

fn parse_layout_agent_state(label: &str) -> LayoutAgentState {
    match label {
        "Needs you" => LayoutAgentState::NeedsYou,
        "In progress" => LayoutAgentState::InProgress,
        "Done" => LayoutAgentState::Done,
        "Error" => LayoutAgentState::Error,
        _ => LayoutAgentState::Idle,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::id::CoreId;

    #[test]
    fn an_empty_layout_never_marks_an_unplaced_terminal_seen() {
        let inbox = WorkbenchProjection::default();
        let mut turns = SettledTurns::new();
        assert_eq!(seen_targets(&inbox, &mut turns, Vec::new()).len(), 0);
    }

    #[test]
    fn the_same_terminal_on_another_computer_cannot_close_a_peek() {
        let target = TerminalTarget {
            environment_id: EnvironmentId::from_static("env-1"),
            core_id: CoreId::from_static("core-1"),
            terminal_id: TerminalId::from_static("term-1"),
        };
        let mut other = target.clone();
        other.environment_id = EnvironmentId::from_static("other");
        assert!(!should_close_peek(&target, &Peek::Open(other)));
        assert!(should_close_peek(&target, &Peek::Open(target.clone())));
    }
    #[test]
    fn a_page_opens_a_terminal_in_its_pane_or_else_in_a_peek() {
        let inbox = WorkbenchProjection::default();
        let id = TerminalId::from_static("t9");
        let place = (
            EnvironmentId::from_static("env-1"),
            CoreId::from_static("core-1"),
        );
        let intents = terminal_intents(&inbox, Some(place), &id, false);
        let [
            LayoutShellIntent::FocusTerminal {
                target: Some(target),
                terminal_id,
            },
            LayoutShellIntent::OpenPeek {
                terminal_id: peeked,
                ..
            },
        ] = intents.as_slice()
        else {
            panic!("expected its pane, then a peek: {intents:?}");
        };
        assert_eq!(target.core_id, CoreId::from_static("core-1"));
        assert_eq!((terminal_id, peeked), (&id, &id));
        assert!(matches!(
            terminal_intents(&inbox, None, &id, true).as_slice(),
            [LayoutShellIntent::OpenPeek { .. }]
        ));
    }
}
