//! Desktop ports for the Chat view actor.

pub use crate::bindings::chat::snapshot::{ChatRowVm, ChatViewModesSnapshot};
use sigo_chat_client::{
    ChatConnect, ChatPort, ChatTarget, ChatTerminal, ChatView, ChatViewError, ChatViewPort,
    ChatViews, ViewMode, ViewModes,
};
pub use sigo_chat_client::{ChatSelection, ChatViewId};
use sigo_types::BoxFuture;
use sigo_types::id::{PaneId, TerminalId};
use std::sync::Arc;
use std::time::Instant;
use tokio::runtime::Handle;
use tokio::sync::watch;

use crate::state::ShellError;
use crate::workbench::WorkbenchManager;

impl From<ChatViewError> for ShellError {
    fn from(error: ChatViewError) -> Self {
        match error {
            ChatViewError::MissingPane | ChatViewError::Closed => {
                Self::PaneNotFound(error.to_string())
            }
            ChatViewError::InvalidMode(_) => Self::InvalidIntent(error.to_string()),
            ChatViewError::Busy => Self::Notice(error.to_string()),
        }
    }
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

impl ChatViewPort for FrontComputer {
    fn mounted(&self, pane_id: &PaneId) -> Option<ChatTarget> {
        let pane = self.0.terminal_pane(pane_id)?;
        let address = pane.address();
        Some(ChatTarget {
            environment_id: address.environment_id.clone(),
            core_id: address.core_id.clone(),
            terminal_id: address.terminal_id.clone(),
        })
    }

    fn computer_name(&self) -> Option<String> {
        self.0.connected_core().map(|core| core.computer_name)
    }

    fn set_pane_drawn(&self, pane: &PaneId, drawn: bool) {
        self.0.set_pane_drawn(pane, drawn);
    }
}

#[derive(Clone)]
pub struct ChatController {
    views: ChatViews,
}

impl ChatController {
    #[must_use]
    pub fn new(workbench: WorkbenchManager) -> Self {
        let state_dir = workbench.state_dir();
        let port = Arc::new(FrontComputer(workbench));
        Self {
            views: ChatViews::new(&state_dir, port),
        }
    }

    #[must_use]
    pub fn view_modes_snapshot(&self) -> ChatViewModesSnapshot {
        self.views.modes().into()
    }

    #[must_use]
    pub fn subscribe_view_modes(&self) -> watch::Receiver<ViewModes> {
        self.views.subscribe_modes()
    }

    #[must_use]
    pub fn view_mode_for_terminal(&self, terminal_id: &TerminalId) -> (String, bool) {
        let (mode, persisted) = self.views.modes().for_terminal(terminal_id);
        (mode.as_str().to_owned(), persisted)
    }

    #[must_use]
    pub fn view_mode_for_pane(&self, pane_id: &PaneId, terminal_id: Option<&TerminalId>) -> String {
        self.views
            .modes()
            .for_pane(pane_id, terminal_id)
            .as_str()
            .to_owned()
    }

    pub fn set_pane_view_mode(
        &self,
        pane_id: &PaneId,
        terminal_id: Option<&TerminalId>,
        raw_mode: &str,
    ) -> Result<(ChatViewModesSnapshot, f64), ShellError> {
        let started = Instant::now();
        let mode = raw_mode.parse::<ViewMode>()?;
        let snapshot = self.views.set_mode(pane_id, terminal_id, mode)?;
        Ok((snapshot.into(), started.elapsed().as_secs_f64() * 1000.0))
    }

    pub fn open(
        &self,
        runtime: &Handle,
        pane_id: &PaneId,
        target: ChatSelection,
    ) -> Result<String, ShellError> {
        Ok(self
            .views
            .open(runtime, pane_id, target)?
            .as_ref()
            .to_owned())
    }

    pub(crate) fn view(&self, id: &ChatViewId) -> Result<ChatView, ShellError> {
        Ok(self.views.view(id)?)
    }

