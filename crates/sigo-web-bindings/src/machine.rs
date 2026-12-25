//! `TerminalMachine` for JavaScript.

use js_sys::{Object, Reflect, Uint8Array};
use sigo_terminal_machine as engine;
use sigo_terminal_machine::{CellSize, DefaultColors, GridSize, TerminalEvent};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
/** A record to send upstream. `epoch`, `seq` and `takeId` come only from the machine. */
export type TerminalAction =
  | { readonly kind: "mount"; readonly cols: number; readonly rows: number; readonly visible: boolean }
  | { readonly kind: "visibility"; readonly visible: boolean }
  | { readonly kind: "take"; readonly takeId: number; readonly cols: number; readonly rows: number; readonly resume: boolean }
  | { readonly kind: "resize"; readonly epoch: number; readonly seq: number; readonly cols: number; readonly rows: number }
  | { readonly kind: "cell"; readonly width: number; readonly height: number }
  | { readonly kind: "colors"; readonly foreground: number; readonly background: number; readonly cursor: number }
  | { readonly kind: "input"; readonly epoch: number; readonly seq: number; readonly data: Uint8Array<ArrayBuffer> }
  | { readonly kind: "reply"; readonly epoch: number; readonly seq: number; readonly data: Uint8Array<ArrayBuffer> }
  /** Number for the image chunk that is ready; the page adds its bytes. */
  | { readonly kind: "imageChunk"; readonly epoch: number; readonly seq: number }
  | { readonly kind: "unmount" }
  /** Not a record: tell the user that the input just given was not sent. */
  | { readonly kind: "inputRefused" };

/** What the user can do with the pane now. `holder` is the other device in control, when known. */
export type ControlState =
  | { readonly kind: "unmounted" }
  | { readonly kind: "mounting" }
  | { readonly kind: "observing"; readonly holder?: string }
  | { readonly kind: "taking" }
  | { readonly kind: "controlled"; readonly epoch: number };
"#;

/// Outcome of a take, as reported in a control record.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum TakeOutcome {
    None = "none",
    Taken = "taken",
    Conflict = "conflict",
    Unavailable = "unavailable",
}

/// Why the Host daemon ended a mount: `service_lost` for the wire's `core_unavailable` reason,
/// `ended` for every other one.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum UnmountCause {
    ServiceLost = "service_lost",
    Ended = "ended",
}

/// Who holds control, as reported in a control record.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum LeaseOwner {
    None = "none",
    Mine = "self",
    Other = "other",
}

fn object(kind: &str, fields: &[(&str, JsValue)]) -> JsValue {
    let out = Object::new();
    let kind = [("kind", JsValue::from(kind))];
    for (name, value) in kind.iter().chain(fields) {
        // Setting a plain property on a fresh object cannot fail.
        let _ = Reflect::set(&out, &(*name).into(), value);
    }
    out.into()
}

fn bytes(kind: &str, epoch: u32, seq: u32, data: &[u8]) -> JsValue {
    let data = Uint8Array::from(data).into();
    object(
        kind,
        &[("epoch", epoch.into()), ("seq", seq.into()), ("data", data)],
    )
}

fn action(action: engine::TerminalAction) -> JsValue {
    use engine::TerminalAction as Action;
    match action {
        Action::SendMount { grid, visible } => object(
            "mount",
            &[
                ("cols", grid.cols.into()),
                ("rows", grid.rows.into()),
                ("visible", visible.into()),
            ],
        ),
        Action::SendVisibility { visible } => object("visibility", &[("visible", visible.into())]),
        Action::SendTake {
            take_id,
            grid,
            resume,
        } => object(
            "take",
            &[
                ("takeId", take_id.into()),
                ("cols", grid.cols.into()),
                ("rows", grid.rows.into()),
                ("resume", resume.into()),
            ],
        ),
        Action::SendResize { epoch, seq, grid } => object(
            "resize",
            &[
                ("epoch", epoch.into()),
                ("seq", seq.into()),
                ("cols", grid.cols.into()),
                ("rows", grid.rows.into()),
            ],
        ),
        Action::SendCell { cell } => object(
            "cell",
            &[("width", cell.width.into()), ("height", cell.height.into())],
        ),
        Action::SendColors { colors } => object(
            "colors",
            &[
                ("foreground", colors.foreground.into()),
                ("background", colors.background.into()),
                ("cursor", colors.cursor.into()),
            ],
        ),
        Action::SendInput { epoch, seq, data } => bytes("input", epoch, seq, &data),
        Action::SendReply { epoch, seq, data } => bytes("reply", epoch, seq, &data),
        Action::SendImageChunk { epoch, seq } => object(
            "imageChunk",
            &[("epoch", epoch.into()), ("seq", seq.into())],
        ),
        Action::InputRefused => object("inputRefused", &[]),
        Action::SendUnmount => object("unmount", &[]),
    }
}

