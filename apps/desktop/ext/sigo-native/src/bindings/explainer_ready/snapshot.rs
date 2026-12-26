use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_types::id::{ExplainerId, PaneId};

/// One card, as TSX reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerReadyCardVm {
    pub pane_id: JsId<PaneId>,
    pub explainer_id: JsId<ExplainerId>,
    pub title: String,
    /// `data:` URL of the picture, or empty while there is none.
    pub thumbnail: String,
    /// The line with the cursor, in points from the top of the pane. The card stays off it.
    pub cursor_top: u32,
    pub cursor_bottom: u32,
}

/// The cards whose terminal is on a pane now.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerReadySnapshot {
    pub cards: Vec<ExplainerReadyCardVm>,
}
