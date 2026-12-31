mod labels;
pub(crate) mod snapshot;

use super::signals::mapped_signal;
use crate::binding_id::{JsId, OptionalJsId};
use crate::chat::{ChatSelection, ChatViewId};
use crate::composition::root;
use crate::{ChatRowVm, ChatViewModesSnapshot, ShellError};
use nsh_core::prelude::{ModuleCx, PropEnum, Signal, module, signal, spawn};
use sigo_chat_client::{ChatPress, ChatTerminal};
use sigo_types::id::{
    ChatPanelId, ChatRequestId, ChatRowId, CoreId, EnvironmentId, PaneId, TerminalId,
};
use snapshot::{
    ChatAnswerInput, ChatChoicesVm, ChatCommandsVm, ChatDetailVm, ChatImageResultVm, ChatRefusalVm,
    ChatRowsVm, ChatViewVm, PaneViewMode,
};

/// Chat views exposed to TSX via `import { SigoChat } from "sigo-native"` (ADR-0102).
///
/// `rows_changed` and `view` are signals of one open view, so a reply that streams never redraws
/// another pane. Calls return `sigo.chat.v1` messages.
#[module]
pub struct SigoChat;

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoChat {
    /// Returns a reactive signal of per-pane Terminal <-> Chat view modes (updates only on toggle).
    pub fn view_modes(_cx: &mut ModuleCx) -> Signal<ChatViewModesSnapshot> {
        mapped_signal(|active| active.chat.subscribe_view_modes())
    }

    /// Returns the active view mode (`"terminal"` by default on Desktop) for `pane_id`/`terminal_id`.
    pub fn get_view_mode(
        pane_id: JsId<PaneId>,
        terminal_id: OptionalJsId<TerminalId>,
    ) -> Result<String, ShellError> {
        Ok(root()?
            .chat
            .view_mode_for_pane(pane_id.as_ref(), terminal_id.as_ref()))
    }

    /// Toggles same-pane Terminal <-> Chat visibility without unmounting the terminal surface.
    pub fn set_view_mode(
        pane_id: JsId<PaneId>,
        terminal_id: OptionalJsId<TerminalId>,
        mode: PaneViewMode,
        _cx: &mut ModuleCx,
    ) -> Result<ChatViewModesSnapshot, ShellError> {
        let tid = terminal_id.as_ref();
        let (updated, _elapsed_ms) =
            root()?
                .chat
                .set_pane_view_mode(pane_id.as_ref(), tid, mode.js_name())?;
        Ok(updated)
    }

    /// Opens a Chat view of a pane's terminal and returns its id. It follows the terminal until
    /// `close`.
    pub fn open(
        pane_id: JsId<PaneId>,
        environment_id: OptionalJsId<EnvironmentId>,
        core_id: OptionalJsId<CoreId>,
        terminal_id: OptionalJsId<TerminalId>,
    ) -> Result<String, ShellError> {
        let active = root()?;
        let target = ChatSelection {
            environment_id: environment_id.into_inner(),
            core_id: core_id.into_inner(),
            terminal_id: terminal_id.into_inner(),
        };
        active
            .chat
            .open(&active.runtime.handle(), pane_id.as_ref(), target)
    }

    /// Another number whenever the rows of an open view are others; `read_rows` has them.
    pub fn rows_changed(
        view_id: JsId<ChatViewId>,
        _cx: &mut ModuleCx,
    ) -> Result<Signal<i64>, ShellError> {
        let view = root()?.chat.view(view_id.as_ref())?;
        let mut changes = 0;
        Ok(show_while_open(view.chat.rows(), view.closed, move |_| {
            changes += 1;
            changes
        }))
    }

    /// The rows of an open view, oldest first. Only those after the revision `since` are written
    /// out, because a long conversation changes one row at a time.
    pub fn read_rows(view_id: JsId<ChatViewId>, since: i64) -> Result<ChatRowsVm, ShellError> {
        let (revisions, later) = root()?.chat.chat(view_id.as_ref())?.rows_since(since);
        let changed = later.iter().map(ChatRowVm::from).collect();
        Ok(ChatRowsVm { revisions, changed })
    }

    /// everything else an open view draws: `{connection, state, sent, answeredHere}`.
    pub fn view(
        view_id: JsId<ChatViewId>,
        _cx: &mut ModuleCx,
    ) -> Result<Signal<ChatViewVm>, ShellError> {
        let view = root()?.chat.view(view_id.as_ref())?;
        Ok(show_while_open(view.chat.view(), view.closed, |json| {
            serde_json::from_str(json).unwrap_or_else(|err| {
                tracing::warn!(%err, "cannot display the chat view");
                ChatViewVm::default()
            })
        }))
    }

    /// Closes a view. Its terminal is followed while another view shows it.
    pub fn close(view_id: JsId<ChatViewId>) -> Result<(), ShellError> {
        root()?.chat.close(view_id.as_ref());
        Ok(())
    }

    /// Tries a failed connection again without waiting.
    pub fn retry(view_id: JsId<ChatViewId>) -> Result<(), ShellError> {
        root()?.chat.chat(view_id.as_ref())?.retry();
        Ok(())
    }

    /// Puts older rows in front of the ones loaded.
    pub async fn load_older(view_id: JsId<ChatViewId>) -> Result<(), ShellError> {
        chat_call(
            view_id.as_ref(),
            |chat| async move { chat.load_older().await },
        )
        .await?
        .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// the `ChatDetail` a row or a step opens to, or `null`.
    pub async fn read_detail(
        view_id: JsId<ChatViewId>,
        id: JsId<ChatRowId>,
    ) -> Result<Option<ChatDetailVm>, ShellError> {
        chat_call(view_id.as_ref(), |chat| async move {
            chat.read_detail(id.into_inner()).await
        })
        .await?
        .map_err(|err| ShellError::Workbench(err.to_string()))
        .and_then(|payload| decode_chat(&payload))
    }

    /// the `ChatServiceReadCommandsResponse`: the `/` and `$` list, or why there is none.
    pub async fn read_commands(view_id: JsId<ChatViewId>) -> Result<ChatCommandsVm, ShellError> {
        chat_answer(view_id, |chat| async move { chat.read_commands().await }).await
    }

    /// the `ChatServiceReadChoicesResponse` for one setting.
    pub async fn read_choices(
        view_id: JsId<ChatViewId>,
        setting: String,
    ) -> Result<ChatChoicesVm, ShellError> {
        chat_answer(
            view_id,
            |chat| async move { chat.read_choices(setting).await },
        )
        .await
    }

    /// Sends a message with the paths of its images. the `ChatRefusal`, or `null`.
    pub async fn send(
        view_id: JsId<ChatViewId>,
        text: String,
        images: Vec<String>,
        replace_draft: bool,
    ) -> Result<Option<ChatRefusalVm>, ShellError> {
        chat_answer(view_id, |chat| async move {
            chat.send(text, images, replace_draft).await
        })
        .await
    }

    /// Saves an image on the terminal's computer. the `ChatServicePutImageResponse`.
    pub async fn put_image(
        view_id: JsId<ChatViewId>,
        media_type: String,
        bytes: Vec<u8>,
    ) -> Result<ChatImageResultVm, ShellError> {
        chat_answer(view_id, |chat| async move {
            chat.put_image(bytes, media_type).await
        })
        .await
    }

    /// Answers every question of a request together and returns any refusal.
    pub async fn answer(
        view_id: JsId<ChatViewId>,
        request_id: JsId<ChatRequestId>,
        answers: Vec<ChatAnswerInput>,
    ) -> Result<Option<ChatRefusalVm>, ShellError> {
        let answers = answers.into_iter().map(Into::into).collect();
        chat_answer(view_id, |chat| async move {
            chat.answer(request_id.into_inner(), answers).await
        })
        .await
    }

    /// Presses one of the open panel's keys. the `ChatRefusal`, or `null`.
    pub async fn press_key(
        view_id: JsId<ChatViewId>,
        panel_id: JsId<ChatPanelId>,
        key: String,
    ) -> Result<Option<ChatRefusalVm>, ShellError> {
        chat_answer(view_id, |chat| async move {
            chat.press(panel_id.into_inner(), ChatPress::Key(key)).await
        })
        .await
    }

    /// Types text into the open panel. the `ChatRefusal`, or `null`.
    pub async fn press_text(
        view_id: JsId<ChatViewId>,
        panel_id: JsId<ChatPanelId>,
        text: String,
    ) -> Result<Option<ChatRefusalVm>, ShellError> {
        chat_answer(view_id, |chat| async move {
            chat.press(panel_id.into_inner(), ChatPress::Text(text))
                .await
        })
        .await
    }

    /// Ends the turn. the `ChatRefusal`, or `null`.
    pub async fn stop(view_id: JsId<ChatViewId>) -> Result<Option<ChatRefusalVm>, ShellError> {
        chat_answer(view_id, |chat| async move { chat.stop().await }).await
    }

    /// Changes a setting for this conversation. the `ChatRefusal`, or `null`.
    pub async fn set(
        view_id: JsId<ChatViewId>,
        setting: String,
        choice: String,
    ) -> Result<Option<ChatRefusalVm>, ShellError> {
        chat_answer(
            view_id,
            |chat| async move { chat.set(setting, choice).await },
        )
        .await
    }
}

/// Runs a call of an open view on the Tokio runtime.
async fn chat_call<T, F>(
    view_id: &ChatViewId,
    call: impl FnOnce(ChatTerminal) -> F,
) -> Result<T, ShellError>
where
    F: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    let active = root()?;
    active
        .runtime
        .run_tracked(call(active.chat.chat(view_id)?))
        .await
}

/// A call that is answered in JSON.
async fn chat_answer<T: serde::de::DeserializeOwned, F>(
    view_id: JsId<ChatViewId>,
    call: impl FnOnce(ChatTerminal) -> F,
) -> Result<T, ShellError>
where
    F: Future<Output = String> + Send + 'static,
{
    decode_chat(&chat_call(view_id.as_ref(), call).await?)
}

fn decode_chat<T: serde::de::DeserializeOwned>(payload: &str) -> Result<T, ShellError> {
    serde_json::from_str(payload)
        .map_err(|err| ShellError::InvalidIntent(format!("Refresh this chat and try again. {err}")))
}

/// An NSH signal of what `receiver` holds, as `show` gives it, until `closed`.
fn show_while_open<T, V>(
    mut receiver: tokio::sync::watch::Receiver<T>,
    closed: tokio_util::sync::CancellationToken,
    mut show: impl FnMut(&T) -> V + 'static,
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
