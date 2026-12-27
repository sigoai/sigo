use super::*;

pub(super) fn is_packable_scalar(field_type: FieldType) -> bool {
    matches!(
        field_type,
        FieldType::Double
            | FieldType::Float
            | FieldType::Int64
            | FieldType::Uint64
            | FieldType::Int32
            | FieldType::Fixed64
            | FieldType::Fixed32
            | FieldType::Bool
            | FieldType::Uint32
            | FieldType::Enum
            | FieldType::Sfixed32
            | FieldType::Sfixed64
            | FieldType::Sint32
            | FieldType::Sint64
    )
}

pub(super) fn expected_scalar_wire_type(field_type: FieldType) -> Result<WireType, CodecError> {
    match field_type {
        FieldType::Double | FieldType::Fixed64 | FieldType::Sfixed64 => Ok(WireType::SixtyFourBit),
        FieldType::Float | FieldType::Fixed32 | FieldType::Sfixed32 => Ok(WireType::ThirtyTwoBit),
        FieldType::Int64
        | FieldType::Uint64
        | FieldType::Int32
        | FieldType::Uint32
        | FieldType::Sint32
        | FieldType::Sint64
        | FieldType::Bool
        | FieldType::Enum => Ok(WireType::Varint),
        _ => Err(CodecError::MalformedWire("unsupported scalar wire type")),
    }
}

pub(super) fn skip_unknown_field(wire_type: WireType, buf: &mut &[u8]) -> Result<(), CodecError> {
    match wire_type {
        WireType::Varint => {
            decode_varint(buf)
                .map_err(|_| CodecError::MalformedWire("truncated unknown varint"))?;
        }
        WireType::SixtyFourBit => {
            read_fixed_8(buf)?;
        }
        WireType::ThirtyTwoBit => {
            read_fixed_4(buf)?;
        }
        WireType::LengthDelimited => {
            let _ = read_length_delimited(buf)?;
        }
        WireType::StartGroup | WireType::EndGroup => {
            return Err(CodecError::MalformedWire("unsupported group wire type"));
        }
    }
    Ok(())
}

pub(super) fn read_length_delimited<'a>(buf: &mut &'a [u8]) -> Result<&'a [u8], CodecError> {
    let len_u64 = decode_varint(buf)
        .map_err(|_| CodecError::MalformedWire("truncated length-delimited length"))?;
    let len = usize::try_from(len_u64)
        .map_err(|_| CodecError::MalformedWire("length-delimited size overflow"))?;
    let (head, tail) = buf.split_at_checked(len).ok_or(CodecError::MalformedWire(
        "truncated length-delimited payload",
    ))?;
    *buf = tail;
    Ok(head)
}

pub(super) fn read_fixed_4(buf: &mut &[u8]) -> Result<[u8; 4], CodecError> {
    let (raw, tail) = buf
        .split_first_chunk::<4>()
        .ok_or(CodecError::MalformedWire("truncated 32-bit fixed field"))?;
    *buf = tail;
    Ok(*raw)
}

pub(super) fn read_fixed_8(buf: &mut &[u8]) -> Result<[u8; 8], CodecError> {
    let (raw, tail) = buf
        .split_first_chunk::<8>()
        .ok_or(CodecError::MalformedWire("truncated 64-bit fixed field"))?;
    *buf = tail;
    Ok(*raw)
}

