use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use nsh_core::prelude::PropEnum;
use serde::{Deserialize, Serialize};
use sigo_types::id::PreviewWindowId;

/// The states of the board `DeskLivePreview`, as TSX reads them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum LivePreviewState {
    #[default]
    Opening,
    Slow,
    Waking,
    Ready,
    Reconnecting,
    Offline,
    OfflineAtOpen,
    ServerStopped,
    Expired,
    Unavailable,
}

impl From<sigo_live_preview_client::LivePreviewState> for LivePreviewState {
    fn from(value: sigo_live_preview_client::LivePreviewState) -> Self {
        use sigo_live_preview_client::LivePreviewState as State;
        match value {
            State::Opening => Self::Opening,
            State::Slow => Self::Slow,
            State::Waking => Self::Waking,
            State::Ready => Self::Ready,
            State::Reconnecting => Self::Reconnecting,
            State::Offline => Self::Offline,
            State::OfflineAtOpen => Self::OfflineAtOpen,
            State::ServerStopped => Self::ServerStopped,
            State::Expired => Self::Expired,
            State::Unavailable => Self::Unavailable,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct LivePreviewHistoryVm {
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

/// One window, as TSX reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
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
    #[serde(flatten)]
    pub history: LivePreviewHistoryVm,
    /// Whether the terminal that ran the site is known.
    pub has_terminal: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct LivePreviewSnapshot {
    pub windows: Vec<LivePreviewWindowVm>,
}

impl From<sigo_live_preview_client::LivePreviewSnapshot> for LivePreviewSnapshot {
    fn from(snapshot: sigo_live_preview_client::LivePreviewSnapshot) -> Self {
        Self {
            windows: snapshot
                .windows
                .into_iter()
                .map(|window| LivePreviewWindowVm {
                    id: window.id.into(),
                    title: window.title,
                    computer: window.computer,
                    bot: window.bot,
                    state: window.state.into(),
                    focus_request: window.focus_request,
                    has_words: window.has_words,
                    history: LivePreviewHistoryVm {
                        can_go_back: window.history.can_go_back,
                        can_go_forward: window.history.can_go_forward,
                    },
                    has_terminal: window.has_terminal,
                })
                .collect(),
        }
    }
}
