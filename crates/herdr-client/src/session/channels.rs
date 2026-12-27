use super::{
    CONTROL_CHANNEL, CoreError, CoreEventNotification, CoreSessionError, CoreSessionErrorCode,
    CoreSessionErrorStage, Display, DriverCmd, DriverCommands, EventSnapshot, FrameKind, Grid,
    StreamReceiver, Terminal, encode_facts_payload, encode_resize_payload,
    encode_size_control_payload,
};

/// Decoded inbound frame on a `terminal.attach` channel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AttachFrame {
    Data(Vec<u8>),
    Resize(Grid),
    SizeControl { grid: Grid, active: bool },
}

/// Multiplexed `events.subscribe` stream handle (works in both framed and plain modes).
pub struct CoreEventSubscription {
    pub(super) channel: Option<u32>,
    pub(super) initial: EventSnapshot,
    pub(super) rx: StreamReceiver<CoreEventNotification>,
    pub(super) cmd_tx: DriverCommands,
    pub(super) closed: bool,
}

impl CoreEventSubscription {
    pub fn channel(&self) -> Option<u32> {
        self.channel
    }

    pub fn initial(&self) -> &EventSnapshot {
        &self.initial
    }

    /// Receive the next decoded notification, or `None` when the subscription closes cleanly.
    pub async fn next_event(&mut self) -> Option<Result<CoreEventNotification, CoreError>> {
        let item = self.rx.recv().await;
        if item.is_none() {
            self.closed = true;
        }
        item
    }

    /// Proactively close this event subscription (sending `CLOSE` on framed channels).
    pub fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        let _ = self.cmd_tx.send(DriverCmd::CloseEventChannel {
            channel: self.channel.unwrap_or(CONTROL_CHANNEL),
        });
    }
}

impl Drop for CoreEventSubscription {
    fn drop(&mut self) {
        self.close();
    }
}

/// Frame features `herdr-core` negotiated for one `terminal.attach` channel.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AttachFeatures {
    /// Core sends `RESIZE` frames when the PTY grid changes.
    pub resize_notifications: bool,
    /// Core accepts `SIZE_CONTROL` frames from this viewer.
    pub size_control: bool,
    /// Core accepts `AUTOMATIC_INPUT` frames for terminal-generated replies.
    pub automatic_input: bool,
}

impl AttachFeatures {
    fn automatic_input_kind(self) -> FrameKind {
        if self.automatic_input {
            FrameKind::AutomaticInput
        } else {
            FrameKind::Data
        }
    }
}

/// Lightweight cloneable writer half of a `CoreTerminalChannel` (`send_input`, `send_resize`,
/// `send_facts`, `close`), allowing a background task to drain inbound frames and return byte
/// credits independently.
#[derive(Clone)]
pub struct CoreTerminalWriter {
    channel: u32,
    features: AttachFeatures,
    cmd_tx: DriverCommands,
}

impl CoreTerminalWriter {
    pub fn channel(&self) -> u32 {
        self.channel
    }

    pub fn size_control(&self) -> bool {
        self.features.size_control
    }

    pub fn send_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Data, data.to_vec())
    }

    pub fn send_automatic_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(self.features.automatic_input_kind(), data.to_vec())
    }

    pub fn send_resize(&self, grid: Grid) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Resize, encode_resize_payload(grid).to_vec())
    }

    pub fn send_size_control(&self, grid: Grid, active: bool) -> Result<(), CoreError> {
        self.send_raw_frame(
            FrameKind::SizeControl,
            encode_size_control_payload(grid, active).to_vec(),
        )
    }

    pub fn send_facts(&self, display: &Display) -> Result<(), CoreError> {
        let payload = encode_facts_payload(display)?;
        self.send_raw_frame(FrameKind::Facts, payload)
    }

    pub fn close(&self) {
        let _ = self.cmd_tx.send(DriverCmd::CloseAttachChannel {
            channel: self.channel,
        });
    }

    fn send_raw_frame(&self, kind: FrameKind, payload: Vec<u8>) -> Result<(), CoreError> {
        self.cmd_tx.send(DriverCmd::SendAttachFrame {
            channel: self.channel,
            kind,
            payload,
        })
    }
}

