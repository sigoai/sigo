use super::{
    ChannelEndReason, ClientInstanceId, ControlOwner, DownstreamRecord, FieldReader,
    FileUploadStatus, InputReceiptResult, InputRejection, MAX_RECORD_VIEWERS, MAX_STRING_BYTES,
    MAX_TERMINAL_IMAGE_BYTES, MAX_TERMINAL_INPUT_CHUNK_BYTES, MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
    MAX_TERMINAL_RECORD_BYTES, MAX_TERMINAL_REPLY_BYTES, MAX_TERMINAL_UPLOAD_PATH_BYTES, MountMode,
    PasteResult, RecordDirection, TERMINAL_IMAGE_CHUNK_BYTES, TakeResult, TerminalImageType,
    TerminalRecordError, TerminalReference, UnmountReason, UpstreamRecord, VecDeque, check_cell,
    check_colors, check_control_grid, check_reference, is_valid_upload_name, unknown_code,
};

fn decode_upstream_payload(payload: &[u8]) -> Result<UpstreamRecord, TerminalRecordError> {
    let Some((&code, fields)) = payload.split_first() else {
        return Err(TerminalRecordError::truncated("type"));
    };
    // 0x10 is retired.
    if !matches!(code, 0x01..=0x0f | 0x11) {
        return Err(unknown_code(code));
    }
    let mut r = FieldReader::new(fields);
    let record = if code == 0x09 {
        UpstreamRecord::Budget {
            bytes_per_second: r.u32()?,
        }
    } else {
        let mount_id = r.id("mountId")?;
        match code {
            0x01 | 0x0e => {
                let client = ClientInstanceId(r.array()?);
                let flags = r.u8()?;
                if flags > 3 {
                    return Err(TerminalRecordError::out_of_range("mount flags"));
                }
                let reference = TerminalReference {
                    environment_id: r.str(MAX_STRING_BYTES)?.into(),
                    core_id: r.str(MAX_STRING_BYTES)?.into(),
                    address: r.str(MAX_STRING_BYTES)?.into(),
                };
                check_reference(&reference)?;
                let grid = r.grid()?;
                let mode = if code == 0x01 {
                    MountMode::Standard
                } else if r.flag("cursor")? {
                    MountMode::Resume(Some(r.cursor()?))
                } else {
                    MountMode::Resume(None)
                };
                UpstreamRecord::Mount {
                    mount_id,
                    client,
                    visible: (flags & 1) == 1,
                    screen_only: (flags & 2) == 2,
                    reference,
                    grid,
                    mode,
                }
            }
            0x02 => UpstreamRecord::Unmount { mount_id },
            0x03 => UpstreamRecord::Visibility {
                mount_id,
                visible: r.flag("visible")?,
            },
            0x04 | 0x0f => {
                let take_id = r.id("takeId")?;
                let grid = r.grid()?;
                UpstreamRecord::Take {
                    mount_id,
                    take_id,
                    cols: grid.cols,
                    rows: grid.rows,
                    resume: code == 0x0f,
                }
            }
            0x05 => {
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let grid = r.grid()?;
                UpstreamRecord::Resize {
                    mount_id,
                    epoch,
                    seq,
                    cols: grid.cols,
                    rows: grid.rows,
                }
            }
            0x06 | 0x0c => {
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let data = r.rest(MAX_TERMINAL_INPUT_CHUNK_BYTES, "input")?;
                UpstreamRecord::Input {
                    mount_id,
                    epoch,
                    seq,
                    data,
                    trace: code == 0x0c,
                }
            }
            0x07 => {
                let paste_id = r.id("pasteId")?;
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let image_type = TerminalImageType::from_code(r.u8()?)?;
                let flags = r.u8()?;
                if flags > 3 {
                    return Err(TerminalRecordError::out_of_range("image flags"));
                }
                let total = r.id("image total")?;
                let offset = r.u32()?;
                let last = (flags & 1) == 1;
                let bracketed = (flags & 2) == 2;
                let data = r.rest(TERMINAL_IMAGE_CHUNK_BYTES, "image chunk")?;
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("image range"))?;
                if total > MAX_TERMINAL_IMAGE_BYTES || end > total {
                    return Err(TerminalRecordError::out_of_range("image range"));
                }
                if last != (end == total) {
                    return Err(TerminalRecordError::out_of_range("image last"));
                }
                UpstreamRecord::Image {
                    mount_id,
                    paste_id,
                    epoch,
                    seq,
                    image_type,
                    total,
                    offset,
                    last,
                    bracketed,
                    data,
                }
            }
            0x08 => UpstreamRecord::PasteCancel {
                mount_id,
                paste_id: r.id("pasteId")?,
            },
            0x0a => {
                let width = r.u16()?;
                let height = r.u16()?;
                check_cell(width, height)?;
                UpstreamRecord::Cell {
                    mount_id,
                    width,
                    height,
                }
            }
            0x0b => {
                let epoch = r.id("epoch")?;
                let seq = r.id("seq")?;
                let data = r.rest(MAX_TERMINAL_REPLY_BYTES, "reply")?;
                UpstreamRecord::Reply {
                    mount_id,
                    epoch,
                    seq,
                    data,
                }
            }
            0x0d => {
                let paste_id = r.id("pasteId")?;
                let epoch = r.id("epoch")?;
                let total = r.u32()?;
                let offset = r.u32()?;
                let name = r.str(MAX_STRING_BYTES)?;
                if !is_valid_upload_name(&name) {
                    return Err(TerminalRecordError::out_of_range("upload name"));
                }
                let data = if total == 0 {
                    Vec::new()
                } else {
                    r.rest(TERMINAL_IMAGE_CHUNK_BYTES, "upload chunk")?
                };
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("upload range"))?;
                if total > MAX_TERMINAL_IMAGE_BYTES || end > total {
                    return Err(TerminalRecordError::out_of_range("upload range"));
                }
                UpstreamRecord::FileUpload {
                    mount_id,
                    paste_id,
                    epoch,
                    total,
                    offset,
                    name,
                    data,
                }
            }
            0x11 => {
                let fg = r.u32()?;
                let bg = r.u32()?;
                let cursor = r.u32()?;
                check_colors(fg, bg, cursor)?;
                UpstreamRecord::Colors {
                    mount_id,
                    fg,
                    bg,
                    cursor,
                }
            }
            _ => return Err(unknown_code(code)),
        }
    };
    r.end()?;
    Ok(record)
}