    pub fn chat(&self, id: &ChatViewId) -> Result<ChatTerminal, ShellError> {
        Ok(self.view(id)?.chat)
    }

    pub fn close(&self, id: &ChatViewId) {
        self.views.close(id);
    }

    pub fn shutdown(&self) {
        self.views.shutdown();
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
    let invalid = || {
        (
            -32602,
            String::from("Refresh the workbench and select the Chat view again."),
        )
    };
    let opened = || {
        let key = opt_str("viewId").or_else(|| opt_str("paneId"));
        chat.chat(&key.unwrap_or_default().parse().map_err(|_| invalid())?)
            .map_err(|err| (-32000, err.to_string()))
    };
    let parsed = |text: &str| {
        serde_json::from_str::<serde_json::Value>(text).map_err(|err| (-32000, err.to_string()))
    };

    match method {
        "chat.open" => {
            let pane_id: PaneId = opt_str("paneId")
                .unwrap_or_else(|| String::from("pane-0"))
                .parse()
                .map_err(|_| invalid())?;
            let target = ChatSelection {
                environment_id: opt_str("environmentId")
                    .filter(|v| !v.is_empty())
                    .map(|v| v.parse())
                    .transpose()
                    .map_err(|_| invalid())?,
                core_id: opt_str("coreId")
                    .filter(|v| !v.is_empty())
                    .map(|v| v.parse())
                    .transpose()
                    .map_err(|_| invalid())?,
                terminal_id: opt_str("terminalId")
                    .filter(|v| !v.is_empty())
                    .map(|v| v.parse())
                    .transpose()
                    .map_err(|_| invalid())?,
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
            let request_id = opt_str("requestId")
                .unwrap_or_default()
                .parse()
                .map_err(|_| invalid())?;
            let refusal = opened()?.answer(request_id, answers).await;
            Ok(json!({ "refusal": parsed(&refusal)? }))
        }
        "chat.close" => {
            let key = opt_str("viewId").or_else(|| opt_str("paneId"));
            chat.close(&key.unwrap_or_default().parse().map_err(|_| invalid())?);
            Ok(json!({ "ok": true }))
        }
        "chat.getViewMode" => {
            let pane_id: Option<PaneId> = opt_str("paneId")
                .filter(|v| !v.is_empty())
                .map(|v| v.parse())
                .transpose()
                .map_err(|_| invalid())?;
            let terminal_id: Option<TerminalId> = opt_str("terminalId")
                .filter(|v| !v.is_empty())
                .map(|v| v.parse())
                .transpose()
                .map_err(|_| invalid())?
                .or_else(|| {
                    pane_id
                        .as_ref()
                        .and_then(|id| workbench.terminal_pane(id))
                        .map(|p| p.address().terminal_id.clone())
                });
            let (persisted_mode, persisted) = terminal_id.as_ref().map_or_else(
                || (String::from("terminal"), false),
                |tid| chat.view_mode_for_terminal(tid),
            );
            let mode = pane_id.as_ref().map_or(persisted_mode, |id| {
                chat.view_mode_for_pane(id, terminal_id.as_ref())
            });
            Ok(json!({
                "mode": mode,
                "persisted": persisted,
                "terminalId": terminal_id,
                "viewModes": chat.view_modes_snapshot(),
            }))
        }
        "chat.setViewMode" => {
            let pane_id: PaneId = opt_str("paneId")
                .unwrap_or_else(|| String::from("pane-0"))
                .parse()
                .map_err(|_| invalid())?;
            let terminal_id: Option<TerminalId> = opt_str("terminalId")
                .filter(|v| !v.is_empty())
                .map(|v| v.parse())
                .transpose()
                .map_err(|_| invalid())?;
            let mode = opt_str("mode").ok_or_else(|| (-32602, String::from("missing mode")))?;
            let (snapshot, elapsed_ms) = chat
                .set_pane_view_mode(&pane_id, terminal_id.as_ref(), &mode)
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