/// Live `terminal.attach` framed channel handle.
pub struct CoreTerminalChannel {
    pub(super) channel: u32,
    pub(super) terminal: Terminal,
    pub(super) features: AttachFeatures,
    pub(super) rx: StreamReceiver<AttachFrame>,
    pub(super) cmd_tx: DriverCommands,
    pub(super) closed: bool,
}

impl CoreTerminalChannel {
    pub fn channel(&self) -> u32 {
        self.channel
    }

    pub fn terminal(&self) -> &Terminal {
        &self.terminal
    }

    pub fn features(&self) -> AttachFeatures {
        self.features
    }

    pub fn resize_notifications(&self) -> bool {
        self.features.resize_notifications
    }

    pub fn size_control(&self) -> bool {
        self.features.size_control
    }

    pub fn automatic_input(&self) -> bool {
        self.features.automatic_input
    }

    /// Returns a cloneable writer handle for sending input/resize/facts while another task drains
    /// inbound frames and returns byte credits.
    pub fn writer(&self) -> CoreTerminalWriter {
        CoreTerminalWriter {
            channel: self.channel,
            features: self.features,
            cmd_tx: self.cmd_tx.clone(),
        }
    }

    /// Receive the next `DATA`, `RESIZE`, or `SIZE_CONTROL` frame, or `None` on peer close.
    pub async fn next_frame(&mut self) -> Option<Result<AttachFrame, CoreError>> {
        let item = self.rx.recv().await;
        if item.is_none() {
            self.closed = true;
        }
        item
    }

    /// Non-blocking drain of any already-buffered inbound frames (used during planned handoff).
    pub fn try_next_frame(&mut self) -> Option<Result<AttachFrame, CoreError>> {
        self.rx.try_recv().ok()
    }

    /// Send raw interactive input bytes (`DATA` frame).
    pub fn send_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Data, data.to_vec())
    }

    /// Send terminal-generated query reply (`AUTOMATIC_INPUT` when supported, else `DATA`).
    pub fn send_automatic_input(&self, data: &[u8]) -> Result<(), CoreError> {
        self.send_raw_frame(self.features.automatic_input_kind(), data.to_vec())
    }

    /// Send a 4-byte LE `RESIZE` frame.
    pub fn send_resize(&self, grid: Grid) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Resize, encode_resize_payload(grid).to_vec())
    }

    /// Send a 5-byte LE `SIZE_CONTROL` frame.
    pub fn send_size_control(&self, grid: Grid, active: bool) -> Result<(), CoreError> {
        self.send_raw_frame(
            FrameKind::SizeControl,
            encode_size_control_payload(grid, active).to_vec(),
        )
    }

    /// Send a `FOCUS` frame.
    pub fn send_focus(&self) -> Result<(), CoreError> {
        self.send_raw_frame(FrameKind::Focus, Vec::new())
    }

    /// Send a viewer `FACTS` JSON frame.
    pub fn send_facts(&self, display: &Display) -> Result<(), CoreError> {
        let payload = encode_facts_payload(display)?;
        self.send_raw_frame(FrameKind::Facts, payload)
    }

    /// Return consumed PTY byte credits (`CREDIT` frame) to `herdr-core`.
    pub fn return_credit(&self, bytes: u32) -> Result<(), CoreError> {
        if bytes == 0 {
            return Ok(());
        }
        self.cmd_tx.send(DriverCmd::ReturnAttachCredit {
            channel: self.channel,
            bytes,
        })
    }

    fn send_raw_frame(&self, kind: FrameKind, payload: Vec<u8>) -> Result<(), CoreError> {
        if self.closed {
            return Err(CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Stream,
                CoreSessionErrorCode::Closed,
                "Core attach channel is closed.",
            )));
        }
        self.cmd_tx.send(DriverCmd::SendAttachFrame {
            channel: self.channel,
            kind,
            payload,
        })
    }

    /// Proactively close this attach channel (sending `CLOSE` and discarding trailing frames until echoed).
    pub fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        let _ = self.cmd_tx.send(DriverCmd::CloseAttachChannel {
            channel: self.channel,
        });
    }
}

impl Drop for CoreTerminalChannel {
    fn drop(&mut self) {
        self.close();
    }
}

/// Description of an existing framed attach channel adopted across a daemon restart.
#[derive(Clone, Debug)]
pub struct AdoptedAttachSpec {
    pub channel: u32,
    pub terminal: Terminal,
    pub features: AttachFeatures,
}
