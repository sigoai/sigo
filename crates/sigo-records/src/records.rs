//! Binary terminal records wire format (revision 10, ADR-0028).
//!
//! Record wire layout: `[length: u32 LE][type: u8][fields...]`, where `length = 1 + fields.len()`.
//! All integers are little-endian. Strings (`str16`) are `[byte_len: u16 LE][utf8...]`.
//! Decoding is strict: any framing error puts `RecordDecoder` into a permanent failed state.

use std::collections::VecDeque;

use crate::WireId;
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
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

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalReference {
    pub environment_id: WireId<EnvironmentId>,
    pub core_id: WireId<CoreId>,
    pub address: WireId<TerminalId>,
}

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

fn check_id(value: u32, name: &'static str) -> Result<(), TerminalRecordError> {
    if value == 0 {
        return Err(TerminalRecordError::out_of_range(name));
    }
    Ok(())
}

fn check_grid(cols: u16, rows: u16) -> Result<(), TerminalRecordError> {
    if cols == 0 || rows == 0 {
        return Err(TerminalRecordError::out_of_range("grid"));
    }
    Ok(())
}

/// A granted take always states the PTY's grid; a refused one never does.
fn check_control_grid(take: TakeResult, stated: bool) -> Result<(), TerminalRecordError> {
    let valid = match take {
        TakeResult::Taken => stated,
        TakeResult::Conflict | TakeResult::Unavailable => !stated,
        TakeResult::None => true,
    };
    if valid {
        Ok(())
    } else {
        Err(TerminalRecordError::out_of_range("grid"))
    }
}

fn check_cell(width: u16, height: u16) -> Result<(), TerminalRecordError> {
    if width == 0 || height == 0 {
        return Err(TerminalRecordError::out_of_range("cell"));
    }
    Ok(())
}

fn check_colors(fg: u32, bg: u32, cursor: u32) -> Result<(), TerminalRecordError> {
    if fg > 0x00ff_ffff || bg > 0x00ff_ffff || cursor > 0x00ff_ffff {
        return Err(TerminalRecordError::out_of_range("colors"));
    }
    Ok(())
}

fn check_bytes(data: &[u8], max: usize, name: &'static str) -> Result<(), TerminalRecordError> {
    if data.len() > max {
        return Err(TerminalRecordError::too_large(name));
    }
    if data.is_empty() {
        return Err(TerminalRecordError::out_of_range(name));
    }
    Ok(())
}

fn check_reference(reference: &TerminalReference) -> Result<(), TerminalRecordError> {
    if reference.environment_id.as_str().is_empty()
        || reference.core_id.as_str().is_empty()
        || reference.address.as_str().is_empty()
    {
        return Err(TerminalRecordError::out_of_range("reference"));
    }
    Ok(())
}

fn is_valid_upload_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
}

fn check_cursor(cursor: &TerminalResumeCursor) -> Result<(), TerminalRecordError> {
    if cursor.id.is_empty() || cursor.offset > MAX_SAFE_INTEGER_U64 {
        return Err(TerminalRecordError::out_of_range("resume cursor"));
    }
    Ok(())
}

fn check_holder_name(name: &str) -> Result<(), TerminalRecordError> {
    // Match TS `holder.name.length > 256` (UTF-16 code units).
    if name.encode_utf16().count() > 256 {
        return Err(TerminalRecordError::out_of_range("holder name"));
    }
    Ok(())
}

struct RecordWriter<'a> {
    buf: &'a mut Vec<u8>,
    start: usize,
}

impl<'a> RecordWriter<'a> {
    fn begin(buf: &'a mut Vec<u8>, type_code: u8) -> Self {
        let start = buf.len();
        buf.extend_from_slice(&[0, 0, 0, 0]);
        buf.push(type_code);
        Self { buf, start }
    }

    fn u8(&mut self, value: u8) {
        self.buf.push(value);
    }

    fn u16(&mut self, value: u16) {
        self.buf.extend_from_slice(&value.to_le_bytes());
    }

    fn u32(&mut self, value: u32) {
        self.buf.extend_from_slice(&value.to_le_bytes());
    }

    fn f64(&mut self, value: f64) {
        self.buf.extend_from_slice(&value.to_le_bytes());
    }

    fn str(&mut self, value: &str, max_bytes: usize) -> Result<(), TerminalRecordError> {
        if value.len() > max_bytes || value.len() > usize::from(u16::MAX) {
            return Err(TerminalRecordError::out_of_range("string"));
        }
        let len =
            u16::try_from(value.len()).map_err(|_| TerminalRecordError::out_of_range("string"))?;
        self.u16(len);
        self.buf.extend_from_slice(value.as_bytes());
        Ok(())
    }