fn decode_downstream_payload(payload: &[u8]) -> Result<DownstreamRecord, TerminalRecordError> {
    let Some((&code, fields)) = payload.split_first() else {
        return Err(TerminalRecordError::truncated("type"));
    };
    if !(0x41..=0x4d).contains(&code) {
        return Err(unknown_code(code));
    }
    let mut r = FieldReader::new(fields);
    let record = match code {
        0x41 => {
            let version = r.u16()?;
            if version == 0 {
                return Err(TerminalRecordError::out_of_range("version"));
            }
            let max_record_bytes = r.id("maxRecordBytes")?;
            DownstreamRecord::Hello {
                version,
                max_record_bytes,
            }
        }
        0x48 => DownstreamRecord::End {
            reason: ChannelEndReason::from_code(r.u8()?)?,
        },
        _ => {
            let mount_id = r.id("mountId")?;
            match code {
                0x42 => DownstreamRecord::Mounted { mount_id },
                0x43 => DownstreamRecord::Unmounted {
                    mount_id,
                    reason: UnmountReason::from_code(r.u8()?)?,
                },
                0x44 => DownstreamRecord::Output {
                    mount_id,
                    data: r.rest(MAX_TERMINAL_OUTPUT_CHUNK_BYTES, "output")?,
                },
                0x45 => {
                    let grid = r.grid()?;
                    DownstreamRecord::Size {
                        mount_id,
                        cols: grid.cols,
                        rows: grid.rows,
                    }
                }
                0x4d => {
                    let seq = r.u32()?;
                    let grid = r.grid()?;
                    DownstreamRecord::Moved {
                        mount_id,
                        seq,
                        cols: grid.cols,
                        rows: grid.rows,
                    }
                }
                0x46 => {
                    let epoch = r.id("epoch")?;
                    let take_id = r.u32()?;
                    let take = TakeResult::from_code(r.u8()?)?;
                    if (take_id == 0) != (take == TakeResult::None) {
                        return Err(TerminalRecordError::out_of_range("take result"));
                    }
                    let grid = match r.u8()? {
                        0 => None,
                        1 => Some(r.grid()?),
                        _ => return Err(TerminalRecordError::out_of_range("grid")),
                    };
                    check_control_grid(take, grid.is_some())?;
                    let owner = match r.u8()? {
                        0 => ControlOwner::None,
                        1 => ControlOwner::SelfOwned,
                        2 => {
                            let same_device = match r.u8()? {
                                0 => false,
                                1 => true,
                                _ => return Err(TerminalRecordError::out_of_range("same device")),
                            };
                            ControlOwner::Other {
                                holder: r.holder()?,
                                same_device,
                            }
                        }
                        _ => return Err(TerminalRecordError::out_of_range("owner")),
                    };
                    let count = usize::from(r.u8()?);
                    if count > MAX_RECORD_VIEWERS {
                        return Err(TerminalRecordError::out_of_range("viewers"));
                    }
                    let mut viewers = Vec::with_capacity(count);
                    for _ in 0..count {
                        viewers.push(r.holder()?);
                    }
                    DownstreamRecord::Control {
                        mount_id,
                        epoch,
                        take_id,
                        take,
                        grid,
                        owner,
                        viewers,
                    }
                }
                0x47 => DownstreamRecord::Paste {
                    mount_id,
                    paste_id: r.id("pasteId")?,
                    result: PasteResult::from_code(r.u8()?)?,
                },
                0x49 | 0x4a => {
                    let timed = code == 0x4a;
                    let seq = r.id("seq")?;
                    let result = r.u8()?;
                    let reason = r.u8()?;
                    let receipt = if result == 1 && reason == 0 {
                        let written_at = if timed { Some(r.time()?) } else { None };
                        InputReceiptResult::Accepted { written_at }
                    } else if !timed && result == 2 {
                        InputReceiptResult::Rejected {
                            reason: InputRejection::from_code(reason)?,
                        }
                    } else {
                        return Err(TerminalRecordError::out_of_range("input receipt"));
                    };
                    DownstreamRecord::InputReceipt {
                        mount_id,
                        seq,
                        result: receipt,
                    }
                }
                0x4b => {
                    let paste_id = r.id("pasteId")?;
                    let status = match r.u8()? {
                        1 => FileUploadStatus::Progress {
                            received: r.id("uploaded bytes")?,
                        },
                        2 => FileUploadStatus::Done {
                            path: r.str(MAX_TERMINAL_UPLOAD_PATH_BYTES)?,
                        },
                        3 => FileUploadStatus::Rejected,
                        4 => FileUploadStatus::Failed,
                        5 => FileUploadStatus::Unsupported,
                        _ => return Err(TerminalRecordError::out_of_range("file upload result")),
                    };
                    DownstreamRecord::FileUploaded {
                        mount_id,
                        paste_id,
                        status,
                    }
                }
                0x4c => {
                    let cursor = r.cursor()?;
                    let snapshot = r.flag("snapshot")?;
                    DownstreamRecord::ResumeStarted {
                        mount_id,
                        cursor,
                        snapshot,
                    }
                }
                _ => return Err(unknown_code(code)),
            }
        }
    };
    r.end()?;
    Ok(record)
}

