//! Native menu and alert probe for `automation` builds (`SIGO-1103`).
//!
//! Records the most recently opened popup menu model from TSX (`Menu.ts`) and lets the
//! `sigo.automation.v1` JSON-RPC seam inspect it (`test.menu.snapshot`) and trigger an item
//! callback by id (`test.menu.select`). It also lists the native alerts (`test.alert.list`), which
//! AppKit draws outside the app's own tree.

use std::sync::{Arc, Mutex, OnceLock};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::binding_id::JsId;
use crate::state::ShellError;

macro_rules! menu_key {
    ($name:ident) => {
        #[derive(Debug, Clone, PartialEq, Eq, Hash)]
        pub struct $name(Arc<str>);

        impl std::str::FromStr for $name {
            type Err = &'static str;

            fn from_str(value: &str) -> Result<Self, Self::Err> {
                if value.trim().is_empty() {
                    return Err("Invalid menu identifier. Reopen the menu and try again.");
                }
                Ok(Self(Arc::from(value)))
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }
    };
}

// Native menus may use stable commands, role names or the item label as a key.
menu_key!(MenuItemId);
menu_key!(MenuId);

impl MenuItemId {
    pub(crate) fn from_static(value: &'static str) -> Self {
        debug_assert!(!value.trim().is_empty());
        Self(Arc::from(value))
    }
}

static SHARED_MENU_PROBE: OnceLock<MenuProbeController> = OnceLock::new();

/// Process-wide menu probe shared between `SigoMenuProbe` JS bindings and `sigo.automation.v1`.
pub fn shared() -> &'static MenuProbeController {
    SHARED_MENU_PROBE.get_or_init(MenuProbeController::new)
}

/// Serialized item from a native `Menu.popup` invocation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "mirrors the TSX popup menu item: each flag is one independent item attribute"
)]
pub struct MenuProbeItem {
    #[serde(default)]
    pub id: Option<JsId<MenuItemId>>,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub shortcut: Option<String>,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub checked: Option<bool>,
    #[serde(default)]
    pub destructive: bool,
    #[serde(default)]
    pub has_icon: bool,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub status_dot: bool,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub submenu: Vec<MenuProbeItem>,
}

/// Snapshot of the last recorded popup menu model.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuProbeSnapshot {
    pub open: bool,
    pub revision: u64,
    pub menu_id: Option<JsId<MenuId>>,
    pub items: Vec<MenuProbeItem>,
    pub selected_id: Option<JsId<MenuItemId>>,
}

/// Text of a native alert that Sigo showed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AlertRecord {
    pub title: String,
    pub description: String,
}

/// Pending selection request pushed from automation to TSX via `SigoMenuProbe.pendingSelection`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct MenuSelectionRequest {
    pub revision: u64,
    pub menu_id: Option<JsId<MenuId>>,
    pub item_id: Option<JsId<MenuItemId>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordPopupPayload {
    #[serde(default)]
    menu_id: Option<JsId<MenuId>>,
    #[serde(default)]
    items: Vec<MenuProbeItem>,
}

struct MenuProbeInner {
    snapshot: MenuProbeSnapshot,
    selection_revision: u64,
    alerts: Vec<AlertRecord>,
}

/// Thread-safe menu probe shared between `SigoMenuProbe` JS bindings and `sigo.automation.v1`.
#[derive(Clone)]
pub struct MenuProbeController {
    inner: Arc<Mutex<MenuProbeInner>>,
    selection_tx: watch::Sender<MenuSelectionRequest>,
}

impl Default for MenuProbeController {
    fn default() -> Self {
        Self::new()
    }
}

impl MenuProbeController {
    /// Creates an empty menu probe with no recorded popup.
    pub fn new() -> Self {
        let (selection_tx, _) = watch::channel(MenuSelectionRequest::default());
        Self {
            inner: Arc::new(Mutex::new(MenuProbeInner {
                snapshot: MenuProbeSnapshot::default(),
                selection_revision: 0,
                alerts: Vec::new(),
            })),
            selection_tx,
        }
    }