    fn cursor(&mut self, cursor: &TerminalResumeCursor) -> Result<(), TerminalRecordError> {
        check_cursor(cursor)?;
        self.str(&cursor.id, MAX_STRING_BYTES)?;
        #[expect(
            clippy::cast_precision_loss,
            reason = "check_cursor bounds the offset to 2^53 - 1, which f64 represents exactly"
        )]
        let offset = cursor.offset as f64;
        self.f64(offset);
        Ok(())
    }

    fn holder(&mut self, holder: &ControlHolder) -> Result<(), TerminalRecordError> {
        match holder {
            ControlHolder::Computer => {
                self.u8(1);
                Ok(())
            }
            ControlHolder::Device { name } => {
                self.u8(2);
                match name {
                    None => {
                        self.u16(NULL_NAME);
                        Ok(())
                    }
                    Some(text) => {
                        check_holder_name(text)?;
                        self.str(text, MAX_STRING_BYTES)
                    }
                }
            }
        }
    }

    fn bytes(&mut self, data: &[u8]) {
        self.buf.extend_from_slice(data);
    }

    fn finish(self) -> Result<(), TerminalRecordError> {
        let payload_len = self.buf.len() - self.start - 4;
        let Some(len) = u32::try_from(payload_len)
            .ok()
            .filter(|_| payload_len <= MAX_TERMINAL_RECORD_BYTES)
        else {
            self.buf.truncate(self.start);
            return Err(TerminalRecordError::too_large("record"));
        };
        let len_bytes = len.to_le_bytes();
        // `start` points at the 4 placeholder bytes reserved when this record began.
        let Some(prefix) = self.buf.get_mut(self.start..self.start + 4) else {
            return Err(TerminalRecordError::truncated("length"));
        };
        prefix.copy_from_slice(&len_bytes);
        Ok(())
    }
}

/// Encode a single upstream record into `out`, appending `[len: u32 LE][type: u8][fields...]`.
pub fn encode_upstream_into(
    record: &UpstreamRecord,
    out: &mut Vec<u8>,
) -> Result<(), TerminalRecordError> {
    let type_code = match record {
        UpstreamRecord::Mount { mode, .. } => match mode {
            MountMode::Standard => 0x01,
            MountMode::Resume(_) => 0x0e,
        },
        UpstreamRecord::Unmount { .. } => 0x02,
        UpstreamRecord::Visibility { .. } => 0x03,
        UpstreamRecord::Take { resume, .. } => {
            if *resume {
                0x0f
            } else {
                0x04
            }
        }
        UpstreamRecord::Resize { .. } => 0x05,
        UpstreamRecord::Input { trace, .. } => {
            if *trace {
                0x0c
            } else {
                0x06
            }
        }
        UpstreamRecord::Image { .. } => 0x07,
        UpstreamRecord::PasteCancel { .. } => 0x08,
        UpstreamRecord::Budget { .. } => 0x09,
        UpstreamRecord::Cell { .. } => 0x0a,
        UpstreamRecord::Reply { .. } => 0x0b,
        UpstreamRecord::FileUpload { .. } => 0x0d,
        UpstreamRecord::Colors { .. } => 0x11,
    };

    let start = out.len();
    let res = (|| {
        let mut w = RecordWriter::begin(out, type_code);
        match record {
            UpstreamRecord::Budget { bytes_per_second } => {
                w.u32(*bytes_per_second);
            }
            UpstreamRecord::Mount {
                mount_id,
                client,
                visible,
                screen_only,
                reference,
                grid,
                mode,
            } => {
                check_id(*mount_id, "mountId")?;
                check_grid(grid.cols, grid.rows)?;
                w.u32(*mount_id);
                for byte in client.0 {
                    w.u8(byte);
                }
                w.u8(u8::from(*visible) | (u8::from(*screen_only) << 1));
                check_reference(reference)?;
                w.str(reference.environment_id.as_str(), MAX_STRING_BYTES)?;
                w.str(reference.core_id.as_str(), MAX_STRING_BYTES)?;
                w.str(reference.address.as_str(), MAX_STRING_BYTES)?;
                w.u16(grid.cols);
                w.u16(grid.rows);
                match mode {
                    MountMode::Standard => {}
                    MountMode::Resume(None) => w.u8(0),
                    MountMode::Resume(Some(cursor)) => {
                        w.u8(1);
                        w.cursor(cursor)?;
                    }
                }
            }
            UpstreamRecord::Unmount { mount_id } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
            }
            UpstreamRecord::Visibility { mount_id, visible } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
                w.u8(u8::from(*visible));
            }
            UpstreamRecord::Take {
                mount_id,
                take_id,
                cols,
                rows,
                ..
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*take_id, "takeId")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u32(*take_id);
                w.u16(*cols);
                w.u16(*rows);
            }
            UpstreamRecord::Resize {
                mount_id,
                epoch,
                seq,
                cols,
                rows,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.u16(*cols);
                w.u16(*rows);
            }
            UpstreamRecord::Input {
                mount_id,
                epoch,
                seq,
                data,
                ..
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_bytes(data, MAX_TERMINAL_INPUT_CHUNK_BYTES, "input")?;
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.bytes(data);
            }
            UpstreamRecord::Image {
                mount_id,
                paste_id,
                epoch,
                seq,
                image_type,
                total,
                offset,
                last,
                bracketed,
                data,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_bytes(data, TERMINAL_IMAGE_CHUNK_BYTES, "image chunk")?;
                check_id(*total, "image total")?;
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("image range"))?;
                if *total > MAX_TERMINAL_IMAGE_BYTES || end > *total {
                    return Err(TerminalRecordError::out_of_range("image range"));
                }
                if *last != (end == *total) {
                    return Err(TerminalRecordError::out_of_range("image last"));
                }
                w.u32(*mount_id);
                w.u32(*paste_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.u8(image_type.code());
                w.u8(u8::from(*last) | (u8::from(*bracketed) << 1));
                w.u32(*total);
                w.u32(*offset);
                w.bytes(data);
            }
            UpstreamRecord::PasteCancel { mount_id, paste_id } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                w.u32(*mount_id);
                w.u32(*paste_id);
            }
            UpstreamRecord::Cell {
                mount_id,
                width,
                height,
            } => {
                check_id(*mount_id, "mountId")?;
                check_cell(*width, *height)?;
                w.u32(*mount_id);
                w.u16(*width);
                w.u16(*height);
            }
            UpstreamRecord::Reply {
                mount_id,
                epoch,
                seq,
                data,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_bytes(data, MAX_TERMINAL_REPLY_BYTES, "reply")?;
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.bytes(data);
            }
            UpstreamRecord::FileUpload {
                mount_id,
                paste_id,
                epoch,
                total,
                offset,
                name,
                data,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                check_id(*epoch, "epoch")?;
                if !is_valid_upload_name(name) {
                    return Err(TerminalRecordError::out_of_range("upload name"));
                }
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("upload range"))?;
                if *total > MAX_TERMINAL_IMAGE_BYTES || end > *total {
                    return Err(TerminalRecordError::out_of_range("upload range"));
                }
                if *total > 0 {
                    check_bytes(data, TERMINAL_IMAGE_CHUNK_BYTES, "upload chunk")?;
                }
                w.u32(*mount_id);
                w.u32(*paste_id);
                w.u32(*epoch);
                w.u32(*total);
                w.u32(*offset);
                w.str(name, MAX_STRING_BYTES)?;
                w.bytes(data);
            }
            UpstreamRecord::Colors {
                mount_id,
                fg,
                bg,
                cursor,
            } => {
                check_id(*mount_id, "mountId")?;
                check_colors(*fg, *bg, *cursor)?;
                w.u32(*mount_id);
                w.u32(*fg);
                w.u32(*bg);
                w.u32(*cursor);
            }
        }
        w.finish()
    })();
    if res.is_err() {
        out.truncate(start);
    }
    res
}

