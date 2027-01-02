//! Web surface lifecycle and zoom for the Desktop workbench.

mod appearance;
mod bridge;
mod carrier;
mod host;
mod kept_messages;
mod page_zoom;
mod routes;
mod snapshot;
mod state;
mod surface;

pub use appearance::default_data_dir;
pub use bridge::{BridgeError, BridgePort, BridgeRouter, Incoming, Preview, RequestedTerminal};
pub use carrier::{CarrierBridge, CarrierBridgeSnapshot, CarrierPort, ResolveError};
pub use host::{SLOW_AFTER, WebHost, WebHostEffect, WebHostEvent, WebHostFailure, WebHostPhase};
pub use kept_messages::KeptMessages;
pub use page_zoom::{PageZoom, PageZoomLevel};
pub use routes::{normalize_web_route, settings_section_for_route};
pub use snapshot::{Presentation, Snapshot, Tab};
pub use state::{Command, MAX_WEB_TABS};
pub use surface::{Outcome, SurfacePort, WebSurface};
