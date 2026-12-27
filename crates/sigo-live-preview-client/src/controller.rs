//! Live Preview windows (decision 0172, SIGO-1215).
//! One owner serializes every window transition. Tickets and session IDs stay inside it.

use sigo_environment_client::{CorePowerEvent, LivePreviewTerminal, PowerEventStream};
use sigo_types::BoxFuture;
use sigo_types::id::{
    AccountId, AttemptId, BotId, EnvironmentId, PreviewSessionId, PreviewWindowId,
};
use std::sync::Arc;
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::{Effect, Event, LivePreviewState, Machine, Moment, NoLink, PreviewEntry, Renewal};

/// Names a preview, and what its window says about it.
#[derive(Debug, Clone)]
pub struct PreviewRequest {
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub attempt_id: AttemptId,
    pub title: String,
    pub bot: String,
    pub wake: bool,
}

/// A link that was checked, and the terminal behind it.
#[derive(Debug, Clone)]
pub struct PreviewLink {
    pub entry: PreviewEntry,
    pub terminal: Option<LivePreviewTerminal>,
}

/// What a window does to its native view.
#[derive(Debug, Clone)]
pub enum ViewCommand {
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
pub enum ViewEvent {
    SessionStarted { id: PreviewSessionId },
    PageShown,
    Answered { status: u16 },
    Unreachable,
    History { back: bool, forward: bool },
    OpenInBrowser { url: String },
}

pub type ViewEvents = Arc<dyn Fn(ViewEvent) + Send + Sync>;

/// The computers, the native views and the browser.
pub trait PreviewPort: Send + Sync + 'static {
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

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LivePreviewSnapshot {
    pub windows: Vec<LivePreviewWindow>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct History {
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LivePreviewWindow {
    pub id: PreviewWindowId,
    pub title: String,
    pub computer: String,
    pub bot: String,
    pub state: LivePreviewState,
    pub focus_request: u32,
    pub has_words: bool,
    pub history: History,
    pub has_terminal: bool,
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

enum Command {
    Open(PreviewRequest),
    Close(PreviewWindowId),
    AccountChanged(Box<dyn Fn(&EnvironmentId) -> bool + Send>),
    Resume,
    Input(PreviewWindowId, Input),
}

#[derive(Clone)]
struct Address {
    id: PreviewWindowId,
    environment_id: EnvironmentId,
    bot_id: BotId,
    terminal: Option<LivePreviewTerminal>,
    closed: CancellationToken,
}

type Spawn = Arc<dyn Fn(BoxFuture<'static, ()>) + Send + Sync>;

#[derive(Clone)]
pub struct LivePreviewController {
    commands: mpsc::Sender<Command>,
    snapshot: watch::Receiver<LivePreviewSnapshot>,
    addresses: watch::Receiver<Vec<Address>>,
    shutdown: CancellationToken,
    spawn: Spawn,
}

impl LivePreviewController {
    pub fn new(
        port: impl PreviewPort,
        spawn: impl Fn(BoxFuture<'static, ()>) + Send + Sync + 'static,
        shutdown: CancellationToken,
    ) -> (Self, impl Future<Output = ()> + Send + 'static) {
        let (commands, rx) = mpsc::channel(64);
        let (publish, snapshot) = watch::channel(LivePreviewSnapshot::default());
        let (paths, addresses) = watch::channel(Vec::new());
        let spawn: Spawn = Arc::new(spawn);
        let owner = Owner {
            port: Box::new(port),
            spawn: Arc::clone(&spawn),
            commands: commands.downgrade(),
            shutdown: shutdown.clone(),
            publish,
            paths,
            open: Vec::new(),
            opened: 0,
        };
        (
            Self {
                commands,
                snapshot,
                addresses,
                shutdown,
                spawn,
            },
            owner.run(rx),
        )
    }

    pub fn subscribe(&self) -> watch::Receiver<LivePreviewSnapshot> {
        self.snapshot.clone()
    }

    pub fn snapshot(&self) -> LivePreviewSnapshot {
        self.snapshot.borrow().clone()
    }

    fn submit(&self, command: Command) {
        // Repeatable UI requests can be retried. A close must always revoke the window.
        if let Err(mpsc::error::TrySendError::Full(command)) = self.commands.try_send(command) {
            if let Command::Close(id) = command {
                if let Some(address) = self.address(&id) {
                    address.closed.cancel();
                }
            } else {
                tracing::warn!("Live Preview is busy. Try again.");
            }
        }
    }

    pub fn open(&self, request: PreviewRequest) {
        self.submit(Command::Open(request));
    }

    pub fn close(&self, id: &PreviewWindowId) {
        self.submit(Command::Close(id.clone()));
    }

    pub fn try_again(&self, id: &PreviewWindowId) {
        self.submit(Command::Input(id.clone(), Input::Machine(Event::TryAgain)));
    }

    pub fn reload(&self, id: &PreviewWindowId) {
        self.submit(Command::Input(id.clone(), Input::Machine(Event::Reload)));
    }

    pub fn go_back(&self, id: &PreviewWindowId) {
        self.submit(Command::Input(
            id.clone(),
            Input::Command(ViewCommand::Back),
        ));
    }

    pub fn go_forward(&self, id: &PreviewWindowId) {
        self.submit(Command::Input(
            id.clone(),
            Input::Command(ViewCommand::Forward),
        ));
    }

    fn address(&self, id: &PreviewWindowId) -> Option<Address> {
        self.addresses
            .borrow()
            .iter()
            .find(|window| window.id == *id && !window.closed.is_cancelled())
            .cloned()
    }

    pub fn terminal(&self, id: &PreviewWindowId) -> Option<(EnvironmentId, LivePreviewTerminal)> {
        let address = self.address(id)?;
        Some((address.environment_id, address.terminal?))
    }

    pub fn bot(&self, id: &PreviewWindowId) -> Option<(EnvironmentId, BotId)> {
        let address = self.address(id)?;
        Some((address.environment_id, address.bot_id))
    }

    pub fn follow_account<T: Send + Sync + 'static>(
        &self,
        mut account: watch::Receiver<T>,
        identity: impl Fn(&T) -> Option<AccountId> + Send + 'static,
        is_this_computer: impl Fn(&EnvironmentId) -> bool + Clone + Send + 'static,
    ) {
        let mut current = identity(&account.borrow_and_update());
        let commands = self.commands.clone();
        let stop = self.shutdown.clone();
        (self.spawn)(Box::pin(async move {
            loop {
                tokio::select! {
                    () = stop.cancelled() => return,
                    changed = account.changed() => if changed.is_err() { return; }
                }
                let next = identity(&account.borrow_and_update());
                if next != current {
                    current = next;
                    if commands
                        .send(Command::AccountChanged(Box::new(is_this_computer.clone())))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            }
        }));
    }

    #[cfg(test)]
    fn close_remote(&self, local: impl Fn(&EnvironmentId) -> bool + Send + 'static) {
        self.submit(Command::AccountChanged(Box::new(local)));
    }

    pub fn renew_after_sleep(&self, mut power: PowerEventStream) {
        let stop = self.shutdown.clone();
        let commands = self.commands.clone();
        (self.spawn)(Box::pin(async move {
            loop {
                let event = tokio::select! {
                    () = stop.cancelled() => return,
                    event = power.next() => event,
                };
                match event {
                    None => return,
                    Some(CorePowerEvent::Resume) => {
                        if commands.send(Command::Resume).await.is_err() {
                            return;
                        }
                    }
                    Some(_) => {}
                }
            }
        }));
    }
}

struct Owner {
    port: Box<dyn PreviewPort>,
    spawn: Spawn,
    commands: mpsc::WeakSender<Command>,
    shutdown: CancellationToken,
    publish: watch::Sender<LivePreviewSnapshot>,
    paths: watch::Sender<Vec<Address>>,
    open: Vec<Window>,
    opened: u64,
}

struct Window {
    address: Address,
    request: PreviewRequest,
    vm: LivePreviewWindow,
    machine: Machine,
    opened: Instant,
    events: ViewEvents,
    commands: mpsc::WeakSender<Command>,
    connection: watch::Receiver<bool>,
}

impl Owner {
    async fn run(mut self, mut rx: mpsc::Receiver<Command>) {
        loop {
            let deadline = self
                .open
                .iter()
                .filter_map(|window| {
                    window
                        .machine
                        .wake_at(window.opened.elapsed())
                        .map(|at| window.opened + at)
                })
                .min();
            tokio::select! {
                biased;
                () = self.shutdown.cancelled() => break,
                () = sleep_until(deadline) => {
                    for window in &mut self.open {
                        if !window.address.closed.is_cancelled() {
                            window.take(Input::Machine(Event::Tick), self.port.as_ref(), &self.spawn);
                        }
                    }
                }
                command = rx.recv() => match command {
                    Some(command) => self.apply(command),
                    None => break,
                }
            }
            self.settle();
        }
        for window in &self.open {
            window.address.closed.cancel();
        }
        self.settle();
    }

    fn apply(&mut self, command: Command) {
        match command {
            Command::Open(request) => self.open(request),
            Command::Close(id) => {
                if let Some(window) = self.open.iter().find(|window| window.address.id == id) {
                    window.address.closed.cancel();
                }
            }
            Command::AccountChanged(local) => {
                for window in &self.open {
                    if !local(&window.request.environment_id) {
                        window.address.closed.cancel();
                    }
                }
            }
            Command::Resume => {
                for window in &mut self.open {
                    window.take(Input::Machine(Event::Woke), self.port.as_ref(), &self.spawn);
                }
            }
            Command::Input(id, input) => {
                if let Some(window) = self
                    .open
                    .iter_mut()
                    .find(|window| window.address.id == id && !window.address.closed.is_cancelled())
                {
                    window.take(input, self.port.as_ref(), &self.spawn);
                }
            }
        }
    }

    fn open(&mut self, request: PreviewRequest) {
        if let Some(window) = self.open.iter_mut().find(|window| {
            window.request.environment_id == request.environment_id
                && window.request.bot_id == request.bot_id
                && window.request.attempt_id == request.attempt_id
                && !window.address.closed.is_cancelled()
        }) {
            window.vm.focus_request += 1;
            return;
        }
        self.opened += 1;
        let Ok(id) = format!("live-preview-{}", self.opened).parse::<PreviewWindowId>() else {
            return;
        };
        let closed = self.shutdown.child_token();
        let mut connection = self.port.connection(&request.environment_id);
        let (machine, effects) = Machine::open(request.wake, *connection.borrow_and_update());
        let events: ViewEvents = {
            let id = id.clone();
            let commands = self.commands.clone();
            let closed = closed.clone();
            Arc::new(move |event| {
                // Never block AppKit. An overflowing view cannot safely discard a session edge.
                if let Some(sender) = commands.upgrade()
                    && sender
                        .try_send(Command::Input(id.clone(), Input::View(event)))
                        .is_err()
                {
                    closed.cancel();
                }
            })
        };
        let address = Address {
            id: id.clone(),
            environment_id: request.environment_id.clone(),
            bot_id: request.bot_id.clone(),
            terminal: None,
            closed: closed.clone(),
        };
        let vm = LivePreviewWindow {
            id: id.clone(),
            title: request.title.clone(),
            computer: self.port.computer_name(&request.environment_id),
            bot: request.bot.clone(),
            state: machine.state(Moment::ZERO),
            focus_request: 0,
            has_words: false,
            history: History::default(),
            has_terminal: false,
        };
        let commands = self.commands.clone();
        let hold = connection.clone();
        (self.spawn)(Box::pin(async move {
            loop {
                tokio::select! {
                    () = closed.cancelled() => return,
                    changed = connection.changed() => if changed.is_err() { return; }
                }
                let connected = *connection.borrow_and_update();
                let Some(sender) = commands.upgrade() else {
                    return;
                };
                let input = Input::Machine(Event::Connection { connected });
                if sender
                    .send(Command::Input(id.clone(), input))
                    .await
                    .is_err()
                {
                    return;
                }
            }
        }));
        let window = Window {
            request,
            address,
            vm,
            machine,
            opened: Instant::now(),
            events,
            commands: self.commands.clone(),
            connection: hold,
        };
        window.carry_out(effects, self.port.as_ref(), &self.spawn);
        self.open.push(window);
    }

    fn settle(&mut self) {
        self.open.retain_mut(|window| {
            if window.address.closed.is_cancelled() {
                window.view(self.port.as_ref(), ViewCommand::Close);
                if let Some(session) = window.machine.session() {
                    // Keep the connection lease until the Host acknowledges the end.
                    let connection = window.connection.clone();
                    let end = self.port.end(&window.request.environment_id, session);
                    (self.spawn)(Box::pin(async move {
                        end.await;
                        drop(connection);
                    }));
                }
                return false;
            }
            let now = window.opened.elapsed();
            window.vm.state = window.machine.state(now);
            window.vm.has_words = window.machine.has_words(now);
            window.vm.has_terminal = window.address.terminal.is_some();
            true
        });
        self.paths.send_replace(
            self.open
                .iter()
                .map(|window| window.address.clone())
                .collect(),
        );
        let next = LivePreviewSnapshot {
            windows: self.open.iter().map(|window| window.vm.clone()).collect(),
        };
        self.publish.send_if_modified(|current| {
            if *current == next {
                return false;
            }
            *current = next;
            true
        });
    }
}

impl Window {
    fn take(&mut self, input: Input, port: &dyn PreviewPort, spawn: &Spawn) {
        let event = match input {
            Input::Machine(event) => event,
            Input::Linked { request, link } => {
                if !self.machine.expects(request) {
                    return;
                }
                let PreviewLink { entry, terminal } = *link;
                self.address.terminal = terminal;
                self.view(port, ViewCommand::Enter(entry));
                Event::Linked { request }
            }
            Input::Command(command) => return self.view(port, command),
            Input::View(event) => match event {
                ViewEvent::SessionStarted { id } => Event::SessionStarted { id },
                ViewEvent::PageShown => Event::PageShown,
                ViewEvent::Answered { status } => Event::Answered { status },
                ViewEvent::Unreachable => Event::Unreachable,
                ViewEvent::History { back, forward } => {
                    self.vm.history = History {
                        can_go_back: back,
                        can_go_forward: forward,
                    };
                    return;
                }
                ViewEvent::OpenInBrowser { url } => return port.open_in_browser(&url),
            },
        };
        let effects = self.machine.on(event, self.opened.elapsed());
        self.carry_out(effects, port, spawn);
    }

    fn carry_out(&self, effects: Vec<Effect>, port: &dyn PreviewPort, spawn: &Spawn) {
        for effect in effects {
            match effect {
                Effect::AskForLink { request, wake } => {
                    let answer = port.ask(&self.request, wake);
                    self.answer_with(spawn, async move {
                        match answer.await {
                            Ok(link) => Input::Linked {
                                request,
                                link: Box::new(link),
                            },
                            Err(why) => Input::Machine(Event::NoLink { request, why }),
                        }
                    });
                }
                Effect::LoadPage => self.view(port, ViewCommand::LoadPage),
                Effect::Reload => self.view(port, ViewCommand::Reload),
                Effect::Renew { session } => {
                    let answer = port.renew(&self.request.environment_id, &session);
                    self.answer_with(spawn, async move {
                        let outcome = answer.await;
                        Input::Machine(Event::Renewal { session, outcome })
                    });
                }
                Effect::End { session } => {
                    (spawn)(port.end(&self.request.environment_id, &session));
                }
            }
        }
    }

    fn answer_with(&self, spawn: &Spawn, answer: impl Future<Output = Input> + Send + 'static) {
        let commands = self.commands.clone();
        let id = self.address.id.clone();
        let closed = self.address.closed.clone();
        (spawn)(Box::pin(async move {
            tokio::select! {
                () = closed.cancelled() => {}
                answer = answer => {
                    if let Some(sender) = commands.upgrade() {
                        let _ = sender.send(Command::Input(id, answer)).await;
                    }
                }
            }
        }));
    }

    fn view(&self, port: &dyn PreviewPort, command: ViewCommand) {
        port.view(&self.address.id, command, &self.events);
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
