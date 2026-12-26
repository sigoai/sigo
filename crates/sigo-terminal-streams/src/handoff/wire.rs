//! Conversion between persisted handoff messages and live state.

use super::*;

pub use sigo_protocol::handoff::v1::{
    HandoffControl, HandoffCore, HandoffCredit, HandoffDevice, HandoffEnvelope, HandoffLocal,
    HandoffSizeEvent, HandoffStream, handoff_control::Controller as HandoffController,
};

pub(crate) trait HandoffControllerExt: Sized {
    fn from_id(id: &ControllerId) -> Option<Self>;
    fn to_id(&self) -> Option<ControllerId>;
}

pub(crate) trait HandoffControlExt: Sized {
    fn from_handed(handed: &HandedOverControl) -> Option<Self>;
    fn to_handed(&self) -> Option<HandedOverControl>;
}

pub trait HandoffStreamExt {
    fn grids(&self) -> Result<HandoffGrids, HandoffGridError>;
}

impl HandoffControllerExt for HandoffController {
    /// `None` for a caller without an identity to recognize later.
    fn from_id(id: &ControllerId) -> Option<Self> {
        match id {
            ControllerId::Device {
                device_id,
                enrollment,
            } => Some(Self::Device(HandoffDevice {
                device_id: device_id.to_string(),
                enrollment: *enrollment,
            })),
            ControllerId::Local { pid, start_time_us } => Some(Self::Local(HandoffLocal {
                pid: *pid,
                start_time_us: *start_time_us,
            })),
            ControllerId::Anonymous { .. } => None,
        }
    }

    fn to_id(&self) -> Option<ControllerId> {
        Some(match self {
            Self::Device(device) => ControllerId::Device {
                device_id: device.device_id.parse().ok()?,
                enrollment: device.enrollment,
            },
            Self::Local(local) => ControllerId::Local {
                pid: local.pid,
                start_time_us: local.start_time_us,
            },
        })
    }
}

impl HandoffControlExt for HandoffControl {
    fn from_handed(handed: &HandedOverControl) -> Option<Self> {
        let controller = HandoffController::from_id(&handed.client.caller)?;
        let (holder_is_device, device_name) = match &handed.holder {
            ControlHolder::Computer => (false, None),
            ControlHolder::Device { name } => (true, name.clone()),
        };
        Some(Self {
            controller: Some(controller),
            device_name,
            holder_is_device,
            client_instance: handed.client.instance.0.to_vec(),
        })
    }

    fn to_handed(&self) -> Option<HandedOverControl> {
        let client = Client {
            caller: self.controller.as_ref()?.to_id()?,
            instance: ClientInstanceId(self.client_instance.as_slice().try_into().ok()?),
        };
        let holder = if self.holder_is_device {
            ControlHolder::Device {
                name: self.device_name.clone(),
            }
        } else {
            ControlHolder::Computer
        };
        Some(HandedOverControl { client, holder })
    }
}

/// Terminal grids of a [`HandoffStream`], parsed from its `u32` wire fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffGrids {
    pub grid: TerminalGrid,
    pub size_events: Vec<SizeEvent>,
    pub last_evicted_grid: Option<TerminalGrid>,
}

/// A handoff grid dimension does not fit the `u16` terminal grid.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("handoff terminal grid {cols}x{rows} exceeds the u16 grid range")]
pub struct HandoffGridError {
    pub cols: u32,
    pub rows: u32,
}

fn handoff_grid(cols: u32, rows: u32) -> Result<TerminalGrid, HandoffGridError> {
    match (u16::try_from(cols), u16::try_from(rows)) {
        (Ok(cols), Ok(rows)) => Ok(TerminalGrid { cols, rows }),
        _ => Err(HandoffGridError { cols, rows }),
    }
}

impl HandoffStreamExt for HandoffStream {
    /// Parses every grid of this stream; one out-of-range dimension rejects the stream.
    fn grids(&self) -> Result<HandoffGrids, HandoffGridError> {
        let size_events = self
            .size_events
            .iter()
            .map(|ev| {
                handoff_grid(ev.cols, ev.rows).map(|grid| SizeEvent {
                    offset: ev.offset,
                    grid,
                })
            })
            .collect::<Result<_, _>>()?;
        let last_evicted_grid = if self.has_last_evicted_grid {
            Some(handoff_grid(
                self.last_evicted_cols,
                self.last_evicted_rows,
            )?)
        } else {
            None
        };
        Ok(HandoffGrids {
            grid: handoff_grid(self.cols, self.rows)?,
            size_events,
            last_evicted_grid,
        })
    }
}
