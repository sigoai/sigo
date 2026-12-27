use super::TerminalInteractionController;
use crate::{FileDropPlan, LinkTarget, TerminalImageType, TerminalPane, plan_file_drop};
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
use std::fs;
use std::path::PathBuf;

/// Clipboard payload read during paste (`Cmd+V` or Edit -> Paste).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardPayload {
    Empty,
    Text(String),
    Image {
        image_type: TerminalImageType,
        bytes: Vec<u8>,
    },
    Files(Vec<PathBuf>),
    ReadError(String),
}

/// Outcome of a paste operation into a terminal pane.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOutcome {
    pub kind: String,
    pub bytes_sent: usize,
    pub paste_id: Option<u32>,
    pub alert: Option<String>,
}

/// Outcome of dropping or pasting local files onto a terminal pane.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DropOutcome {
    pub mode: String,
    pub inserted_text: String,
    pub upload_ids: Vec<u32>,
}

/// Outcome of activating (`Cmd+click`) a detected terminal link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkActivationOutcome {
    pub kind: String,
    pub target: String,
}

/// Active File Peek state opened by `Cmd+clicking` a file path in terminal output (`DP-083..084`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePeekState {
    pub open: bool,
    pub pane_id: Option<PaneId>,
    /// Environment, core and terminal that printed the path.
    pub environment_id: Option<EnvironmentId>,
    pub core_id: Option<CoreId>,
    pub terminal_id: Option<TerminalId>,
    pub raw_path: String,
    pub resolved_path: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

#[derive(Debug, thiserror::Error)]
pub enum InteractionError {
    #[error(transparent)]
    Terminal(#[from] crate::TerminalClientError),
    #[error("Cannot read {path}. Check file permissions and try again.")]
    DroppedFile {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("Cannot open the link. Check the address and try again.")]
    ExternalLink,
}

impl TerminalInteractionController {
    /// Copies the pane's active selection to clipboard if non-empty (`NT-02`, `DP-092`, `DP-093`).
    pub fn copy_selection(&self, pane: &TerminalPane) -> Option<String> {
        let text = pane.selected_text()?;
        if text.is_empty() {
            return None;
        }
        let _ = self.write_clipboard_text(&text);
        Some(text)
    }

    /// Pastes clipboard contents into `pane` (`NT-03`, `DP-089`, `DP-094..097`, `DP-100`).
    ///
    /// - Empty clipboard: silent no-op (`0` bytes sent).
    /// - Read failure: records user-visible alert without leaking any bytes to the PTY (`DP-095`).
    /// - Copied Finder files: local non-temp files insert original POSIX path (`DP-097`); remote
    ///   machine or macOS temp screenshots upload via `UpstreamRecord::FileUpload` (`DP-100`).
    /// - Bitmap image: uploads via `UpstreamRecord::Image` (`DP-089`, `DP-097`).
    /// - Text: wraps in DEC 2004 bracketed paste when active and takes control on `Observing`.
    pub fn paste_into_pane(&self, pane: &TerminalPane) -> Result<PasteOutcome, InteractionError> {
        let payload = self.read_clipboard();
        match payload {
            ClipboardPayload::Empty => Ok(PasteOutcome {
                kind: String::from("empty"),
                bytes_sent: 0,
                paste_id: None,
                alert: None,
            }),
            ClipboardPayload::ReadError(reason) => {
                let alert = format!("Could not read clipboard: {reason}");
                let saved = alert.clone();
                self.apply(move |state| state.last_alert = Some(saved));
                Ok(PasteOutcome {
                    kind: String::from("error"),
                    bytes_sent: 0,
                    paste_id: None,
                    alert: Some(alert),
                })
            }
            ClipboardPayload::Text(text) => {
                let bytes_sent = pane.paste_text(&text);
                Ok(PasteOutcome {
                    kind: String::from("text"),
                    bytes_sent,
                    paste_id: None,
                    alert: None,
                })
            }
            ClipboardPayload::Image { image_type, bytes } => {
                let paste_id = pane.paste_image_now(image_type, &bytes)?;
                Ok(PasteOutcome {
                    kind: String::from("image"),
                    bytes_sent: bytes.len(),
                    paste_id: Some(paste_id),
                    alert: None,
                })
            }
            ClipboardPayload::Files(paths) => {
                let drop_outcome = self.handle_file_drop(pane, &paths)?;
                Ok(PasteOutcome {
                    kind: if drop_outcome.upload_ids.is_empty() {
                        String::from("filePath")
                    } else {
                        String::from("fileUpload")
                    },
                    bytes_sent: drop_outcome.inserted_text.len(),
                    paste_id: drop_outcome.upload_ids.first().copied(),
                    alert: None,
                })
            }
        }
    }