    /// Returns the most recently recorded popup menu snapshot.
    pub fn snapshot(&self) -> Result<MenuProbeSnapshot, ShellError> {
        let guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
        Ok(guard.snapshot.clone())
    }

    /// Returns the current pending selection request.
    pub fn pending_selection(&self) -> MenuSelectionRequest {
        self.selection_tx.borrow().clone()
    }

    /// Subscribes to selection requests from automation.
    pub fn subscribe_selection(&self) -> watch::Receiver<MenuSelectionRequest> {
        self.selection_tx.subscribe()
    }

    /// Records a popup menu model from a JSON payload sent by TSX.
    pub fn record_popup_json(&self, payload_json: &str) -> Result<MenuProbeSnapshot, ShellError> {
        let payload: RecordPopupPayload = serde_json::from_str(payload_json).map_err(|err| {
            ShellError::InvalidIntent(format!(
                "Reopen the menu and try again. Invalid menu payload: {err}"
            ))
        })?;
        self.record_popup(payload.menu_id, payload.items)
    }

    /// Records a popup menu model and marks it open.
    pub fn record_popup(
        &self,
        menu_id: Option<JsId<MenuId>>,
        items: Vec<MenuProbeItem>,
    ) -> Result<MenuProbeSnapshot, ShellError> {
        let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
        guard.snapshot.revision = guard.snapshot.revision.saturating_add(1);
        guard.snapshot.open = true;
        guard.snapshot.menu_id = menu_id;
        guard.snapshot.items = items;
        guard.snapshot.selected_id = None;
        Ok(guard.snapshot.clone())
    }

    /// Marks the active popup closed while keeping its items inspectable in `snapshot()`.
    pub fn mark_closed(&self) -> Result<MenuProbeSnapshot, ShellError> {
        let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
        guard.snapshot.open = false;
        Ok(guard.snapshot.clone())
    }

    /// Records a native alert as it is shown.
    pub fn record_alert(&self, title: String, description: String) -> Result<(), ShellError> {
        let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
        guard.alerts.push(AlertRecord { title, description });
        Ok(())
    }

    /// Returns every recorded alert, oldest first.
    pub fn alerts(&self) -> Result<Vec<AlertRecord>, ShellError> {
        let guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
        Ok(guard.alerts.clone())
    }

    /// Selects an enabled item by `item_id` from the last recorded popup menu model.
    pub fn select(&self, item_id: &MenuItemId) -> Result<MenuSelectionRequest, ShellError> {
        let request = {
            let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            match find_item(&guard.snapshot.items, item_id) {
                None => {
                    return Err(ShellError::InvalidIntent(format!(
                        "menu item '{}' not found in last popup menu. Reopen the menu and try again.",
                        item_id.as_ref()
                    )));
                }
                Some(item) if item.disabled => {
                    return Err(ShellError::InvalidIntent(format!(
                        "menu item '{}' is disabled",
                        item_id.as_ref()
                    )));
                }
                Some(_) => {}
            }
            guard.selection_revision = guard.selection_revision.saturating_add(1);
            guard.snapshot.selected_id = Some(item_id.clone().into());
            guard.snapshot.open = false;
            MenuSelectionRequest {
                revision: guard.selection_revision,
                menu_id: guard.snapshot.menu_id.clone(),
                item_id: Some(item_id.clone().into()),
            }
        };
        self.selection_tx.send_replace(request.clone());
        Ok(request)
    }

    /// Acknowledges a processed selection request from TSX.
    pub fn ack_selection(&self, revision: u64) -> Result<(), ShellError> {
        let current = self.selection_tx.borrow().clone();
        if current.revision == revision && current.item_id.is_some() {
            self.selection_tx.send_replace(MenuSelectionRequest {
                revision,
                menu_id: current.menu_id,
                item_id: None,
            });
        }
        Ok(())
    }
}

