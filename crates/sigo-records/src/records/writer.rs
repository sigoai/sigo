use super::{
    ControlHolder, MAX_STRING_BYTES, MAX_TERMINAL_RECORD_BYTES, NULL_NAME, TerminalRecordError,
    TerminalResumeCursor, check_cursor, check_holder_name,
};

pub(super) struct RecordWriter<'a> {
    buf: &'a mut Vec<u8>,
    start: usize,
}

impl<'a> RecordWriter<'a> {
    pub(super) fn begin(buf: &'a mut Vec<u8>, type_code: u8) -> Self {
        let start = buf.len();
        buf.extend_from_slice(&[0, 0, 0, 0]);
        buf.push(type_code);
        Self { buf, start }
    }

    pub(super) fn u8(&mut self, value: u8) {
        self.buf.push(value);
    }

    pub(super) fn u16(&mut self, value: u16) {
        self.buf.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn u32(&mut self, value: u32) {
        self.buf.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn f64(&mut self, value: f64) {
        self.buf.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn str(&mut self, value: &str, max_bytes: usize) -> Result<(), TerminalRecordError> {
        if value.len() > max_bytes || value.len() > usize::from(u16::MAX) {
            return Err(TerminalRecordError::out_of_range("string"));
        }
        let len =
            u16::try_from(value.len()).map_err(|_| TerminalRecordError::out_of_range("string"))?;
        self.u16(len);
        self.buf.extend_from_slice(value.as_bytes());
        Ok(())
    }

    pub(super) fn cursor(
        &mut self,
        cursor: &TerminalResumeCursor,
    ) -> Result<(), TerminalRecordError> {
        check_cursor(cursor)?;
        self.str(&cursor.id, MAX_STRING_BYTES)?;
        #[expect(
            clippy::cast_precision_loss,
            reason = "check_cursor bounds the offset to 2^53 - 1, which f64 represents exactly"
        )]
        let offset = cursor.offset as f64;
        self.f64(offset);
        Ok(())
    }

    pub(super) fn holder(&mut self, holder: &ControlHolder) -> Result<(), TerminalRecordError> {
        match holder {
            ControlHolder::Computer => {
                self.u8(1);
                Ok(())
            }
            ControlHolder::Device { name } => {
                self.u8(2);
                match name {
                    None => {
                        self.u16(NULL_NAME);
                        Ok(())
                    }
                    Some(text) => {
                        check_holder_name(text)?;
                        self.str(text, MAX_STRING_BYTES)
                    }
                }
            }
        }
    }

    pub(super) fn bytes(&mut self, data: &[u8]) {
        self.buf.extend_from_slice(data);
    }

    pub(super) fn finish(self) -> Result<(), TerminalRecordError> {
        let payload_len = self.buf.len() - self.start - 4;
        let Some(len) = u32::try_from(payload_len)
            .ok()
            .filter(|_| payload_len <= MAX_TERMINAL_RECORD_BYTES)
        else {
            self.buf.truncate(self.start);
            return Err(TerminalRecordError::too_large("record"));
        };
        let len_bytes = len.to_le_bytes();
        // `start` points at the 4 placeholder bytes reserved when this record began.
        let Some(prefix) = self.buf.get_mut(self.start..self.start + 4) else {
            return Err(TerminalRecordError::truncated("length"));
        };
        prefix.copy_from_slice(&len_bytes);
        Ok(())
    }
}
