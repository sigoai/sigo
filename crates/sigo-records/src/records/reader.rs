use super::{
    ControlHolder, MAX_SAFE_INTEGER, MAX_STRING_BYTES, NULL_NAME, TerminalGrid,
    TerminalRecordError, TerminalResumeCursor, check_bytes, check_grid, check_holder_name,
    check_id,
};

pub(super) struct FieldReader<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> FieldReader<'a> {
    pub(super) fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, offset: 0 }
    }

    pub(super) fn take(&mut self, len: usize) -> Result<&'a [u8], TerminalRecordError> {
        let end = self
            .offset
            .checked_add(len)
            .ok_or_else(|| TerminalRecordError::truncated("field"))?;
        let slice = self
            .bytes
            .get(self.offset..end)
            .ok_or_else(|| TerminalRecordError::truncated("field"))?;
        self.offset = end;
        Ok(slice)
    }

    pub(super) fn array<const N: usize>(&mut self) -> Result<[u8; N], TerminalRecordError> {
        let raw = self.take(N)?;
        raw.try_into()
            .map_err(|_| TerminalRecordError::truncated("field"))
    }

    pub(super) fn u8(&mut self) -> Result<u8, TerminalRecordError> {
        let [byte] = self.array()?;
        Ok(byte)
    }

    pub(super) fn u16(&mut self) -> Result<u16, TerminalRecordError> {
        Ok(u16::from_le_bytes(self.array()?))
    }

    pub(super) fn u32(&mut self) -> Result<u32, TerminalRecordError> {
        Ok(u32::from_le_bytes(self.array()?))
    }

    pub(super) fn f64(&mut self) -> Result<f64, TerminalRecordError> {
        Ok(f64::from_le_bytes(self.array()?))
    }

    pub(super) fn id(&mut self, name: &'static str) -> Result<u32, TerminalRecordError> {
        let v = self.u32()?;
        check_id(v, name)?;
        Ok(v)
    }

    pub(super) fn flag(&mut self, name: &'static str) -> Result<bool, TerminalRecordError> {
        match self.u8()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(TerminalRecordError::out_of_range(name)),
        }
    }

    pub(super) fn grid(&mut self) -> Result<TerminalGrid, TerminalRecordError> {
        let cols = self.u16()?;
        let rows = self.u16()?;
        check_grid(cols, rows)?;
        Ok(TerminalGrid { cols, rows })
    }

    pub(super) fn str_with_len(
        &mut self,
        len: u16,
        max_bytes: usize,
    ) -> Result<String, TerminalRecordError> {
        let len = usize::from(len);
        if len > max_bytes {
            return Err(TerminalRecordError::out_of_range("string"));
        }
        let raw = self.take(len)?;
        std::str::from_utf8(raw)
            .map(ToOwned::to_owned)
            .map_err(|_| TerminalRecordError::out_of_range("string encoding"))
    }

    pub(super) fn str(&mut self, max_bytes: usize) -> Result<String, TerminalRecordError> {
        let len = self.u16()?;
        self.str_with_len(len, max_bytes)
    }

    pub(super) fn cursor(&mut self) -> Result<TerminalResumeCursor, TerminalRecordError> {
        let id = self.str(MAX_STRING_BYTES)?;
        let offset_f = self.f64()?;
        if id.is_empty()
            || !offset_f.is_finite()
            || offset_f < 0.0
            || offset_f.fract() != 0.0
            || offset_f > MAX_SAFE_INTEGER
        {
            return Err(TerminalRecordError::out_of_range("resume cursor"));
        }
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "offset_f is a finite, non-negative integer at most 2^53 - 1, so it converts exactly"
        )]
        let offset = offset_f as u64;
        Ok(TerminalResumeCursor { id, offset })
    }

    pub(super) fn time(&mut self) -> Result<f64, TerminalRecordError> {
        let v = self.f64()?;
        if !v.is_finite() || v <= 0.0 {
            return Err(TerminalRecordError::out_of_range("write time"));
        }
        Ok(v)
    }

    pub(super) fn holder(&mut self) -> Result<ControlHolder, TerminalRecordError> {
        match self.u8()? {
            1 => Ok(ControlHolder::Computer),
            2 => {
                let len = self.u16()?;
                if len == NULL_NAME {
                    Ok(ControlHolder::Device { name: None })
                } else {
                    let name = self.str_with_len(len, MAX_STRING_BYTES)?;
                    check_holder_name(&name)?;
                    Ok(ControlHolder::Device { name: Some(name) })
                }
            }
            _ => Err(TerminalRecordError::out_of_range("holder")),
        }
    }

    pub(super) fn rest(
        &mut self,
        max: usize,
        name: &'static str,
    ) -> Result<Vec<u8>, TerminalRecordError> {
        let rem = self.bytes.len() - self.offset;
        let data = self.take(rem)?;
        check_bytes(data, max, name)?;
        Ok(data.to_vec())
    }

    pub(super) fn end(&self) -> Result<(), TerminalRecordError> {
        if self.offset != self.bytes.len() {
            return Err(TerminalRecordError::out_of_range("trailing bytes"));
        }
        Ok(())
    }
}

pub(super) fn unknown_code(code: u8) -> TerminalRecordError {
    TerminalRecordError::unknown_type(format!("0x{code:02x}"))
}
