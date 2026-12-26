//! Web surface lifecycle and zoom for the Desktop workbench.

mod host;
mod page_zoom;

pub use host::{SLOW_AFTER, WebHost, WebHostEffect, WebHostEvent, WebHostFailure, WebHostPhase};
pub use page_zoom::{PageZoom, PageZoomLevel};