fn split_single_frame(bytes: &[u8]) -> Result<&[u8], TerminalRecordError> {
    let Some((&len_bytes, payload)) = bytes.split_first_chunk::<4>() else {
        return Err(TerminalRecordError::truncated("length"));
    };
    let len = u32::from_le_bytes(len_bytes) as usize;
    if len == 0 {
        return Err(TerminalRecordError::truncated("empty record"));
    }
    if len > MAX_TERMINAL_RECORD_BYTES {
        return Err(TerminalRecordError::too_large("record"));
    }
    if payload.len() < len {
        return Err(TerminalRecordError::truncated("record"));
    }
    if payload.len() > len {
        return Err(TerminalRecordError::out_of_range("trailing record bytes"));
    }
    Ok(payload)
}

/// Decode one complete length-prefixed upstream record.
pub fn decode_upstream(bytes: &[u8]) -> Result<UpstreamRecord, TerminalRecordError> {
    let payload = split_single_frame(bytes)?;
    decode_upstream_payload(payload)
}

/// Decode one complete length-prefixed downstream record.
pub fn decode_downstream(bytes: &[u8]) -> Result<DownstreamRecord, TerminalRecordError> {
    let payload = split_single_frame(bytes)?;
    decode_downstream_payload(payload)
}

/// Streaming decoder for concatenated length-prefixed terminal records.
///
/// Any decode error transitions the decoder into a permanent failed state; callers must close
/// the channel rather than trying to recover.
#[derive(Debug)]
pub struct RecordDecoder<T> {
    direction: RecordDirection,
    buf: VecDeque<u8>,
    failed: Option<TerminalRecordError>,
    _marker: std::marker::PhantomData<T>,
}

