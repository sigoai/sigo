use serde::{Deserialize, Serialize};

use crate::TerminalPane;

/// Where a scrollback shortcut moves the viewport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TerminalScrollTarget {
    PageUp,
    PageDown,
    Top,
    Bottom,
}

impl TerminalScrollTarget {
    /// Moves `pane`'s viewport.
    pub fn apply(self, pane: &TerminalPane) {
        let page = isize::try_from(pane.view_model().rows.saturating_sub(1).max(1)).unwrap_or(1);
        let _ = match self {
            Self::PageUp => pane.scroll_by_rows(-page),
            Self::PageDown => pane.scroll_by_rows(page),
            Self::Top => pane.scroll_to_top(),
            Self::Bottom => pane.scroll_to_bottom(),
        };
    }
}
