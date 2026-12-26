use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_shell_client::{ComputerFold, SidebarChrome};
use sigo_types::id::EnvironmentId;

/// The fold a person chose for one Computer, as TSX reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerFoldVm {
    pub environment_id: JsId<EnvironmentId>,
    pub open: bool,
}

/// Read-only view model of [`SidebarChrome`]. Hidden Bots are in the sidebar Bots slice.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct SidebarChromeSnapshot {
    pub sidebar_collapsed: bool,
    pub files_rail_open: bool,
    /// Only the Computers the person opened or folded.
    pub computer_folds: Vec<ComputerFoldVm>,
}

impl From<&SidebarChrome> for SidebarChromeSnapshot {
    fn from(chrome: &SidebarChrome) -> Self {
        Self {
            sidebar_collapsed: chrome.sidebar_collapsed,
            files_rail_open: chrome.files_rail_open,
            computer_folds: chrome
                .computers
                .iter()
                .map(|(environment_id, fold)| ComputerFoldVm {
                    environment_id: environment_id.clone().into(),
                    open: *fold == ComputerFold::Open,
                })
                .collect(),
        }
    }
}
