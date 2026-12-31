//! Uploads wait for control and enter the records lane as one ordered batch.

use super::{
    ControlState, Duration, FileUploadStatus, Ordering, PaneCore, PasteResult, TerminalAction,
    TerminalClientError, TerminalEvent, TerminalPane, UploadReceipt, WaitingUpload, oneshot,
};
use crate::file_drop::{DEFAULT_FILE_UPLOAD_CHUNK_BYTES, build_file_upload_records};
use crate::paste::ImageUpload;
use sigo_records::records::{MAX_TERMINAL_IMAGE_BYTES, TerminalImageType};

/// A cancelled caller must withdraw an image that is still waiting for control.
/// Once admitted to the lane, its outcome can only be known from the host.
struct PendingPaste<'a> {
    pane: &'a TerminalPane,
    id: u32,
}

impl PendingPaste<'_> {
    fn cancel(&self) -> bool {
        let mut core = self.pane.lock_core();
        let removed = self
            .pane
            .pending_pastes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.id);
        if removed.is_none() {
            return false;
        }
        let before = core.waiting_uploads.len();
        core.waiting_uploads
            .retain(|upload| upload.paste_id() != self.id);
        core.waiting_uploads.len() < before
    }
}

impl Drop for PendingPaste<'_> {
    fn drop(&mut self) {
        self.cancel();
    }
}

impl TerminalPane {
    /// Uploads a binary image payload via `UpstreamRecord::Image` without blocking (`DP-089`, `DP-097`).
    /// Takes control first when `Observing`; the image waits for it.
    pub fn paste_image_now(
        &self,
        image_type: TerminalImageType,
        data: &[u8],
    ) -> Result<u32, TerminalClientError> {
        let bracketed = self.lock_core().vt_modes.modes.bracketed_paste();
        let paste_id = self.next_paste_id.fetch_add(1, Ordering::Relaxed);
        self.upload_image(ImageUpload {
            paste_id,
            image_type,
            bracketed,
            data: data.to_vec(),
        })?;
        Ok(paste_id)
    }

    fn upload_image(&self, image: ImageUpload) -> Result<(), TerminalClientError> {
        if image.data.is_empty() {
            return Err(TerminalClientError::InvalidPayload(String::from(
                "image data is empty",
            )));
        }
        if image.data.len() > MAX_TERMINAL_IMAGE_BYTES as usize {
            return Err(TerminalClientError::InvalidPayload(String::from(
                "image exceeds maximum protocol size",
            )));
        }
        self.upload_with_control(WaitingUpload::Image(image))
    }

    /// Takes control when `Observing`; the upload goes out once this pane has it.
    fn upload_with_control(&self, upload: WaitingUpload) -> Result<(), TerminalClientError> {
        let mut core = self.lock_core();
        let actions = core.machine.transition(TerminalEvent::TakeRequested);
        if !self.dispatch_locked(&core, actions) || *core.machine.state() == ControlState::Unmounted
        {
            return Err(TerminalClientError::StreamClosed);
        }
        core.waiting_uploads.push(upload);
        self.send_waiting_uploads_locked(&mut core);
        Ok(())
    }

    /// Sends the uploads that waited for control, once this pane has it.
    pub(super) fn send_waiting_uploads_locked(&self, core: &mut PaneCore) {
        let Some(epoch) = core
            .machine
            .state()
            .epoch()
            .filter(|_| core.machine.is_controlled())
        else {
            return;
        };
        let tx = self
            .upstream_tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        for upload in std::mem::take(&mut core.waiting_uploads) {
            let paste_id = upload.paste_id();
            let image = matches!(upload, WaitingUpload::Image(_));
            let records = match upload {
                WaitingUpload::Image(image) => image.records(self.mount_id, || {
                    let actions = core.machine.transition(TerminalEvent::ImageChunkReady);
                    actions.into_iter().find_map(|action| match action {
                        TerminalAction::SendImageChunk { epoch, seq } => Some((epoch, seq)),
                        _ => None,
                    })
                }),
                WaitingUpload::File {
                    paste_id,
                    name,
                    data,
                } => build_file_upload_records(
                    self.mount_id,
                    paste_id,
                    epoch,
                    &name,
                    &data,
                    DEFAULT_FILE_UPLOAD_CHUNK_BYTES,
                ),
            };
            if tx.send_upload(records).is_err() {
                self.reject_upload(core, paste_id, image);
            }
        }
    }