pub fn encode_upstream(record: &UpstreamRecord) -> Result<Vec<u8>, TerminalRecordError> {
    let mut buf = Vec::with_capacity(64);
    encode_upstream_into(record, &mut buf)?;
    Ok(buf)
}

/// Encode a single downstream record into `out`, appending `[len: u32 LE][type: u8][fields...]`.
pub fn encode_downstream_into(
    record: &DownstreamRecord,
    out: &mut Vec<u8>,
) -> Result<(), TerminalRecordError> {
    let type_code = match record {
        DownstreamRecord::Hello { .. } => 0x41,
        DownstreamRecord::Mounted { .. } => 0x42,
        DownstreamRecord::Unmounted { .. } => 0x43,
        DownstreamRecord::Output { .. } => 0x44,
        DownstreamRecord::Size { .. } => 0x45,
        DownstreamRecord::Control { .. } => 0x46,
        DownstreamRecord::Paste { .. } => 0x47,
        DownstreamRecord::End { .. } => 0x48,
        DownstreamRecord::InputReceipt {
            result:
                InputReceiptResult::Accepted {
                    written_at: Some(_),
                },
            ..
        } => 0x4a,
        DownstreamRecord::InputReceipt { .. } => 0x49,
        DownstreamRecord::FileUploaded { .. } => 0x4b,
        DownstreamRecord::ResumeStarted { .. } => 0x4c,
        DownstreamRecord::Moved { .. } => 0x4d,
    };

    let start = out.len();
    let res = (|| {
        let mut w = RecordWriter::begin(out, type_code);
        match record {
            DownstreamRecord::Hello {
                version,
                max_record_bytes,
            } => {
                if *version == 0 {
                    return Err(TerminalRecordError::out_of_range("version"));
                }
                check_id(*max_record_bytes, "maxRecordBytes")?;
                w.u16(*version);
                w.u32(*max_record_bytes);
            }
            DownstreamRecord::End { reason } => {
                w.u8(reason.code());
            }
            DownstreamRecord::Mounted { mount_id } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
            }
            DownstreamRecord::Unmounted { mount_id, reason } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
                w.u8(reason.code());
            }
            DownstreamRecord::Output { mount_id, data } => {
                check_id(*mount_id, "mountId")?;
                check_bytes(data, MAX_TERMINAL_OUTPUT_CHUNK_BYTES, "output")?;
                w.u32(*mount_id);
                w.bytes(data);
            }
            DownstreamRecord::Size {
                mount_id,
                cols,
                rows,
            } => {
                check_id(*mount_id, "mountId")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u16(*cols);
                w.u16(*rows);
            }
            DownstreamRecord::Moved {
                mount_id,
                seq,
                cols,
                rows,
            } => {
                check_id(*mount_id, "mountId")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u32(*seq);
                w.u16(*cols);
                w.u16(*rows);
            }
            DownstreamRecord::Control {
                mount_id,
                epoch,
                take_id,
                take,
                grid,
                owner,
                viewers,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                if (*take_id == 0) != (*take == TakeResult::None) {
                    return Err(TerminalRecordError::out_of_range("take result"));
                }
                check_control_grid(*take, grid.is_some())?;
                if let Some(grid) = grid {
                    check_grid(grid.cols, grid.rows)?;
                }
                if viewers.len() > MAX_RECORD_VIEWERS {
                    return Err(TerminalRecordError::out_of_range("viewers"));
                }
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*take_id);
                w.u8(take.code());
                w.u8(u8::from(grid.is_some()));
                if let Some(grid) = grid {
                    w.u16(grid.cols);
                    w.u16(grid.rows);
                }
                match owner {
                    ControlOwner::None => w.u8(0),
                    ControlOwner::SelfOwned => w.u8(1),
                    ControlOwner::Other {
                        holder,
                        same_device,
                    } => {
                        w.u8(2);
                        w.u8(u8::from(*same_device));
                        w.holder(holder)?;
                    }
                }
                w.u8(u8::try_from(viewers.len())
                    .map_err(|_| TerminalRecordError::out_of_range("viewers"))?);
                for viewer in viewers {
                    w.holder(viewer)?;
                }
            }
            DownstreamRecord::Paste {
                mount_id,
                paste_id,
                result,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                w.u32(*mount_id);
                w.u32(*paste_id);
                w.u8(result.code());
            }
            DownstreamRecord::InputReceipt {
                mount_id,
                seq,
                result,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*seq, "seq")?;
                w.u32(*mount_id);
                w.u32(*seq);
                match result {
                    InputReceiptResult::Accepted { written_at } => {
                        w.u8(1);
                        w.u8(0);
                        if let Some(ts) = written_at {
                            if !ts.is_finite() || *ts <= 0.0 {
                                return Err(TerminalRecordError::out_of_range("write time"));
                            }
                            w.f64(*ts);
                        }
                    }
                    InputReceiptResult::Rejected { reason } => {
                        w.u8(2);
                        w.u8(reason.code());
                    }
                }
            }
            DownstreamRecord::FileUploaded {
                mount_id,
                paste_id,
                status,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                w.u32(*mount_id);
                w.u32(*paste_id);
                match status {
                    FileUploadStatus::Progress { received } => {
                        check_id(*received, "uploaded bytes")?;
                        w.u8(1);
                        w.u32(*received);
                    }
                    FileUploadStatus::Done { path } => {
                        w.u8(2);
                        w.str(path, MAX_TERMINAL_UPLOAD_PATH_BYTES)?;
                    }
                    FileUploadStatus::Rejected => w.u8(3),
                    FileUploadStatus::Failed => w.u8(4),
                    FileUploadStatus::Unsupported => w.u8(5),
                }
            }
            DownstreamRecord::ResumeStarted {
                mount_id,
                cursor,
                snapshot,
            } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
                w.cursor(cursor)?;
                w.u8(u8::from(*snapshot));
            }
        }
        w.finish()
    })();
    if res.is_err() {
        out.truncate(start);
    }
    res
}

