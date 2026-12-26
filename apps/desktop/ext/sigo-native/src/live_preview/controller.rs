//! Live Preview windows (decision 0172, SIGO-1215).
//!
//! [`LivePreviewController`] is the only owner and keeps nothing across a restart. A proof has at
//! most one window. One task runs each window: it feeds its [`Machine`], carries out the effects
//! through [`PreviewPort`] and ends the session when the window closes.
//!
//! What TSX and automation read holds no address, session or grant.

use crate::binding_id::JsId;
use sigo_types::id::{BotId, EnvironmentId, PreviewSessionId, PreviewWindowId, ProofId};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::LivePreviewTerminal;
use sigo_types::BoxFuture;
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::PreviewEntry;
use super::machine::{Effect, Event, LivePreviewState, Machine, NoLink, Renewal};
use crate::account::AccountSnapshot;
use crate::computers::ComputersManager;
use crate::power::PowerEventStream;
use crate::runtime::RuntimeSpawner;

/// One window, as TSX reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact"
)]
pub struct LivePreviewWindowVm {
    pub id: JsId<PreviewWindowId>,
    /// Grows when the person opens the same preview again, which brings its window to the front.
    pub focus_request: u32,
    pub title: String,
    pub computer: String,
    /// Empty when the Bot is not known here.
    pub bot: String,
    pub state: LivePreviewState,
    /// `false` in the first moment of a wait, which shows no words.
    pub has_words: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    /// Whether the terminal that ran the site is known.
    pub has_terminal: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct LivePreviewSnapshot {
    pub windows: Vec<LivePreviewWindowVm>,
}

/// Names a preview, and what its window says about it.
#[derive(Debug, Clone)]
pub(crate) struct PreviewRequest {
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub proof_id: ProofId,
    pub title: String,
    pub bot: String,
    pub wake: bool,
}

/// A link that was checked, and the terminal behind it.
#[derive(Debug, Clone)]
pub(crate) struct PreviewLink {
    pub entry: PreviewEntry,
    pub terminal: Option<LivePreviewTerminal>,
}

/// What a window does to its native view.
#[derive(Debug, Clone)]
pub(crate) enum ViewCommand {
    /// Starts the session of a link. The page on screen stays until the new one is there.
    Enter(PreviewEntry),
    LoadPage,
    Reload,
    Back,
    Forward,
    Close,
}

/// What a window learns from its native view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ViewEvent {
    SessionStarted { id: PreviewSessionId },
    PageShown,
    Answered { status: u16 },
    Unreachable,
    History { back: bool, forward: bool },
    OpenInBrowser { url: String },
}

pub(crate) type ViewEvents = Arc<dyn Fn(ViewEvent) + Send + Sync>;

/// The computers, the native views and the browser.
pub(crate) trait PreviewPort: Send + Sync + 'static {
    fn computer_name(&self, environment_id: &EnvironmentId) -> String;
    /// Whether the computer is connected, for as long as the receiver lives.
    fn connection(&self, environment_id: &EnvironmentId) -> watch::Receiver<bool>;
    fn ask(
        &self,
        request: &PreviewRequest,
        wake: bool,
    ) -> BoxFuture<'static, Result<PreviewLink, NoLink>>;
    fn renew(
        &self,
        environment_id: &EnvironmentId,
        session: &PreviewSessionId,
    ) -> BoxFuture<'static, Renewal>;
    fn end(
        &self,
        environment_id: &EnvironmentId,
        session: &PreviewSessionId,
    ) -> BoxFuture<'static, ()>;
    fn view(&self, id: &PreviewWindowId, command: ViewCommand, events: &ViewEvents);
    fn open_in_browser(&self, url: &str);
}

enum Input {
    Machine(Event),
    Linked {
        request: u32,
        link: Box<PreviewLink>,
    },
    View(ViewEvent),
    Command(ViewCommand),
}

struct PreviewWindow {
    request: PreviewRequest,
    vm: LivePreviewWindowVm,
    terminal: Option<LivePreviewTerminal>,
    input: mpsc::UnboundedSender<Input>,
    closed: CancellationToken,
}

