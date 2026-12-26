//! Chat views of the panes (`SigoChat`): which pane shows Chat instead of its terminal, and the
//! open views over `sigo-chat-client` (ADR-0102).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::time::Instant;

use nsh_core::prelude::{JsObject, SharedString, Signal, signal, spawn};
use serde::{Deserialize, Serialize};
use sigo_chat_client::{
    ChatConnect, ChatPort, ChatRow, ChatTarget, ChatTerminal, ChatTerminals, ChatWatch,
};
use sigo_environment_client::transport::BoxFuture;
use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::state::ShellError;
use crate::workbench::WorkbenchManager;

const VIEW_PREFS_FILE: &str = "chat-view-prefs.json";

/// Acyclic snapshot of per-pane Terminal <-> Chat view modes (`"terminal" | "chat"`).
///
/// Only updates when a user explicitly toggles a pane between Terminal and Chat — never during
/// Chat message streaming.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ChatViewModesSnapshot {
    /// JSON map `{ "<paneId>": "terminal" | "chat", ... }` for active panes.
    pub pane_modes_json: String,
    /// JSON map `{ "<terminalId>": "terminal" | "chat", ... }` of persisted per-device preferences.
    pub terminal_prefs_json: String,
    /// Monotonic revision incremented only on explicit view-mode toggles.
    pub revision: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedViewPrefs {
    /// Per-device terminal view mode preferences (never synced across devices; ADR-0086).
    terminals: BTreeMap<String, String>,
}

/// One row of a Chat for a view: `json` is its `sigo.chat.v1.ChatRow`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ChatRowVm {
    pub id: SharedString,
    pub json: SharedString,
}

impl From<&ChatRow> for ChatRowVm {
    fn from(row: &ChatRow) -> Self {
        Self {
            id: Arc::clone(&row.id).into(),
            json: Arc::clone(&row.json).into(),
        }
    }
}

/// One open Chat view. Dropping it ends its signals and lets its terminal go.
struct OpenView {
    id: String,
    pane_id: String,
    chat: ChatTerminal,
    closed: CancellationToken,
    _watch: ChatWatch,
}

impl Drop for OpenView {
    fn drop(&mut self) {
        self.closed.cancel();
    }
}

struct ChatControllerInner {
    workbench: WorkbenchManager,
    prefs_path: PathBuf,
    terminals: ChatTerminals,
    /// The one opened last at the end.
    open: Mutex<Vec<OpenView>>,
    pane_modes: RwLock<BTreeMap<String, String>>,
    terminal_prefs: RwLock<BTreeMap<String, String>>,
    view_modes_tx: watch::Sender<ChatViewModesSnapshot>,
    next_view_id: AtomicU64,
    view_mode_revision: AtomicU64,
}

/// Chat reaches the computer in front of the window.
struct FrontComputer(WorkbenchManager);

impl ChatConnect for FrontComputer {
    fn port(&self, target: &ChatTarget) -> Option<Arc<dyn ChatPort>> {
        let connected = self.0.connected_core();
        let front = connected.filter(|core| core.environment_id == target.environment_id)?;
        Some(Arc::new(front.env))
    }

    fn changed(&self) -> BoxFuture<'static, ()> {
        let mut front = self.0.subscribe_connected_core();
        Box::pin(async move {
            // The workbench lives as long as the app.
            let _ = front.changed().await;
        })
    }
}

/// Process-wide native Chat controller owned by `CompositionRoot`.
#[derive(Clone)]
pub struct ChatController {
    inner: Arc<ChatControllerInner>,
}

