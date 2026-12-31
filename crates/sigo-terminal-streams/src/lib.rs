//! Layer 3 terminal stream domain (ADR-0082): `herdr-core` `CoreConnectionPool` actor, shared PTY
//! streams, 256 KiB `ResumeRing`, terminal image/file landing, and planned-restart handoff.
//!
//! The crate exports only the minimal service facade: handles, `Config`, narrow Port traits, public
//! DTOs and errors, `schema_plan()`, and the generated `TerminalService` implementation.

mod actor;
mod commands;
mod config;
mod connection_pool;
mod control;
mod cursor;
mod error;
mod events;
mod handoff;
mod handoff_runtime;
mod image_format;
mod manager;
mod records;
mod resume_ring;
mod rpc;
mod stream;
mod terminal_images;
mod tracer;
mod util;

pub use commands::{
    CommandError, CommandTarget, ExecProgram, ProgramOutput, SendInput, TERMINAL_EXEC_OUTPUT_BYTES,
};
pub use config::{
    Config, CoreHostPort, PowerSignal, TerminalApprovalPort, TerminalOwnerCall,
    resolve_local_environment_id,
};
pub use control::ControllerId;
pub use error::TerminalStreamError;
pub use events::CoreStreamEvent;
pub use handoff::{
    ENV_HANDOFF_PATH, HANDOFF_FORMAT_VERSION, HANDOFF_STATE_FILE, HandoffControl,
    HandoffController, HandoffCore, HandoffCredit, HandoffDevice, HandoffEnvelope,
    HandoffGridError, HandoffGrids, HandoffLocal, HandoffSizeEvent, HandoffStream,
    HandoffStreamExt, take_handoff_file, write_handoff_file,
};
pub use image_format::{terminal_image_path_argument, valid_terminal_image};
pub use manager::{DeviceObserveCallback, TerminalStreams};
pub use records::RecordsCaller;
pub use resume_ring::{
    MAX_RING_READ_CHUNK, RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot, SizeEvent,
};
pub use rpc::TerminalRpcService;
pub use tracer::LatencyTracer;

/// `sigo-terminal-streams` owns no SQLite database; it reads the host-owned `environment.sqlite`
/// only through `sigo-host-state`.
pub const fn schema_plan() -> Option<&'static sigo_store::SchemaPlan> {
    None
}
