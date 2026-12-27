use super::{
    MAX_SAFE_INTEGER_U64, TakeResult, TerminalRecordError, TerminalReference, TerminalResumeCursor,
};

pub(super) fn check_id(value: u32, name: &'static str) -> Result<(), TerminalRecordError> {
    if value == 0 {
        return Err(TerminalRecordError::out_of_range(name));
    }
    Ok(())
}

pub(super) fn check_grid(cols: u16, rows: u16) -> Result<(), TerminalRecordError> {
    if cols == 0 || rows == 0 {
        return Err(TerminalRecordError::out_of_range("grid"));
    }
    Ok(())
}

/// A granted take always states the PTY's grid; a refused one never does.
pub(super) fn check_control_grid(
    take: TakeResult,
    stated: bool,
) -> Result<(), TerminalRecordError> {
    let valid = match take {
        TakeResult::Taken => stated,
        TakeResult::Conflict | TakeResult::Unavailable => !stated,
        TakeResult::None => true,
    };
    if valid {
        Ok(())
    } else {
        Err(TerminalRecordError::out_of_range("grid"))
    }
}

pub(super) fn check_cell(width: u16, height: u16) -> Result<(), TerminalRecordError> {
    if width == 0 || height == 0 {
        return Err(TerminalRecordError::out_of_range("cell"));
    }
    Ok(())
}

pub(super) fn check_colors(fg: u32, bg: u32, cursor: u32) -> Result<(), TerminalRecordError> {
    if fg > 0x00ff_ffff || bg > 0x00ff_ffff || cursor > 0x00ff_ffff {
        return Err(TerminalRecordError::out_of_range("colors"));
    }
    Ok(())
}

pub(super) fn check_bytes(
    data: &[u8],
    max: usize,
    name: &'static str,
) -> Result<(), TerminalRecordError> {
    if data.len() > max {
        return Err(TerminalRecordError::too_large(name));
    }
    if data.is_empty() {
        return Err(TerminalRecordError::out_of_range(name));
    }
    Ok(())
}

pub(super) fn check_reference(reference: &TerminalReference) -> Result<(), TerminalRecordError> {
    if reference.environment_id.as_str().is_empty()
        || reference.core_id.as_str().is_empty()
        || reference.address.as_str().is_empty()
    {
        return Err(TerminalRecordError::out_of_range("reference"));
    }
    Ok(())
}

pub(super) fn is_valid_upload_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
}

pub(super) fn check_cursor(cursor: &TerminalResumeCursor) -> Result<(), TerminalRecordError> {
    if cursor.id.is_empty() || cursor.offset > MAX_SAFE_INTEGER_U64 {
        return Err(TerminalRecordError::out_of_range("resume cursor"));
    }
    Ok(())
}

pub(super) fn check_holder_name(name: &str) -> Result<(), TerminalRecordError> {
    // Match TS `holder.name.length > 256` (UTF-16 code units).
    if name.encode_utf16().count() > 256 {
        return Err(TerminalRecordError::out_of_range("holder name"));
    }
    Ok(())
}