pub(super) fn parse_map_key_json(key: &str, key_type: FieldType) -> Result<Value, CodecError> {
    match key_type {
        FieldType::String => Ok(Value::String(key.to_owned())),
        FieldType::Bool => match key {
            "true" => Ok(Value::Bool(true)),
            "false" => Ok(Value::Bool(false)),
            _ => Err(CodecError::InvalidInput("invalid boolean map key")),
        },
        FieldType::Int32 | FieldType::Sint32 | FieldType::Sfixed32 => {
            let n: i32 = key
                .parse()
                .map_err(|_| CodecError::InvalidInput("invalid int32 map key"))?;
            Ok(Value::Number(Number::from(n)))
        }
        FieldType::Uint32 | FieldType::Fixed32 => {
            let n: u32 = key
                .parse()
                .map_err(|_| CodecError::InvalidInput("invalid uint32 map key"))?;
            Ok(Value::Number(Number::from(n)))
        }
        FieldType::Int64 | FieldType::Sint64 | FieldType::Sfixed64 => {
            let _: i64 = key
                .parse()
                .map_err(|_| CodecError::InvalidInput("invalid int64 map key"))?;
            Ok(Value::String(key.to_owned()))
        }
        FieldType::Uint64 | FieldType::Fixed64 => {
            let _: u64 = key
                .parse()
                .map_err(|_| CodecError::InvalidInput("invalid uint64 map key"))?;
            Ok(Value::String(key.to_owned()))
        }
        _ => Err(CodecError::InvalidInput("unsupported map key type")),
    }
}

pub(super) fn parse_f64(value: &Value) -> Result<f64, CodecError> {
    if let Some(n) = value.as_f64() {
        return Ok(n);
    }
    if let Some(s) = value.as_str() {
        return match s {
            "NaN" => Ok(f64::NAN),
            "Infinity" => Ok(f64::INFINITY),
            "-Infinity" => Ok(f64::NEG_INFINITY),
            other => other
                .parse::<f64>()
                .map_err(|_| CodecError::InvalidInput("expected numeric value")),
        };
    }
    Err(CodecError::InvalidInput("expected numeric value"))
}

pub(super) fn parse_i32(value: &Value) -> Result<i32, CodecError> {
    if let Some(n) = value.as_i64() {
        return i32::try_from(n).map_err(|_| CodecError::InvalidInput("int32 out of range"));
    }
    if let Some(s) = value.as_str() {
        return s
            .parse::<i32>()
            .map_err(|_| CodecError::InvalidInput("expected int32 value"));
    }
    Err(CodecError::InvalidInput("expected int32 value"))
}

pub(super) fn parse_u32(value: &Value) -> Result<u32, CodecError> {
    if let Some(n) = value.as_u64() {
        return u32::try_from(n).map_err(|_| CodecError::InvalidInput("uint32 out of range"));
    }
    if let Some(s) = value.as_str() {
        return s
            .parse::<u32>()
            .map_err(|_| CodecError::InvalidInput("expected uint32 value"));
    }
    Err(CodecError::InvalidInput("expected uint32 value"))
}

pub(super) fn parse_i64(value: &Value) -> Result<i64, CodecError> {
    if let Some(n) = value.as_i64() {
        return Ok(n);
    }
    if let Some(s) = value.as_str() {
        return s
            .parse::<i64>()
            .map_err(|_| CodecError::InvalidInput("expected int64 value"));
    }
    Err(CodecError::InvalidInput("expected int64 value"))
}

pub(super) fn parse_u64(value: &Value) -> Result<u64, CodecError> {
    if let Some(n) = value.as_u64() {
        return Ok(n);
    }
    if let Some(s) = value.as_str() {
        return s
            .parse::<u64>()
            .map_err(|_| CodecError::InvalidInput("expected uint64 value"));
    }
    Err(CodecError::InvalidInput("expected uint64 value"))
}

pub(super) fn decode_base64_bytes(input: &str) -> Result<Vec<u8>, CodecError> {
    BASE64_STD
        .decode(input)
        .or_else(|_| BASE64_URL.decode(input))
        .map_err(|_| CodecError::InvalidInput("expected valid base64 string"))
}

pub(super) fn u64_to_json(v: u64, js_number: bool) -> Value {
    if js_number || v <= MAX_JS_SAFE_INTEGER_U64 {
        Value::Number(Number::from(v))
    } else {
        Value::String(v.to_string())
    }
}

pub(super) fn i64_to_json(v: i64, js_number: bool) -> Value {
    if js_number || (-MAX_JS_SAFE_INTEGER_I64..=MAX_JS_SAFE_INTEGER_I64).contains(&v) {
        Value::Number(Number::from(v))
    } else {
        Value::String(v.to_string())
    }
}
