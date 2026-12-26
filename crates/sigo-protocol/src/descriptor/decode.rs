use super::*;

impl DescriptorRegistry {
    /// Strictly decodes Protobuf wire bytes into a canonical camelCase JSON object for `message_name`.
    pub fn decode_proto_to_json(
        &self,
        message_name: &str,
        bytes: &[u8],
    ) -> Result<Value, CodecError> {
        self.decode_message(message_name, bytes, 0)
    }

    fn decode_message(
        &self,
        message_name: &str,
        mut buf: &[u8],
        depth: usize,
    ) -> Result<Value, CodecError> {
        if depth > MAX_MESSAGE_DEPTH {
            return Err(CodecError::MalformedWire(
                "nested message exceeds max depth",
            ));
        }
        let msg = self
            .messages
            .get(message_name)
            .ok_or(CodecError::UnknownMessage)?;

        let mut singular_values: HashMap<u32, Value> = HashMap::new();
        let mut repeated_values: HashMap<u32, Vec<Value>> = HashMap::new();
        let mut map_values: HashMap<u32, BTreeMap<String, Value>> = HashMap::new();

        while !buf.is_empty() {
            let (tag, wire_type) =
                decode_key(&mut buf).map_err(|_| CodecError::MalformedWire("invalid field key"))?;
            if tag == 0 {
                return Err(CodecError::MalformedWire("zero field tag"));
            }
            if matches!(wire_type, WireType::StartGroup | WireType::EndGroup) {
                return Err(CodecError::MalformedWire("unsupported group wire type"));
            }

            let Some(&field_idx) = msg.by_number.get(&tag) else {
                skip_unknown_field(wire_type, &mut buf)?;
                continue;
            };
            let field = msg.field(field_idx)?;

            if field.is_map {
                if wire_type != WireType::LengthDelimited {
                    return Err(CodecError::MalformedWire(
                        "expected length-delimited map entry",
                    ));
                }
                let entry_bytes = read_length_delimited(&mut buf)?;
                let (k, v) =
                    self.decode_map_entry(&field.type_name, entry_bytes, depth.saturating_add(1))?;
                map_values.entry(tag).or_default().insert(k, v);
                continue;
            }

            if field.repeated {
                if wire_type == WireType::LengthDelimited && is_packable_scalar(field.field_type) {
                    let mut packed = read_length_delimited(&mut buf)?;
                    let list = repeated_values.entry(tag).or_default();
                    while !packed.is_empty() {
                        let expected = expected_scalar_wire_type(field.field_type)?;
                        let val = self.decode_scalar(field, expected, &mut packed)?;
                        list.push(val);
                    }
                } else {
                    let val = self.decode_singular_field(field, wire_type, &mut buf, depth)?;
                    repeated_values.entry(tag).or_default().push(val);
                }
                continue;
            }

            let val = self.decode_singular_field(field, wire_type, &mut buf, depth)?;
            singular_values.insert(tag, val);
        }

        let mut obj = Map::new();
        for field in &msg.fields {
            if field.is_map {
                let entries = map_values.remove(&field.number).unwrap_or_default();
                let map_obj: Map<String, Value> = entries.into_iter().collect();
                obj.insert(field.json_name.clone(), Value::Object(map_obj));
            } else if field.repeated {
                let list = repeated_values.remove(&field.number).unwrap_or_default();
                obj.insert(field.json_name.clone(), Value::Array(list));
            } else if let Some(val) = singular_values.remove(&field.number) {
                obj.insert(field.json_name.clone(), val);
            } else if field.oneof_index.is_none() && field.field_type != FieldType::Message {
                obj.insert(field.json_name.clone(), self.default_scalar_json(field));
            }
        }

        Ok(Value::Object(obj))
    }

