use crate::binding_id::JsId;
use crate::live_preview::machine::LivePreviewState;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_types::id::PreviewWindowId;

/// One window, as TSX reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact"
)]
pub struct LivePreviewWindowVm {
    pub id: JsId<PreviewWindowId>,
    /// Grows when the person opens the same preview again, which brings its window to the front.
    pub focus_request: u32,
    pub title: String,
    pub computer: String,
    /// Empty when the Bot is not known here.
    pub bot: String,
    pub state: LivePreviewState,
    /// `false` in the first moment of a wait, which shows no words.
    pub has_words: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    /// Whether the terminal that ran the site is known.
    pub has_terminal: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct LivePreviewSnapshot {
    pub windows: Vec<LivePreviewWindowVm>,
}