struct Inner {
    port: Box<dyn PreviewPort>,
    spawner: RuntimeSpawner,
    windows: Mutex<Windows>,
    snapshot: watch::Sender<LivePreviewSnapshot>,
}

#[derive(Default)]
struct Windows {
    opened: u64,
    open: Vec<PreviewWindow>,
}

#[derive(Clone)]
pub(crate) struct LivePreviewController {
    inner: Arc<Inner>,
}

impl LivePreviewController {
    pub(crate) fn new(port: impl PreviewPort, spawner: RuntimeSpawner) -> Self {
        Self {
            inner: Arc::new(Inner {
                port: Box::new(port),
                spawner,
                windows: Mutex::default(),
                snapshot: watch::Sender::new(LivePreviewSnapshot::default()),
            }),
        }
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<LivePreviewSnapshot> {
        self.inner.snapshot.subscribe()
    }

    pub(crate) fn snapshot(&self) -> LivePreviewSnapshot {
        self.inner.snapshot.borrow().clone()
    }

    /// Opens a window for a preview, or brings the one it has to the front.
    pub(crate) fn open(&self, request: PreviewRequest) {
        let mut windows = self.windows();
        let same = |window: &&mut PreviewWindow| {
            window.request.environment_id == request.environment_id
                && window.request.bot_id == request.bot_id
                && window.request.proof_id == request.proof_id
        };
        if let Some(window) = windows.open.iter_mut().find(same) {
            window.vm.focus_request += 1;
            self.publish(&windows);
            return;
        }
        windows.opened += 1;
        let id: PreviewWindowId = format!("live-preview-{}", windows.opened)
            .parse()
            .expect("valid Live Preview window sequence");
        let (input, inputs) = mpsc::unbounded_channel();
        let closed = CancellationToken::new();
        let connection = self.inner.port.connection(&request.environment_id);
        let (machine, effects) = Machine::open(request.wake, *connection.borrow());
        windows.open.push(PreviewWindow {
            vm: LivePreviewWindowVm {
                id: id.clone().into(),
                title: request.title.clone(),
                computer: self.inner.port.computer_name(&request.environment_id),
                bot: request.bot.clone(),
                state: machine.state(super::machine::Moment::ZERO),
                focus_request: 0,
                has_words: false,
                can_go_back: false,
                can_go_forward: false,
                has_terminal: false,
            },
            request: request.clone(),
            terminal: None,
            input: input.clone(),
            closed: closed.clone(),
        });
        self.publish(&windows);
        drop(windows);

        let events: ViewEvents = {
            let input = input.clone();
            Arc::new(move |event| {
                // The window may be closed already.
                let _ = input.send(Input::View(event));
            })
        };
        let task = PreviewTask {
            controller: self.clone(),
            id,
            request,
            machine,
            opened: Instant::now(),
            input,
            events,
        };
        self.inner
            .spawner
            .spawn_tracked(task.run(effects, inputs, connection, closed));
    }

    /// Closes a window and ends its session.
    pub(crate) fn close(&self, id: &PreviewWindowId) {
        self.close_where(|window| window.vm.id.as_ref() == id);
    }

    /// Closes the previews of other computers when another person signs in, or nobody is signed in
    /// any more. They belong to the account that left.
    pub(crate) fn follow_account(
        &self,
        mut account: watch::Receiver<AccountSnapshot>,
        computers: ComputersManager,
    ) {
        let controller = self.clone();
        let stop = self.inner.spawner.shutdown_token();
        self.inner.spawner.spawn_tracked(async move {
            let mut current = account.borrow_and_update().account_id.clone();
            loop {
                tokio::select! {
                    () = stop.cancelled() => return,
                    changed = account.changed() => if changed.is_err() {
                        return;
                    }
                }
                let next = account.borrow_and_update().account_id.clone();
                if next != current {
                    current = next;
                    controller.close_remote(|id| computers.is_this_computer(id));
                }
            }
        });
    }

    fn close_remote(&self, is_this_computer: impl Fn(&EnvironmentId) -> bool) {
        self.close_where(|window| !is_this_computer(&window.request.environment_id));
    }

    fn close_where(&self, close: impl Fn(&PreviewWindow) -> bool) {
        let mut windows = self.windows();
        windows.open.retain(|window| {
            let close = close(window);
            if close {
                window.closed.cancel();
            }
            !close
        });
        self.publish(&windows);
    }

    pub(crate) fn try_again(&self, id: &PreviewWindowId) {
        self.send(id, Input::Machine(Event::TryAgain));
    }

    pub(crate) fn reload(&self, id: &PreviewWindowId) {
        self.send(id, Input::Machine(Event::Reload));
    }

    pub(crate) fn go_back(&self, id: &PreviewWindowId) {
        self.send(id, Input::Command(ViewCommand::Back));
    }

    pub(crate) fn go_forward(&self, id: &PreviewWindowId) {
        self.send(id, Input::Command(ViewCommand::Forward));
    }

    /// The computer and the terminal that delivered the proof of a window.
    pub(crate) fn terminal(
        &self,
        id: &PreviewWindowId,
    ) -> Option<(EnvironmentId, LivePreviewTerminal)> {
        let windows = self.windows();
        let window = windows
            .open
            .iter()
            .find(|window| window.vm.id.as_ref() == id)?;
        Some((
            window.request.environment_id.clone(),
            window.terminal.clone()?,
        ))
    }

    /// The computer and the Bot of a window.
    pub(crate) fn bot(&self, id: &PreviewWindowId) -> Option<(EnvironmentId, BotId)> {
        let windows = self.windows();
        let window = windows
            .open
            .iter()
            .find(|window| window.vm.id.as_ref() == id)?;
        Some((
            window.request.environment_id.clone(),
            window.request.bot_id.clone(),
        ))
    }

    /// Renews every session when this computer wakes up: its timers stood still.
    pub(crate) fn renew_after_sleep(&self, mut power: PowerEventStream) {
        let controller = self.clone();
        let stop = self.inner.spawner.shutdown_token();
        self.inner.spawner.spawn_tracked(async move {
            loop {
                let event = tokio::select! {
                    () = stop.cancelled() => return,
                    event = power.next() => event,
                };
                match event {
                    None => return,
                    Some(sigo_environment_client::CorePowerEvent::Resume) => {
                        for window in &controller.windows().open {
                            let _ = window.input.send(Input::Machine(Event::Woke));
                        }
                    }
                    Some(_) => {}
                }
            }
        });
    }

    fn send(&self, id: &PreviewWindowId, input: Input) {
        let windows = self.windows();
        if let Some(window) = windows
            .open
            .iter()
            .find(|window| window.vm.id.as_ref() == id)
        {
            let _ = window.input.send(input);
        }
    }

    fn change(&self, id: &PreviewWindowId, change: impl FnOnce(&mut PreviewWindow)) {
        let mut windows = self.windows();
        if let Some(window) = windows
            .open
            .iter_mut()
            .find(|window| window.vm.id.as_ref() == id)
        {
            change(window);
            self.publish(&windows);
        }
    }

    fn publish(&self, windows: &Windows) {
        let next = LivePreviewSnapshot {
            windows: windows
                .open
                .iter()
                .map(|window| window.vm.clone())
                .collect(),
        };
        self.inner.snapshot.send_if_modified(|current| {
            let changed = *current != next;
            *current = next;
            changed
        });
    }

    fn windows(&self) -> MutexGuard<'_, Windows> {
        self.inner
            .windows
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// Runs one window.
struct PreviewTask {
    controller: LivePreviewController,
    id: PreviewWindowId,
    request: PreviewRequest,
    machine: Machine,
    opened: Instant,
    input: mpsc::UnboundedSender<Input>,
    events: ViewEvents,
}

impl PreviewTask {
    async fn run(
        mut self,
        effects: Vec<Effect>,
        mut inputs: mpsc::UnboundedReceiver<Input>,
        mut connection: watch::Receiver<bool>,
        closed: CancellationToken,
    ) {
        let shutdown = self.controller.inner.spawner.shutdown_token();
        connection.mark_changed();
        self.carry_out(effects);
        loop {
            let now = self.opened.elapsed();
            self.show(now);
            let wake_at = self.machine.wake_at(now).map(|at| self.opened + at);
            let input = tokio::select! {
                biased;
                () = closed.cancelled() => break,
                () = shutdown.cancelled() => break,
                input = inputs.recv() => match input {
                    Some(input) => input,
                    None => break,
                },
                Ok(()) = connection.changed() => {
                    let connected = *connection.borrow_and_update();
                    Input::Machine(Event::Connection { connected })
                }
                () = sleep_until(wake_at) => Input::Machine(Event::Tick),
            };
            self.take(input);
        }
        self.view(ViewCommand::Close);
        if let Some(session) = self.machine.session() {
            // The connection stays held until the computer has answered.
            self.port().end(&self.request.environment_id, session).await;
        }
        drop(connection);
    }

    fn take(&mut self, input: Input) {
        let event = match input {
            Input::Machine(event) => event,
            Input::Linked { request, link } => {
                if !self.machine.expects(request) {
                    return;
                }
                let PreviewLink { entry, terminal } = *link;
                self.controller
                    .change(&self.id, |window| window.terminal = terminal);
                self.view(ViewCommand::Enter(entry));
                Event::Linked { request }
            }
            Input::Command(command) => return self.view(command),
            Input::View(event) => match event {
                ViewEvent::SessionStarted { id } => Event::SessionStarted { id },
                ViewEvent::PageShown => Event::PageShown,
                ViewEvent::Answered { status } => Event::Answered { status },
                ViewEvent::Unreachable => Event::Unreachable,
                ViewEvent::History { back, forward } => {
                    self.controller.change(&self.id, |window| {
                        window.vm.can_go_back = back;
                        window.vm.can_go_forward = forward;
                    });
                    return;
                }
                ViewEvent::OpenInBrowser { url } => return self.port().open_in_browser(&url),
            },
        };
        let effects = self.machine.on(event, self.opened.elapsed());
        self.carry_out(effects);
    }

    fn carry_out(&self, effects: Vec<Effect>) {
        for effect in effects {
            match effect {
                Effect::AskForLink { request, wake } => {
                    let answer = self.port().ask(&self.request, wake);
                    self.answer_with(async move {
                        match answer.await {
                            Ok(link) => Input::Linked {
                                request,
                                link: Box::new(link),
                            },
                            Err(why) => Input::Machine(Event::NoLink { request, why }),
                        }
                    });
                }
                Effect::LoadPage => self.view(ViewCommand::LoadPage),
                Effect::Reload => self.view(ViewCommand::Reload),
                Effect::Renew { session } => {
                    let answer = self.port().renew(&self.request.environment_id, &session);
                    self.answer_with(async move {
                        let outcome = answer.await;
                        Input::Machine(Event::Renewal { session, outcome })
                    });
                }
                Effect::End { session } => {
                    let end = self.port().end(&self.request.environment_id, &session);
                    self.controller.inner.spawner.spawn_tracked(end);
                }
            }
        }
    }

    fn answer_with(&self, answer: impl Future<Output = Input> + Send + 'static) {
        let input = self.input.clone();
        self.controller.inner.spawner.spawn_tracked(async move {
            tokio::select! {
                () = input.closed() => {}
                answer = answer => {
                    let _ = input.send(answer);
                }
            }
        });
    }

    fn show(&self, now: super::machine::Moment) {
        let state = self.machine.state(now);
        let has_words = self.machine.has_words(now);
        self.controller.change(&self.id, |window| {
            window.vm.state = state;
            window.vm.has_words = has_words;
            window.vm.has_terminal = window.terminal.is_some();
        });
    }

    fn view(&self, command: ViewCommand) {
        self.port().view(&self.id, command, &self.events);
    }

    fn port(&self) -> &dyn PreviewPort {
        self.controller.inner.port.as_ref()
    }
}

async fn sleep_until(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
#[path = "controller_tests.rs"]
mod tests;
