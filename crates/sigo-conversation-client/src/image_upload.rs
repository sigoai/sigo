//! Sans-IO queue of Chat image uploads (ADR-0027, decision 0090).
//!
//! The session actor asks for one slice at a time, so Stop and answers go out between slices of a
//! large image. Limits match the Host daemon's (`crates/sigo-conversations/src/images.rs`).

use tokio::sync::oneshot;

use crate::types::{ImageFailureKind, ImageSlice, UploadImageOutcome};

/// Largest image the Host daemon takes.
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
/// Largest slice the Host daemon takes.
const IMAGE_SLICE_BYTES: usize = 32 * 1024;
/// Uploads the Host daemon runs at once on one channel; later ones wait here.
const MAX_RUNNING_UPLOADS: usize = 4;
const IMAGE_MEDIA_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// One image the caller wants on the terminal's computer.
pub(crate) struct ImageUpload {
    /// The caller's name for this upload, which cancels it.
    id: String,
    media_type: String,
    bytes: Vec<u8>,
    total: u32,
    progress: Progress,
    reply: oneshot::Sender<UploadImageOutcome>,
}

enum Progress {
    Waiting,
    /// `sent` bytes are written; all of them means the Host daemon's answer is due.
    Running {
        seq: u64,
        sent: usize,
    },
}

impl ImageUpload {
    /// Accepts an image the Host daemon could take; others are answered at once.
    pub(crate) fn accept(
        id: String,
        media_type: String,
        bytes: Vec<u8>,
        reply: oneshot::Sender<UploadImageOutcome>,
    ) -> Option<Self> {
        let total = u32::try_from(bytes.len())
            .ok()
            .filter(|_| (1..=MAX_IMAGE_BYTES).contains(&bytes.len()))
            .filter(|_| IMAGE_MEDIA_TYPES.contains(&media_type.as_str()));
        let Some(total) = total else {
            let _ = reply.send(UploadImageOutcome::Failed(ImageFailureKind::Invalid.into()));
            return None;
        };
        Some(Self {
            id,
            media_type,
            bytes,
            total,
            progress: Progress::Waiting,
            reply,
        })
    }

    fn running_seq(&self) -> Option<u64> {
        match self.progress {
            Progress::Waiting => None,
            Progress::Running { seq, .. } => Some(seq),
        }
    }

    fn unsent(&self) -> bool {
        match self.progress {
            Progress::Waiting => true,
            Progress::Running { sent, .. } => sent < self.bytes.len(),
        }
    }
}

/// Uploads in the order they were asked for.
#[derive(Default)]
pub(crate) struct ImageUploads(Vec<ImageUpload>);

impl ImageUploads {
    pub(crate) fn add(&mut self, upload: ImageUpload) {
        self.0.push(upload);
    }

    fn next_index(&self) -> Option<usize> {
        // Uploads start in order, so the running ones are always the first ones.
        self.0
            .iter()
            .take(MAX_RUNNING_UPLOADS)
            .position(ImageUpload::unsent)
    }

    /// Whether [`Self::next_slice`] has something to write.
    pub(crate) fn has_slice(&self) -> bool {
        self.next_index().is_some()
    }

    /// Takes the next slice to write; an upload that starts takes its sequence number.
    pub(crate) fn next_slice(&mut self, next_seq: &mut u64) -> Option<ImageSlice> {
        let index = self.next_index()?;
        let upload = self.0.get_mut(index)?;
        let (seq, start) = match upload.progress {
            Progress::Running { seq, sent } => (seq, sent),
            Progress::Waiting => {
                let seq = *next_seq;
                *next_seq += 1;
                (seq, 0)
            }
        };
        let end = upload.bytes.len().min(start + IMAGE_SLICE_BYTES);
        let slice = ImageSlice {
            seq,
            media_type: upload.media_type.clone(),
            total: upload.total,
            offset: u32::try_from(start).ok()?,
            data: upload.bytes.get(start..end)?.to_vec(),
            last: end == upload.bytes.len(),
        };
        upload.progress = Progress::Running { seq, sent: end };
        Some(slice)
    }

    /// Answers the upload `seq`, unless it was cancelled.
    pub(crate) fn finish(&mut self, seq: u64, outcome: UploadImageOutcome) {
        if let Some(index) = self.0.iter().position(|u| u.running_seq() == Some(seq)) {
            let _ = self.0.remove(index).reply.send(outcome);
        }
    }

    /// Drops the upload the caller named `id`; returns the sequence number the Host daemon knows
    /// it by, when any of it was written.
    pub(crate) fn cancel(&mut self, id: &str) -> Option<u64> {
        let index = self.0.iter().position(|u| u.id == id)?;
        let upload = self.0.remove(index);
        let seq = upload.running_seq();
        let _ = upload.reply.send(UploadImageOutcome::Cancelled);
        seq
    }

    /// Ends every upload: the Host daemon forgets them with the channel or the conversation.
    pub(crate) fn fail_all(&mut self) {
        for upload in self.0.drain(..) {
            let _ = upload
                .reply
                .send(UploadImageOutcome::Failed(ImageFailureKind::Failed.into()));
        }
    }
}
