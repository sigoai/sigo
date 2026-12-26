//! Native Live Preview adapter. The client owns address validation and navigation policy.

pub(crate) mod controller;
pub(crate) mod port;
pub(crate) use sigo_live_preview_client as machine;
pub(crate) use sigo_live_preview_client::{PreviewEntry, PreviewHost};