/// Fast-path encoder for downstream `0x44 output` directly from a byte slice into a reusable buffer.
pub fn encode_downstream_output_slices_into(
    mount_id: u32,
    first: &[u8],
    second: &[u8],
    out: &mut Vec<u8>,
) -> Result<(), TerminalRecordError> {
    check_id(mount_id, "mountId")?;
    let total = first.len() + second.len();
    if total == 0 {
        return Err(TerminalRecordError::out_of_range("output"));
    }
    if total > MAX_TERMINAL_OUTPUT_CHUNK_BYTES {
        return Err(TerminalRecordError::too_large("output"));
    }
    let payload_len =
        u32::try_from(1 + 4 + total).map_err(|_| TerminalRecordError::too_large("output"))?;
    out.reserve(4 + payload_len as usize);
    out.extend_from_slice(&payload_len.to_le_bytes());
    out.push(0x44);
    out.extend_from_slice(&mount_id.to_le_bytes());
    out.extend_from_slice(first);
    out.extend_from_slice(second);
    Ok(())
}

pub fn encode_downstream(record: &DownstreamRecord) -> Result<Vec<u8>, TerminalRecordError> {
    let mut buf = Vec::with_capacity(64);
    encode_downstream_into(record, &mut buf)?;
    Ok(buf)
}

