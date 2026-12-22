use crate::error::MuxError;
use crate::limits::{MAX_STREAM_METADATA, MUX_HEADER_SIZE};

pub const FRAME_OPEN: u8 = 0x10;
pub const FRAME_DATA: u8 = 0x11;
pub const FRAME_CREDIT: u8 = 0x12;
pub const FRAME_CLOSE: u8 = 0x13;
pub const FRAME_RESET: u8 = 0x14;

pub const DATA_START: u8 = 0x01;
pub const DATA_END: u8 = 0x02;
pub const DATA_COMPRESSED: u8 = 0x04;

/// Stream scheduling priority class (lower numeric rank is higher priority).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum StreamPriority {
    Control = 0,
    InteractiveTerminal = 1,
    Metadata = 2,
    BackgroundTerminal = 3,
    Bulk = 4,
}

impl StreamPriority {
    pub fn from_wire(byte: u8) -> Result<Self, MuxError> {
        match byte {
            0 => Ok(Self::Control),
            1 => Ok(Self::InteractiveTerminal),
            2 => Ok(Self::Metadata),
            3 => Ok(Self::BackgroundTerminal),
            4 => Ok(Self::Bulk),
            _ => Err(MuxError::InvalidOpen),
        }
    }

    pub fn as_wire(self) -> u8 {
        self as u8
    }

    /// Both terminal classes prohibit compression to avoid latency/CRIME-style overhead.
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::InteractiveTerminal | Self::BackgroundTerminal)
    }
}

/// Configuration for opening a mux stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamOptions {
    pub priority: StreamPriority,
    pub compressible: bool,
    pub metadata: Vec<u8>,
}

impl StreamOptions {
    pub fn new(priority: StreamPriority) -> Self {
        Self {
            priority,
            compressible: false,
            metadata: Vec::new(),
        }
    }

    pub fn with_compressible(mut self, compressible: bool) -> Self {
        self.compressible = compressible;
        self
    }

    pub fn with_metadata(mut self, metadata: Vec<u8>) -> Self {
        self.metadata = metadata;
        self
    }
}

/// Encodes a 5-byte big-endian mux header `[type: u8][stream_id: u32 BE]` followed by `payload`.
pub fn encode_mux_frame(frame_type: u8, stream_id: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(crate::numeric::capacity(&[MUX_HEADER_SIZE, payload.len()]));
    out.push(frame_type);
    out.extend_from_slice(&stream_id.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

/// Encodes an OPEN frame payload: `[priority: u8][flags: u8][metadata...]`.
pub fn encode_open(options: &StreamOptions, frame_size: usize) -> Result<Vec<u8>, MuxError> {
    if options.metadata.len() > MAX_STREAM_METADATA
        // Bounded by MAX_STREAM_METADATA above, so the sum cannot overflow.
        || frame_size.saturating_sub(7) < options.metadata.len()
        || (options.compressible && options.priority.is_terminal())
    {
        return Err(MuxError::InvalidOpen);
    }
    let mut out = Vec::with_capacity(crate::numeric::capacity(&[2, options.metadata.len()]));
    out.push(options.priority.as_wire());
    out.push(u8::from(options.compressible));
    out.extend_from_slice(&options.metadata);
    Ok(out)
}

/// Decodes and validates an OPEN frame payload.
pub fn decode_open(bytes: &[u8]) -> Result<StreamOptions, MuxError> {
    let [priority, flags, metadata @ ..] = bytes else {
        return Err(MuxError::InvalidOpen);
    };
    if metadata.len() > MAX_STREAM_METADATA {
        return Err(MuxError::InvalidOpen);
    }
    let priority = StreamPriority::from_wire(*priority)?;
    let flags = *flags;
    if flags > 1 || (flags == 1 && priority.is_terminal()) {
        return Err(MuxError::InvalidOpen);
    }
    Ok(StreamOptions {
        priority,
        compressible: flags == 1,
        metadata: metadata.to_vec(),
    })
}
