//! Chat image upload reassembly, structural image format validation (PNG/GIF/JPEG/WebP),
//! shell path quoting, and `herdr-core` `terminal.put_*` transfer with atomic `image_cancel`
//! (ADR-0027, decision 0090, SIGO-845).

use std::collections::HashMap;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::TerminalState;
use serde::Deserialize;
use serde_json::json;
use sigo_protocol::conversations::v1::{
    ChannelResponse, ConversationTerminalRef, ImageFailedEvent, ImageFailureReason,
    ImageSavedEvent, ImageSlice, channel_response,
};
use tokio::sync::{mpsc, watch};
use uuid::Uuid;

/// Max size of an uploaded image (8 MiB, aligned with `MAX_TERMINAL_IMAGE_BYTES`).
pub const MAX_TERMINAL_IMAGE_BYTES: usize = 8 * 1024 * 1024;
/// Chunk size sent over the wire (32 KiB, aligned with `TERMINAL_IMAGE_CHUNK_BYTES`).
pub const TERMINAL_IMAGE_CHUNK_BYTES: usize = 32 * 1024;
/// Max simultaneous in-flight image uploads per channel.
pub const CONVERSATIONS_MAX_IMAGE_UPLOADS: usize = 4;

const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
const CORE_FILE_CHUNK_BYTES: usize = 64 * 1024;
const CORE_PUT_TIMEOUT: Duration = Duration::from_secs(10);

fn size_ok(width: u32, height: u32) -> bool {
    width > 0
        && height > 0
        && width <= MAX_SIDE
        && height <= MAX_SIDE
        && u64::from(width) * u64::from(height) <= MAX_PIXELS
}