impl ChatController {
    /// Creates a new Chat controller bound to `workbench`, loading any locally persisted
    /// per-device Terminal/Chat preferences (`0600`, never synced; ADR-0086).
    #[must_use]
    pub fn new(workbench: WorkbenchManager) -> Self {
        let prefs_path = workbench.state_dir().join(VIEW_PREFS_FILE);
        let terminal_prefs = load_view_prefs(&prefs_path);
        let initial = build_view_modes_snapshot(&BTreeMap::new(), &terminal_prefs, 0);
        let (view_modes_tx, _) = watch::channel(initial);
        let terminals = ChatTerminals::new(Arc::new(FrontComputer(workbench.clone())));
        Self {
            inner: Arc::new(ChatControllerInner {
                workbench,
                prefs_path,
                terminals,
                open: Mutex::default(),
                pane_modes: RwLock::new(BTreeMap::new()),
                terminal_prefs: RwLock::new(terminal_prefs),
                view_modes_tx,
                next_view_id: AtomicU64::new(1),
                view_mode_revision: AtomicU64::new(0),
            }),
        }
    }

    /// Returns the latest per-pane Terminal <-> Chat view-mode snapshot.
    #[must_use]
    pub fn view_modes_snapshot(&self) -> ChatViewModesSnapshot {
        self.inner.view_modes_tx.borrow().clone()
    }

    /// Subscribes to explicit Terminal <-> Chat view-mode toggles.
    #[must_use]
    pub fn subscribe_view_modes(&self) -> watch::Receiver<ChatViewModesSnapshot> {
        self.inner.view_modes_tx.subscribe()
    }

    /// Returns the effective view mode (`"terminal"` by default on Desktop; ADR-0086) for a
    /// terminal, plus whether an explicit per-device preference was stored.
    #[must_use]
    pub fn view_mode_for_terminal(&self, terminal_id: &str) -> (String, bool) {
        let prefs = self
            .inner
            .terminal_prefs
            .read()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(saved) = prefs.get(terminal_id) {
            (saved.clone(), true)
        } else {
            (String::from("terminal"), false)
        }
    }

    /// Returns the active view mode for a pane (checking explicit pane override, then per-device
    /// terminal preference, defaulting to `"terminal"` on Desktop per ADR-0086).
    #[must_use]
    pub fn view_mode_for_pane(&self, pane_id: &str, terminal_id: Option<&str>) -> String {
        if let Some(mode) = self
            .inner
            .pane_modes
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(pane_id)
            .cloned()
        {
            return mode;
        }
        if let Some(tid) = terminal_id
            && !tid.is_empty()
        {
            return self.view_mode_for_terminal(tid).0;
        }
        String::from("terminal")
    }

    /// Toggles same-pane Terminal <-> Chat visibility WITHOUT unmounting the terminal pane.
    ///
    /// Persists the per-device preference keyed by `terminal_id` (when non-empty) and returns
    /// `(updated_snapshot, elapsed_ms)`.
    pub fn set_pane_view_mode(
        &self,
        pane_id: &str,
        terminal_id: Option<&str>,
        raw_mode: &str,
    ) -> Result<(ChatViewModesSnapshot, f64), ShellError> {
        let started = Instant::now();
        let mode = match raw_mode.trim().to_ascii_lowercase().as_str() {
            "chat" => String::from("chat"),
            "terminal" => String::from("terminal"),
            other => {
                return Err(ShellError::InvalidIntent(format!(
                    "unsupported pane view mode '{other}' (expected 'terminal' or 'chat')"
                )));
            }
        };

        let resolved_terminal_id = terminal_id
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| {
                self.inner
                    .workbench
                    .terminal_pane(pane_id)
                    .map(|p| p.address().terminal_id.clone())
            });

        {
            let mut pane_modes = self
                .inner
                .pane_modes
                .write()
                .unwrap_or_else(PoisonError::into_inner);
            pane_modes.insert(pane_id.to_owned(), mode.clone());
        }

        if let Some(tid) = resolved_terminal_id {
            let mut prefs = self
                .inner
                .terminal_prefs
                .write()
                .unwrap_or_else(PoisonError::into_inner);
            prefs.insert(tid, mode.clone());
            save_view_prefs(&self.inner.prefs_path, &prefs);
        }