fn find_item<'a>(items: &'a [MenuProbeItem], target_id: &MenuItemId) -> Option<&'a MenuProbeItem> {
    for item in items {
        if item.id.as_ref().map(JsId::as_ref) == Some(target_id) {
            return Some(item);
        }
        if let Some(found) = find_item(&item.submenu, target_id) {
            return Some(found);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_item(id: &str, label: &str, disabled: bool) -> MenuProbeItem {
        MenuProbeItem {
            id: Some(id.parse().unwrap()),
            kind: "item".to_owned(),
            label: Some(label.to_owned()),
            role: None,
            shortcut: None,
            disabled,
            checked: None,
            destructive: false,
            has_icon: false,
            icon: None,
            status_dot: false,
            symbol: None,
            submenu: Vec::new(),
        }
    }

    #[test]
    fn records_popup_and_selects_nested_enabled_item() {
        let probe = MenuProbeController::new();
        let mut parent = sample_item("more", "More", false);
        parent
            .submenu
            .push(sample_item("split-right", "Split right", false));
        let snap = probe
            .record_popup(
                Some("pane-menu".parse().unwrap()),
                vec![sample_item("rename", "Rename", false), parent],
            )
            .expect("record popup");
        assert!(snap.open);
        assert_eq!(snap.revision, 1);
        assert_eq!(snap.menu_id.as_ref().map(JsId::as_str), Some("pane-menu"));

        let req = probe
            .select(&"split-right".parse().unwrap())
            .expect("select nested item");
        assert_eq!(req.revision, 1);
        assert_eq!(req.item_id.as_ref().map(JsId::as_str), Some("split-right"));
        assert_eq!(
            probe.pending_selection().item_id.as_ref().map(JsId::as_str),
            Some("split-right")
        );

        let after = probe.snapshot().expect("snapshot");
        assert!(!after.open);
        assert_eq!(
            after.selected_id.as_ref().map(JsId::as_str),
            Some("split-right")
        );

        probe.ack_selection(req.revision).expect("ack");
        assert_eq!(probe.pending_selection().item_id, None);
    }

    #[test]
    fn preserves_popup_keys_and_rejects_a_blank_key_before_replacing_the_menu() {
        let probe = MenuProbeController::new();
        let snapshot = probe.record_popup_json(r#"{"menuId":"files-row-menu-/tmp/中文","items":[{"id":"Open file","label":"Open file"}]}"#).unwrap();
        let request = probe.select(&"Open file".parse().unwrap()).unwrap();
        assert_eq!(
            serde_json::to_value(request).unwrap(),
            serde_json::json!({
                "revision": 1, "menuId": "files-row-menu-/tmp/中文", "itemId": "Open file"
            })
        );
        assert!(
            probe
                .record_popup_json(r#"{"menuId":"new","items":[{"id":"  "}]}"#)
                .is_err()
        );
        assert_eq!(probe.snapshot().unwrap().menu_id, snapshot.menu_id);
    }

    #[test]
    fn rejects_disabled_or_missing_items() {
        let probe = MenuProbeController::new();
        probe
            .record_popup(
                None,
                vec![sample_item("disabled-item", "Unavailable", true)],
            )
            .expect("record popup");

        let disabled_err = probe
            .select(&"disabled-item".parse().unwrap())
            .expect_err("disabled item must fail");
        assert!(disabled_err.to_string().contains("disabled"));

        let missing_err = probe
            .select(&"does-not-exist".parse().unwrap())
            .expect_err("missing item must fail");
        assert!(missing_err.to_string().contains("not found"));
    }

    #[test]
    fn mark_closed_preserves_recorded_items() {
        let probe = MenuProbeController::new();
        probe
            .record_popup(
                Some("create".parse().unwrap()),
                vec![sample_item("term", "Terminal", false)],
            )
            .expect("record");
        let closed = probe.mark_closed().expect("close");
        assert!(!closed.open);
        assert_eq!(closed.items.len(), 1);
        assert_eq!(closed.items[0].id.as_ref().map(JsId::as_str), Some("term"));
    }
}