/// Control, take IDs, epochs and input sequence numbers for one mounted terminal. Each method
/// reports one event and returns the records to send, in order.
#[wasm_bindgen]
#[derive(Default)]
pub struct TerminalMachine {
    inner: engine::TerminalMachine,
}

impl TerminalMachine {
    fn run(&mut self, event: TerminalEvent) -> Vec<JsValue> {
        let actions = self.inner.transition(event);
        actions.into_iter().map(action).collect()
    }
}

#[wasm_bindgen]
impl TerminalMachine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// The pane was opened and measured: its grid, and the cell size in device pixels (0 when
    /// unknown). With `autoTake` it takes control once mounted; without it the pane stays Observing.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn mount(
        &mut self,
        cols: u16,
        rows: u16,
        #[wasm_bindgen(js_name = cellWidth)] width: u16,
        #[wasm_bindgen(js_name = cellHeight)] height: u16,
        visible: bool,
        #[wasm_bindgen(js_name = autoTake)] auto_take: bool,
    ) -> Vec<JsValue> {
        let mut actions = self.run(TerminalEvent::MountRequested {
            grid: GridSize::new(cols, rows),
            // The machine ignores a zero cell size.
            cell: Some(CellSize { width, height }),
            visible,
        });
        if auto_take {
            actions.extend(self.run(TerminalEvent::TakeRequested));
        }
        actions
    }

    /// A new records stream replaced the old one. Resumes control only if this pane held it.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn remount(&mut self) -> Vec<JsValue> {
        self.run(TerminalEvent::Remount)
    }

    /// The records stream ended.
    #[wasm_bindgen(js_name = streamReset, unchecked_return_type = "TerminalAction[]")]
    pub fn stream_reset(&mut self) -> Vec<JsValue> {
        self.run(TerminalEvent::StreamReset)
    }

    /// The Host daemon confirmed the mount.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn mounted(&mut self) -> Vec<JsValue> {
        self.run(TerminalEvent::MountedAck)
    }

    /// The Host daemon ended the mount.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn unmounted(&mut self, cause: UnmountCause) -> Result<Vec<JsValue>, JsError> {
        let cause = match cause {
            UnmountCause::ServiceLost => engine::UnmountCause::ServiceLost,
            UnmountCause::Ended => engine::UnmountCause::Ended,
            UnmountCause::__Invalid => return Err(JsError::new("unknown unmount cause")),
        };
        Ok(self.run(TerminalEvent::Unmounted { cause }))
    }

    /// The user left the terminal.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn leave(&mut self) -> Vec<JsValue> {
        self.run(TerminalEvent::LeaveView)
    }

    /// The pane or its page was shown or hidden.
    #[wasm_bindgen(js_name = setVisible, unchecked_return_type = "TerminalAction[]")]
    pub fn set_visible(&mut self, visible: bool) -> Vec<JsValue> {
        self.run(TerminalEvent::VisibilityChanged { visible })
    }

    /// The user asked for control without typing.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn take(&mut self) -> Vec<JsValue> {
        self.run(TerminalEvent::TakeRequested)
    }

    /// The user typed or pasted. Takes control when Observing.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn input(&mut self, data: Vec<u8>) -> Vec<JsValue> {
        self.run(TerminalEvent::UserInput { data })
    }

    /// Encoded wheel, hover or drag reports. Never takes control.
    #[wasm_bindgen(js_name = pointerInput, unchecked_return_type = "TerminalAction[]")]
    pub fn pointer_input(&mut self, data: Vec<u8>) -> Vec<JsValue> {
        self.run(TerminalEvent::PointerInput { data })
    }

    /// The next chunk of an image upload is ready. Returns nothing without control.
    #[wasm_bindgen(js_name = imageChunkReady, unchecked_return_type = "TerminalAction[]")]
    pub fn image_chunk_ready(&mut self) -> Vec<JsValue> {
        self.run(TerminalEvent::ImageChunkReady)
    }

    /// The local parser answered a program's query. Only a pane in control sends it.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn reply(&mut self, data: Vec<u8>) -> Vec<JsValue> {
        self.run(TerminalEvent::VtReply { data })
    }

    /// The pane was measured: its grid, and the cell size in device pixels (0 when unknown).
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    pub fn resized(
        &mut self,
        cols: u16,
        rows: u16,
        #[wasm_bindgen(js_name = cellWidth)] width: u16,
        #[wasm_bindgen(js_name = cellHeight)] height: u16,
    ) -> Vec<JsValue> {
        self.run(TerminalEvent::GridResized {
            grid: GridSize::new(cols, rows),
            // The machine ignores a zero cell size.
            cell: Some(CellSize { width, height }),
        })
    }

    /// The Host daemon sent a moved record: the PTY has a size this pane did not ask for. It never
    /// resizes the PTY back by itself; the next typing or `take` does.
    #[wasm_bindgen(js_name = ptyMoved, unchecked_return_type = "TerminalAction[]")]
    pub fn pty_moved(&mut self, seq: u32, cols: u16, rows: u16) -> Vec<JsValue> {
        self.run(TerminalEvent::PtyMoved {
            seq,
            grid: GridSize::new(cols, rows),
        })
    }

    /// The colors programs see when they query them, as `0xRRGGBB`.
    #[wasm_bindgen(js_name = setColors, unchecked_return_type = "TerminalAction[]")]
    pub fn set_colors(&mut self, foreground: u32, background: u32, cursor: u32) -> Vec<JsValue> {
        self.run(TerminalEvent::DefaultColorsChanged {
            colors: DefaultColors {
                foreground,
                background,
                cursor,
            },
        })
    }

    /// The Host daemon sent a control record. `cols` and `rows` are the PTY's grid when the record
    /// states it (0 otherwise). `holder` names the other device for owner `other`.
    #[wasm_bindgen(unchecked_return_type = "TerminalAction[]")]
    #[expect(
        clippy::too_many_arguments,
        reason = "JavaScript passes the fields of one control record without building an object"
    )]
    pub fn control(
        &mut self,
        epoch: u32,
        #[wasm_bindgen(js_name = takeId)] take_id: u32,
        take: TakeOutcome,
        cols: u16,
        rows: u16,
        owner: LeaseOwner,
        holder: Option<String>,
    ) -> Result<Vec<JsValue>, JsError> {
        let take = match take {
            TakeOutcome::None => engine::TakeOutcome::None,
            TakeOutcome::Taken => engine::TakeOutcome::Taken,
            TakeOutcome::Conflict => engine::TakeOutcome::Conflict,
            TakeOutcome::Unavailable => engine::TakeOutcome::Unavailable,
            TakeOutcome::__Invalid => return Err(JsError::new("unknown take outcome")),
        };
        let grid = (cols > 0 && rows > 0).then(|| GridSize::new(cols, rows));
        let owner = match owner {
            LeaseOwner::None => engine::LeaseOwner::None,
            LeaseOwner::Mine => engine::LeaseOwner::SelfOwned,
            LeaseOwner::Other => engine::LeaseOwner::Other { holder },
            LeaseOwner::__Invalid => return Err(JsError::new("unknown lease owner")),
        };
        Ok(self.run(TerminalEvent::ControlUpdate {
            epoch,
            take_id,
            take,
            grid,
            owner,
        }))
    }

    #[wasm_bindgen(getter, unchecked_return_type = "ControlState")]
    pub fn state(&self) -> JsValue {
        use engine::ControlState as State;
        match self.inner.state() {
            State::Unmounted => object("unmounted", &[]),
            State::Mounting => object("mounting", &[]),
            State::Observing { other_holder: None } => object("observing", &[]),
            State::Observing {
                other_holder: Some(holder),
            } => object("observing", &[("holder", holder.into())]),
            State::Taking { .. } => object("taking", &[]),
            State::Controlled { epoch } => object("controlled", &[("epoch", (*epoch).into())]),
        }
    }
}
