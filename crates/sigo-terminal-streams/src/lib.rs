//! Layer 3 terminal stream domain (ADR-0082): `herdr-core` `CoreConnectionPool` actor, shared PTY
//! streams, 256 KiB `ResumeRing`, terminal image/file landing, and planned-restart handoff.
//!
//! The crate exports only the minimal service facade: handles, `Config`, narrow Port traits, public
//! DTOs and errors, `schema_plan()`, and the generated `TerminalService` implementation.

mod commands;
mod config;
mod connection_pool;
mod control;
mod control_state;
mod cursor;
mod error;
mod events;
mod handoff;
mod handoff_runtime;
mod image_format;
mod manager;
mod records;
mod resume_ring;
mod service;
mod stream;
mod take;
mod terminal_images;
mod tracer;
mod util;

pub use commands::TERMINAL_EXEC_OUTPUT_BYTES;
pub use config::{
    Config, CoreHostPort, PowerSignal, TerminalApprovalPort, TerminalOwnerCall,
    resolve_local_environment_id,
};
pub use control_state::{
    ControlLease, ControlOp, ControlOutcome, ControlState, ControlViewer, TakeRequest,
};
pub use error::TerminalStreamError;
pub use events::CoreStreamEvent;
pub use handoff::{
    ENV_HANDOFF_PATH, HANDOFF_FORMAT_VERSION, HANDOFF_STATE_FILE, HandoffCore, HandoffCredit,
    HandoffEnvelope, HandoffGridError, HandoffGrids, HandoffSizeEvent, HandoffStream,
    take_handoff_file, write_handoff_file,
};
pub use image_format::{terminal_image_path_argument, valid_terminal_image};
pub use manager::{DeviceObserveCallback, TerminalStreams};
pub use resume_ring::{
    MAX_RING_READ_CHUNK, RESUME_RING_CAPACITY, ResumeRing, ResumeRingSnapshot, SizeEvent,
};
pub use service::TerminalRpcService;
pub use tracer::LatencyTracer;

/// `sigo-terminal-streams` owns no SQLite database; it reads the host-owned `environment.sqlite`
/// only through `sigo-host-core`.
pub const fn schema_plan() -> Option<&'static sigo_store::SchemaPlan> {
    None
}
