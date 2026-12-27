use super::{
    CodecError, DescriptorRegistry, FieldEntry, FieldType, MAX_MESSAGE_DEPTH, Value, WireType,
    decode_base64_bytes, encode_key, encode_varint, expected_scalar_wire_type, is_packable_scalar,
    parse_f64, parse_i32, parse_i64, parse_map_key_json, parse_u32, parse_u64,
};

impl DescriptorRegistry {
    /// Strictly encodes a JSON object into Protobuf wire bytes for `message_name`.
    pub fn encode_json_to_proto(
        &self,
        message_name: &str,
        value: &Value,
    ) -> Result<Vec<u8>, CodecError> {
        let mut out = Vec::new();
        self.encode_message(message_name, value, &mut out, 0)?;
        Ok(out)
    }

    fn encode_message(
        &self,
        message_name: &str,
        value: &Value,
        out: &mut Vec<u8>,
        depth: usize,
    ) -> Result<(), CodecError> {
        if depth > MAX_MESSAGE_DEPTH {
            return Err(CodecError::InvalidInput("nested message exceeds max depth"));
        }
        let msg = self
            .messages
            .get(message_name)
            .ok_or(CodecError::UnknownMessage)?;
        let obj = value
            .as_object()
            .ok_or(CodecError::InvalidInput("expected a JSON object"))?;

        let mut seen_oneofs: Vec<i32> = Vec::new();
        let mut seen_fields: Vec<u32> = Vec::new();

        for (key, field_val) in obj {
            let Some(&field_idx) = msg.by_name.get(key) else {
                return Err(CodecError::InvalidInput("unknown field"));
            };
            let field = msg.field(field_idx)?;
            if seen_fields.contains(&field.number) {
                return Err(CodecError::InvalidInput("duplicate field"));
            }
            seen_fields.push(field.number);

            if field_val.is_null() {
                continue;
            }
            if let Some(oneof_idx) = field.oneof_index {
                if seen_oneofs.contains(&oneof_idx) {
                    return Err(CodecError::InvalidInput("multiple fields set in oneof"));
                }
                seen_oneofs.push(oneof_idx);
            }

            if field.is_map {
                self.encode_map_field(field, field_val, out, depth)?;
            } else if field.repeated {
                self.encode_repeated_field(field, field_val, out, depth)?;
            } else {
                self.encode_singular_field(field, field_val, out, depth)?;
            }
        }
        Ok(())
    }

    fn encode_map_field(
        &self,
        field: &FieldEntry,
        value: &Value,
        out: &mut Vec<u8>,
        depth: usize,
    ) -> Result<(), CodecError> {
        let obj = value.as_object().ok_or(CodecError::InvalidInput(
            "expected a JSON object for map field",
        ))?;
        let entry_msg = self
            .messages
            .get(&field.type_name)
            .ok_or(CodecError::UnknownMessage)?;
        if !entry_msg.is_map_entry {
            return Err(CodecError::InvalidInput("invalid map entry descriptor"));
        }
        let key_field = entry_msg.field_by_number(1)?;
        let val_field = entry_msg.field_by_number(2)?;

        for (k, v) in obj {
            let key_val = parse_map_key_json(k, key_field.field_type)?;
            let mut entry_buf = Vec::new();
            self.encode_singular_field(
                key_field,
                &key_val,
                &mut entry_buf,
                depth.saturating_add(1),
            )?;
            if !v.is_null() {
                self.encode_singular_field(val_field, v, &mut entry_buf, depth.saturating_add(1))?;
            }
            encode_key(field.number, WireType::LengthDelimited, out);
            encode_varint(entry_buf.len() as u64, out);
            out.extend_from_slice(&entry_buf);
        }
        Ok(())
    }

    fn encode_repeated_field(
        &self,
        field: &FieldEntry,
        value: &Value,
        out: &mut Vec<u8>,
        depth: usize,
    ) -> Result<(), CodecError> {
        let arr = value.as_array().ok_or(CodecError::InvalidInput(
            "expected a JSON array for repeated field",
        ))?;
        if arr.is_empty() {
            return Ok(());
        }
        if is_packable_scalar(field.field_type) {
            let mut packed = Vec::new();
            for item in arr {
                self.encode_scalar_payload(field, item, &mut packed)?;
            }
            encode_key(field.number, WireType::LengthDelimited, out);
            encode_varint(packed.len() as u64, out);
            out.extend_from_slice(&packed);
        } else {
            for item in arr {
                self.encode_singular_field(field, item, out, depth)?;
            }
        }
        Ok(())
    }

