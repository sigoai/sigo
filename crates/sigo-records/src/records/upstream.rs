use super::{
    MAX_STRING_BYTES, MAX_TERMINAL_IMAGE_BYTES, MAX_TERMINAL_INPUT_CHUNK_BYTES,
    MAX_TERMINAL_REPLY_BYTES, MountMode, RecordWriter, TERMINAL_IMAGE_CHUNK_BYTES,
    TerminalRecordError, UpstreamRecord, check_bytes, check_cell, check_colors, check_grid,
    check_id, check_reference, is_valid_upload_name,
};

/// Encode a single upstream record into `out`, appending `[len: u32 LE][type: u8][fields...]`.
pub fn encode_upstream_into(
    record: &UpstreamRecord,
    out: &mut Vec<u8>,
) -> Result<(), TerminalRecordError> {
    let type_code = match record {
        UpstreamRecord::Mount { mode, .. } => match mode {
            MountMode::Standard => 0x01,
            MountMode::Resume(_) => 0x0e,
        },
        UpstreamRecord::Unmount { .. } => 0x02,
        UpstreamRecord::Visibility { .. } => 0x03,
        UpstreamRecord::Take { resume, .. } => {
            if *resume {
                0x0f
            } else {
                0x04
            }
        }
        UpstreamRecord::Resize { .. } => 0x05,
        UpstreamRecord::Input { trace, .. } => {
            if *trace {
                0x0c
            } else {
                0x06
            }
        }
        UpstreamRecord::Image { .. } => 0x07,
        UpstreamRecord::PasteCancel { .. } => 0x08,
        UpstreamRecord::Budget { .. } => 0x09,
        UpstreamRecord::Cell { .. } => 0x0a,
        UpstreamRecord::Reply { .. } => 0x0b,
        UpstreamRecord::FileUpload { .. } => 0x0d,
        UpstreamRecord::Colors { .. } => 0x11,
    };

    let start = out.len();
    let res = (|| {
        let mut w = RecordWriter::begin(out, type_code);
        match record {
            UpstreamRecord::Budget { bytes_per_second } => {
                w.u32(*bytes_per_second);
            }
            UpstreamRecord::Mount {
                mount_id,
                client,
                visible,
                screen_only,
                reference,
                grid,
                mode,
            } => {
                check_id(*mount_id, "mountId")?;
                check_grid(grid.cols, grid.rows)?;
                w.u32(*mount_id);
                for byte in client.0 {
                    w.u8(byte);
                }
                w.u8(u8::from(*visible) | (u8::from(*screen_only) << 1));
                check_reference(reference)?;
                w.str(reference.environment_id.as_str(), MAX_STRING_BYTES)?;
                w.str(reference.core_id.as_str(), MAX_STRING_BYTES)?;
                w.str(reference.address.as_str(), MAX_STRING_BYTES)?;
                w.u16(grid.cols);
                w.u16(grid.rows);
                match mode {
                    MountMode::Standard => {}
                    MountMode::Resume(None) => w.u8(0),
                    MountMode::Resume(Some(cursor)) => {
                        w.u8(1);
                        w.cursor(cursor)?;
                    }
                }
            }
            UpstreamRecord::Unmount { mount_id } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
            }
            UpstreamRecord::Visibility { mount_id, visible } => {
                check_id(*mount_id, "mountId")?;
                w.u32(*mount_id);
                w.u8(u8::from(*visible));
            }
            UpstreamRecord::Take {
                mount_id,
                take_id,
                cols,
                rows,
                ..
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*take_id, "takeId")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u32(*take_id);
                w.u16(*cols);
                w.u16(*rows);
            }
            UpstreamRecord::Resize {
                mount_id,
                epoch,
                seq,
                cols,
                rows,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_grid(*cols, *rows)?;
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.u16(*cols);
                w.u16(*rows);
            }
            UpstreamRecord::Input {
                mount_id,
                epoch,
                seq,
                data,
                ..
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_bytes(data, MAX_TERMINAL_INPUT_CHUNK_BYTES, "input")?;
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.bytes(data);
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
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_bytes(data, TERMINAL_IMAGE_CHUNK_BYTES, "image chunk")?;
                check_id(*total, "image total")?;
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("image range"))?;
                if *total > MAX_TERMINAL_IMAGE_BYTES || end > *total {
                    return Err(TerminalRecordError::out_of_range("image range"));
                }
                if *last != (end == *total) {
                    return Err(TerminalRecordError::out_of_range("image last"));
                }
                w.u32(*mount_id);
                w.u32(*paste_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.u8(image_type.code());
                w.u8(u8::from(*last) | (u8::from(*bracketed) << 1));
                w.u32(*total);
                w.u32(*offset);
                w.bytes(data);
            }
            UpstreamRecord::PasteCancel { mount_id, paste_id } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                w.u32(*mount_id);
                w.u32(*paste_id);
            }
            UpstreamRecord::Cell {
                mount_id,
                width,
                height,
            } => {
                check_id(*mount_id, "mountId")?;
                check_cell(*width, *height)?;
                w.u32(*mount_id);
                w.u16(*width);
                w.u16(*height);
            }
            UpstreamRecord::Reply {
                mount_id,
                epoch,
                seq,
                data,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*epoch, "epoch")?;
                check_id(*seq, "seq")?;
                check_bytes(data, MAX_TERMINAL_REPLY_BYTES, "reply")?;
                w.u32(*mount_id);
                w.u32(*epoch);
                w.u32(*seq);
                w.bytes(data);
            }
            UpstreamRecord::FileUpload {
                mount_id,
                paste_id,
                epoch,
                total,
                offset,
                name,
                data,
            } => {
                check_id(*mount_id, "mountId")?;
                check_id(*paste_id, "pasteId")?;
                check_id(*epoch, "epoch")?;
                if !is_valid_upload_name(name) {
                    return Err(TerminalRecordError::out_of_range("upload name"));
                }
                let end = u32::try_from(data.len())
                    .ok()
                    .and_then(|len| offset.checked_add(len))
                    .ok_or_else(|| TerminalRecordError::out_of_range("upload range"))?;
                if *total > MAX_TERMINAL_IMAGE_BYTES || end > *total {
                    return Err(TerminalRecordError::out_of_range("upload range"));
                }
                if *total > 0 {
                    check_bytes(data, TERMINAL_IMAGE_CHUNK_BYTES, "upload chunk")?;
                }
                w.u32(*mount_id);
                w.u32(*paste_id);
                w.u32(*epoch);
                w.u32(*total);
                w.u32(*offset);
                w.str(name, MAX_STRING_BYTES)?;
                w.bytes(data);
            }
            UpstreamRecord::Colors {
                mount_id,
                fg,
                bg,
                cursor,
            } => {
                check_id(*mount_id, "mountId")?;
                check_colors(*fg, *bg, *cursor)?;
                w.u32(*mount_id);
                w.u32(*fg);
                w.u32(*bg);
                w.u32(*cursor);
            }
        }
        w.finish()
    })();
    if res.is_err() {
        out.truncate(start);
    }
    res
}

pub fn encode_upstream(record: &UpstreamRecord) -> Result<Vec<u8>, TerminalRecordError> {
    let mut buf = Vec::with_capacity(64);
    encode_upstream_into(record, &mut buf)?;
    Ok(buf)
}
