//! Binary terminal records wire format (revision 10, ADR-0028).
//!
//! Record wire layout: `[length: u32 LE][type: u8][fields...]`, where `length = 1 + fields.len()`.
//! All integers are little-endian. Strings (`str16`) are `[byte_len: u16 LE][utf8...]`.
//! Decoding is strict: any framing error puts `RecordDecoder` into a permanent failed state.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Terminal record-set revision announced in downstream `hello`. Peers must match it exactly.
/// Changing it also raises `SUPPORTED_PROTOCOL_VERSIONS` in `sigo-protocol`, so a mismatched peer
/// stops at the Environment hello with its update action (ADR-0095).
pub const TERMINAL_RECORDS_VERSION: u16 = 10;

pub const MAX_TERMINAL_OUTPUT_CHUNK_BYTES: usize = 64 * 1024;
pub const MAX_TERMINAL_INPUT_CHUNK_BYTES: usize = 64 * 1024;
pub const MAX_TERMINAL_REPLY_BYTES: usize = 4 * 1024;
pub const MAX_TERMINAL_RECORD_BYTES: usize = 64 * 1024 + 64;
pub const MAX_STRING_BYTES: usize = 1024;
pub const MAX_TERMINAL_UPLOAD_PATH_BYTES: usize = 4096;
pub const MAX_TERMINAL_IMAGE_BYTES: u32 = 8 * 1024 * 1024;
pub const TERMINAL_IMAGE_CHUNK_BYTES: usize = 32 * 1024;
pub const MAX_RECORD_VIEWERS: usize = 32;
pub const NULL_NAME: u16 = 0xffff;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
/// [`MAX_SAFE_INTEGER`] as an integer, for bounds checks before an exact `u64`-to-`f64` conversion.
const MAX_SAFE_INTEGER_U64: u64 = 9_007_199_254_740_991;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordFailureCode {
    Truncated,
    TooLarge,
    UnknownType,
    OutOfRange,
}

impl RecordFailureCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Truncated => "truncated",
            Self::TooLarge => "too_large",
            Self::UnknownType => "unknown_type",
            Self::OutOfRange => "out_of_range",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("Terminal record {}: {detail}", code.as_str())]
pub struct TerminalRecordError {
    pub code: RecordFailureCode,
    pub detail: String,
}

impl TerminalRecordError {
    pub fn new(code: RecordFailureCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }

    pub fn truncated(detail: impl Into<String>) -> Self {
        Self::new(RecordFailureCode::Truncated, detail)
    }

    pub fn too_large(detail: impl Into<String>) -> Self {
        Self::new(RecordFailureCode::TooLarge, detail)
    }

    pub fn unknown_type(detail: impl Into<String>) -> Self {
        Self::new(RecordFailureCode::UnknownType, detail)
    }

    pub fn out_of_range(detail: impl Into<String>) -> Self {
        Self::new(RecordFailureCode::OutOfRange, detail)
    }
}

mod validation;
use validation::{
    check_bytes, check_cell, check_colors, check_control_grid, check_cursor, check_grid,
    check_holder_name, check_id, check_reference, is_valid_upload_name,
};
mod writer;
use writer::RecordWriter;
mod upstream;
pub use upstream::{encode_upstream, encode_upstream_into};
mod downstream;
pub use downstream::{
    encode_downstream, encode_downstream_into, encode_downstream_output_slices_into,
};
mod reader;
use reader::{FieldReader, unknown_code};
mod decoder;
pub use decoder::{RecordDecoder, decode_downstream, decode_upstream};