    /// Handles dropped or pasted local files (`NT-09`, `DP-098`, `DP-099`, `DP-100`).
    pub fn handle_file_drop(
        &self,
        pane: &TerminalPane,
        paths: &[PathBuf],
    ) -> Result<DropOutcome, InteractionError> {
        if paths.is_empty() {
            return Ok(DropOutcome {
                mode: String::from("empty"),
                inserted_text: String::new(),
                upload_ids: Vec::new(),
            });
        }
        match plan_file_drop(paths, pane.is_remote_machine()) {
            FileDropPlan::InsertLocalPaths { text, .. } => {
                // A paste, not typing: agents attach a dropped image only when its path is pasted.
                let _ = pane.paste_text(&text);
                Ok(DropOutcome {
                    mode: String::from("localPath"),
                    inserted_text: text,
                    upload_ids: Vec::new(),
                })
            }
            FileDropPlan::UploadFiles { files } => {
                let mut upload_ids = Vec::with_capacity(files.len());
                for file_path in &files {
                    let bytes =
                        fs::read(file_path).map_err(|source| InteractionError::DroppedFile {
                            path: file_path.clone(),
                            source,
                        })?;
                    let name = file_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("upload.bin");
                    let id = pane.upload_file(name, &bytes, true)?;
                    upload_ids.push(id);
                }
                Ok(DropOutcome {
                    mode: String::from("upload"),
                    inserted_text: String::new(),
                    upload_ids,
                })
            }
        }
    }

    /// Activates a detected link (`Cmd+click`, `NT-05`, `DP-083`, `DP-084`).
    pub fn activate_link(
        &self,
        pane: &TerminalPane,
        target: LinkTarget,
    ) -> Result<LinkActivationOutcome, InteractionError> {
        match target {
            LinkTarget::ExternalUrl(url) => {
                self.port.open_external(&url)?;
                Ok(LinkActivationOutcome {
                    kind: String::from("externalUrl"),
                    target: url,
                })
            }
            LinkTarget::FilePath {
                raw,
                resolved_path,
                line,
                column,
            } => {
                let address = pane.address();
                let peek = FilePeekState {
                    open: true,
                    pane_id: pane.pane_id().to_owned().into(),
                    environment_id: address.environment_id.clone().into(),
                    core_id: address.core_id.clone().into(),
                    terminal_id: address.terminal_id.clone().into(),
                    raw_path: raw,
                    resolved_path: resolved_path.clone(),
                    line,
                    column,
                };
                self.apply(move |state| state.file_peek = peek);
                Ok(LinkActivationOutcome {
                    kind: String::from("filePeek"),
                    target: resolved_path,
                })
            }
        }
    }

    /// Closes the active File Peek surface.
    pub fn close_file_peek(&self) {
        self.apply(|state| state.file_peek = FilePeekState::default());
    }

    #[must_use]
    pub fn file_peek(&self) -> FilePeekState {
        self.snapshots.borrow().file_peek.clone()
    }

    /// Returns and clears the most recent user-visible interaction alert.
    #[must_use]
    pub fn take_last_alert(&self) -> Option<String> {
        self.request(|state| state.last_alert.take()).flatten()
    }
}
