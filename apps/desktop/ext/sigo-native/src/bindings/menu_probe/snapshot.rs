use crate::binding_id::JsId;
use crate::menu_probe::{MenuId, MenuItemId};
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};

/// Pending selection request pushed from automation to TSX via `SigoMenuProbe.pendingSelection`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct MenuSelectionRequest {
    pub revision: u64,
    pub menu_id: Option<JsId<MenuId>>,
    pub item_id: Option<JsId<MenuItemId>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum MenuItemKind {
    Item,
    Separator,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct MenuDecorationVm {
    #[serde(default)]
    #[prop(default)]
    pub has_icon: bool,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    #[prop(default)]
    pub status_dot: bool,
    #[serde(default)]
    pub symbol: Option<String>,
}

/// Serialized item from a native `Menu.popup` invocation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct MenuProbeItem {
    #[serde(default)]
    pub id: Option<JsId<MenuItemId>>,
    pub kind: MenuItemKind,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub shortcut: Option<String>,
    #[serde(default)]
    #[prop(default)]
    pub disabled: bool,
    #[serde(default)]
    pub checked: Option<bool>,
    #[serde(default)]
    #[prop(default)]
    pub destructive: bool,
    #[serde(flatten)]
    pub decoration: MenuDecorationVm,
    #[serde(default)]
    #[prop(default)]
    pub submenu: Vec<MenuProbeItem>,
}

/// Snapshot of the last recorded popup menu model.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct MenuProbeSnapshot {
    pub open: bool,
    pub menu_id: Option<JsId<MenuId>>,
    pub items: Vec<MenuProbeItem>,
    pub selected_id: Option<JsId<MenuItemId>>,
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub struct PopupMenu {
    pub menu_id: Option<JsId<MenuId>>,
    pub items: Vec<MenuProbeItem>,
}