struct FieldReader<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> FieldReader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, offset: 0 }
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8], TerminalRecordError> {
        let end = self
            .offset
            .checked_add(len)
            .ok_or_else(|| TerminalRecordError::truncated("field"))?;
        let slice = self
            .bytes
            .get(self.offset..end)
            .ok_or_else(|| TerminalRecordError::truncated("field"))?;
        self.offset = end;
        Ok(slice)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], TerminalRecordError> {
        let raw = self.take(N)?;
        raw.try_into()
            .map_err(|_| TerminalRecordError::truncated("field"))
    }

    fn u8(&mut self) -> Result<u8, TerminalRecordError> {
        let [byte] = self.array()?;
        Ok(byte)
    }

    fn u16(&mut self) -> Result<u16, TerminalRecordError> {
        Ok(u16::from_le_bytes(self.array()?))
    }

    fn u32(&mut self) -> Result<u32, TerminalRecordError> {
        Ok(u32::from_le_bytes(self.array()?))
    }

    fn f64(&mut self) -> Result<f64, TerminalRecordError> {
        Ok(f64::from_le_bytes(self.array()?))
    }

    fn id(&mut self, name: &'static str) -> Result<u32, TerminalRecordError> {
        let v = self.u32()?;
        check_id(v, name)?;
        Ok(v)
    }

    fn flag(&mut self, name: &'static str) -> Result<bool, TerminalRecordError> {
        match self.u8()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(TerminalRecordError::out_of_range(name)),
        }
    }

    fn grid(&mut self) -> Result<TerminalGrid, TerminalRecordError> {
        let cols = self.u16()?;
        let rows = self.u16()?;
        check_grid(cols, rows)?;
        Ok(TerminalGrid { cols, rows })
    }

    fn str_with_len(&mut self, len: u16, max_bytes: usize) -> Result<String, TerminalRecordError> {
        let len = usize::from(len);
        if len > max_bytes {
            return Err(TerminalRecordError::out_of_range("string"));
        }
        let raw = self.take(len)?;
        std::str::from_utf8(raw)
            .map(ToOwned::to_owned)
            .map_err(|_| TerminalRecordError::out_of_range("string encoding"))
    }

    fn str(&mut self, max_bytes: usize) -> Result<String, TerminalRecordError> {
        let len = self.u16()?;
        self.str_with_len(len, max_bytes)
    }

    fn cursor(&mut self) -> Result<TerminalResumeCursor, TerminalRecordError> {
        let id = self.str(MAX_STRING_BYTES)?;
        let offset_f = self.f64()?;
        if id.is_empty()
            || !offset_f.is_finite()
            || offset_f < 0.0
            || offset_f.fract() != 0.0
            || offset_f > MAX_SAFE_INTEGER
        {
            return Err(TerminalRecordError::out_of_range("resume cursor"));
        }
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "offset_f is a finite, non-negative integer at most 2^53 - 1, so it converts exactly"
        )]
        let offset = offset_f as u64;
        Ok(TerminalResumeCursor { id, offset })
    }

    fn time(&mut self) -> Result<f64, TerminalRecordError> {
        let v = self.f64()?;
        if !v.is_finite() || v <= 0.0 {
            return Err(TerminalRecordError::out_of_range("write time"));
        }
        Ok(v)
    }

    fn holder(&mut self) -> Result<ControlHolder, TerminalRecordError> {
        match self.u8()? {
            1 => Ok(ControlHolder::Computer),
            2 => {
                let len = self.u16()?;
                if len == NULL_NAME {
                    Ok(ControlHolder::Device { name: None })
                } else {
                    let name = self.str_with_len(len, MAX_STRING_BYTES)?;
                    check_holder_name(&name)?;
                    Ok(ControlHolder::Device { name: Some(name) })
                }
            }
            _ => Err(TerminalRecordError::out_of_range("holder")),
        }
    }

    fn rest(&mut self, max: usize, name: &'static str) -> Result<Vec<u8>, TerminalRecordError> {
        let rem = self.bytes.len() - self.offset;
        let data = self.take(rem)?;
        check_bytes(data, max, name)?;
        Ok(data.to_vec())
    }

    fn end(&self) -> Result<(), TerminalRecordError> {
        if self.offset != self.bytes.len() {
            return Err(TerminalRecordError::out_of_range("trailing bytes"));
        }
        Ok(())
    }
}

fn unknown_code(code: u8) -> TerminalRecordError {
    TerminalRecordError::unknown_type(format!("0x{code:02x}"))
}