        // Keep the terminal pane mounted; only flip Metal surface visibility so GPU rendering
        // pauses while Chat is shown and resumes in < 10 ms on switch back (ADR-0087 §4).
        self.inner
            .workbench
            .set_pane_drawn(pane_id, mode == "terminal");

        let rev = self
            .inner
            .view_mode_revision
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        let snapshot = {
            let pane_modes = self
                .inner
                .pane_modes
                .read()
                .unwrap_or_else(PoisonError::into_inner);
            let prefs = self
                .inner
                .terminal_prefs
                .read()
                .unwrap_or_else(PoisonError::into_inner);
            build_view_modes_snapshot(&pane_modes, &prefs, rev)
        };
        let _ = self.inner.view_modes_tx.send_replace(snapshot.clone());
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        Ok((snapshot, elapsed_ms))
    }

    /// Opens a Chat view for a pane and returns its id. Empty parts of `target` come from the
    /// terminal mounted in the pane.
    pub fn open(
        &self,
        runtime: &Handle,
        pane_id: &str,
        target: ChatTarget,
    ) -> Result<String, ShellError> {
        let connected = self.inner.workbench.connected_core();
        let mounted = self.inner.workbench.terminal_pane(pane_id);
        let mounted = mounted.as_ref().map(|pane| pane.address());
        let or = |given: String, mounted: Option<&String>| {
            if given.is_empty() {
                mounted.cloned().unwrap_or_default()
            } else {
                given
            }
        };
        let target = ChatTarget {
            environment_id: or(target.environment_id, mounted.map(|at| &at.environment_id)),
            core_id: or(target.core_id, mounted.map(|at| &at.core_id)),
            terminal_id: or(target.terminal_id, mounted.map(|at| &at.terminal_id)),
        };
        if target.terminal_id.is_empty() {
            return Err(ShellError::PaneNotFound(format!(
                "no terminal in pane '{pane_id}'"
            )));
        }
        let computer = connected
            .map(|core| core.computer_name)
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| String::from("The computer"));
        let chat = self.inner.terminals.open(target, computer);
        let view = OpenView {
            id: format!(
                "chat-{}",
                self.inner.next_view_id.fetch_add(1, Ordering::Relaxed)
            ),
            pane_id: pane_id.to_owned(),
            closed: CancellationToken::new(),
            _watch: chat.watch(runtime),
            chat,
        };
        let id = view.id.clone();
        self.views().push(view);
        Ok(id)
    }

    /// The Chat of an open view, by the view's id or its pane's.
    pub fn chat(&self, view_or_pane: &str) -> Result<ChatTerminal, ShellError> {
        self.find(view_or_pane, |view| view.chat.clone())
    }

    /// The rows of an open view, until it closes. Called where NSH's reactive graph runs.
    pub fn rows(&self, view_id: &str) -> Result<Signal<Vec<ChatRowVm>>, ShellError> {
        self.find(view_id, |view| {
            show_while_open(view.chat.rows(), view.closed.clone(), |rows| {
                rows.iter().map(ChatRowVm::from).collect()
            })
        })
    }

    /// Everything else of an open view as JSON, until it closes.
    pub fn view(&self, view_id: &str) -> Result<Signal<SharedString>, ShellError> {
        self.find(view_id, |view| {
            show_while_open(view.chat.view(), view.closed.clone(), |json| {
                Arc::clone(json).into()
            })
        })
    }

    /// Closes the views with this id, or of this pane.
    pub fn close(&self, view_or_pane: &str) {
        self.views()
            .retain(|view| view.id != view_or_pane && view.pane_id != view_or_pane);
    }

    /// Closes every view during application shutdown.
    pub fn shutdown(&self) {
        self.views().clear();
    }

    fn views(&self) -> MutexGuard<'_, Vec<OpenView>> {
        self.inner
            .open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn find<T>(
        &self,
        view_or_pane: &str,
        read: impl FnOnce(&OpenView) -> T,
    ) -> Result<T, ShellError> {
        self.views()
            .iter()
            .rev()
            .find(|view| view.id == view_or_pane || view.pane_id == view_or_pane)
            .map(read)
            .ok_or_else(|| ShellError::PaneNotFound(view_or_pane.to_owned()))
    }
}

