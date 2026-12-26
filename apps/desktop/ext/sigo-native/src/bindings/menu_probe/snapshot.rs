use crate::binding_id::JsId;
use crate::menu_probe::{MenuId, MenuItemId};
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};

/// Pending selection request pushed from automation to TSX via `SigoMenuProbe.pendingSelection`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct MenuSelectionRequest {
    pub revision: u64,
    pub menu_id: Option<JsId<MenuId>>,
    pub item_id: Option<JsId<MenuItemId>>,
}