fn decode_upstream_payload(payload: &[u8]) -> Result<UpstreamRecord, TerminalRecordError> {
    let Some((&code, fields)) = payload.split_first() else {
        return Err(TerminalRecordError::truncated("type"));
    };
    // 0x10 is retired.
    if !matches!(code, 0x01..=0x0f | 0x11) {
        return Err(unknown_code(code));
    }
    let mut r = FieldReader::new(fields);
    let record = if code == 0x09 {
        UpstreamRecord::Budget {
            bytes_per_second: r.u32()?,
        }
    } else {
        let mount_id = r.id("mountId")?;
        match code {
            0x01 | 0x0e => {
                let client = ClientInstanceId(r.array()?);
                let flags = r.u8()?;
                if flags > 3 {
                    return Err(TerminalRecordError::out_of_range("mount flags"));
                }
                let reference = TerminalReference {
                    environment_id: r.str(MAX_STRING_BYTES)?.into(),
                    core_id: r.str(MAX_STRING_BYTES)?.into(),
                    address: r.str(MAX_STRING_BYTES)?.into(),
                };
                check_reference(&reference)?;
                let grid = r.grid()?;
                let mode = if code == 0x01 {
                    MountMode::Standard
                } else if r.flag("cursor")? {
                    MountMode::Resume(Some(r.cursor()?))
                } else {
                    MountMode::Resume(None)
                };
                UpstreamRecord::Mount {
                    mount_id,
                    client,
                    visible: (flags & 1) == 1,
                    screen_only: (flags & 2) == 2,
                    reference,
                    grid,
                    mode,
                }
            }
            0x02 => UpstreamRecord::Unmount { mount_id },
            0x03 => UpstreamRecord::Visibility {
                mount_id,
                visible: r.flag("visible")?,
            },
            0x04 | 0x0f => {
                let take_id = r.id("takeId")?;
                let grid = r.grid()?;
                UpstreamRecord::Take {
                    mount_id,
                    take_id,
                    cols: grid.cols,
                    rows: grid.rows,
                    resume: code == 0x0f,
                }
            }
            0x05 => {
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let grid = r.grid()?;
                UpstreamRecord::Resize {
                    mount_id,
                    epoch,
                    seq,
                    cols: grid.cols,
                    rows: grid.rows,
                }
            }
            0x06 | 0x0c => {
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let data = r.rest(MAX_TERMINAL_INPUT_CHUNK_BYTES, "input")?;
                UpstreamRecord::Input {
                    mount_id,
                    epoch,
                    seq,
                    data,
                    trace: code == 0x0c,
                }
            }
            0x07 => {
                let paste_id = r.id("pasteId")?;
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let image_type = TerminalImageType::from_code(r.u8()?)?;
                let flags = r.u8()?;
                if flags > 3 {
                    return Err(TerminalRecordError::out_of_range("image flags"));
                }
                let total = r.id("image total")?;
                let offset = r.u32()?;
                let last = (flags & 1) == 1;
                let bracketed = (flags & 2) == 2;
                let data = r.rest(TERMINAL_IMAGE_CHUNK_BYTES, "image chunk")?;
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("image range"))?;
                if total > MAX_TERMINAL_IMAGE_BYTES || end > total {
                    return Err(TerminalRecordError::out_of_range("image range"));
                }
                if last != (end == total) {
                    return Err(TerminalRecordError::out_of_range("image last"));
                }
                UpstreamRecord::Image {
                    mount_id,
                    paste_id,
                    epoch,
                    seq,
                    image_type,
                    total,
                    offset,
                    last,
                    bracketed,
                    data,
                }
            }
            0x08 => UpstreamRecord::PasteCancel {
                mount_id,
                paste_id: r.id("pasteId")?,
            },
            0x0a => {
                let width = r.u16()?;
                let height = r.u16()?;
                check_cell(width, height)?;
                UpstreamRecord::Cell {
                    mount_id,
                    width,
                    height,
                }
            }
            0x0b => {
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let data = r.rest(MAX_TERMINAL_REPLY_BYTES, "reply")?;
                UpstreamRecord::Reply {
                    mount_id,
                    epoch,
                    seq,
                    data,
                }
            }
            0x0d => {
                let paste_id = r.id("pasteId")?;
                let epoch = r.id("epoch")?;
                let total = r.u32()?;
                let offset = r.u32()?;
                let name = r.str(MAX_STRING_BYTES)?;
                if !is_valid_upload_name(&name) {
                    return Err(TerminalRecordError::out_of_range("upload name"));
                }
                let data = if total == 0 {
                    Vec::new()
                } else {
                    r.rest(TERMINAL_IMAGE_CHUNK_BYTES, "upload chunk")?
                };
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("upload range"))?;
                if total > MAX_TERMINAL_IMAGE_BYTES || end > total {
                    return Err(TerminalRecordError::out_of_range("upload range"));
                }
                UpstreamRecord::FileUpload {
                    mount_id,
                    paste_id,
                    epoch,
                    total,
                    offset,
                    name,
                    data,
                }
            }
            0x11 => {
                let fg = r.u32()?;
                let bg = r.u32()?;
                let cursor = r.u32()?;
                check_colors(fg, bg, cursor)?;
                UpstreamRecord::Colors {
                    mount_id,
                    fg,
                    bg,
                    cursor,
                }
            }
            _ => return Err(unknown_code(code)),
        }
    };
    r.end()?;
    Ok(record)
}

