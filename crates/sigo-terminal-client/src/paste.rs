//! Image paste chunking (`UpstreamRecord::Image`),
//! and local vs Remote machine `Ctrl+V` policy (SIGO-1068, NT-03, DP-085..087, DP-089, DP-092..097).

use sigo_records::records::{TERMINAL_IMAGE_CHUNK_BYTES, TerminalImageType, UpstreamRecord};

/// Policy decision for `Ctrl+V` keyboard press in a terminal pane (`DP-085..087`, `DP-089`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CtrlVDecision {
    /// Local computer terminal: encode `Ctrl+V` directly via `KeyEncoder` (legacy `0x16` or Kitty
    /// `\x1b[118;5u`) and write straight to PTY.
    PassThroughToPty,
    /// Remote machine target or non-local host: intercept `Ctrl+V` and check clipboard for image
    /// upload (`UpstreamRecord::Image`); do NOT pass raw `Ctrl+V` through when image upload applies.
    InterceptForRemoteImagePaste,
}

/// Decides how `Ctrl+V` should be handled based on whether the pane targets a Remote machine alias.
#[must_use]
pub(crate) const fn decide_ctrl_v(is_remote_machine: bool, composing_ime: bool) -> CtrlVDecision {
    if composing_ime {
        // Never intercept or duplicate during IME composition (DP-085 / DP-086).
        return CtrlVDecision::PassThroughToPty;
    }
    if is_remote_machine {
        CtrlVDecision::InterceptForRemoteImagePaste
    } else {
        CtrlVDecision::PassThroughToPty
    }
}

/// One image on its way to the program: its bytes wait here until this pane has control.
#[derive(Debug, Clone)]
pub(crate) struct ImageUpload {
    pub paste_id: u32,
    pub image_type: TerminalImageType,
    pub bracketed: bool,
    pub data: Vec<u8>,
}

/// An upload that waits until its pane holds control of the terminal.
pub(crate) enum WaitingUpload {
    Image(ImageUpload),
    File {
        paste_id: u32,
        name: String,
        data: Vec<u8>,
    },
}

impl WaitingUpload {
    pub(crate) fn paste_id(&self) -> u32 {
        match self {
            Self::Image(image) => image.paste_id,
            Self::File { paste_id, .. } => *paste_id,
        }
    }
}

impl ImageUpload {
    /// The image as ordered `UpstreamRecord::Image` frames (`DP-089`, `DP-097`). `number` gives each
    /// one its epoch and sequence number, and `None` ends the upload.
    pub(crate) fn records(
        &self,
        mount_id: u32,
        mut number: impl FnMut() -> Option<(u32, u32)>,
    ) -> Vec<UpstreamRecord> {
        // `TerminalPane` refuses an image above `MAX_TERMINAL_IMAGE_BYTES`, so every offset fits.
        let total = u32::try_from(self.data.len()).unwrap_or(u32::MAX);
        let mut offset = 0_u32;
        let mut records = Vec::new();
        for chunk in self.data.chunks(TERMINAL_IMAGE_CHUNK_BYTES) {
            let Some((epoch, seq)) = number() else { break };
            let end = offset.saturating_add(u32::try_from(chunk.len()).unwrap_or(u32::MAX));
            records.push(UpstreamRecord::Image {
                mount_id,
                paste_id: self.paste_id,
                epoch,
                seq,
                image_type: self.image_type,
                total,
                offset,
                last: end == total,
                bracketed: self.bracketed,
                data: chunk.to_vec(),
            });
            offset = end;
        }
        records
    }
}

/// Detects [`TerminalImageType`] from image magic bytes (PNG, JPEG, WebP, GIF).
#[must_use]
pub fn detect_image_type(bytes: &[u8]) -> Option<TerminalImageType> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(TerminalImageType::Png)
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(TerminalImageType::Jpeg)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP".as_slice()) {
        Some(TerminalImageType::Webp)
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(TerminalImageType::Gif)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_paste_chunks_binary_payload_and_detects_png_magic() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.resize(2 * TERMINAL_IMAGE_CHUNK_BYTES + 952, 0x42);
        assert_eq!(detect_image_type(&png), Some(TerminalImageType::Png));

        let upload = ImageUpload {
            paste_id: 42,
            image_type: TerminalImageType::Png,
            bracketed: true,
            data: png.clone(),
        };
        let mut seq = 9;
        let records = upload.records(7, || {
            seq += 1;
            Some((3, seq))
        });
        let mut landed = Vec::new();
        for (index, record) in records.iter().enumerate() {
            let UpstreamRecord::Image {
                mount_id: 7,
                paste_id: 42,
                epoch: 3,
                seq,
                total,
                offset,
                last,
                bracketed: true,
                data,
                ..
            } = record
            else {
                panic!("expected an image chunk, got {record:?}");
            };
            assert_eq!(*seq as usize, 10 + index);
            assert_eq!(*total as usize, png.len());
            assert_eq!(*offset as usize, landed.len());
            landed.extend_from_slice(data);
            assert_eq!(*last, landed.len() == png.len());
        }
        assert_eq!(records.len(), 3);
        assert_eq!(landed, png);
    }

    #[test]
    fn ctrl_v_policy_distinguishes_local_vs_remote_machine() {
        assert_eq!(decide_ctrl_v(false, false), CtrlVDecision::PassThroughToPty);
        assert_eq!(
            decide_ctrl_v(true, false),
            CtrlVDecision::InterceptForRemoteImagePaste
        );
        assert_eq!(decide_ctrl_v(true, true), CtrlVDecision::PassThroughToPty);
    }
}
