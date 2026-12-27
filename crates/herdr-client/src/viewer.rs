//! High-level terminal viewer wrapping `CoreTerminalChannel` with automatic byte-credit return
//! and `terminal.get` size-polling fallback for older/remote cores without resize notifications.

use crate::error::CoreError;
use crate::framing::Grid;
use crate::session::{AttachFrame, CoreSession, CoreTerminalChannel};
use crate::types::{Display, Terminal, TerminalAttachParams};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::task::JoinSet;

pub const DEFAULT_GRID_POLL_INITIAL: Duration = Duration::from_secs(1);
pub const DEFAULT_GRID_POLL_MAX: Duration = Duration::from_secs(3);

/// The last thing in a paint, but for its `h` or `l`: a mode that no program in the terminal sets.
/// The core draws cells and never passes on what a program wrote, so no text can hold it.
const PAINT_END: &[u8] = b"\x1b[?9001";
/// How long a core without [`PAINT_END`] is silent after a paint.
const PAINT_QUIET: Duration = Duration::from_millis(200);

/// Whether `bytes` end with the place of the cursor and nothing drawn after it. The core gives that
/// place after the last row, and starts the first row by going home (`ESC [ H`).
fn ends_like_a_paint(bytes: &[u8]) -> bool {
    let mut rest = bytes;
    while let Some(start) = rest.iter().rposition(|&byte| byte == 0x1b) {
        let Some([b'[', params @ .., last]) = rest.get(start + 1..) else {
            return false;
        };
        let is_plain = params.iter().all(|byte| matches!(byte, b'0'..=b'?'));
        if !is_plain || !(0x40..=0x7e).contains(last) {
            return false;
        }
        if *last == b'H' {
            return params.contains(&b';');
        }
        rest = rest.get(..start).unwrap_or_default();
    }
    false
}

/// Events produced by a `TerminalViewer`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ViewerEvent {
    Resize(Grid),
    Data(Vec<u8>),
}

/// Configuration for `TerminalViewer::observe` / `TerminalViewer::open_active`.
#[derive(Clone, Debug)]
pub struct ViewerOptions {
    /// The size an active viewer gives the PTY.
    pub initial_grid: Grid,
    pub history: Option<u64>,
    pub display: Option<Display>,
    pub attach_timeout: Option<Duration>,
    /// Initial `terminal.get` polling interval for legacy/remote cores without resize notifications.
    pub poll_initial_interval: Duration,
    /// Maximum exponential-backoff polling interval while dimensions stay unchanged.
    pub poll_max_interval: Duration,
}

impl Default for ViewerOptions {
    fn default() -> Self {
        Self {
            initial_grid: Grid { cols: 80, rows: 24 },
            history: None,
            display: None,
            attach_timeout: None,
            poll_initial_interval: DEFAULT_GRID_POLL_INITIAL,
            poll_max_interval: DEFAULT_GRID_POLL_MAX,
        }
    }
}

/// Observing or active terminal stream with automatic `CREDIT` return and size-polling fallback.
pub struct TerminalViewer {
    channel: CoreTerminalChannel,
    pending_resize: Option<Grid>,
    poll_rx: Option<mpsc::Receiver<Grid>>,
    poll_set: Option<JoinSet<()>>,
    has_grid: bool,
    active: bool,
}