/// An NSH signal of what `receiver` holds, as `show` gives it, until `closed`.
fn show_while_open<T, V>(
    mut receiver: watch::Receiver<T>,
    closed: CancellationToken,
    show: fn(&T) -> V,
) -> Signal<V>
where
    T: Send + Sync + 'static,
    V: Clone + PartialEq + 'static,
{
    let shown = signal(show(&receiver.borrow_and_update()));
    drop(spawn(async move {
        loop {
            tokio::select! {
                () = closed.cancelled() => return,
                changed = receiver.changed() => {
                    if changed.is_err() {
                        return;
                    }
                }
            }
            let next = show(&receiver.borrow_and_update());
            shown.set(next);
        }
    }));
    shown
}

fn build_view_modes_snapshot(
    pane_modes: &BTreeMap<String, String>,
    terminal_prefs: &BTreeMap<String, String>,
    revision: u64,
) -> ChatViewModesSnapshot {
    ChatViewModesSnapshot {
        pane_modes_json: serde_json::to_string(pane_modes).unwrap_or_else(|_| String::from("{}")),
        terminal_prefs_json: serde_json::to_string(terminal_prefs)
            .unwrap_or_else(|_| String::from("{}")),
        revision,
    }
}

fn load_view_prefs(path: &Path) -> BTreeMap<String, String> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<PersistedViewPrefs>(&raw)
        .map(|p| p.terminals)
        .unwrap_or_default()
}

fn save_view_prefs(path: &Path, terminals: &BTreeMap<String, String>) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = PersistedViewPrefs {
        terminals: terminals.clone(),
    };
    let Ok(serialized) = serde_json::to_string_pretty(&payload) else {
        return;
    };
    if std::fs::write(path, serialized).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
    }
}

