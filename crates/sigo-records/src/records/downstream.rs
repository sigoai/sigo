use super::{
    ControlOwner, DownstreamRecord, FileUploadStatus, InputReceiptResult, MAX_RECORD_VIEWERS,
    MAX_TERMINAL_OUTPUT_CHUNK_BYTES, MAX_TERMINAL_UPLOAD_PATH_BYTES, RecordWriter, TakeResult,
    TerminalRecordError, check_bytes, check_control_grid, check_grid, check_id,
};

/// Encode a single downstream record into `out`, appending `[len: u32 LE][type: u8][fields...]`.
pub fn encode_downstream_into(
    record: &DownstreamRecord,
    out: &mut Vec<u8>,
) -> Result<(), TerminalRecordError> {
    let type_code = match record {
        DownstreamRecord::Hello { .. } => 0x41,
        DownstreamRecord::Mounted { .. } => 0x42,
        DownstreamRecord::Unmounted { .. } => 0x43,
        DownstreamRecord::Output { .. } => 0x44,
        DownstreamRecord::Size { .. } => 0x45,
        DownstreamRecord::Control { .. } => 0x46,
        DownstreamRecord::Paste { .. } => 0x47,
        DownstreamRecord::End { .. } => 0x48,
        DownstreamRecord::InputReceipt {
            result:
                InputReceiptResult::Accepted {
                    written_at: Some(_),
                },
            ..
        } => 0x4a,
        DownstreamRecord::InputReceipt { .. } => 0x49,
        DownstreamRecord::FileUploaded { .. } => 0x4b,
        DownstreamRecord::ResumeStarted { .. } => 0x4c,
        DownstreamRecord::Moved { .. } => 0x4d,
    };

    let start = out.len();
    let res = (|| {
        let mut w = RecordWriter::begin(out, type_code);
        match record {
            DownstreamRecord::Hello {
                version,
                max_record_bytes,
            } => {
                if *version == 0 {
                    return Err(TerminalRecordError::out_of_range("version"));
                }
                check_id(*max_record_bytes, "maxRecordBytes")?;
                w.u16(*version);
                w.u32(*max_record_bytes);
            }
            DownstreamRecord::End { reason } => {
                w.u8(reason.code());
            }
            DownstreamRecord::Mounted { mount_id } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
            }
            DownstreamRecord::Unmounted { mount_id, reason } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
                w.u8(reason.code());
            }
            DownstreamRecord::Output { mount_id, data } => {
                check_id(*mount_id, "mountId")?;
                check_bytes(data, MAX_TERMINAL_OUTPUT_CHUNK_BYTES, "output")?;
                w.u32(*mount_id);
                w.bytes(data);
            }
            DownstreamRecord::Size {
                mount_id,
                cols,
                rows,
            } => {
                check_id(*mount_id, "mountId")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u16(*cols);
                w.u16(*rows);
            }
            DownstreamRecord::Moved {
                mount_id,
                seq,
                cols,
                rows,
            } => {
                check_id(*mount_id, "mountId")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u32(*seq);
                w.u16(*cols);
                w.u16(*rows);
            }
            DownstreamRecord::Control {
                mount_id,
                epoch,
                take_id,
                take,
                grid,
                owner,
                viewers,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                if (*take_id == 0) != (*take == TakeResult::None) {
                    return Err(TerminalRecordError::out_of_range("take result"));
                }
                check_control_grid(*take, grid.is_some())?;
                if let Some(grid) = grid {
                    check_grid(grid.cols, grid.rows)?;
                }
                if viewers.len() > MAX_RECORD_VIEWERS {
                    return Err(TerminalRecordError::out_of_range("viewers"));
                }
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*take_id);
                w.u8(take.code());
                w.u8(u8::from(grid.is_some()));
                if let Some(grid) = grid {
                    w.u16(grid.cols);
                    w.u16(grid.rows);
                }
                match owner {
                    ControlOwner::None => w.u8(0),
                    ControlOwner::SelfOwned => w.u8(1),
                    ControlOwner::Other {
                        holder,
                        same_device,
                    } => {
                        w.u8(2);
                        w.u8(u8::from(*same_device));
                        w.holder(holder)?;
                    }
                }
                w.u8(u8::try_from(viewers.len())
                    .map_err(|_| TerminalRecordError::out_of_range("viewers"))?);
                for viewer in viewers {
                    w.holder(viewer)?;
                }
            }
            DownstreamRecord::Paste {
                mount_id,
                paste_id,
                result,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                w.u32(*mount_id);
                w.u32(*paste_id);
                w.u8(result.code());
            }
            DownstreamRecord::InputReceipt {
                mount_id,
                seq,
                result,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*seq, "seq")?;
                w.u32(*mount_id);
                w.u32(*seq);
                match result {
                    InputReceiptResult::Accepted { written_at } => {
                        w.u8(1);
                        w.u8(0);
                        if let Some(ts) = written_at {
                            if !ts.is_finite() || *ts <= 0.0 {
                                return Err(TerminalRecordError::out_of_range("write time"));
                            }
                            w.f64(*ts);
                        }
                    }
                    InputReceiptResult::Rejected { reason } => {
                        w.u8(2);
                        w.u8(reason.code());
                    }
                }
            }
            DownstreamRecord::FileUploaded {
                mount_id,
                paste_id,
                status,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                w.u32(*mount_id);
                w.u32(*paste_id);
                match status {
                    FileUploadStatus::Progress { received } => {
                        check_id(*received, "uploaded bytes")?;
                        w.u8(1);
                        w.u32(*received);
                    }
                    FileUploadStatus::Done { path } => {
                        w.u8(2);
                        w.str(path, MAX_TERMINAL_UPLOAD_PATH_BYTES)?;
                    }
                    FileUploadStatus::Rejected => w.u8(3),
                    FileUploadStatus::Failed => w.u8(4),
                    FileUploadStatus::Unsupported => w.u8(5),
                }
            }
            DownstreamRecord::ResumeStarted {
                mount_id,
                cursor,
                snapshot,
            } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
                w.cursor(cursor)?;
                w.u8(u8::from(*snapshot));
            }
        }
        w.finish()
    })();
    if res.is_err() {
        out.truncate(start);
    }
    res
}

/// Fast-path encoder for downstream `0x44 output` directly from a byte slice into a reusable buffer.
pub fn encode_downstream_output_slices_into(
    mount_id: u32,
    first: &[u8],
    second: &[u8],
    out: &mut Vec<u8>,
) -> Result<(), TerminalRecordError> {
    check_id(mount_id, "mountId")?;
    let total = first.len() + second.len();
    if total == 0 {
        return Err(TerminalRecordError::out_of_range("output"));
    }
    if total > MAX_TERMINAL_OUTPUT_CHUNK_BYTES {
        return Err(TerminalRecordError::too_large("output"));
    }
    let payload_len =
        u32::try_from(1 + 4 + total).map_err(|_| TerminalRecordError::too_large("output"))?;
    out.reserve(4 + payload_len as usize);
    out.extend_from_slice(&payload_len.to_le_bytes());
    out.push(0x44);
    out.extend_from_slice(&mount_id.to_le_bytes());
    out.extend_from_slice(first);
    out.extend_from_slice(second);
    Ok(())
}

pub fn encode_downstream(record: &DownstreamRecord) -> Result<Vec<u8>, TerminalRecordError> {
    let mut buf = Vec::with_capacity(64);
    encode_downstream_into(record, &mut buf)?;
    Ok(buf)
}