mod terminal_reference;
pub use terminal_reference::TerminalReference;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalGrid {
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalResumeCursor {
    pub id: String,
    pub offset: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ControlHolder {
    Computer,
    Device { name: Option<String> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TerminalImageType {
    #[serde(rename = "image/png")]
    Png,
    #[serde(rename = "image/jpeg")]
    Jpeg,
    #[serde(rename = "image/gif")]
    Gif,
    #[serde(rename = "image/webp")]
    Webp,
}

impl TerminalImageType {
    const ALL: [Self; 4] = [Self::Png, Self::Jpeg, Self::Gif, Self::Webp];

    fn code(self) -> u8 {
        match self {
            Self::Png => 1,
            Self::Jpeg => 2,
            Self::Gif => 3,
            Self::Webp => 4,
        }
    }

    fn from_code(code: u8) -> Result<Self, TerminalRecordError> {
        let idx = code
            .checked_sub(1)
            .ok_or_else(|| TerminalRecordError::out_of_range("image type"))?;
        Self::ALL
            .get(usize::from(idx))
            .copied()
            .ok_or_else(|| TerminalRecordError::out_of_range("image type"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnmountReason {
    Unmounted,
    TerminalUnavailable,
    TerminalEnded,
    CoreUnavailable,
    Denied,
    Limit,
}

impl UnmountReason {
    const ALL: [Self; 6] = [
        Self::Unmounted,
        Self::TerminalUnavailable,
        Self::TerminalEnded,
        Self::CoreUnavailable,
        Self::Denied,
        Self::Limit,
    ];

    fn code(self) -> u8 {
        match self {
            Self::Unmounted => 1,
            Self::TerminalUnavailable => 2,
            Self::TerminalEnded => 3,
            Self::CoreUnavailable => 4,
            Self::Denied => 5,
            Self::Limit => 6,
        }
    }

    fn from_code(code: u8) -> Result<Self, TerminalRecordError> {
        let idx = code
            .checked_sub(1)
            .ok_or_else(|| TerminalRecordError::out_of_range("unmount reason"))?;
        Self::ALL
            .get(usize::from(idx))
            .copied()
            .ok_or_else(|| TerminalRecordError::out_of_range("unmount reason"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelEndReason {
    SessionEnded,
    AccessRevoked,
    CoreChanged,
    Shutdown,
    ProtocolError,
    Backlog,
}

impl ChannelEndReason {
    const ALL: [Self; 6] = [
        Self::SessionEnded,
        Self::AccessRevoked,
        Self::CoreChanged,
        Self::Shutdown,
        Self::ProtocolError,
        Self::Backlog,
    ];

    fn code(self) -> u8 {
        match self {
            Self::SessionEnded => 1,
            Self::AccessRevoked => 2,
            Self::CoreChanged => 3,
            Self::Shutdown => 4,
            Self::ProtocolError => 5,
            Self::Backlog => 6,
        }
    }

    fn from_code(code: u8) -> Result<Self, TerminalRecordError> {
        let idx = code
            .checked_sub(1)
            .ok_or_else(|| TerminalRecordError::out_of_range("end reason"))?;
        Self::ALL
            .get(usize::from(idx))
            .copied()
            .ok_or_else(|| TerminalRecordError::out_of_range("end reason"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TakeResult {
    None,
    Taken,
    Conflict,
    Unavailable,
}

impl TakeResult {
    const ALL: [Self; 4] = [Self::None, Self::Taken, Self::Conflict, Self::Unavailable];

    fn code(self) -> u8 {
        match self {
            Self::None => 0,
            Self::Taken => 1,
            Self::Conflict => 2,
            Self::Unavailable => 3,
        }
    }

    fn from_code(code: u8) -> Result<Self, TerminalRecordError> {
        Self::ALL
            .get(usize::from(code))
            .copied()
            .ok_or_else(|| TerminalRecordError::out_of_range("take result"))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlOwner {
    None,
    SelfOwned,
    Other {
        holder: ControlHolder,
        /// The holder is another running client of the viewer's own device, such as a second tab
        /// of the same browser. The Host daemon knows it from the devices it authenticated.
        same_device: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PasteResult {
    Done,
    Rejected,
    Unsupported,
    Invalid,
    Failed,
    PathInvalid,
}

impl PasteResult {
    const ALL: [Self; 6] = [
        Self::Done,
        Self::Rejected,
        Self::Unsupported,
        Self::Invalid,
        Self::Failed,
        Self::PathInvalid,
    ];

    fn code(self) -> u8 {
        match self {
            Self::Done => 1,
            Self::Rejected => 2,
            Self::Unsupported => 3,
            Self::Invalid => 4,
            Self::Failed => 5,
            Self::PathInvalid => 6,
        }
    }

    fn from_code(code: u8) -> Result<Self, TerminalRecordError> {
        let idx = code
            .checked_sub(1)
            .ok_or_else(|| TerminalRecordError::out_of_range("paste result"))?;
        Self::ALL
            .get(usize::from(idx))
            .copied()
            .ok_or_else(|| TerminalRecordError::out_of_range("paste result"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InputRejection {
    StaleEpoch,
    NotHeld,
    Unavailable,
    Unmounted,
    OutcomeUnknown,
}

impl InputRejection {
    const ALL: [Self; 5] = [
        Self::StaleEpoch,
        Self::NotHeld,
        Self::Unavailable,
        Self::Unmounted,
        Self::OutcomeUnknown,
    ];

    fn code(self) -> u8 {
        match self {
            Self::StaleEpoch => 1,
            Self::NotHeld => 2,
            Self::Unavailable => 3,
            Self::Unmounted => 4,
            Self::OutcomeUnknown => 5,
        }
    }

    fn from_code(code: u8) -> Result<Self, TerminalRecordError> {
        let idx = code
            .checked_sub(1)
            .ok_or_else(|| TerminalRecordError::out_of_range("input receipt"))?;
        Self::ALL
            .get(usize::from(idx))
            .copied()
            .ok_or_else(|| TerminalRecordError::out_of_range("input receipt"))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum InputReceiptResult {
    Accepted { written_at: Option<f64> },
    Rejected { reason: InputRejection },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileUploadStatus {
    Progress { received: u32 },
    Done { path: String },
    Rejected,
    Failed,
    Unsupported,
}

/// One running client of an authenticated caller: a Desktop process, a browser page, a Mobile app
/// process or a CLI attach. The client picks it at random and keeps it only in memory. It tells the
/// clients of one device apart, so it means nothing without the caller's identity and proves none.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClientInstanceId(pub [u8; 16]);

impl std::fmt::Debug for ClientInstanceId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:032x}", u128::from_be_bytes(self.0))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MountMode {
    Standard,
    /// Continue from the cursor, or start a stream that can be resumed later.
    Resume(Option<TerminalResumeCursor>),
}

/// Upstream record sent from Client -> Host daemon (`0x01..=0x11`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpstreamRecord {
    Mount {
        mount_id: u32,
        client: ClientInstanceId,
        visible: bool,
        screen_only: bool,
        reference: TerminalReference,
        /// The grid that the client measured. It asks for no control: only a take or a resize
        /// changes the PTY's size (ADR-0095).
        grid: TerminalGrid,
        mode: MountMode,
    },
    Unmount {
        mount_id: u32,
    },
    Visibility {
        mount_id: u32,
        visible: bool,
    },
    Take {
        mount_id: u32,
        take_id: u32,
        cols: u16,
        rows: u16,
        resume: bool,
    },
    Resize {
        mount_id: u32,
        epoch: u32,
        /// Counts this mount's resizes since its last take, from 1.
        seq: u32,
        cols: u16,
        rows: u16,
    },
    Input {
        mount_id: u32,
        epoch: u32,
        seq: u32,
        data: Vec<u8>,
        trace: bool,
    },
    Image {
        mount_id: u32,
        paste_id: u32,
        epoch: u32,
        seq: u32,
        image_type: TerminalImageType,
        total: u32,
        offset: u32,
        last: bool,
        bracketed: bool,
        data: Vec<u8>,
    },
    PasteCancel {
        mount_id: u32,
        paste_id: u32,
    },
    Budget {
        bytes_per_second: u32,
    },
    Cell {
        mount_id: u32,
        width: u16,
        height: u16,
    },
    Reply {
        mount_id: u32,
        epoch: u32,
        seq: u32,
        data: Vec<u8>,
    },
    FileUpload {
        mount_id: u32,
        paste_id: u32,
        epoch: u32,
        total: u32,
        offset: u32,
        name: String,
        data: Vec<u8>,
    },
    Colors {
        mount_id: u32,
        fg: u32,
        bg: u32,
        cursor: u32,
    },
}

/// Downstream record sent from Host daemon -> Client (`0x41..=0x4d`).
#[derive(Debug, Clone, PartialEq)]
pub enum DownstreamRecord {
    Hello {
        version: u16,
        max_record_bytes: u32,
    },
    Mounted {
        mount_id: u32,
    },
    Unmounted {
        mount_id: u32,
        reason: UnmountReason,
    },
    Output {
        mount_id: u32,
        data: Vec<u8>,
    },
    Size {
        mount_id: u32,
        cols: u16,
        rows: u16,
    },
    /// The holder's PTY has a size the holder did not ask for, or has its own size again.
    Moved {
        mount_id: u32,
        /// The last resize since the take that core had applied, 0 for none.
        seq: u32,
        cols: u16,
        rows: u16,
    },
    Control {
        mount_id: u32,
        epoch: u32,
        take_id: u32,
        take: TakeResult,
        /// The PTY's actual grid as core confirmed it. Always present on `Taken`; an unsolicited
        /// record carries it when the holder's PTY moved without the holder asking (ADR-0095).
        grid: Option<TerminalGrid>,
        owner: ControlOwner,
        viewers: Vec<ControlHolder>,
    },
    Paste {
        mount_id: u32,
        paste_id: u32,
        result: PasteResult,
    },
    End {
        reason: ChannelEndReason,
    },
    InputReceipt {
        mount_id: u32,
        seq: u32,
        result: InputReceiptResult,
    },
    FileUploaded {
        mount_id: u32,
        paste_id: u32,
        status: FileUploadStatus,
    },
    ResumeStarted {
        mount_id: u32,
        cursor: TerminalResumeCursor,
        snapshot: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordDirection {
    Up,
    Down,
}