impl TerminalViewer {
    /// Open a passive observing stream. It names no size and never controls it, whatever the core
    /// supports, so it cannot move the PTY (ADR-0095); `options.initial_grid` is not used.
    ///
    /// When core reports `!resize_notifications && !size_control`, spawns a `terminal.get` size
    /// poller (exponential backoff from `poll_initial_interval` to `poll_max_interval`, resetting
    /// on change) to emit synthetic `ViewerEvent::Resize` events.
    pub async fn observe(
        session: &CoreSession,
        address: impl Into<String>,
        options: ViewerOptions,
    ) -> Result<Self, CoreError> {
        let address = address.into();
        let params = TerminalAttachParams {
            caller: None,
            cols: 0,
            display: options.display,
            history: options.history,
            observe: Some(true),
            resize_notifications: Some(true),
            resumed: None,
            rows: 0,
            terminal: address.clone(),
            size_control: None,
        };
        let channel = session
            .attach_terminal(params, options.attach_timeout)
            .await?;

        let tracks_grid = !channel.resize_notifications() && !channel.size_control();
        let attached_grid = if channel.terminal().cols > 0 && channel.terminal().rows > 0 {
            Some(Grid {
                cols: channel.terminal().cols,
                rows: channel.terminal().rows,
            })
        } else {
            None
        };

        let (pending_resize, poll_rx, poll_set, has_grid) = if tracks_grid {
            // A slow viewer pauses its own poller until it consumes the pending grid.
            let (tx, rx) = mpsc::channel(1);
            let poll_session = session.clone();
            let initial_grid = attached_grid;
            let initial_interval = options.poll_initial_interval.max(Duration::from_millis(1));
            let max_interval = options.poll_max_interval.max(initial_interval);
            let mut set = JoinSet::new();
            set.spawn(async move {
                poll_terminal_grid_loop(
                    poll_session,
                    address,
                    initial_grid,
                    initial_interval,
                    max_interval,
                    tx,
                )
                .await;
            });
            (attached_grid, Some(rx), Some(set), attached_grid.is_some())
        } else {
            (None, None, None, false)
        };

        Ok(Self {
            channel,
            pending_resize,
            poll_rx,
            poll_set,
            has_grid,
            active: false,
        })
    }

    /// Open an active (takeover) stream owning PTY dimensions and keyboard input.
    pub async fn open_active(
        session: &CoreSession,
        address: impl Into<String>,
        options: ViewerOptions,
    ) -> Result<Self, CoreError> {
        let address = address.into();
        let size_control = session.supports_size_control();
        let params = TerminalAttachParams {
            caller: None,
            cols: options.initial_grid.cols,
            display: options.display,
            history: options.history,
            observe: Some(false),
            resize_notifications: Some(false),
            resumed: if size_control { Some(true) } else { None },
            rows: options.initial_grid.rows,
            terminal: address,
            size_control: if size_control { Some(true) } else { None },
        };
        let channel = session
            .attach_terminal(params, options.attach_timeout)
            .await?;
        Ok(Self {
            channel,
            pending_resize: None,
            poll_rx: None,
            poll_set: None,
            has_grid: true,
            active: true,
        })
    }

    pub fn channel(&self) -> &CoreTerminalChannel {
        &self.channel
    }

    pub fn terminal(&self) -> &Terminal {
        self.channel.terminal()
    }

    pub fn is_polling_size(&self) -> bool {
        self.poll_rx.is_some()
    }