    /// Control did not come, or the stream ended: the uploads that waited are not sent.
    pub(super) fn refuse_waiting_uploads_locked(&self, core: &mut PaneCore) {
        for upload in std::mem::take(&mut core.waiting_uploads) {
            self.reject_upload(
                core,
                upload.paste_id(),
                matches!(upload, WaitingUpload::Image(_)),
            );
        }
    }

    fn reject_upload(&self, core: &mut PaneCore, paste_id: u32, image: bool) {
        if image {
            self.settle_paste_locked(core, paste_id, PasteResult::Rejected);
        } else {
            core.pending_file_insert_ids.remove(&paste_id);
            core.upload_receipts.push(UploadReceipt::File {
                paste_id,
                status: FileUploadStatus::Rejected,
            });
        }
    }

    pub(super) fn settle_paste_locked(
        &self,
        core: &mut PaneCore,
        paste_id: u32,
        result: PasteResult,
    ) {
        self.on_paste(paste_id, result);
        core.upload_receipts
            .push(UploadReceipt::Paste { paste_id, result });
    }

    /// Uploads a file via `UpstreamRecord::FileUpload` (`DP-098`, `DP-099`, `DP-100`, `NT-09`).
    /// When `insert_path_on_done` is true, inserts the returned remote/staged POSIX path into the
    /// PTY once `DownstreamRecord::FileUploaded(Done { path })` arrives. Takes control first when
    /// `Observing`; the file waits for it.
    pub fn upload_file(
        &self,
        name: &str,
        data: &[u8],
        insert_path_on_done: bool,
    ) -> Result<u32, TerminalClientError> {
        if u32::try_from(data.len()).is_err() {
            return Err(TerminalClientError::InvalidPayload(String::from(
                "file exceeds maximum protocol size",
            )));
        }
        let paste_id = self.next_paste_id.fetch_add(1, Ordering::Relaxed);
        if insert_path_on_done {
            self.lock_core().pending_file_insert_ids.insert(paste_id);
        }
        self.upload_with_control(WaitingUpload::File {
            paste_id,
            name: name.to_owned(),
            data: data.to_vec(),
        })
        .inspect_err(|_| {
            self.lock_core().pending_file_insert_ids.remove(&paste_id);
        })?;
        Ok(paste_id)
    }

    /// Uploads an image over `UpstreamRecord::Image` chunks and waits for the Host daemon's
    /// `DownstreamRecord::Paste` completion (`DP-090`). Takes control first if currently `Observing`.
    pub async fn paste_image(
        &self,
        image_type: TerminalImageType,
        bytes: Vec<u8>,
        bracketed: bool,
        timeout: Duration,
    ) -> Result<PasteResult, TerminalClientError> {
        if bytes.is_empty() || bytes.len() > MAX_TERMINAL_IMAGE_BYTES as usize {
            return Ok(PasteResult::Invalid);
        }
        let paste_id = self.next_paste_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending_pastes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(paste_id, tx);
        let pending = PendingPaste {
            pane: self,
            id: paste_id,
        };
        self.upload_image(ImageUpload {
            paste_id,
            image_type,
            bracketed,
            data: bytes,
        })?;

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(_)) => Err(TerminalClientError::StreamClosed),
            Err(_) => Ok(if pending.cancel() {
                PasteResult::Rejected
            } else {
                PasteResult::Failed
            }),
        }
    }

    pub(crate) fn on_paste(&self, paste_id: u32, result: PasteResult) {
        let waiter = self
            .pending_pastes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&paste_id);
        if let Some(tx) = waiter {
            let _ = tx.send(result);
        }
    }
}