fn decode_downstream_payload(payload: &[u8]) -> Result<DownstreamRecord, TerminalRecordError> {
    let Some((&code, fields)) = payload.split_first() else {
        return Err(TerminalRecordError::truncated("type"));
    };
    if !(0x41..=0x4d).contains(&code) {
        return Err(unknown_code(code));
    }
    let mut r = FieldReader::new(fields);
    let record = match code {
        0x41 => {
            let version = r.u16()?;
            if version == 0 {
                return Err(TerminalRecordError::out_of_range("version"));
            }
            let max_record_bytes = r.id("maxRecordBytes")?;
            DownstreamRecord::Hello {
                version,
                max_record_bytes,
            }
        }
        0x48 => DownstreamRecord::End {
            reason: ChannelEndReason::from_code(r.u8()?)?,
        },
        _ => {
            let mount_id = r.id("mountId")?;
            match code {
                0x42 => DownstreamRecord::Mounted { mount_id },
                0x43 => DownstreamRecord::Unmounted {
                    mount_id,
                    reason: UnmountReason::from_code(r.u8()?)?,
                },
                0x44 => DownstreamRecord::Output {
                    mount_id,
                    data: r.rest(MAX_TERMINAL_OUTPUT_CHUNK_BYTES, "output")?,
                },
                0x45 => {
                    let grid = r.grid()?;
                    DownstreamRecord::Size {
                        mount_id,
                        cols: grid.cols,
                        rows: grid.rows,
                    }
                }
                0x4d => {
                    let seq = r.u32()?;
                    let grid = r.grid()?;
                    DownstreamRecord::Moved {
                        mount_id,
                        seq,
                        cols: grid.cols,
                        rows: grid.rows,
                    }
                }
                0x46 => {
                    let epoch = r.id("epoch")?;
                    let take_id = r.u32()?;
                    let take = TakeResult::from_code(r.u8()?)?;
                    if (take_id == 0) != (take == TakeResult::None) {
                        return Err(TerminalRecordError::out_of_range("take result"));
                    }
                    let grid = match r.u8()? {
                        0 => None,
                        1 => Some(r.grid()?),
                        _ => return Err(TerminalRecordError::out_of_range("grid")),
                    };
                    check_control_grid(take, grid.is_some())?;
                    let owner = match r.u8()? {
                        0 => ControlOwner::None,
                        1 => ControlOwner::SelfOwned,
                        2 => {
                            let same_device = match r.u8()? {
                                0 => false,
                                1 => true,
                                _ => return Err(TerminalRecordError::out_of_range("same device")),
                            };
                            ControlOwner::Other {
                                holder: r.holder()?,
                                same_device,
                            }
                        }
                        _ => return Err(TerminalRecordError::out_of_range("owner")),
                    };
                    let count = usize::from(r.u8()?);
                    if count > MAX_RECORD_VIEWERS {
                        return Err(TerminalRecordError::out_of_range("viewers"));
                    }
                    let mut viewers = Vec::with_capacity(count);
                    for _ in 0..count {
                        viewers.push(r.holder()?);
                    }
                    DownstreamRecord::Control {
                        mount_id,
                        epoch,
                        take_id,
                        take,
                        grid,
                        owner,
                        viewers,
                    }
                }
                0x47 => DownstreamRecord::Paste {
                    mount_id,
                    paste_id: r.id("pasteId")?,
                    result: PasteResult::from_code(r.u8()?)?,
                },
                0x49 | 0x4a => {
                    let timed = code == 0x4a;
                    let seq = r.id("seq")?;
                    let result = r.u8()?;
                    let reason = r.u8()?;
                    let receipt = if result == 1 && reason == 0 {
                        let written_at = if timed { Some(r.time()?) } else { None };
                        InputReceiptResult::Accepted { written_at }
                    } else if !timed && result == 2 {
                        InputReceiptResult::Rejected {
                            reason: InputRejection::from_code(reason)?,
                        }
                    } else {
                        return Err(TerminalRecordError::out_of_range("input receipt"));
                    };
                    DownstreamRecord::InputReceipt {
                        mount_id,
                        seq,
                        result: receipt,
                    }
                }
                0x4b => {
                    let paste_id = r.id("pasteId")?;
                    let status = match r.u8()? {
                        1 => FileUploadStatus::Progress {
                            received: r.id("uploaded bytes")?,
                        },
                        2 => FileUploadStatus::Done {
                            path: r.str(MAX_TERMINAL_UPLOAD_PATH_BYTES)?,
                        },
                        3 => FileUploadStatus::Rejected,
                        4 => FileUploadStatus::Failed,
                        5 => FileUploadStatus::Unsupported,
                        _ => return Err(TerminalRecordError::out_of_range("file upload result")),
                    };
                    DownstreamRecord::FileUploaded {
                        mount_id,
                        paste_id,
                        status,
                    }
                }
                0x4c => {
                    let cursor = r.cursor()?;
                    let snapshot = r.flag("snapshot")?;
                    DownstreamRecord::ResumeStarted {
                        mount_id,
                        cursor,
                        snapshot,
                    }
                }
                _ => return Err(unknown_code(code)),
            }
        }
    };
    r.end()?;
    Ok(record)
}