    fn encode_singular_field(
        &self,
        field: &FieldEntry,
        value: &Value,
        out: &mut Vec<u8>,
        depth: usize,
    ) -> Result<(), CodecError> {
        match field.field_type {
            FieldType::Message => {
                let mut nested = Vec::new();
                self.encode_message(
                    &field.type_name,
                    value,
                    &mut nested,
                    depth.saturating_add(1),
                )?;
                encode_key(field.number, WireType::LengthDelimited, out);
                encode_varint(nested.len() as u64, out);
                out.extend_from_slice(&nested);
                Ok(())
            }
            FieldType::String => {
                let s = value
                    .as_str()
                    .ok_or(CodecError::InvalidInput("expected string value"))?;
                encode_key(field.number, WireType::LengthDelimited, out);
                encode_varint(s.len() as u64, out);
                out.extend_from_slice(s.as_bytes());
                Ok(())
            }
            FieldType::Bytes => {
                let s = value.as_str().ok_or(CodecError::InvalidInput(
                    "expected base64 string for bytes field",
                ))?;
                let decoded = decode_base64_bytes(s)?;
                encode_key(field.number, WireType::LengthDelimited, out);
                encode_varint(decoded.len() as u64, out);
                out.extend_from_slice(&decoded);
                Ok(())
            }
            other => {
                let wire = expected_scalar_wire_type(other)?;
                encode_key(field.number, wire, out);
                self.encode_scalar_payload(field, value, out)
            }
        }
    }

    fn encode_scalar_payload(
        &self,
        field: &FieldEntry,
        value: &Value,
        out: &mut Vec<u8>,
    ) -> Result<(), CodecError> {
        match field.field_type {
            FieldType::Double => {
                let v = parse_f64(value)?;
                out.extend_from_slice(&v.to_bits().to_le_bytes());
            }
            FieldType::Float => {
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "protobuf `float` is f32 on the wire; JSON numbers round to the nearest f32 as in every proto3 JSON codec"
                )]
                let v = parse_f64(value)? as f32;
                out.extend_from_slice(&v.to_bits().to_le_bytes());
            }
            FieldType::Int64 => {
                let v = parse_i64(value)?;
                encode_varint(v.cast_unsigned(), out);
            }
            FieldType::Uint64 => {
                let v = parse_u64(value)?;
                encode_varint(v, out);
            }
            FieldType::Int32 => {
                let v = parse_i32(value)?;
                encode_varint(i64::from(v).cast_unsigned(), out);
            }
            FieldType::Uint32 => {
                let v = parse_u32(value)?;
                encode_varint(u64::from(v), out);
            }
            FieldType::Sint32 => {
                let v = parse_i32(value)?;
                let zigzag = ((v << 1) ^ (v >> 31)).cast_unsigned();
                encode_varint(u64::from(zigzag), out);
            }
            FieldType::Sint64 => {
                let v = parse_i64(value)?;
                let zigzag = ((v << 1) ^ (v >> 63)).cast_unsigned();
                encode_varint(zigzag, out);
            }
            FieldType::Fixed64 => {
                let v = parse_u64(value)?;
                out.extend_from_slice(&v.to_le_bytes());
            }
            FieldType::Sfixed64 => {
                let v = parse_i64(value)?;
                out.extend_from_slice(&v.to_le_bytes());
            }
            FieldType::Fixed32 => {
                let v = parse_u32(value)?;
                out.extend_from_slice(&v.to_le_bytes());
            }
            FieldType::Sfixed32 => {
                let v = parse_i32(value)?;
                out.extend_from_slice(&v.to_le_bytes());
            }
            FieldType::Bool => {
                let b = value
                    .as_bool()
                    .ok_or(CodecError::InvalidInput("expected boolean value"))?;
                encode_varint(u64::from(b), out);
            }
            FieldType::Enum => {
                let num = self.parse_enum_value(&field.type_name, value)?;
                encode_varint(i64::from(num).cast_unsigned(), out);
            }
            _ => return Err(CodecError::InvalidInput("unsupported scalar field type")),
        }
        Ok(())
    }

    fn parse_enum_value(&self, enum_name: &str, value: &Value) -> Result<i32, CodecError> {
        let enum_entry = self
            .enums
            .get(enum_name)
            .ok_or(CodecError::UnknownMessage)?;
        if let Some(s) = value.as_str() {
            enum_entry
                .by_name
                .get(s)
                .copied()
                .ok_or(CodecError::InvalidInput("unknown enum value"))
        } else {
            parse_i32(value)
        }
    }
}