    fn decode_map_entry(
        &self,
        entry_type: &str,
        mut buf: &[u8],
        depth: usize,
    ) -> Result<(String, Value), CodecError> {
        let entry_msg = self
            .messages
            .get(entry_type)
            .ok_or(CodecError::UnknownMessage)?;
        let key_field = entry_msg.field_by_number(1)?;
        let val_field = entry_msg.field_by_number(2)?;

        let mut key_val: Option<Value> = None;
        let mut value_val: Option<Value> = None;

        while !buf.is_empty() {
            let (tag, wire_type) = decode_key(&mut buf)
                .map_err(|_| CodecError::MalformedWire("invalid map entry key"))?;
            match tag {
                1 => {
                    key_val =
                        Some(self.decode_singular_field(key_field, wire_type, &mut buf, depth)?);
                }
                2 => {
                    value_val =
                        Some(self.decode_singular_field(val_field, wire_type, &mut buf, depth)?);
                }
                0 => return Err(CodecError::MalformedWire("zero tag in map entry")),
                _ => skip_unknown_field(wire_type, &mut buf)?,
            }
        }

        let key_str = match key_val {
            Some(Value::String(s)) => s,
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Bool(b)) => b.to_string(),
            Some(_) => return Err(CodecError::MalformedWire("invalid map key value")),
            None => match key_field.field_type {
                FieldType::String => String::new(),
                FieldType::Bool => "false".to_owned(),
                _ => "0".to_owned(),
            },
        };
        let resolved_val = match value_val {
            Some(v) => v,
            None => self.default_scalar_json(val_field),
        };
        Ok((key_str, resolved_val))
    }

    fn decode_singular_field(
        &self,
        field: &FieldEntry,
        wire_type: WireType,
        buf: &mut &[u8],
        depth: usize,
    ) -> Result<Value, CodecError> {
        match field.field_type {
            FieldType::Message => {
                if wire_type != WireType::LengthDelimited {
                    return Err(CodecError::MalformedWire(
                        "expected length-delimited message",
                    ));
                }
                let nested = read_length_delimited(buf)?;
                self.decode_message(&field.type_name, nested, depth.saturating_add(1))
            }
            FieldType::String => {
                if wire_type != WireType::LengthDelimited {
                    return Err(CodecError::MalformedWire(
                        "expected length-delimited string",
                    ));
                }
                let raw = read_length_delimited(buf)?;
                let text = std::str::from_utf8(raw)
                    .map_err(|_| CodecError::MalformedWire("invalid UTF-8 in string field"))?;
                Ok(Value::String(text.to_owned()))
            }
            FieldType::Bytes => {
                if wire_type != WireType::LengthDelimited {
                    return Err(CodecError::MalformedWire("expected length-delimited bytes"));
                }
                let raw = read_length_delimited(buf)?;
                Ok(Value::String(BASE64_STD.encode(raw)))
            }
            _ => self.decode_scalar(field, wire_type, buf),
        }
    }

    fn decode_scalar(
        &self,
        field: &FieldEntry,
        wire_type: WireType,
        buf: &mut &[u8],
    ) -> Result<Value, CodecError> {
        let expected = expected_scalar_wire_type(field.field_type)?;
        if wire_type != expected {
            return Err(CodecError::MalformedWire("unexpected wire type for field"));
        }

        match field.field_type {
            FieldType::Double => {
                let raw = read_fixed_8(buf)?;
                let f = f64::from_le_bytes(raw);
                Ok(Number::from_f64(f).map_or_else(|| Value::String(f.to_string()), Value::Number))
            }
            FieldType::Float => {
                let raw = read_fixed_4(buf)?;
                let f = f64::from(f32::from_le_bytes(raw));
                Ok(Number::from_f64(f).map_or_else(|| Value::String(f.to_string()), Value::Number))
            }
            FieldType::Int64 => {
                let v = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?
                    .cast_signed();
                Ok(i64_to_json(v, field.js_number))
            }
            FieldType::Uint64 => {
                let v = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?;
                Ok(u64_to_json(v, field.js_number))
            }
            FieldType::Int32 => {
                let raw = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?;
                let v = i32::try_from(raw.cast_signed())
                    .map_err(|_| CodecError::MalformedWire("int32 out of range"))?;
                Ok(Value::Number(Number::from(v)))
            }
            FieldType::Uint32 => {
                let raw = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?;
                let v = u32::try_from(raw)
                    .map_err(|_| CodecError::MalformedWire("uint32 out of range"))?;
                Ok(Value::Number(Number::from(v)))
            }
            FieldType::Sint32 => {
                let raw = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?;
                let u = u32::try_from(raw)
                    .map_err(|_| CodecError::MalformedWire("sint32 out of range"))?;
                let v = (u >> 1).cast_signed() ^ (u & 1).cast_signed().wrapping_neg();
                Ok(Value::Number(Number::from(v)))
            }
            FieldType::Sint64 => {
                let raw = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?;
                let v = (raw >> 1).cast_signed() ^ (raw & 1).cast_signed().wrapping_neg();
                Ok(i64_to_json(v, field.js_number))
            }
            FieldType::Fixed64 => {
                let raw = read_fixed_8(buf)?;
                let v = u64::from_le_bytes(raw);
                Ok(u64_to_json(v, field.js_number))
            }
            FieldType::Sfixed64 => {
                let raw = read_fixed_8(buf)?;
                let v = i64::from_le_bytes(raw);
                Ok(i64_to_json(v, field.js_number))
            }
            FieldType::Fixed32 => {
                let raw = read_fixed_4(buf)?;
                let v = u32::from_le_bytes(raw);
                Ok(Value::Number(Number::from(v)))
            }
            FieldType::Sfixed32 => {
                let raw = read_fixed_4(buf)?;
                let v = i32::from_le_bytes(raw);
                Ok(Value::Number(Number::from(v)))
            }
            FieldType::Bool => {
                let raw = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?;
                match raw {
                    0 => Ok(Value::Bool(false)),
                    1 => Ok(Value::Bool(true)),
                    _ => Err(CodecError::MalformedWire("invalid bool varint")),
                }
            }
            FieldType::Enum => {
                let raw = decode_varint(buf)
                    .map_err(|_| CodecError::MalformedWire("truncated varint"))?;
                let v = i32::try_from(raw.cast_signed())
                    .map_err(|_| CodecError::MalformedWire("enum value out of range"))?;
                Ok(self.enum_number_to_json(&field.type_name, v))
            }
            _ => Err(CodecError::MalformedWire("unsupported field type")),
        }
    }

    fn enum_number_to_json(&self, enum_name: &str, number: i32) -> Value {
        if let Some(entry) = self.enums.get(enum_name)
            && let Some(name) = entry.by_number.get(&number)
        {
            return Value::String(name.clone());
        }
        Value::Number(Number::from(number))
    }

    fn default_scalar_json(&self, field: &FieldEntry) -> Value {
        match field.field_type {
            FieldType::Double
            | FieldType::Float
            | FieldType::Int64
            | FieldType::Uint64
            | FieldType::Sint64
            | FieldType::Fixed64
            | FieldType::Sfixed64
            | FieldType::Int32
            | FieldType::Uint32
            | FieldType::Sint32
            | FieldType::Fixed32
            | FieldType::Sfixed32 => Value::Number(Number::from(0)),
            FieldType::Bool => Value::Bool(false),
            FieldType::String | FieldType::Bytes => Value::String(String::new()),
            FieldType::Enum => self.enum_number_to_json(&field.type_name, 0),
            FieldType::Message | FieldType::Group => Value::Null,
        }
    }
}