impl RecordDecoder<UpstreamRecord> {
    pub fn upstream() -> Self {
        Self {
            direction: RecordDirection::Up,
            buf: VecDeque::new(),
            failed: None,
            _marker: std::marker::PhantomData,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<UpstreamRecord>, TerminalRecordError> {
        self.push_with(bytes, decode_upstream_payload)
    }

    pub fn finish(&mut self) -> Result<(), TerminalRecordError> {
        self.finish_inner()
    }
}

impl RecordDecoder<DownstreamRecord> {
    pub fn downstream() -> Self {
        Self {
            direction: RecordDirection::Down,
            buf: VecDeque::new(),
            failed: None,
            _marker: std::marker::PhantomData,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<DownstreamRecord>, TerminalRecordError> {
        self.push_with(bytes, decode_downstream_payload)
    }

    pub fn finish(&mut self) -> Result<(), TerminalRecordError> {
        self.finish_inner()
    }
}

impl<T> RecordDecoder<T> {
    /// Decodes each record as soon as it is framed, so the first error in stream order is reported
    /// no matter how the bytes were chunked.
    fn push_with(
        &mut self,
        bytes: &[u8],
        decode: fn(&[u8]) -> Result<T, TerminalRecordError>,
    ) -> Result<Vec<T>, TerminalRecordError> {
        let _ = self.direction;
        if let Some(err) = &self.failed {
            return Err(err.clone());
        }
        self.buf.extend(bytes);
        let mut records = Vec::new();
        while self.buf.len() >= 4 {
            let mut len_bytes = [0u8; 4];
            for (slot, &byte) in len_bytes.iter_mut().zip(self.buf.iter()) {
                *slot = byte;
            }
            let len = u32::from_le_bytes(len_bytes) as usize;
            if len == 0 {
                let err = TerminalRecordError::truncated("empty record");
                self.failed = Some(err.clone());
                return Err(err);
            }
            if len > MAX_TERMINAL_RECORD_BYTES {
                let err = TerminalRecordError::too_large("record");
                self.failed = Some(err.clone());
                return Err(err);
            }
            if self.buf.len() < 4 + len {
                break;
            }
            self.buf.drain(..4);
            let payload: Vec<u8> = self.buf.drain(..len).collect();
            match decode(&payload) {
                Ok(record) => records.push(record),
                Err(err) => {
                    self.failed = Some(err.clone());
                    return Err(err);
                }
            }
        }
        Ok(records)
    }

    fn finish_inner(&mut self) -> Result<(), TerminalRecordError> {
        if let Some(err) = &self.failed {
            return Err(err.clone());
        }
        if !self.buf.is_empty() {
            let err = TerminalRecordError::truncated("incomplete record at end of stream");
            self.failed = Some(err.clone());
            return Err(err);
        }
        Ok(())
    }
}
