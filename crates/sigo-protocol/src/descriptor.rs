//! Embedded `FileDescriptorSet` registry and dynamic Protobuf <-> JSON transcoder
//! powering descriptor-driven `sigo api <procedure>` calls (ADR-0072).

use std::collections::{BTreeMap, HashMap};
use std::io::Read as _;
use std::sync::OnceLock;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE as BASE64_URL};
use flate2::read::ZlibDecoder;
use prost::Message as _;
use prost::encoding::{WireType, decode_key, decode_varint, encode_key, encode_varint};
use prost_types::field_descriptor_proto::{Label, Type as FieldType};
use prost_types::field_options::JsType;
use prost_types::method_options::IdempotencyLevel;
use prost_types::{DescriptorProto, EnumDescriptorProto, FieldDescriptorProto, FileDescriptorSet};
use serde_json::{Map, Number, Value};

mod decode;
mod encode;
mod scalar;
use scalar::{
    decode_base64_bytes, expected_scalar_wire_type, i64_to_json, is_packable_scalar, parse_f64,
    parse_i32, parse_i64, parse_map_key_json, parse_u32, parse_u64, read_fixed_4, read_fixed_8,
    read_length_delimited, skip_unknown_field, u64_to_json,
};

/// Zlib-compressed `FileDescriptorSet` compiled from the public `proto/sigo/**/*.proto` definitions at
/// build time.
const COMPRESSED_FILE_DESCRIPTOR_SET: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/file_descriptor_set.bin.zz"));

/// Binary `FileDescriptorSet` that the executable carries.
fn embedded_descriptor_set() -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    ZlibDecoder::new(COMPRESSED_FILE_DESCRIPTOR_SET).read_to_end(&mut bytes)?;
    Ok(bytes)
}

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
        reason = "build.rs compresses these bytes from a compiled FileDescriptorSet, so decoding cannot fail"
    )]
    pub fn load() -> &'static Self {
        GLOBAL_REGISTRY.get_or_init(|| {
            let bytes = embedded_descriptor_set().expect("embedded descriptors must decompress");
            Self::from_bytes(&bytes).expect("embedded FileDescriptorSet must decode cleanly")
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
        let fds = FileDescriptorSet::decode(embedded_descriptor_set().unwrap().as_slice()).unwrap();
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
