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

use crate::state::ShellError;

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
    pub id: Option<String>,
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
    pub menu_id: Option<String>,
    pub items: Vec<MenuProbeItem>,
    pub selected_id: Option<String>,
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
    pub menu_id: Option<String>,
    pub item_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordPopupPayload {
    #[serde(default)]
    menu_id: Option<String>,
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
            ShellError::InvalidIntent(format!("invalid menu probe payload: {err}"))
        })?;
        self.record_popup(payload.menu_id, payload.items)
    }

    /// Records a popup menu model and marks it open.
    pub fn record_popup(
        &self,
        menu_id: Option<String>,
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
    pub fn select(&self, item_id: &str) -> Result<MenuSelectionRequest, ShellError> {
        if item_id.trim().is_empty() {
            return Err(ShellError::InvalidIntent(
                "test.menu.select requires a non-empty id".into(),
            ));
        }
        let request = {
            let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            match find_item(&guard.snapshot.items, item_id) {
                None => {
                    return Err(ShellError::InvalidIntent(format!(
                        "menu item '{item_id}' not found in last popup menu"
                    )));
                }
                Some(item) if item.disabled => {
                    return Err(ShellError::InvalidIntent(format!(
                        "menu item '{item_id}' is disabled"
                    )));
                }
                Some(_) => {}
            }
            guard.selection_revision = guard.selection_revision.saturating_add(1);
            guard.snapshot.selected_id = Some(item_id.to_owned());
            guard.snapshot.open = false;
            MenuSelectionRequest {
                revision: guard.selection_revision,
                menu_id: guard.snapshot.menu_id.clone(),
                item_id: Some(item_id.to_owned()),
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

fn find_item<'a>(items: &'a [MenuProbeItem], target_id: &str) -> Option<&'a MenuProbeItem> {
    for item in items {
        if item.id.as_deref() == Some(target_id) {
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
            id: Some(id.to_owned()),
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
                Some("pane-menu".into()),
                vec![sample_item("rename", "Rename", false), parent],
            )
            .expect("record popup");
        assert!(snap.open);
        assert_eq!(snap.revision, 1);
        assert_eq!(snap.menu_id.as_deref(), Some("pane-menu"));

        let req = probe.select("split-right").expect("select nested item");
        assert_eq!(req.revision, 1);
        assert_eq!(req.item_id.as_deref(), Some("split-right"));
        assert_eq!(
            probe.pending_selection().item_id.as_deref(),
            Some("split-right")
        );

        let after = probe.snapshot().expect("snapshot");
        assert!(!after.open);
        assert_eq!(after.selected_id.as_deref(), Some("split-right"));

        probe.ack_selection(req.revision).expect("ack");
        assert_eq!(probe.pending_selection().item_id, None);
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
            .select("disabled-item")
            .expect_err("disabled item must fail");
        assert!(disabled_err.to_string().contains("disabled"));

        let missing_err = probe
            .select("does-not-exist")
            .expect_err("missing item must fail");
        assert!(missing_err.to_string().contains("not found"));
    }

    #[test]
    fn mark_closed_preserves_recorded_items() {
        let probe = MenuProbeController::new();
        probe
            .record_popup(
                Some("create".into()),
                vec![sample_item("term", "Terminal", false)],
            )
            .expect("record");
        let closed = probe.mark_closed().expect("close");
        assert!(!closed.open);
        assert_eq!(closed.items.len(), 1);
        assert_eq!(closed.items[0].id.as_deref(), Some("term"));
    }
}
