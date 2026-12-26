//! Embedded `FileDescriptorSet` registry and dynamic Protobuf <-> JSON transcoder
//! powering descriptor-driven `sigo api <procedure>` calls (ADR-0072).

use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE as BASE64_URL};
use prost::Message as _;
use prost::encoding::{WireType, decode_key, decode_varint, encode_key, encode_varint};
use prost_types::field_descriptor_proto::{Label, Type as FieldType};
use prost_types::field_options::JsType;
use prost_types::method_options::IdempotencyLevel;
use prost_types::{DescriptorProto, EnumDescriptorProto, FieldDescriptorProto, FileDescriptorSet};
use serde_json::{Map, Number, Value};

/// Binary `FileDescriptorSet` compiled from all `proto/sigo/**/*.proto` definitions at build time.
pub const FILE_DESCRIPTOR_SET_BYTES: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/file_descriptor_set.bin"));

const MAX_MESSAGE_DEPTH: usize = 64;
const MAX_JS_SAFE_INTEGER_U64: u64 = (1u64 << 53) - 1;
const MAX_JS_SAFE_INTEGER_I64: i64 = (1i64 << 53) - 1;

/// Metadata for a single RPC method discovered from the compiled `FileDescriptorSet`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MethodInfo {
    /// Fully qualified RPC path, e.g. `"/sigo.environment.v1.EnvironmentService/Status"`.
    pub full_path: String,
    /// Fully qualified service name, e.g. `"sigo.environment.v1.EnvironmentService"`.
    pub service_full_name: String,
    /// Unqualified service name, e.g. `"EnvironmentService"`.
    pub service_short_name: String,
    /// RPC method name, e.g. `"Status"`.
    pub method_name: String,
    /// Fully qualified request message name without leading dot.
    pub input_type: String,
    /// Fully qualified response message name without leading dot.
    pub output_type: String,
    pub client_streaming: bool,
    pub server_streaming: bool,
    /// Whether this RPC can mutate state and therefore requires `--yes` in `sigo api`.
    pub is_mutating: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolveMethodError {
    Unknown,
    Ambiguous(Vec<String>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodecError {
    UnknownMessage,
    InvalidInput(&'static str),
    MalformedWire(&'static str),
}

impl std::fmt::Display for CodecError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownMessage => write!(f, "unknown protobuf message descriptor"),
            Self::InvalidInput(msg) | Self::MalformedWire(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for CodecError {}

#[derive(Debug, Clone)]
struct MessageEntry {
    is_map_entry: bool,
    fields: Vec<FieldEntry>,
    by_number: HashMap<u32, usize>,
    by_name: HashMap<String, usize>,
}

impl MessageEntry {
    /// Resolves an index from `by_number` or `by_name`; the indexes come from `fields`, so a miss
    /// means a corrupt descriptor rather than bad input.
    fn field(&self, index: usize) -> Result<&FieldEntry, CodecError> {
        self.fields.get(index).ok_or(CodecError::UnknownMessage)
    }

    fn field_by_number(&self, number: u32) -> Result<&FieldEntry, CodecError> {
        let index = self
            .by_number
            .get(&number)
            .ok_or(CodecError::UnknownMessage)?;
        self.field(*index)
    }
}

#[derive(Debug, Clone)]
struct FieldEntry {
    number: u32,
    json_name: String,
    proto_name: String,
    field_type: FieldType,
    type_name: String,
    repeated: bool,
    oneof_index: Option<i32>,
    js_number: bool,
    is_map: bool,
}

#[derive(Debug, Clone)]
struct EnumEntry {
    by_name: HashMap<String, i32>,
    by_number: HashMap<i32, String>,
}

/// Runtime descriptor index for all compiled Sigo Protobuf services, messages, and enums.
#[derive(Debug)]
pub struct DescriptorRegistry {
    messages: HashMap<String, MessageEntry>,
    enums: HashMap<String, EnumEntry>,
    methods: Vec<MethodInfo>,
}

static GLOBAL_REGISTRY: OnceLock<DescriptorRegistry> = OnceLock::new();

impl DescriptorRegistry {
    /// Returns the lazily initialized global descriptor registry embedded from `proto/`.
    #[expect(
        clippy::expect_used,
        reason = "build.rs encodes these bytes from a compiled FileDescriptorSet, so decoding cannot fail"
    )]
    pub fn load() -> &'static Self {
        GLOBAL_REGISTRY.get_or_init(|| {
            Self::from_bytes(FILE_DESCRIPTOR_SET_BYTES)
                .expect("embedded FileDescriptorSet must decode cleanly")
        })
    }

    /// Parses a binary `FileDescriptorSet` into a `DescriptorRegistry`.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CodecError> {
        let fds = FileDescriptorSet::decode(bytes)
            .map_err(|_| CodecError::MalformedWire("failed to decode FileDescriptorSet"))?;
        Ok(Self::from_fds(&fds))
    }

    /// Builds a `DescriptorRegistry` from a `prost_types::FileDescriptorSet`.
    pub fn from_fds(fds: &FileDescriptorSet) -> Self {
        let mut raw_messages: HashMap<String, DescriptorProto> = HashMap::new();
        let mut enums: HashMap<String, EnumEntry> = HashMap::new();
        let mut methods: Vec<MethodInfo> = Vec::new();

        for file in &fds.file {
            let pkg = file.package.as_deref().unwrap_or("");
            for enum_desc in &file.enum_type {
                register_enum(pkg, enum_desc, &mut enums);
            }
            for msg_desc in &file.message_type {
                register_message_raw(pkg, msg_desc, &mut raw_messages, &mut enums);
            }
            for svc in &file.service {
                let svc_short = svc.name.as_deref().unwrap_or("").to_owned();
                let svc_full = qualify(pkg, &svc_short);
                for method in &svc.method {
                    let method_name = method.name.as_deref().unwrap_or("").to_owned();
                    let full_path = format!("/{svc_full}/{method_name}");
                    let input_type = strip_leading_dot(method.input_type.as_deref().unwrap_or(""));
                    let output_type =
                        strip_leading_dot(method.output_type.as_deref().unwrap_or(""));
                    let idempotency = method
                        .options
                        .as_ref()
                        .and_then(|opts| opts.idempotency_level);
                    let is_mutating = classify_mutating(&method_name, idempotency);
                    methods.push(MethodInfo {
                        full_path,
                        service_full_name: svc_full.clone(),
                        service_short_name: svc_short.clone(),
                        method_name,
                        input_type,
                        output_type,
                        client_streaming: method.client_streaming.unwrap_or(false),
                        server_streaming: method.server_streaming.unwrap_or(false),
                        is_mutating,
                    });
                }
            }
        }

        let map_entry_names: HashMap<String, bool> = raw_messages
            .iter()
            .map(|(name, desc)| {
                let is_map = desc
                    .options
                    .as_ref()
                    .and_then(|opts| opts.map_entry)
                    .unwrap_or(false);
                (name.clone(), is_map)
            })
            .collect();

        let mut messages = HashMap::with_capacity(raw_messages.len());
        for (full_name, desc) in raw_messages {
            let is_map_entry = map_entry_names.get(&full_name).copied().unwrap_or(false);
            let mut fields = Vec::with_capacity(desc.field.len());
            let mut by_number = HashMap::with_capacity(desc.field.len());
            let mut by_name = HashMap::with_capacity(desc.field.len().saturating_mul(2));

            for field in &desc.field {
                let Some(entry) = build_field_entry(field, &map_entry_names) else {
                    continue;
                };
                let idx = fields.len();
                by_number.insert(entry.number, idx);
                by_name.insert(entry.json_name.clone(), idx);
                by_name.insert(entry.proto_name.clone(), idx);
                fields.push(entry);
            }

            messages.insert(
                full_name,
                MessageEntry {
                    is_map_entry,
                    fields,
                    by_number,
                    by_name,
                },
            );
        }

        methods.sort_by(|a, b| a.full_path.cmp(&b.full_path));

        Self {
            messages,
            enums,
            methods,
        }
    }

    /// Returns all registered RPC methods sorted by full path.
    pub fn methods(&self) -> &[MethodInfo] {
        &self.methods
    }

    /// Resolves a procedure string against the descriptor set.
    ///
    /// Accepts:
    /// - Full path with leading slash: `/sigo.environment.v1.EnvironmentService/Status`
    /// - Full path without leading slash: `sigo.environment.v1.EnvironmentService/Status`
    /// - Unambiguous short service/method: `EnvironmentService/Status`
    pub fn resolve_method(&self, procedure: &str) -> Result<&MethodInfo, ResolveMethodError> {
        let trimmed = procedure.trim();
        if trimmed.is_empty() {
            return Err(ResolveMethodError::Unknown);
        }
        let normalized_full = if trimmed.starts_with('/') {
            trimmed.to_owned()
        } else {
            format!("/{trimmed}")
        };

        if let Some(found) = self.methods.iter().find(|m| m.full_path == normalized_full) {
            return Ok(found);
        }

        let short_candidate = trimmed.trim_start_matches('/');
        let matches: Vec<&MethodInfo> = self
            .methods
            .iter()
            .filter(|m| format!("{}/{}", m.service_short_name, m.method_name) == short_candidate)
            .collect();

        match matches.as_slice() {
            [single] => Ok(single),
            [] => Err(ResolveMethodError::Unknown),
            many => Err(ResolveMethodError::Ambiguous(
                many.iter().map(|m| m.full_path.clone()).collect(),
            )),
        }
    }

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

    /// Strictly decodes Protobuf wire bytes into a canonical camelCase JSON object for `message_name`.
    pub fn decode_proto_to_json(
        &self,
        message_name: &str,
        bytes: &[u8],
    ) -> Result<Value, CodecError> {
        self.decode_message(message_name, bytes, 0)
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

fn qualify(prefix: &str, name: &str) -> String {
    if prefix.is_empty() {
        name.to_owned()
    } else {
        format!("{prefix}.{name}")
    }
}

fn strip_leading_dot(name: &str) -> String {
    name.trim_start_matches('.').to_owned()
}

fn register_enum(prefix: &str, desc: &EnumDescriptorProto, enums: &mut HashMap<String, EnumEntry>) {
    let full = qualify(prefix, desc.name.as_deref().unwrap_or(""));
    let mut by_name = HashMap::with_capacity(desc.value.len());
    let mut by_number = HashMap::with_capacity(desc.value.len());
    for val in &desc.value {
        if let (Some(name), Some(num)) = (val.name.as_deref(), val.number) {
            by_name.insert(name.to_owned(), num);
            by_number.entry(num).or_insert_with(|| name.to_owned());
        }
    }
    enums.insert(full, EnumEntry { by_name, by_number });
}

fn register_message_raw(
    prefix: &str,
    desc: &DescriptorProto,
    messages: &mut HashMap<String, DescriptorProto>,
    enums: &mut HashMap<String, EnumEntry>,
) {
    let full = qualify(prefix, desc.name.as_deref().unwrap_or(""));
    for nested_enum in &desc.enum_type {
        register_enum(&full, nested_enum, enums);
    }
    for nested_msg in &desc.nested_type {
        register_message_raw(&full, nested_msg, messages, enums);
    }
    messages.insert(full, desc.clone());
}

fn build_field_entry(
    field: &FieldDescriptorProto,
    map_entry_names: &HashMap<String, bool>,
) -> Option<FieldEntry> {
    let number = u32::try_from(field.number?).ok()?;
    let proto_name = field.name.as_deref()?.to_owned();
    let json_name = field
        .json_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .map_or_else(|| snake_to_camel(&proto_name), ToOwned::to_owned);
    let field_type = FieldType::try_from(field.r#type?).ok()?;
    let type_name = strip_leading_dot(field.type_name.as_deref().unwrap_or(""));
    let repeated = field.label == Some(Label::Repeated as i32);
    let is_map = repeated
        && field_type == FieldType::Message
        && map_entry_names.get(&type_name).copied().unwrap_or(false);
    let oneof_index = if field.proto3_optional.unwrap_or(false) {
        None
    } else {
        field.oneof_index
    };
    let js_number = field
        .options
        .as_ref()
        .and_then(|opts| opts.jstype)
        .is_some_and(|jt| jt == JsType::JsNumber as i32);

    Some(FieldEntry {
        number,
        json_name,
        proto_name,
        field_type,
        type_name,
        repeated,
        oneof_index,
        js_number,
        is_map,
    })
}

fn snake_to_camel(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut upper_next = false;
    for ch in s.chars() {
        if ch == '_' {
            upper_next = true;
        } else if upper_next {
            out.push(ch.to_ascii_uppercase());
            upper_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

/// Determines whether an RPC method is mutating using its Protobuf descriptor metadata.
///
/// 1. Explicit `option idempotency_level = NO_SIDE_EFFECTS` -> read-only (`false`).
/// 2. Explicit `option idempotency_level = IDEMPOTENT` -> mutating (`true`).
/// 3. Otherwise safe-by-default: only read-only naming conventions are read-only; all others
///    require `--yes`.
fn classify_mutating(method_name: &str, idempotency_level: Option<i32>) -> bool {
    const READ_PREFIXES: &[&str] = &[
        "Get",
        "List",
        "Read",
        "Wait",
        "Watch",
        "Search",
        "Diff",
        "Describe",
        "Subscribe",
        "Stream",
        "Query",
        "Check",
    ];

    if let Some(level) = idempotency_level {
        if level == IdempotencyLevel::NoSideEffects as i32 {
            return false;
        }
        if level == IdempotencyLevel::Idempotent as i32 {
            return true;
        }
    }

    if matches!(
        method_name,
        "Hello" | "Status" | "Diagnostics" | "Ping" | "Health"
    ) {
        return false;
    }

    for prefix in READ_PREFIXES {
        if let Some(rest) = method_name.strip_prefix(prefix)
            && (rest.is_empty() || rest.chars().next().is_some_and(|c| c.is_ascii_uppercase()))
        {
            return false;
        }
    }

    true
}

fn is_packable_scalar(field_type: FieldType) -> bool {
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

fn expected_scalar_wire_type(field_type: FieldType) -> Result<WireType, CodecError> {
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

fn skip_unknown_field(wire_type: WireType, buf: &mut &[u8]) -> Result<(), CodecError> {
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

fn read_length_delimited<'a>(buf: &mut &'a [u8]) -> Result<&'a [u8], CodecError> {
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

fn read_fixed_4(buf: &mut &[u8]) -> Result<[u8; 4], CodecError> {
    let (raw, tail) = buf
        .split_first_chunk::<4>()
        .ok_or(CodecError::MalformedWire("truncated 32-bit fixed field"))?;
    *buf = tail;
    Ok(*raw)
}

fn read_fixed_8(buf: &mut &[u8]) -> Result<[u8; 8], CodecError> {
    let (raw, tail) = buf
        .split_first_chunk::<8>()
        .ok_or(CodecError::MalformedWire("truncated 64-bit fixed field"))?;
    *buf = tail;
    Ok(*raw)
}

fn parse_map_key_json(key: &str, key_type: FieldType) -> Result<Value, CodecError> {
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

fn parse_f64(value: &Value) -> Result<f64, CodecError> {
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

fn parse_i32(value: &Value) -> Result<i32, CodecError> {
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

fn parse_u32(value: &Value) -> Result<u32, CodecError> {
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

fn parse_i64(value: &Value) -> Result<i64, CodecError> {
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

fn parse_u64(value: &Value) -> Result<u64, CodecError> {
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

fn decode_base64_bytes(input: &str) -> Result<Vec<u8>, CodecError> {
    BASE64_STD
        .decode(input)
        .or_else(|_| BASE64_URL.decode(input))
        .map_err(|_| CodecError::InvalidInput("expected valid base64 string"))
}

fn u64_to_json(v: u64, js_number: bool) -> Value {
    if js_number || v <= MAX_JS_SAFE_INTEGER_U64 {
        Value::Number(Number::from(v))
    } else {
        Value::String(v.to_string())
    }
}

fn i64_to_json(v: i64, js_number: bool) -> Value {
    if js_number || (-MAX_JS_SAFE_INTEGER_I64..=MAX_JS_SAFE_INTEGER_I64).contains(&v) {
        Value::Number(Number::from(v))
    } else {
        Value::String(v.to_string())
    }
}

#[cfg(test)]
mod tests {
    use prost::Message;
    use serde_json::json;

    use super::*;
    use crate::environment::v1::{
        CoreDiagnostics, CoreHealthState, CoreSourceKind, DaemonDescriptor, DiagnosticsResponse,
        HostActivity, RelayHealthState, StatusResponse,
    };
    use crate::rpc::v1::{StatusCode, Trailer};
    use crate::terminals::v1::{
        EnvironmentCatalog, ExecProgramRequest, ExecProgramResponse, GetCatalogResponse,
        ReadScreenRequest, TerminalRef,
    };

    #[test]
    fn registry_discovers_all_services_and_classifies_mutating_methods() {
        let reg = DescriptorRegistry::load();
        assert!(reg.methods().len() >= 14);

        let status = reg
            .resolve_method("/sigo.environment.v1.EnvironmentService/Status")
            .unwrap();
        assert!(!status.is_mutating);
        assert!(!status.server_streaming);

        let short_status = reg.resolve_method("EnvironmentService/Status").unwrap();
        assert_eq!(short_status.full_path, status.full_path);

        let no_slash = reg
            .resolve_method("sigo.terminals.v1.WorkbenchService/GetCatalog")
            .unwrap();
        assert!(!no_slash.is_mutating);
        assert_eq!(
            no_slash.full_path,
            "/sigo.terminals.v1.WorkbenchService/GetCatalog"
        );

        let read_screen = reg.resolve_method("WorkbenchService/ReadScreen").unwrap();
        assert!(!read_screen.is_mutating);

        let exec = reg.resolve_method("TerminalService/ExecProgram").unwrap();
        assert!(exec.is_mutating);

        let stop = reg.resolve_method("AgentService/StopAgent").unwrap();
        assert!(stop.is_mutating);

        let wait = reg.resolve_method("AgentService/WaitAgent").unwrap();
        assert!(!wait.is_mutating);
        assert!(wait.server_streaming);

        let mutate = reg
            .resolve_method("EnvironmentService/MutateEnvironment")
            .unwrap();
        assert!(mutate.is_mutating);

        assert_eq!(
            reg.resolve_method("NonexistentService/Foo"),
            Err(ResolveMethodError::Unknown)
        );
    }

    #[test]
    fn encodes_and_decodes_status_diagnostics_and_workbench_messages() {
        let reg = DescriptorRegistry::load();

        let status = StatusResponse {
            daemon: Some(DaemonDescriptor {
                environment_id: "env-42".to_owned(),
                app_version: "0.1.0".to_owned(),
                protocol_versions: vec![1],
                features: vec!["diagnostics".to_owned()],
                pid: 9876,
                started_at_ms: 1_734_190_000_000,
                host: "cli".to_owned(),
            }),
            link_state: "linked".to_owned(),
            service_origin: "https://api.sigo.sh".to_owned(),
            trusted_devices: 3,
            workbench_origin: "http://127.0.0.1:41234".to_owned(),
            degraded: vec![],
            activity: Some(HostActivity::Idle as i32),
        };
        let status_json = reg
            .decode_proto_to_json(
                "sigo.environment.v1.StatusResponse",
                &status.encode_to_vec(),
            )
            .unwrap();
        assert_eq!(status_json["daemon"]["host"], json!("cli"));
        assert_eq!(status_json["daemon"]["pid"], json!(9876));
        assert_eq!(status_json["daemon"]["protocolVersions"], json!([1]));
        assert_eq!(status_json["trustedDevices"], json!(3));

        let reencoded = reg
            .encode_json_to_proto("sigo.environment.v1.StatusResponse", &status_json)
            .unwrap();
        assert_eq!(
            StatusResponse::decode(reencoded.as_slice()).unwrap(),
            status
        );

        let diag = DiagnosticsResponse {
            daemon: status.daemon,
            core: Some(CoreDiagnostics {
                state: CoreHealthState::Reachable as i32,
                source: CoreSourceKind::Explicit as i32,
            }),
            relay: RelayHealthState::Connected as i32,
            degraded: vec![],
        };
        let diag_json = reg
            .decode_proto_to_json(
                "sigo.environment.v1.DiagnosticsResponse",
                &diag.encode_to_vec(),
            )
            .unwrap();
        assert_eq!(
            diag_json["core"]["state"],
            json!("CORE_HEALTH_STATE_REACHABLE")
        );
        assert_eq!(diag_json["relay"], json!("RELAY_HEALTH_STATE_CONNECTED"));

        let screen_req_json = json!({
            "reference": {
                "environmentId": "env-42",
                "coreId": "core-1",
                "terminalId": "t1"
            },
            "lines": 0
        });
        let encoded_req = reg
            .encode_json_to_proto("sigo.terminals.v1.ReadScreenRequest", &screen_req_json)
            .unwrap();
        let decoded_req = ReadScreenRequest::decode(encoded_req.as_slice()).unwrap();
        assert_eq!(
            decoded_req,
            ReadScreenRequest {
                reference: Some(TerminalRef {
                    environment_id: "env-42".to_owned(),
                    core_id: "core-1".to_owned(),
                    terminal_id: "t1".to_owned(),
                }),
                lines: 0,
            }
        );

        let empty_catalog = reg
            .decode_proto_to_json(
                "sigo.terminals.v1.GetCatalogResponse",
                &GetCatalogResponse {
                    catalog: Some(EnvironmentCatalog::default()),
                }
                .encode_to_vec(),
            )
            .unwrap();
        assert_eq!(empty_catalog["catalog"]["targets"], json!([]));
    }

    #[test]
    fn encodes_and_decodes_bytes_maps_and_exec_program() {
        let reg = DescriptorRegistry::load();
        let exec_req_json = json!({
            "reference": {
                "environmentId": "env-1",
                "coreId": "core-1",
                "terminalId": "t1"
            },
            "argv": ["/bin/sh", "-c", "printf ok"],
            "timeoutSeconds": 10
        });
        let req_bytes = reg
            .encode_json_to_proto("sigo.terminals.v1.ExecProgramRequest", &exec_req_json)
            .unwrap();
        assert_eq!(
            ExecProgramRequest::decode(req_bytes.as_slice()).unwrap(),
            ExecProgramRequest {
                reference: Some(TerminalRef {
                    environment_id: "env-1".to_owned(),
                    core_id: "core-1".to_owned(),
                    terminal_id: "t1".to_owned(),
                }),
                argv: vec!["/bin/sh".into(), "-c".into(), "printf ok".into()],
                timeout_seconds: 10,
            }
        );

        let exec_resp = ExecProgramResponse {
            stdout: b"compiled-api-output".to_vec(),
            stderr: Vec::new(),
            has_exit_code: true,
            exit_code: 12,
            timed_out: false,
            truncated: false,
            error_code: String::new(),
        };
        let resp_json = reg
            .decode_proto_to_json(
                "sigo.terminals.v1.ExecProgramResponse",
                &exec_resp.encode_to_vec(),
            )
            .unwrap();
        assert_eq!(resp_json["stdout"], json!("Y29tcGlsZWQtYXBpLW91dHB1dA=="));
        assert_eq!(resp_json["exitCode"], json!(12));
        assert_eq!(resp_json["hasExitCode"], json!(true));

        let mut details = HashMap::new();
        details.insert("request_id".to_owned(), "req-99".to_owned());
        let trailer = Trailer {
            status: StatusCode::PermissionDenied as i32,
            domain_code: "approval_required".to_owned(),
            message: "Needs approval".to_owned(),
            details,
        };
        let trailer_json = reg
            .decode_proto_to_json("sigo.rpc.v1.Trailer", &trailer.encode_to_vec())
            .unwrap();
        assert_eq!(trailer_json["details"]["request_id"], json!("req-99"));
        let reencoded_trailer = reg
            .encode_json_to_proto("sigo.rpc.v1.Trailer", &trailer_json)
            .unwrap();
        assert_eq!(
            Trailer::decode(reencoded_trailer.as_slice()).unwrap(),
            trailer
        );
    }

    #[test]
    fn rejects_unknown_input_fields_and_malformed_wire_bytes() {
        let reg = DescriptorRegistry::load();

        // Unknown field rejected without echoing values.
        let err = reg
            .encode_json_to_proto(
                "sigo.terminals.v1.ReadScreenRequest",
                &json!({ "secret": "private-input" }),
            )
            .unwrap_err();
        assert!(!err.to_string().contains("private-input"));

        // Non-object rejected.
        assert!(
            reg.encode_json_to_proto("sigo.terminals.v1.GetCatalogRequest", &json!([]))
                .is_err()
        );

        // Truncated varint rejected.
        assert!(
            reg.decode_proto_to_json("sigo.environment.v1.StatusResponse", &[0x08, 0xff, 0xff])
                .is_err()
        );

        // Wrong wire type for StatusResponse.daemon (field 1 is length-delimited message, sent as varint 0x08).
        assert!(
            reg.decode_proto_to_json("sigo.environment.v1.StatusResponse", &[0x08, 0x01])
                .is_err()
        );

        // Invalid UTF-8 in string field (StatusResponse.link_state = field 2, wire type 2 -> 0x12).
        assert!(
            reg.decode_proto_to_json(
                "sigo.environment.v1.StatusResponse",
                &[0x12, 0x02, 0xff, 0xfe]
            )
            .is_err()
        );
    }

    /// A `StatusResponse` with every wire type the decoder reads: varints, strings and a nested
    /// message.
    fn status_wire_bytes() -> Vec<u8> {
        StatusResponse {
            daemon: Some(DaemonDescriptor {
                environment_id: "env-42".to_owned(),
                protocol_versions: vec![1, 2],
                pid: 9876,
                ..Default::default()
            }),
            link_state: "linked".to_owned(),
            trusted_devices: 3,
            ..Default::default()
        }
        .encode_to_vec()
    }

    #[test]
    fn decoder_names_truncated_and_overlong_wire_fields() {
        let reg = DescriptorRegistry::load();
        let decode =
            |bytes: &[u8]| reg.decode_proto_to_json("sigo.environment.v1.StatusResponse", bytes);
        // Empty input is the all-defaults message.
        assert!(decode(&[]).is_ok());
        let cases: [(&[u8], &str); 6] = [
            // StatusResponse.link_state (field 2) promises 5 bytes and carries 1.
            (&[0x12, 0x05, b'a'], "truncated length-delimited payload"),
            // A length field far beyond the input.
            (
                &[0x12, 0xff, 0xff, 0xff, 0xff, 0x0f],
                "truncated length-delimited payload",
            ),
            // A length-delimited key with no length.
            (&[0x12], "truncated length-delimited length"),
            // Unknown field 99 as fixed32 and fixed64 with too few bytes.
            (&[0x9d, 0x06, 0x01, 0x02], "truncated 32-bit fixed field"),
            (
                &[0x99, 0x06, 0x01, 0x02, 0x03, 0x04],
                "truncated 64-bit fixed field",
            ),
            // A field key cut inside its varint.
            (&[0x9d], "invalid field key"),
        ];
        for (bytes, reason) in cases {
            assert_eq!(
                decode(bytes),
                Err(CodecError::MalformedWire(reason)),
                "{bytes:02x?}"
            );
        }
    }

    proptest::proptest! {
        #![proptest_config(sigo_types::proptest_config!(sigo_types::test_support::PropTier::Unit))]

        #[test]
        fn prop_damaged_wire_bytes_decode_or_fail_as_malformed(
            cut in proptest::prelude::any::<proptest::sample::Index>(),
            tail in proptest::collection::vec(proptest::prelude::any::<u8>(), 0..32),
        ) {
            let reg = DescriptorRegistry::load();
            let mut bytes = status_wire_bytes();
            bytes.truncate(cut.index(bytes.len() + 1));
            bytes.extend_from_slice(&tail);
            match reg.decode_proto_to_json("sigo.environment.v1.StatusResponse", &bytes) {
                Ok(_) | Err(CodecError::MalformedWire(_) | CodecError::InvalidInput(_)) => {}
                Err(CodecError::UnknownMessage) => {
                    proptest::prop_assert!(false, "the registry knows StatusResponse");
                }
            }
        }
    }

    #[test]
    fn embedded_descriptor_omits_source_info_external_imports_and_internal_runtime() {
        let fds = FileDescriptorSet::decode(FILE_DESCRIPTOR_SET_BYTES).unwrap();
        assert_ne!(fds.file, Vec::<prost_types::FileDescriptorProto>::new());
        for file in &fds.file {
            assert!(
                file.source_code_info.is_none(),
                "{} must not carry source_code_info",
                file.name()
            );
            assert!(
                !file.name().starts_with("google/protobuf/"),
                "external import {} must not be embedded",
                file.name()
            );
            assert!(
                !file.name().starts_with("sigo/runtime/"),
                "{} is internal and must not be embedded",
                file.name()
            );
        }
        let reg = DescriptorRegistry::load();
        let answer = reg
            .resolve_method("/sigo.explainers.v1.ExplainerService/Answer")
            .unwrap();
        assert_eq!(answer.input_type, "sigo.explainers.v1.AnswerRequest");
        assert_eq!(answer.output_type, "sigo.explainers.v1.AnswerResponse");
    }
}