    pub fn send_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.channel.send_input(data)
    }

    pub fn send_automatic_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.channel.send_automatic_input(data)
    }

    pub fn send_resize(&self, grid: Grid) -> Result<(), CoreError> {
        self.channel.send_resize(grid)
    }

    pub fn send_facts(&self, display: &Display) -> Result<(), CoreError> {
        self.channel.send_facts(display)
    }

    /// Pull the next merged viewer event (`Resize` or `Data`), automatically returning byte
    /// credits to `herdr-core` for every consumed `Data` chunk.
    pub async fn next_event(&mut self) -> Option<Result<ViewerEvent, CoreError>> {
        if let Some(grid) = self.pending_resize.take() {
            return Some(Ok(ViewerEvent::Resize(grid)));
        }

        loop {
            if let Some(poll_rx) = self.poll_rx.as_mut() {
                tokio::select! {
                    biased;
                    polled = poll_rx.recv() => {
                        if let Some(grid) = polled {
                            self.has_grid = true;
                            return Some(Ok(ViewerEvent::Resize(grid)));
                        }
                        self.poll_rx = None;
                    }
                    frame = self.channel.next_frame() => {
                        if let Some(ev) = self.process_attach_frame(frame) {
                            return Some(ev);
                        }
                        return None;
                    }
                }
            } else {
                let frame = self.channel.next_frame().await;
                return self.process_attach_frame(frame);
            }
        }
    }

    /// The bytes that draw the whole screen, which is what a new viewer gets first.
    ///
    /// The core sends them in several pieces. A part is never returned: this waits for the rest, so
    /// a caller sets a limit. `None` when the stream ends before.
    pub async fn first_paint(&mut self) -> Option<Vec<u8>> {
        let mut paint = Vec::new();
        loop {
            let event = if ends_like_a_paint(&paint) {
                match tokio::time::timeout(PAINT_QUIET, self.next_event()).await {
                    Ok(event) => event,
                    // A core that does not write the mark.
                    Err(_) => return Some(paint),
                }
            } else {
                self.next_event().await
            };
            match event?.ok()? {
                // A paint in the new size replaces the one that has started.
                ViewerEvent::Resize(_) => paint.clear(),
                ViewerEvent::Data(piece) => {
                    let seen = paint.len().saturating_sub(PAINT_END.len());
                    paint.extend_from_slice(&piece);
                    let new = paint.get(seen..).unwrap_or_default();
                    let mark = new.windows(PAINT_END.len()).position(|at| at == PAINT_END);
                    if let Some(at) = mark {
                        // What follows is drawn onto it later.
                        paint.truncate(seen + at);
                        return Some(paint);
                    }
                }
            }
        }
    }

    fn process_attach_frame(
        &mut self,
        frame: Option<Result<AttachFrame, CoreError>>,
    ) -> Option<Result<ViewerEvent, CoreError>> {
        match frame? {
            Ok(AttachFrame::Resize(grid) | AttachFrame::SizeControl { grid, .. }) => {
                self.has_grid = true;
                Some(Ok(ViewerEvent::Resize(grid)))
            }
            Ok(AttachFrame::Data(data)) => {
                let bytes = u32::try_from(data.len()).unwrap_or(u32::MAX);
                if bytes > 0 {
                    let _ = self.channel.return_credit(bytes);
                }
                if !self.active && !self.has_grid {
                    // Legacy safety: keep returning data even if a mock omits initial grid,
                    // while normal real-core streams always send initial grid first.
                    self.has_grid = true;
                }
                Some(Ok(ViewerEvent::Data(data)))
            }
            Err(err) => Some(Err(err)),
        }
    }

    pub fn close(&mut self) {
        if let Some(mut set) = self.poll_set.take() {
            set.abort_all();
        }
        self.poll_rx = None;
        self.channel.close();
    }
}

impl Drop for TerminalViewer {
    fn drop(&mut self) {
        self.close();
    }
}

async fn poll_terminal_grid_loop(
    session: CoreSession,
    address: String,
    mut last_grid: Option<Grid>,
    initial_interval: Duration,
    max_interval: Duration,
    tx: mpsc::Sender<Grid>,
) {
    let mut delay = initial_interval;
    while !tx.is_closed() && session.is_open() {
        tokio::time::sleep(delay).await;
        if tx.is_closed() || !session.is_open() {
            break;
        }
        match session.terminal_get(&address).await {
            Ok(term) if term.cols > 0 && term.rows > 0 => {
                let grid = Grid {
                    cols: term.cols,
                    rows: term.rows,
                };
                if last_grid == Some(grid) {
                    delay = (delay * 2).min(max_interval);
                } else {
                    last_grid = Some(grid);
                    delay = initial_interval;
                    if tx.send(grid).await.is_err() {
                        break;
                    }
                }
            }
            _ => {
                delay = (delay * 2).min(max_interval);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_paint_ends_with_the_place_of_the_cursor() {
        for whole in ["\x1b[Hhi\x1b[2;3H", "\x1b[Hhi\x1b[2;3H\x1b[0m\x1b[?25l"] {
            assert!(ends_like_a_paint(whole.as_bytes()), "{whole:?}");
        }
        for part in [
            "",
            "\x1b[2J\x1b[H",
            "\x1b[Hhi",
            "\x1b[Hhi\x1b[2;3",
            "\x1b[Hhi\x1b[0m",
            "\x1b[Hhi\x1b[2;3Hmore",
        ] {
            assert!(!ends_like_a_paint(part.as_bytes()), "{part:?}");
        }
    }
}
