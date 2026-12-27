//! Terminal control: who may type into and resize one terminal, across every records channel,
//! mount, reconnect, and planned Host daemon restart (ADR-0016, ADR-0082 section 4, ADR-0095).
//!
//! - [`core`] is the sans-IO state machine: viewers, the single control lease with its writer,
//!   Control grace deadlines, and takes split at their core-attach suspension point. Time and
//!   lease I/O enter as values, so every interleaving is testable without a runtime.
//! - [`shell`] is the single-owner actor that drives the core: it runs core attaches through the
//!   [`attach::AttachTerminal`] port, sleeps until the next Control grace deadline, delivers control
//!   broadcasts, and removes itself from the registry once idle.
//! - [`last_control`] remembers who controlled each terminal last, for resumes after the group or
//!   the Host daemon is gone.

pub(crate) mod attach;
pub(crate) mod core;
mod last_control;
mod paste;
mod registry;
mod shell;

use std::time::Duration;

use sigo_records::records::ClientInstanceId;

pub(crate) use attach::HerdrAttach;
pub(crate) use core::{Viewer, ViewerId};
pub(crate) use registry::ControlRegistry;
pub(crate) use shell::{ControlTake, TerminalControl, ViewerRuntime};

/// How long control held by a client waits for that client after its Secure channel
/// drops, and after a Host daemon restart (ADR-0095; the ADR-0083 reconnect grace).
pub(crate) const CONTROL_GRACE: Duration = Duration::from_secs(10);

/// The authenticated caller behind a client that can hold control.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum ControllerId {
    /// A Trusted device over the Relay, for one enrollment of that device.
    Device {
        device_id: sigo_types::id::DeviceId,
        enrollment: i64,
    },
    /// A local client process on this computer (Desktop, CLI), identified across reconnects by
    /// its process id and start time.
    Local { pid: u32, start_time_us: u64 },
    /// A caller without a stable identity; it never gets a Control grace.
    Anonymous { channel: u64 },
}

impl ControllerId {
    /// Whether control held by this caller survives its channel closing.
    pub fn can_return(&self) -> bool {
        !matches!(self, Self::Anonymous { .. })
    }

    /// Whether both callers are the same Trusted device, whatever its enrollment.
    fn same_device(&self, other: &Self) -> bool {
        matches!(
            (self, other),
            (Self::Device { device_id: a, .. }, Self::Device { device_id: b, .. }) if a == b
        )
    }
}

/// One running client that can hold control. A device can run several, such as two browser tabs, so
/// returning to control takes the same caller and the same instance (ADR-0095).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Client {
    pub(crate) caller: ControllerId,
    pub(crate) instance: ClientInstanceId,
}

/// The program instance running in a terminal, used to refuse resuming control of a different
/// program at the same terminal address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PtyInstance {
    pub(crate) pid: u32,
    pub(crate) created_ms: u64,
}

/// Who was granted active control of a terminal last, and of which program. It stays true after
/// that holder hides or leaves, so a returning device learns that someone took control meanwhile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LastControl {
    pub(crate) client: Client,
    pub(crate) pty: Option<PtyInstance>,
    /// The Host daemon ended a paste that this client left open, so the client must not end it too.
    pub(crate) ended_paste: bool,
}

/// Why a viewer left its control group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Departure {
    /// The client closed the mount: release at once.
    Unmounted,
    /// The records channel closed without access being revoked: control waits for the same app
    /// instance for [`CONTROL_GRACE`].
    ChannelClosed,
    /// Access was revoked: release at once.
    Revoked,
}

/// Control a Host daemon hands to its successor on a planned restart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HandedOverControl {
    pub(crate) client: Client,
    pub(crate) holder: sigo_records::records::ControlHolder,
}