#[cfg(feature = "automation")]
pub async fn handle_automation_method(
    method: &str,
    params: &serde_json::Value,
    chat: &ChatController,
    workbench: &WorkbenchManager,
) -> Result<serde_json::Value, (i32, String)> {
    use serde_json::json;

    let opt_str = |key: &str| -> Option<String> {
        params
            .get(key)
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    };
    let opened = || {
        let key = opt_str("viewId").or_else(|| opt_str("paneId"));
        chat.chat(&key.unwrap_or_default())
            .map_err(|err| (-32000, err.to_string()))
    };
    let parsed = |text: &str| {
        serde_json::from_str::<serde_json::Value>(text).map_err(|err| (-32000, err.to_string()))
    };

    match method {
        "chat.open" => {
            let pane_id = opt_str("paneId").unwrap_or_else(|| String::from("pane-0"));
            let target = ChatTarget {
                environment_id: opt_str("environmentId").unwrap_or_default(),
                core_id: opt_str("coreId").unwrap_or_default(),
                terminal_id: opt_str("terminalId").unwrap_or_default(),
            };
            let id = chat
                .open(&Handle::current(), &pane_id, target)
                .map_err(|err| (-32000, err.to_string()))?;
            Ok(json!({ "viewId": id }))
        }
        "chat.snapshot" => {
            let opened = opened()?;
            let rows = Arc::clone(&opened.rows().borrow());
            let rows: Result<Vec<_>, _> = rows.iter().map(|row| parsed(&row.json)).collect();
            let view = Arc::clone(&opened.view().borrow());
            Ok(json!({ "rows": rows?, "view": parsed(&view)? }))
        }
        "chat.send" => {
            let text = opt_str("text").ok_or_else(|| (-32602, String::from("missing text")))?;
            let replace_draft = params
                .get("replaceDraft")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let refusal = opened()?.send(text, Vec::new(), replace_draft).await;
            Ok(json!({ "refusal": parsed(&refusal)? }))
        }
        "chat.answer" => {
            let answers = params.get("answers").cloned().unwrap_or_default();
            let answers =
                serde_json::from_value(answers).map_err(|err| (-32602, err.to_string()))?;
            let request_id = opt_str("requestId").unwrap_or_default();
            let refusal = opened()?.answer(request_id, answers).await;
            Ok(json!({ "refusal": parsed(&refusal)? }))
        }
        "chat.close" => {
            let key = opt_str("viewId").or_else(|| opt_str("paneId"));
            chat.close(&key.unwrap_or_default());
            Ok(json!({ "ok": true }))
        }
        "chat.getViewMode" => {
            let pane_id = opt_str("paneId").unwrap_or_default();
            let terminal_id = opt_str("terminalId").or_else(|| {
                (!pane_id.is_empty())
                    .then(|| workbench.terminal_pane(&pane_id))
                    .flatten()
                    .map(|p| p.address().terminal_id.clone())
            });
            let (persisted_mode, persisted) = terminal_id.as_deref().map_or_else(
                || (String::from("terminal"), false),
                |tid| chat.view_mode_for_terminal(tid),
            );
            let mode = if pane_id.is_empty() {
                persisted_mode
            } else {
                chat.view_mode_for_pane(&pane_id, terminal_id.as_deref())
            };
            Ok(json!({
                "mode": mode,
                "persisted": persisted,
                "terminalId": terminal_id,
                "viewModes": chat.view_modes_snapshot(),
            }))
        }
        "chat.setViewMode" => {
            let pane_id = opt_str("paneId").unwrap_or_else(|| String::from("pane-0"));
            let terminal_id = opt_str("terminalId");
            let mode = opt_str("mode").ok_or_else(|| (-32602, String::from("missing mode")))?;
            let (snapshot, elapsed_ms) = chat
                .set_pane_view_mode(&pane_id, terminal_id.as_deref(), &mode)
                .map_err(|err| (-32602, err.to_string()))?;
            Ok(json!({
                "ok": true,
                "paneId": pane_id,
                "mode": mode,
                "toggleElapsedMs": elapsed_ms,
                "viewModes": snapshot,
            }))
        }
        "chat.copyText" => {
            let text = opt_str("text").ok_or_else(|| (-32602, String::from("missing text")))?;
            let wrote = workbench.interactions().write_clipboard_text(&text);
            let read_back = match workbench.interactions().read_clipboard() {
                crate::terminal_interactions::ClipboardPayload::Text(value) => value,
                _ => String::new(),
            };
            Ok(json!({
                "ok": wrote,
                "copiedLen": text.len(),
                "readBack": read_back,
                "matched": wrote && read_back == text,
            }))
        }
        _ => Err((-32601, format!("unknown chat automation method: {method}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ShellStore;

    #[test]
    fn defaults_to_terminal_and_persists_per_device_view_preference() {
        let tmp =
            std::env::temp_dir().join(format!("sigo-chat-prefs-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let prefs_file = tmp.join(VIEW_PREFS_FILE);

        let store = ShellStore::new();
        let wb = WorkbenchManager::new(store);
        let controller = ChatController::new(wb);

        // Desktop defaults to Terminal view per ADR-0086.
        let (mode, persisted) = controller.view_mode_for_terminal("t-nonexistent");
        assert_eq!(mode, "terminal");
        assert!(!persisted);

        // Saving per-device preference writes 0600 file and reloads cleanly.
        let mut prefs = BTreeMap::new();
        prefs.insert(String::from("t-claude"), String::from("chat"));
        save_view_prefs(&prefs_file, &prefs);
        let reloaded = load_view_prefs(&prefs_file);
        assert_eq!(reloaded.get("t-claude").map(String::as_str), Some("chat"));

        // Invalid view mode is rejected with typed error.
        let err = controller.set_pane_view_mode("pane-0", Some("t1"), "invalid");
        assert!(err.is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