fn split_single_frame(bytes: &[u8]) -> Result<&[u8], TerminalRecordError> {
    let Some((&len_bytes, payload)) = bytes.split_first_chunk::<4>() else {
        return Err(TerminalRecordError::truncated("length"));
    };
    let len = u32::from_le_bytes(len_bytes) as usize;
    if len == 0 {
        return Err(TerminalRecordError::truncated("empty record"));
    }
    if len > MAX_TERMINAL_RECORD_BYTES {
        return Err(TerminalRecordError::too_large("record"));
    }
    if payload.len() < len {
        return Err(TerminalRecordError::truncated("record"));
    }
    if payload.len() > len {
        return Err(TerminalRecordError::out_of_range("trailing record bytes"));
    }
    Ok(payload)
}

/// Decode one complete length-prefixed upstream record.
pub fn decode_upstream(bytes: &[u8]) -> Result<UpstreamRecord, TerminalRecordError> {
    let payload = split_single_frame(bytes)?;
    decode_upstream_payload(payload)
}

/// Decode one complete length-prefixed downstream record.
pub fn decode_downstream(bytes: &[u8]) -> Result<DownstreamRecord, TerminalRecordError> {
    let payload = split_single_frame(bytes)?;
    decode_downstream_payload(payload)
}

/// Streaming decoder for concatenated length-prefixed terminal records.
///
/// Any decode error transitions the decoder into a permanent failed state; callers must close
/// the channel rather than trying to recover.
#[derive(Debug)]
pub struct RecordDecoder<T> {
    direction: RecordDirection,
    buf: VecDeque<u8>,
    failed: Option<TerminalRecordError>,
    _marker: std::marker::PhantomData<T>,
}

impl RecordDecoder<UpstreamRecord> {
    pub fn upstream() -> Self {
        Self {
            direction: RecordDirection::Up,
            buf: VecDeque::new(),
            failed: None,
            _marker: std::marker::PhantomData,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<UpstreamRecord>, TerminalRecordError> {
        self.push_with(bytes, decode_upstream_payload)
    }

    pub fn finish(&mut self) -> Result<(), TerminalRecordError> {
        self.finish_inner()
    }
}

impl RecordDecoder<DownstreamRecord> {
    pub fn downstream() -> Self {
        Self {
            direction: RecordDirection::Down,
            buf: VecDeque::new(),
            failed: None,
            _marker: std::marker::PhantomData,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<DownstreamRecord>, TerminalRecordError> {
        self.push_with(bytes, decode_downstream_payload)
    }

    pub fn finish(&mut self) -> Result<(), TerminalRecordError> {
        self.finish_inner()
    }
}

impl<T> RecordDecoder<T> {
    /// Decodes each record as soon as it is framed, so the first error in stream order is reported
    /// no matter how the bytes were chunked.
    fn push_with(
        &mut self,
        bytes: &[u8],
        decode: fn(&[u8]) -> Result<T, TerminalRecordError>,
    ) -> Result<Vec<T>, TerminalRecordError> {
        let _ = self.direction;
        if let Some(err) = &self.failed {
            return Err(err.clone());
        }
        self.buf.extend(bytes);
        let mut records = Vec::new();
        while self.buf.len() >= 4 {
            let mut len_bytes = [0u8; 4];
            for (slot, &byte) in len_bytes.iter_mut().zip(self.buf.iter()) {
                *slot = byte;
            }
            let len = u32::from_le_bytes(len_bytes) as usize;
            if len == 0 {
                let err = TerminalRecordError::truncated("empty record");
                self.failed = Some(err.clone());
                return Err(err);
            }
            if len > MAX_TERMINAL_RECORD_BYTES {
                let err = TerminalRecordError::too_large("record");
                self.failed = Some(err.clone());
                return Err(err);
            }
            if self.buf.len() < 4 + len {
                break;
            }
            self.buf.drain(..4);
            let payload: Vec<u8> = self.buf.drain(..len).collect();
            match decode(&payload) {
                Ok(record) => records.push(record),
                Err(err) => {
                    self.failed = Some(err.clone());
                    return Err(err);
                }
            }
        }
        Ok(records)
    }

    fn finish_inner(&mut self) -> Result<(), TerminalRecordError> {
        if let Some(err) = &self.failed {
            return Err(err.clone());
        }
        if !self.buf.is_empty() {
            let err = TerminalRecordError::truncated("incomplete record at end of stream");
            self.failed = Some(err.clone());
            return Err(err);
        }
        Ok(())
    }
}