/// Computes IEEE 802.3 CRC-32 (used for PNG chunk verification without adding an extra crate).
fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn read_be_u32(bytes: &[u8], at: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(at..at + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn read_le_u32(bytes: &[u8], at: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(at..at + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

fn read_be_u16(bytes: &[u8], at: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(at..at + 2)?.try_into().ok()?;
    Some(u16::from_be_bytes(slice))
}

fn read_le_u16(bytes: &[u8], at: usize) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(at..at + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

fn valid_png(bytes: &[u8]) -> bool {
    if bytes.len() < 8 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return false;
    }
    let mut offset = 8usize;
    let mut index = 0usize;
    let mut has_data = false;
    while offset + 12 <= bytes.len() {
        let Some(length_u32) = read_be_u32(bytes, offset) else {
            return false;
        };
        let length = length_u32 as usize;
        let Some(end) = offset.checked_add(12).and_then(|v| v.checked_add(length)) else {
            return false;
        };
        if end > bytes.len() {
            return false;
        }
        let chunk_type = &bytes[offset + 4..offset + 8];
        let Some(expected_crc) = read_be_u32(bytes, end - 4) else {
            return false;
        };
        if crc32_ieee(&bytes[offset + 4..offset + 8 + length]) != expected_crc {
            return false;
        }
        if index == 0 {
            if chunk_type != b"IHDR" || length != 13 {
                return false;
            }
            let (Some(w), Some(h)) = (
                read_be_u32(bytes, offset + 8),
                read_be_u32(bytes, offset + 12),
            ) else {
                return false;
            };
            if !size_ok(w, h) {
                return false;
            }
        }
        if chunk_type == b"IDAT" && length > 0 {
            has_data = true;
        }
        if chunk_type == b"IEND" {
            return length == 0 && end == bytes.len() && has_data;
        }
        offset = end;
        index += 1;
    }
    false
}

fn valid_gif(bytes: &[u8]) -> bool {
    if bytes.len() < 14 {
        return false;
    }
    if &bytes[0..6] != b"GIF87a" && &bytes[0..6] != b"GIF89a" {
        return false;
    }
    let (Some(w), Some(h)) = (read_le_u16(bytes, 6), read_le_u16(bytes, 8)) else {
        return false;
    };
    if !size_ok(u32::from(w), u32::from(h)) {
        return false;
    }
    if *bytes.last().unwrap_or(&0) != 0x3b {
        return false;
    }
    bytes[13..].contains(&0x2c)
}

fn valid_jpeg(bytes: &[u8]) -> bool {
    if bytes.len() < 4 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return false;
    }
    if bytes[bytes.len() - 2] != 0xff || bytes[bytes.len() - 1] != 0xd9 {
        return false;
    }
    let mut offset = 2usize;
    let mut has_frame = false;
    while offset + 4 <= bytes.len() {
        if bytes[offset] != 0xff {
            return false;
        }
        let marker = bytes[offset + 1];
        if marker == 0xff {
            offset += 1;
            continue;
        }
        let Some(length_u16) = read_be_u16(bytes, offset + 2) else {
            return false;
        };
        let length = usize::from(length_u16);
        if length < 2 || offset + 2 + length > bytes.len() {
            return false;
        }
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            if length < 8 {
                return false;
            }
            let (Some(h), Some(w)) = (
                read_be_u16(bytes, offset + 5),
                read_be_u16(bytes, offset + 7),
            ) else {
                return false;
            };
            if !size_ok(u32::from(w), u32::from(h)) {
                return false;
            }
            has_frame = true;
        }
        if marker == 0xda {
            return has_frame;
        }
        offset += 2 + length;
    }
    false
}

fn valid_webp(bytes: &[u8]) -> bool {
    if bytes.len() < 30 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return false;
    }
    let Some(riff_len) = read_le_u32(bytes, 4) else {
        return false;
    };
    if riff_len as usize != bytes.len() - 8 {
        return false;
    }
    let chunk = &bytes[12..16];
    let Some(length_u32) = read_le_u32(bytes, 16) else {
        return false;
    };
    let length = length_u32 as usize;
    if 20usize
        .checked_add(length)
        .is_none_or(|end| end > bytes.len())
    {
        return false;
    }
    if chunk == b"VP8 " {
        if length < 10 || bytes[23] != 0x9d || bytes[24] != 0x01 || bytes[25] != 0x2a {
            return false;
        }
        let (Some(w), Some(h)) = (read_le_u16(bytes, 26), read_le_u16(bytes, 28)) else {
            return false;
        };
        return size_ok(u32::from(w & 0x3fff), u32::from(h & 0x3fff));
    }
    if chunk == b"VP8L" {
        if length < 5 || bytes[20] != 0x2f {
            return false;
        }
        let Some(bits) = read_le_u32(bytes, 21) else {
            return false;
        };
        return size_ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if chunk == b"VP8X" {
        if length < 10 {
            return false;
        }
        let w = u32::from(bytes[24]) | (u32::from(bytes[25]) << 8) | (u32::from(bytes[26]) << 16);
        let h = u32::from(bytes[27]) | (u32::from(bytes[28]) << 8) | (u32::from(bytes[29]) << 16);
        return size_ok(w + 1, h + 1);
    }
    false
}

/// Validates image bytes against the declared MIME type (ADR-0027).
pub fn valid_terminal_image(bytes: &[u8], media_type: &str) -> bool {
    match media_type {
        "image/png" => valid_png(bytes),
        "image/gif" => valid_gif(bytes),
        "image/jpeg" => valid_jpeg(bytes),
        "image/webp" => valid_webp(bytes),
        _ => false,
    }
}

/// Maps a supported image MIME type to its file extension.
pub fn terminal_image_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

/// Quotes a saved image path as a shell argument (mirrors `terminal-image-path.ts`).
pub fn terminal_image_path_argument(path: &str, foreground: Option<&str>) -> Option<String> {
    if path.len() > 4096 || path.chars().any(char::is_control) {
        return None;
    }
    if path.starts_with('/') {
        return Some(format!("'{}'", path.replace('\'', "'\\''")));
    }
    let is_win_drive = path.len() >= 3
        && path.as_bytes()[0].is_ascii_alphabetic()
        && path.as_bytes()[1] == b':'
        && path.as_bytes()[2] == b'\\';
    if (!is_win_drive && !path.starts_with("\\\\")) || path.contains('"') {
        return None;
    }
    let shell = foreground.map(|s| {
        let lower = s.to_ascii_lowercase();
        lower.strip_suffix(".exe").unwrap_or(&lower).to_owned()
    });
    if matches!(shell.as_deref(), Some("powershell" | "pwsh")) {
        let mut escaped = String::with_capacity(path.len() + 4);
        escaped.push('\'');
        for ch in path.chars() {
            if matches!(ch, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
                escaped.push(ch);
            }
            escaped.push(ch);
        }
        escaped.push('\'');
        return Some(escaped);
    }
    if path.contains('%') || path.contains('!') {
        return None;
    }
    if shell.as_deref() == Some("cmd")
        || !path.chars().any(|c| {
            matches!(
                c,
                '$' | '`' | '\u{201c}' | '\u{201d}' | '\u{201e}' | '\u{201f}'
            )
        })
    {
        return Some(format!("\"{path}\""));
    }
    None
}

#[derive(Deserialize)]
struct PutBeginReply {
    transfer: String,
}

#[derive(Deserialize)]
struct PutChunkReply {
    bytes: usize,
}

#[derive(Deserialize)]
struct PutFinishReply {
    bytes: usize,
    path: String,
}

/// Saves `bytes` next to a live terminal using `herdr-core`'s `terminal.put_*` RPCs.
/// Automatically calls `terminal.put_abort` if `cancel_rx` triggers mid-transfer or an error occurs.
pub async fn put_terminal_file(
    session: &CoreSession,
    address: &str,
    name: &str,
    bytes: &[u8],
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<(String, Option<String>), ImageFailureReason> {
    if *cancel_rx.borrow() {
        return Err(ImageFailureReason::Failed);
    }
    let term = session
        .terminal_get(address)
        .await
        .map_err(|_| ImageFailureReason::Unavailable)?;
    if term.state != TerminalState::Live {
        return Err(ImageFailureReason::Unavailable);
    }
    let expected_pid = term.pid;
    let expected_created_ms = term.created_ms;

    let transfer = Uuid::new_v4().simple().to_string();
    let opts = CoreRpcCallOptions {
        timeout: Some(CORE_PUT_TIMEOUT),
        write: true,
    };
    let begin: PutBeginReply = session
        .call_typed(
            "terminal.put_begin",
            &json!({
                "terminal": address,
                "name": name,
                "bytes": bytes.len(),
                "transfer": transfer,
            }),
            opts.clone(),
        )
        .await
        .map_err(|_| ImageFailureReason::Failed)?;
    if begin.transfer != transfer {
        return Err(ImageFailureReason::Failed);
    }

    let mut offset = 0usize;
    while offset < bytes.len() {
        if *cancel_rx.borrow() {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        }
        let end = (offset + CORE_FILE_CHUNK_BYTES).min(bytes.len());
        let encoded = BASE64_STANDARD.encode(&bytes[offset..end]);
        let chunk_params = json!({
            "transfer": transfer,
            "offset": offset,
            "data": encoded,
        });
        let chunk_res: Result<PutChunkReply, _> = tokio::select! {
            biased;
            _ = async { let _ = cancel_rx.wait_for(|&v| v).await; } => {
                abort_core_transfer(session, &transfer).await;
                return Err(ImageFailureReason::Failed);
            }
            res = session.call_typed(
                "terminal.put_chunk",
                &chunk_params,
                opts.clone(),
            ) => res,
        };
        let Ok(reply) = chunk_res else {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        };
        if reply.bytes != end {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        }
        offset = end;
    }

    if *cancel_rx.borrow() {
        abort_core_transfer(session, &transfer).await;
        return Err(ImageFailureReason::Failed);
    }

    // Re-check terminal identity before committing the file.
    let after = match session.terminal_get(address).await {
        Ok(t)
            if t.state == TerminalState::Live
                && t.pid == expected_pid
                && t.created_ms == expected_created_ms =>
        {
            t
        }
        _ => {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Unavailable);
        }
    };

    let finish: PutFinishReply = match session
        .call_typed::<_, PutFinishReply>(
            "terminal.put_finish",
            &json!({ "transfer": transfer }),
            opts,
        )
        .await
    {
        Ok(r) if r.bytes == bytes.len() && !r.path.is_empty() => r,
        _ => {
            abort_core_transfer(session, &transfer).await;
            return Err(ImageFailureReason::Failed);
        }
    };

    if *cancel_rx.borrow() {
        // Cancelled right as finish completed: remove staged file so nothing leaks on disk.
        let _ = std::fs::remove_file(&finish.path);
        return Err(ImageFailureReason::Failed);
    }

    let foreground = after.foreground.and_then(|fg| {
        if fg.name.is_empty() {
            None
        } else {
            Some(fg.name)
        }
    });
    Ok((finish.path, foreground))
}

async fn abort_core_transfer(session: &CoreSession, transfer: &str) {
    let _: Result<serde_json::Value, _> = session
        .call_typed(
            "terminal.put_abort",
            &json!({ "transfer": transfer }),
            CoreRpcCallOptions {
                timeout: Some(Duration::from_secs(2)),
                write: true,
            },
        )
        .await;
}

struct PendingUpload {
    reference: ConversationTerminalRef,
    media_type: String,
    total: usize,
    bytes: Vec<u8>,
}

struct InFlightSave {
    cancel_tx: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

/// Callback invoked once all slices of an upload arrive.
pub type SaveImageFn = std::sync::Arc<
    dyn Fn(
            ConversationTerminalRef,
            String,
            Vec<u8>,
            watch::Receiver<bool>,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = Result<String, ImageFailureReason>> + Send>,
        > + Send
        + Sync,
>;

/// Per-channel image upload tracker supporting atomic `image_cancel` without closing the channel.
pub struct ChatImageUploads {
    pending: HashMap<(u64, u64), PendingUpload>,
    in_flight: HashMap<(u64, u64), InFlightSave>,
    out_tx: mpsc::UnboundedSender<ChannelResponse>,
    save_fn: Option<SaveImageFn>,
}

impl ChatImageUploads {
    pub fn new(
        out_tx: mpsc::UnboundedSender<ChannelResponse>,
        save_fn: Option<SaveImageFn>,
    ) -> Self {
        Self {
            pending: HashMap::new(),
            in_flight: HashMap::new(),
            out_tx,
            save_fn,
        }
    }

    pub fn receive(
        &mut self,
        id: u64,
        slice: ImageSlice,
        reference: Option<ConversationTerminalRef>,
    ) {
        let seq = slice.seq;
        let key = (id, seq);

        // Clean up completed in-flight handles so slot limits stay accurate.
        self.in_flight
            .retain(|_, handle| !handle.task.is_finished());

        let total = slice.total as usize;
        let offset = slice.offset as usize;
        if total == 0 || total > MAX_TERMINAL_IMAGE_BYTES || slice.data.is_empty() {
            self.pending.remove(&key);
            self.send_failed(id, seq, ImageFailureReason::Invalid);
            return;
        }
        if slice.data.len() > TERMINAL_IMAGE_CHUNK_BYTES {
            self.pending.remove(&key);
            self.send_failed(id, seq, ImageFailureReason::Failed);
            return;
        }

        if offset == 0 {
            if self.pending.contains_key(&key) || self.in_flight.contains_key(&key) {
                self.cancel(id, seq);
                self.send_failed(id, seq, ImageFailureReason::Failed);
                return;
            }
            let Some(reference) = reference else {
                self.send_failed(id, seq, ImageFailureReason::NotOpen);
                return;
            };
            if self.save_fn.is_none() {
                self.send_failed(id, seq, ImageFailureReason::Forbidden);
                return;
            }
            if terminal_image_extension(&slice.media_type).is_none() {
                self.send_failed(id, seq, ImageFailureReason::Invalid);
                return;
            }
            if self.pending.len() + self.in_flight.len() >= CONVERSATIONS_MAX_IMAGE_UPLOADS {
                self.send_failed(id, seq, ImageFailureReason::Unavailable);
                return;
            }
            self.pending.insert(
                key,
                PendingUpload {
                    reference,
                    media_type: slice.media_type.clone(),
                    total,
                    bytes: Vec::with_capacity(total),
                },
            );
        }

        // Cancelled or already failed: drop subsequent slices quietly without erroring the channel.
        let Some(upload) = self.pending.get_mut(&key) else {
            return;
        };

        if offset != upload.bytes.len()
            || total != upload.total
            || slice.media_type != upload.media_type
            || upload.bytes.len().saturating_add(slice.data.len()) > upload.total
        {
            self.pending.remove(&key);
            self.send_failed(id, seq, ImageFailureReason::Failed);
            return;
        }

        upload.bytes.extend_from_slice(&slice.data);
        if !slice.last {
            return;
        }

        let Some(finished) = self.pending.remove(&key) else {
            return;
        };
        if finished.bytes.len() != finished.total {
            self.send_failed(id, seq, ImageFailureReason::Failed);
            return;
        }
        if !valid_terminal_image(&finished.bytes, &finished.media_type) {
            self.send_failed(id, seq, ImageFailureReason::Invalid);
            return;
        }

        let Some(save_fn) = self.save_fn.clone() else {
            self.send_failed(id, seq, ImageFailureReason::Forbidden);
            return;
        };
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let out_tx = self.out_tx.clone();
        let task = tokio::spawn(async move {
            let result = (save_fn)(
                finished.reference,
                finished.media_type,
                finished.bytes,
                cancel_rx.clone(),
            )
            .await;
            // If cancelled while saving, stay silent (image_cancel expects no reply).
            if *cancel_rx.borrow() {
                return;
            }
            let payload = match result {
                Ok(path) => channel_response::Payload::ImageSaved(ImageSavedEvent { seq, path }),
                Err(reason) => channel_response::Payload::ImageFailed(ImageFailedEvent {
                    seq,
                    reason: reason as i32,
                }),
            };
            let _ = out_tx.send(ChannelResponse {
                id,
                payload: Some(payload),
            });
        });
        self.in_flight.insert(key, InFlightSave { cancel_tx, task });
    }

    /// Atomically cancels an in-progress or saving upload without sending a reply or closing the channel.
    pub fn cancel(&mut self, id: u64, seq: u64) {
        let key = (id, seq);
        self.pending.remove(&key);
        if let Some(in_flight) = self.in_flight.remove(&key) {
            let _ = in_flight.cancel_tx.send(true);
            in_flight.task.abort();
        }
    }

    /// Drops all uploads associated with subscription `id`.
    pub fn drop_subscription(&mut self, id: u64) {
        self.pending.retain(|&(sub_id, _), _| sub_id != id);
        let keys: Vec<(u64, u64)> = self
            .in_flight
            .keys()
            .copied()
            .filter(|&(sub_id, _)| sub_id == id)
            .collect();
        for key in keys {
            if let Some(in_flight) = self.in_flight.remove(&key) {
                let _ = in_flight.cancel_tx.send(true);
                in_flight.task.abort();
            }
        }
    }

    /// Aborts all uploads on channel close.
    pub fn close_all(&mut self) {
        self.pending.clear();
        for (_, in_flight) in self.in_flight.drain() {
            let _ = in_flight.cancel_tx.send(true);
            in_flight.task.abort();
        }
    }

    #[cfg(test)]
    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    fn send_failed(&self, id: u64, seq: u64, reason: ImageFailureReason) {
        let _ = self.out_tx.send(ChannelResponse {
            id,
            payload: Some(channel_response::Payload::ImageFailed(ImageFailedEvent {
                seq,
                reason: reason as i32,
            })),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    #[test]
    fn validates_real_png_and_rejects_corrupt_crc() {
        let mut png = BASE64_STANDARD.decode(TINY_PNG_B64).unwrap();
        assert!(valid_terminal_image(&png, "image/png"));
        assert!(!valid_terminal_image(&png, "image/jpeg"));
        // Corrupt one byte in the IHDR/IDAT payload.
        png[20] ^= 0xff;
        assert!(!valid_terminal_image(&png, "image/png"));
    }

    #[test]
    fn quotes_posix_and_windows_paths() {
        assert_eq!(
            terminal_image_path_argument("/tmp/a'b/sigo-chat.png", None).as_deref(),
            Some("'/tmp/a'\\''b/sigo-chat.png'")
        );
        assert_eq!(
            terminal_image_path_argument(r"C:\tmp\sigo-chat.png", Some("powershell.exe"))
                .as_deref(),
            Some(r"'C:\tmp\sigo-chat.png'")
        );
        assert_eq!(
            terminal_image_path_argument("/tmp/bad\npath.png", None),
            None
        );
    }

    #[tokio::test]
    async fn image_cancel_drops_buffered_chunks_silently_and_keeps_uploads_working() {
        let png = BASE64_STANDARD.decode(TINY_PNG_B64).unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let save: SaveImageFn = std::sync::Arc::new(|_r, _t, _b, _c| {
            Box::pin(async { Ok("'/tmp/sigo-chat.png'".to_owned()) })
        });
        let mut uploads = ChatImageUploads::new(tx, Some(save));
        let reference = ConversationTerminalRef {
            environment_id: "env-1".to_owned(),
            core_id: "core-1".to_owned(),
            address: "t1".to_owned(),
        };

        // First chunk of seq=1 (not last), then cancel.
        uploads.receive(
            1,
            ImageSlice {
                seq: 1,
                media_type: "image/png".to_owned(),
                total: png.len() as u32,
                offset: 0,
                data: png[..20].to_vec(),
                last: false,
            },
            Some(reference.clone()),
        );
        assert_eq!(uploads.pending_count(), 1);
        uploads.cancel(1, 1);
        assert_eq!(uploads.pending_count(), 0);

        // Trailing slice after cancel is silently ignored (no failure, no save).
        uploads.receive(
            1,
            ImageSlice {
                seq: 1,
                media_type: "image/png".to_owned(),
                total: png.len() as u32,
                offset: 20,
                data: png[20..].to_vec(),
                last: true,
            },
            Some(reference.clone()),
        );
        tokio::task::yield_now().await;
        assert!(rx.try_recv().is_err());

        // Subsequent upload seq=2 succeeds cleanly on the same open channel.
        uploads.receive(
            1,
            ImageSlice {
                seq: 2,
                media_type: "image/png".to_owned(),
                total: png.len() as u32,
                offset: 0,
                data: png.clone(),
                last: true,
            },
            Some(reference),
        );
        let resp = rx.recv().await.unwrap();
        assert_eq!(resp.id, 1);
        match resp.payload {
            Some(channel_response::Payload::ImageSaved(saved)) => {
                assert_eq!(saved.seq, 2);
                assert_eq!(saved.path, "'/tmp/sigo-chat.png'");
            }
            other => panic!("expected ImageSaved, got {other:?}"),
        }
    }
}
