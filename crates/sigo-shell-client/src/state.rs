//! Desktop shell commands and independent latest-value projections.

use tokio::sync::watch;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WindowCommand {
    Status(String),
    Increment,
    Title(String),
    ReducedMotion(bool),
    External(String),
    Link(String),
    TrayItem(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowState {
    pub window_title: String,
    pub status_label: String,
    pub counter: u32,
    pub reduced_motion: bool,
    pub open_at_login: bool,
    pub last_external_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    Open(String),
    TrayClick(String),
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("Invalid external URL: {0}")]
pub struct InvalidUrl(pub String);

impl WindowState {
    pub fn new(reduced_motion: bool) -> Self {
        Self {
            window_title: String::from("Sigo"),
            status_label: String::from("Workbench ready"),
            counter: 0,
            reduced_motion,
            open_at_login: false,
            last_external_url: String::new(),
        }
    }

    pub fn apply(&mut self, command: WindowCommand) -> Result<Option<Effect>, InvalidUrl> {
        match command {
            WindowCommand::Status(label) => self.status_label = label,
            WindowCommand::Increment => self.counter = self.counter.saturating_add(1),
            WindowCommand::Title(title) => self.window_title = title,
            WindowCommand::ReducedMotion(enabled) => self.reduced_motion = enabled,
            WindowCommand::External(url) => {
                validate_external_url(&url)?;
                self.last_external_url.clone_from(&url);
                return Ok(Some(Effect::Open(url)));
            }
            WindowCommand::Link(url) => {
                validate_link_url(&url)?;
                self.last_external_url.clone_from(&url);
                return Ok(Some(Effect::Open(url)));
            }
            WindowCommand::TrayItem(id) => {
                self.status_label = format!("Tray action: {id}");
                return Ok(Some(Effect::TrayClick(id)));
            }
        }
        Ok(None)
    }
}

pub fn validate_external_url(url: &str) -> Result<(), InvalidUrl> {
    let trimmed = url.trim();
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Ok(())
    } else {
        Err(InvalidUrl(trimmed.to_owned()))
    }
}

pub fn validate_link_url(url: &str) -> Result<(), InvalidUrl> {
    if sigo_terminal_client::is_allowed_link_url(url) {
        Ok(())
    } else {
        Err(InvalidUrl(url.trim().to_owned()))
    }
}

/// Native view types stay at the binding boundary. The client owns publication order and
/// change detection. The diagnostic fields of the input never enter any displayed slice.
pub trait ShellView {
    type Window: Clone + PartialEq;
    type Connection: Clone + PartialEq;
    type Terminal: Clone + PartialEq;
    type Panes: Clone + PartialEq;
    type Tray: Clone + PartialEq;

    fn window(&self) -> &Self::Window;
    fn connection(&self) -> &Self::Connection;
    fn terminal(&self) -> &Self::Terminal;
    fn panes(&self) -> &Self::Panes;
    fn tray(&self) -> Self::Tray;
}

#[derive(Clone)]
pub struct ShellState<S: ShellView> {
    current: watch::Sender<S>,
    window: watch::Sender<S::Window>,
    connection: watch::Sender<S::Connection>,
    terminal: watch::Sender<S::Terminal>,
    panes: watch::Sender<S::Panes>,
    tray: watch::Sender<S::Tray>,
}

fn change<T: Clone + PartialEq>(channel: &watch::Sender<T>, next: &T) {
    channel.send_if_modified(|last| {
        if last == next {
            return false;
        }
        last.clone_from(next);
        true
    });
}

impl<S: ShellView> ShellState<S> {
    pub fn new(initial: S) -> Self {
        Self {
            window: watch::channel(initial.window().clone()).0,
            connection: watch::channel(initial.connection().clone()).0,
            terminal: watch::channel(initial.terminal().clone()).0,
            panes: watch::channel(initial.panes().clone()).0,
            tray: watch::channel(initial.tray()).0,
            current: watch::channel(initial).0,
        }
    }

    pub fn subscribe_window(&self) -> watch::Receiver<S::Window> {
        self.window.subscribe()
    }

    pub fn subscribe_connection(&self) -> watch::Receiver<S::Connection> {
        self.connection.subscribe()
    }

    pub fn subscribe_terminal(&self) -> watch::Receiver<S::Terminal> {
        self.terminal.subscribe()
    }

    pub fn subscribe_panes(&self) -> watch::Receiver<S::Panes> {
        self.panes.subscribe()
    }

    pub fn subscribe_tray(&self) -> watch::Receiver<S::Tray> {
        self.tray.subscribe()
    }

    pub fn tray(&self) -> S::Tray {
        self.tray.borrow().clone()
    }

    pub fn read<R>(&self, project: impl FnOnce(&S) -> R) -> R {
        project(&self.current.borrow())
    }

    /// Serialize a synchronous command with its publication. Never hold the state across IO.
    pub fn update<R>(&self, command: impl FnOnce(&mut S) -> R) -> Option<R> {
        let mut result = None;
        self.current.send_modify(|state| {
            result = Some(command(state));
            change(&self.window, state.window());
            change(&self.connection, state.connection());
            change(&self.terminal, state.terminal());
            change(&self.panes, state.panes());
            change(&self.tray, &state.tray());
        });
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_urls_never_receive_the_clicked_link_exception() {
        let mail = String::from("mailto:test@example.com");
        let mut window = WindowState::new(false);
        assert!(window.apply(WindowCommand::External(mail.clone())).is_err());
        assert!(window.last_external_url.is_empty());
        assert_eq!(
            window.apply(WindowCommand::Link(mail.clone())).unwrap(),
            Some(Effect::Open(mail))
        );
        assert!(
            window
                .apply(WindowCommand::Link("file:///tmp/test".into()))
                .is_err()
        );
    }

    #[test]
    fn counter_saturates_and_updates_leave_other_window_fields_intact() {
        let mut window = WindowState::new(true);
        window.counter = u32::MAX;
        window.apply(WindowCommand::Increment).unwrap();
        assert_eq!(window.counter, u32::MAX);
        assert!(window.reduced_motion);
    }
}
