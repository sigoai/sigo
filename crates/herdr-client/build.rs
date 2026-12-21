use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::error::Error;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

type BuildResult<T> = Result<T, Box<dyn Error>>;

fn main() -> Result<(), Box<dyn Error>> {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?);
    let workspace_root = manifest_dir
        .parent()
        .and_then(Path::parent)
        .ok_or("crates/herdr-client is not inside the workspace")?
        .to_path_buf();
    let lock_path = workspace_root.join("herdr.lock.toml");
    println!("cargo:rerun-if-changed={}", lock_path.display());

    let lock_raw = fs::read_to_string(&lock_path)
        .map_err(|err| format!("failed to read {}: {err}", lock_path.display()))?;
    let lock = parse_lock_toml(&lock_raw);

    let core_version = require_lock(&lock, "herdr_core.version")?;
    let openrpc_rel = require_lock(&lock, "herdr_core.openrpc_path")?;
    let openrpc_expected_sha = require_lock(&lock, "herdr_core.openrpc_sha256")?;

    let app_commit = require_lock(&lock, "herdr_app.commit")?;
    let programs_rel = require_lock(&lock, "herdr_app.programs_path")?;
    let programs_expected_sha = require_lock(&lock, "herdr_app.programs_sha256")?;
    let tab_label_rel = require_lock(&lock, "herdr_app.tab_label_rules_path")?;
    let tab_label_expected_sha = require_lock(&lock, "herdr_app.tab_label_rules_sha256")?;

    let openrpc_path = workspace_root.join(openrpc_rel);
    let programs_path = workspace_root.join(programs_rel);
    let tab_label_path = workspace_root.join(tab_label_rel);

    println!("cargo:rerun-if-changed={}", openrpc_path.display());
    println!("cargo:rerun-if-changed={}", programs_path.display());
    println!("cargo:rerun-if-changed={}", tab_label_path.display());

    let openrpc_bytes = verify_file_sha256(&openrpc_path, openrpc_expected_sha)?;
    let programs_bytes = verify_file_sha256(&programs_path, programs_expected_sha)?;
    let tab_label_bytes = verify_file_sha256(&tab_label_path, tab_label_expected_sha)?;

    let openrpc_doc: Value = serde_json::from_slice(&openrpc_bytes)
        .map_err(|err| format!("invalid OpenRPC JSON {}: {err}", openrpc_path.display()))?;
    let doc_version = openrpc_doc
        .get("info")
        .and_then(|info| info.get("version"))
        .and_then(Value::as_str)
        .ok_or("missing OpenRPC info.version")?;
    if doc_version != core_version {
        return Err(format!(
            "herdr.lock.toml herdr_core.version ({core_version}) does not match OpenRPC info.version ({doc_version})"
        )
        .into());
    }

    let programs_doc: Value = serde_json::from_slice(&programs_bytes)
        .map_err(|err| format!("invalid programs JSON {}: {err}", programs_path.display()))?;
    let tab_label_doc: Value = serde_json::from_slice(&tab_label_bytes)
        .map_err(|err| format!("invalid tab-label JSON {}: {err}", tab_label_path.display()))?;
    let tab_label_commit = tab_label_doc
        .get("source_commit")
        .and_then(Value::as_str)
        .ok_or("missing tab-label source_commit")?;
    if tab_label_commit != app_commit {
        return Err(format!(
            "herdr-app-tab-label.json source_commit ({tab_label_commit}) does not match herdr.lock.toml herdr_app.commit ({app_commit})"
        )
        .into());
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR")?);

    let openrpc_rs = generate_openrpc_rs(&openrpc_doc, core_version, openrpc_expected_sha)?;
    fs::write(out_dir.join("openrpc_generated.rs"), openrpc_rs)?;

    let herdr_app_rs = generate_herdr_app_rs(
        &programs_doc,
        &tab_label_doc,
        app_commit,
        programs_expected_sha,
        tab_label_expected_sha,
    )?;
    fs::write(out_dir.join("herdr_app_generated.rs"), herdr_app_rs)?;
    Ok(())
}

fn parse_lock_toml(input: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let mut section = String::new();
    for raw_line in input.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            line[1..line.len() - 1].trim().clone_into(&mut section);
            continue;
        }
        if let Some((key, val)) = line.split_once('=') {
            let key = key.trim();
            let val = val.trim();
            let parsed_val = val
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .unwrap_or(val);
            let full_key = if section.is_empty() {
                key.to_owned()
            } else {
                format!("{section}.{key}")
            };
            map.insert(full_key, parsed_val.to_owned());
        }
    }
    map
}

fn require_lock<'a>(map: &'a BTreeMap<String, String>, key: &str) -> BuildResult<&'a str> {
    let value = map
        .get(key)
        .ok_or_else(|| format!("missing required key `{key}` in herdr.lock.toml"))?;
    Ok(value)
}

fn verify_file_sha256(path: &Path, expected: &str) -> BuildResult<Vec<u8>> {
    let bytes =
        fs::read(path).map_err(|err| format!("failed to read {}: {err}", path.display()))?;
    let actual = sha256_hex(&bytes);
    if actual != expected {
        return Err(format!(
            "SHA-256 mismatch for {}: lock expects {expected}, actual is {actual}",
            path.display()
        )
        .into());
    }
    Ok(bytes)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn generate_openrpc_rs(
    doc: &Value,
    core_version: &str,
    openrpc_sha256: &str,
) -> BuildResult<String> {
    let mut out = String::new();
    out.push_str("// @generated by crates/herdr-client/build.rs from released.openrpc.json.\n");
    out.push_str("// Do not edit manually; update herdr.lock.toml and rebuild.\n\n");
    out.push_str("use serde::{Deserialize, Deserializer, Serialize, Serializer};\n");
    out.push_str("use std::collections::BTreeMap;\n\n");

    let _ = writeln!(
        &mut out,
        "pub const LOCKED_HERDR_CORE_VERSION: &str = {core_version:?};"
    );
    let _ = writeln!(
        &mut out,
        "pub const LOCKED_OPENRPC_SHA256: &str = {openrpc_sha256:?};\n"
    );

    // 1. Collect all OpenRPC error.data.kind strings into an open CoreErrorKind enum.
    let methods = doc
        .get("methods")
        .and_then(Value::as_array)
        .ok_or("missing OpenRPC methods array")?;
    let mut error_kinds = BTreeSet::new();
    for method in methods {
        if let Some(errors) = method.get("errors").and_then(Value::as_array) {
            for err in errors {
                if let Some(kind) = err
                    .get("data")
                    .and_then(|d| d.get("kind"))
                    .and_then(Value::as_str)
                {
                    error_kinds.insert(kind.to_owned());
                }
            }
        }
    }
    let error_variants: Vec<(String, String)> = error_kinds
        .iter()
        .map(|k| (to_pascal_case(k), k.clone()))
        .collect();
    emit_open_string_enum(
        &mut out,
        "CoreErrorKind",
        "Stable `error.data.kind` reported by herdr-core JSON-RPC errors.",
        &error_variants,
    );

    // 2. Closed-set response enums documented by herdr-core OpenRPC fields (each carries Unknown(String)).
    emit_open_string_enum(
        &mut out,
        "TerminalState",
        "Terminal lifecycle state (`live`, `finished`, or a future value).",
        &[
            ("Live".into(), "live".into()),
            ("Finished".into(), "finished".into()),
        ],
    );
    emit_open_string_enum(
        &mut out,
        "ScreenExactness",
        "Screen history fidelity (`exact`, `inexact`, or a future value).",
        &[
            ("Exact".into(), "exact".into()),
            ("Inexact".into(), "inexact".into()),
        ],
    );
    emit_open_string_enum(
        &mut out,
        "AgentStatusState",
        "OSC 7501 root status state (`idle`, `working`, `done`, `blocked`, `error`, or a future value).",
        &[
            ("Idle".into(), "idle".into()),
            ("Working".into(), "working".into()),
            ("Done".into(), "done".into()),
            ("Blocked".into(), "blocked".into()),
            ("Error".into(), "error".into()),
        ],
    );
    emit_open_string_enum(
        &mut out,
        "BlockedKind",
        "OSC 7501 blocked sub-kind (`permission`, `question`, `auth`, or a future value).",
        &[
            ("Permission".into(), "permission".into()),
            ("Question".into(), "question".into()),
            ("Auth".into(), "auth".into()),
        ],
    );
    emit_open_string_enum(
        &mut out,
        "MachineState",
        "Machine target connection state (`connecting`, `connected`, `needs_login`, `unreachable`, or a future value).",
        &[
            ("Connecting".into(), "connecting".into()),
            ("Connected".into(), "connected".into()),
            ("NeedsLogin".into(), "needs_login".into()),
            ("Unreachable".into(), "unreachable".into()),
        ],
    );
    emit_open_string_enum(
        &mut out,
        "InterruptOutcome",
        "Outcome of `terminal.interrupt` (`stopped`, `exited`, `still_working`, `unknown`, or a future value).",
        &[
            ("Stopped".into(), "stopped".into()),
            ("Exited".into(), "exited".into()),
            ("StillWorking".into(), "still_working".into()),
            ("Unreported".into(), "unknown".into()),
        ],
    );
    emit_open_string_enum(
        &mut out,
        "ReadHow",
        "How `terminal.read` captured text (`screen`, `history`, `stitched`, or a future value).",
        &[
            ("Screen".into(), "screen".into()),
            ("History".into(), "history".into()),
            ("Stitched".into(), "stitched".into()),
        ],
    );
    emit_open_string_enum(
        &mut out,
        "WaitReason",
        "Why `terminal.wait` / `terminal.run` / `terminal.send` wait ended.",
        &[
            ("Status".into(), "status".into()),
            ("Exit".into(), "exit".into()),
            ("Output".into(), "output".into()),
            ("Timeout".into(), "timeout".into()),
            ("NotStarted".into(), "not_started".into()),
            ("Children".into(), "children".into()),
            ("Message".into(), "message".into()),
            ("Running".into(), "running".into()),
        ],
    );

    // 3. Generate all component schemas.
    let schemas = doc
        .get("components")
        .and_then(|c| c.get("schemas"))
        .and_then(Value::as_object)
        .ok_or("missing OpenRPC components.schemas")?;

    for (name, schema) in schemas {
        emit_schema(&mut out, name, schema);
    }

    // 4. Generate method constants, parameter structs, and result type aliases.
    for method in methods {
        emit_method(&mut out, method)?;
    }

    Ok(out)
}

fn emit_open_string_enum(out: &mut String, name: &str, doc: &str, variants: &[(String, String)]) {
    let _ = writeln!(out, "/// {doc}");
    let _ = writeln!(out, "#[derive(Clone, Debug, PartialEq, Eq, Hash)]");
    let _ = writeln!(out, "pub enum {name} {{");
    for (variant, wire) in variants {
        let _ = writeln!(out, "    /// Wire value `{wire}`.");
        let _ = writeln!(out, "    {variant},");
    }
    let _ = writeln!(
        out,
        "    /// Unrecognized wire value from a newer herdr-core."
    );
    let _ = writeln!(out, "    Unknown(String),");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl {name} {{");
    let _ = writeln!(out, "    pub fn as_str(&self) -> &str {{");
    let _ = writeln!(out, "        match self {{");
    for (variant, wire) in variants {
        let _ = writeln!(out, "            Self::{variant} => {wire:?},");
    }
    let _ = writeln!(out, "            Self::Unknown(value) => value.as_str(),");
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl From<String> for {name} {{");
    let _ = writeln!(out, "    fn from(value: String) -> Self {{");
    let _ = writeln!(out, "        match value.as_str() {{");
    for (variant, wire) in variants {
        let _ = writeln!(out, "            {wire:?} => Self::{variant},");
    }
    let _ = writeln!(out, "            _ => Self::Unknown(value),");
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl From<&str> for {name} {{");
    let _ = writeln!(out, "    fn from(value: &str) -> Self {{");
    let _ = writeln!(out, "        match value {{");
    for (variant, wire) in variants {
        let _ = writeln!(out, "            {wire:?} => Self::{variant},");
    }
    let _ = writeln!(out, "            _ => Self::Unknown(value.to_owned()),");
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl Default for {name} {{");
    let _ = writeln!(out, "    fn default() -> Self {{");
    let _ = writeln!(out, "        Self::Unknown(String::new())");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl Serialize for {name} {{");
    let _ = writeln!(
        out,
        "    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {{"
    );
    let _ = writeln!(out, "        serializer.serialize_str(self.as_str())");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl<'de> Deserialize<'de> for {name} {{");
    let _ = writeln!(
        out,
        "    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {{"
    );
    let _ = writeln!(out, "        let raw = String::deserialize(deserializer)?;");
    let _ = writeln!(out, "        Ok(Self::from(raw))");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");
}

fn emit_schema(out: &mut String, name: &str, schema: &Value) {
    if let Some(enum_vals) = schema.get("enum").and_then(Value::as_array) {
        let variants: Vec<(String, String)> = enum_vals
            .iter()
            .filter_map(Value::as_str)
            .map(|s| (to_pascal_case(s), s.to_owned()))
            .collect();
        let desc = schema
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("Generated OpenRPC string enum.");
        emit_open_string_enum(out, name, desc, &variants);
        return;
    }

    let props = schema.get("properties").and_then(Value::as_object);
    let required: BTreeSet<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();

    let desc = schema
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !desc.is_empty() {
        for line in desc.lines() {
            let _ = writeln!(out, "/// {line}");
        }
    }
    let derive_default = props.is_none() || name == "Display" || name == "Empty";
    if derive_default {
        let _ = writeln!(
            out,
            "#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]"
        );
    } else {
        let _ = writeln!(
            out,
            "#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]"
        );
    }
    let _ = writeln!(out, "pub struct {name} {{");

    if let Some(props) = props {
        for (prop_name, prop_schema) in props {
            let is_required = required.contains(prop_name.as_str());
            let (rust_ty, needs_default) =
                schema_field_type(name, prop_name, prop_schema, is_required);
            let (field_ident, rename) = rust_field_name(prop_name);
            if let Some(orig) = rename {
                let _ = writeln!(out, "    #[serde(rename = {orig:?})]");
            }
            let tolerant_default = (matches!(name, "Terminal" | "RunResult")
                && prop_name != "address")
                || (name == "CoreInfo" && prop_name != "id")
                || matches!(name, "Foreground" | "ExecResult");
            if needs_default || tolerant_default {
                let _ = writeln!(out, "    #[serde(default)]");
            }
            if !is_required && rust_ty.starts_with("Option<") {
                let _ = writeln!(
                    out,
                    "    #[serde(skip_serializing_if = \"Option::is_none\")]"
                );
            }
            let _ = writeln!(out, "    pub {field_ident}: {rust_ty},");
        }
    }

    // AttachResult may also carry `size_control` on cores supporting Sigo's size-control feature.
    if name == "AttachResult" {
        let _ = writeln!(
            out,
            "    #[serde(default, skip_serializing_if = \"Option::is_none\")]"
        );
        let _ = writeln!(out, "    pub size_control: Option<bool>,");
    }

    let _ = writeln!(out, "}}\n");
}

fn emit_method(out: &mut String, method: &Value) -> BuildResult<()> {
    let method_name = method
        .get("name")
        .and_then(Value::as_str)
        .ok_or("missing method name")?;
    let const_name = format!(
        "METHOD_{}",
        method_name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            })
            .collect::<String>()
    );
    let _ = writeln!(out, "pub const {const_name}: &str = {method_name:?};");

    let pascal = method_name
        .split(['.', '_', '-'])
        .map(to_pascal_case)
        .collect::<String>();
    let params_struct = format!("{pascal}Params");
    let params = method
        .get("params")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let all_optional = params
        .iter()
        .all(|p| !p.get("required").and_then(Value::as_bool).unwrap_or(false));
    if all_optional {
        let _ = writeln!(
            out,
            "#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]"
        );
    } else {
        let _ = writeln!(
            out,
            "#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]"
        );
    }
    let _ = writeln!(out, "pub struct {params_struct} {{");
    for param in &params {
        let pname = param
            .get("name")
            .and_then(Value::as_str)
            .ok_or("missing param name")?;
        let req = param
            .get("required")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let pschema = param.get("schema").unwrap_or(&Value::Null);
        let rust_ty = param_field_type(pschema, req);
        let (field_ident, rename) = rust_field_name(pname);
        if let Some(orig) = rename {
            let _ = writeln!(out, "    #[serde(rename = {orig:?})]");
        }
        if !req {
            let _ = writeln!(
                out,
                "    #[serde(default, skip_serializing_if = \"Option::is_none\")]"
            );
        }
        let _ = writeln!(out, "    pub {field_ident}: {rust_ty},");
    }
    if method_name == "terminal.attach" {
        let _ = writeln!(
            out,
            "    #[serde(default, skip_serializing_if = \"Option::is_none\")]"
        );
        let _ = writeln!(out, "    pub size_control: Option<bool>,");
    }
    let _ = writeln!(out, "}}\n");

    if let Some(result_ref) = method
        .get("result")
        .and_then(|r| r.get("schema"))
        .and_then(|s| s.get("$ref"))
        .and_then(Value::as_str)
    {
        let target = result_ref
            .strip_prefix("#/components/schemas/")
            .unwrap_or("serde_json::Value");
        let alias = format!("{pascal}Response");
        let _ = writeln!(out, "pub type {alias} = {target};\n");
    }
    Ok(())
}

fn schema_field_type(
    struct_name: &str,
    prop_name: &str,
    schema: &Value,
    is_required: bool,
) -> (String, bool) {
    // Map documented closed-set response string enums to open Rust enums with Unknown(String).
    let open_enum = match (struct_name, prop_name) {
        ("Terminal" | "RunResult", "state") => Some(("TerminalState", false)),
        ("Terminal" | "RunResult", "screen") => Some(("ScreenExactness", false)),
        ("Status", "state") => Some(("AgentStatusState", false)),
        ("Status", "kind") => Some(("BlockedKind", true)),
        ("MachineView", "state") => Some(("MachineState", false)),
        ("InterruptResult", "outcome") => Some(("InterruptOutcome", false)),
        ("ReadResult", "how") => Some(("ReadHow", false)),
        ("WaitResult", "reason") => Some(("WaitReason", false)),
        _ => None,
    };
    if let Some((enum_ty, nullable)) = open_enum {
        return if nullable || !is_required {
            (format!("Option<{enum_ty}>"), true)
        } else {
            (enum_ty.to_owned(), false)
        };
    }

    let nullable = is_nullable(schema);
    let has_default = schema.get("default").is_some();
    let base = json_schema_to_rust_type(schema);

    // Keep AttachResult booleans and HelloResult collections tolerant of older cores that omit them.
    let tolerant_default = matches!(
        (struct_name, prop_name),
        ("AttachResult", "resize_notifications" | "automatic_input")
            | ("HelloResult", "framed" | "features" | "methods")
            | ("ListResult", "hidden_finished" | "machines")
            | ("Terminal" | "RunResult", "labels" | "records")
    );

    if nullable || (!is_required && !has_default && !tolerant_default) {
        if base == "serde_json::Value" {
            (base, true)
        } else {
            (format!("Option<{base}>"), true)
        }
    } else {
        (base, has_default || tolerant_default || !is_required)
    }
}

fn param_field_type(schema: &Value, is_required: bool) -> String {
    let base = json_schema_to_rust_type(schema);
    if is_required {
        if is_nullable(schema) && base != "serde_json::Value" {
            format!("Option<{base}>")
        } else {
            base
        }
    } else if base == "serde_json::Value" {
        "Option<serde_json::Value>".to_owned()
    } else {
        format!("Option<{base}>")
    }
}

fn json_schema_to_rust_type(schema: &Value) -> String {
    if schema == &Value::Bool(true) || schema.is_null() {
        return "serde_json::Value".to_owned();
    }
    let Some(obj) = schema.as_object() else {
        return "serde_json::Value".to_owned();
    };
    if let Some(r) = obj.get("$ref").and_then(Value::as_str) {
        return r
            .strip_prefix("#/components/schemas/")
            .unwrap_or("serde_json::Value")
            .to_owned();
    }
    if let Some(any_of) = obj.get("anyOf").and_then(Value::as_array) {
        for branch in any_of {
            if branch.get("type").and_then(Value::as_str) == Some("null") {
                continue;
            }
            return json_schema_to_rust_type(branch);
        }
    }
    let primary_type = match obj.get("type") {
        Some(Value::String(s)) => Some(s.as_str()),
        Some(Value::Array(arr)) => arr.iter().filter_map(Value::as_str).find(|t| *t != "null"),
        _ => None,
    };
    match primary_type {
        Some("string") => "String".to_owned(),
        Some("boolean") => "bool".to_owned(),
        Some("integer") => match obj.get("format").and_then(Value::as_str) {
            Some("uint8") => "u8".to_owned(),
            Some("uint16") => "u16".to_owned(),
            Some("uint32") => "u32".to_owned(),
            Some("uint64" | "uint") => "u64".to_owned(),
            Some("int32") => "i32".to_owned(),
            Some("int64" | "int") => "i64".to_owned(),
            _ => "i64".to_owned(),
        },
        Some("number") => "f64".to_owned(),
        Some("array") => {
            let item_ty = obj
                .get("items")
                .map_or_else(|| "serde_json::Value".to_owned(), json_schema_to_rust_type);
            let min = obj.get("minItems").and_then(Value::as_u64);
            let max = obj.get("maxItems").and_then(Value::as_u64);
            if min == Some(2) && max == Some(2) {
                format!("[{item_ty}; 2]")
            } else {
                format!("Vec<{item_ty}>")
            }
        }
        Some("object") => {
            if let Some(add) = obj.get("additionalProperties")
                && add.is_object()
            {
                let val_ty = json_schema_to_rust_type(add);
                return format!("BTreeMap<String, {val_ty}>");
            }
            "serde_json::Value".to_owned()
        }
        _ => "serde_json::Value".to_owned(),
    }
}

fn is_nullable(schema: &Value) -> bool {
    let Some(obj) = schema.as_object() else {
        return false;
    };
    if let Some(Value::Array(arr)) = obj.get("type")
        && arr.iter().any(|t| t.as_str() == Some("null"))
    {
        return true;
    }
    if let Some(Value::Array(any_of)) = obj.get("anyOf")
        && any_of
            .iter()
            .any(|b| b.get("type").and_then(Value::as_str) == Some("null"))
    {
        return true;
    }
    false
}

fn to_pascal_case(raw: &str) -> String {
    let mut out = String::new();
    for part in raw.split(|c: char| !c.is_ascii_alphanumeric()) {
        if part.is_empty() {
            continue;
        }
        let mut chars = part.chars();
        if let Some(first) = chars.next() {
            out.push(first.to_ascii_uppercase());
            out.push_str(chars.as_str());
        }
    }
    out
}

fn rust_field_name(name: &str) -> (String, Option<&str>) {
    match name {
        "if" => ("condition".to_owned(), Some("if")),
        "type" => ("kind".to_owned(), Some("type")),
        "match" => ("matches".to_owned(), Some("match")),
        "in" => ("in_".to_owned(), Some("in")),
        "ref" => ("ref_".to_owned(), Some("ref")),
        other => (other.to_owned(), None),
    }
}

fn generate_herdr_app_rs(
    programs_doc: &Value,
    tab_label_doc: &Value,
    app_commit: &str,
    programs_sha256: &str,
    tab_label_sha256: &str,
) -> BuildResult<String> {
    let mut out = String::new();
    out.push_str(
        "// @generated by crates/herdr-client/build.rs from pinned herdr-app contracts.\n",
    );
    out.push_str("// Do not edit manually; update herdr.lock.toml and rebuild.\n\n");

    let _ = writeln!(
        &mut out,
        "pub const LOCKED_HERDR_APP_COMMIT: &str = {app_commit:?};"
    );
    let _ = writeln!(
        &mut out,
        "pub const LOCKED_HERDR_APP_PROGRAMS_SHA256: &str = {programs_sha256:?};"
    );
    let _ = writeln!(
        &mut out,
        "pub const LOCKED_HERDR_APP_TAB_LABEL_SHA256: &str = {tab_label_sha256:?};\n"
    );

    let shells = str_array(programs_doc.get("shells"));
    let interpreters = str_array(programs_doc.get("interpreters"));
    let programs_map = programs_doc
        .get("programs")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_else(Map::new);

    let _ = writeln!(&mut out, "pub const BUILT_IN_SHELLS: &[&str] = &[");
    for s in &shells {
        let _ = writeln!(&mut out, "    {s:?},");
    }
    let _ = writeln!(&mut out, "];\n");

    let _ = writeln!(&mut out, "pub const BUILT_IN_INTERPRETERS: &[&str] = &[");
    for s in &interpreters {
        let _ = writeln!(&mut out, "    {s:?},");
    }
    let _ = writeln!(&mut out, "];\n");

    let _ = writeln!(
        &mut out,
        "pub struct BuiltInProgramSpec {{\n    pub key: &'static str,\n    pub name: Option<&'static str>,\n    pub aliases: &'static [&'static str],\n}}\n"
    );
    let _ = writeln!(
        &mut out,
        "pub const BUILT_IN_PROGRAMS: &[BuiltInProgramSpec] = &["
    );
    let mut sorted_programs: Vec<(&String, &Value)> = programs_map.iter().collect();
    sorted_programs.sort_by_key(|(a, _)| *a);
    for (key, entry) in sorted_programs {
        let name = entry.get("name").and_then(Value::as_str);
        let aliases = str_array(entry.get("match"));
        let name_lit = match name {
            Some(n) => format!("Some({n:?})"),
            None => "None".to_owned(),
        };
        let aliases_lit = aliases
            .iter()
            .map(|a| format!("{a:?}"))
            .collect::<Vec<_>>()
            .join(", ");
        let _ = writeln!(
            &mut out,
            "    BuiltInProgramSpec {{ key: {key:?}, name: {name_lit}, aliases: &[{aliases_lit}] }},"
        );
    }
    let _ = writeln!(&mut out, "];\n");

    // Tab label constants generated from pinned herdr-app-tab-label.json.
    let default_label = tab_label_doc
        .get("default_label")
        .and_then(Value::as_str)
        .ok_or("missing default_label")?;
    let zoom_suffix = tab_label_doc
        .get("zoom_suffix")
        .and_then(Value::as_str)
        .ok_or("missing zoom_suffix")?;
    let badge_prefixes = str_array(tab_label_doc.get("status_badge_prefixes"));
    let reject_substrings = str_array(tab_label_doc.get("reject_substrings"));
    let spinner = tab_label_doc.get("spinner").ok_or("missing spinner")?;
    let braille_start = spinner
        .get("braille_start")
        .and_then(Value::as_u64)
        .ok_or("missing braille_start")
        .and_then(|value| u32::try_from(value).map_err(|_| "braille_start out of range"))?;
    let braille_end = spinner
        .get("braille_end")
        .and_then(Value::as_u64)
        .ok_or("missing braille_end")
        .and_then(|value| u32::try_from(value).map_err(|_| "braille_end out of range"))?;
    let half_start = spinner
        .get("half_circle_start")
        .and_then(Value::as_u64)
        .ok_or("missing half_circle_start")
        .and_then(|value| u32::try_from(value).map_err(|_| "half_circle_start out of range"))?;
    let half_end = spinner
        .get("half_circle_end")
        .and_then(Value::as_u64)
        .ok_or("missing half_circle_end")
        .and_then(|value| u32::try_from(value).map_err(|_| "half_circle_end out of range"))?;
    let max_prefix = spinner
        .get("max_prefix_chars")
        .and_then(Value::as_u64)
        .ok_or("missing max_prefix_chars")
        .and_then(|value| usize::try_from(value).map_err(|_| "max_prefix_chars out of range"))?;
    let extra_chars: Vec<char> = str_array(spinner.get("extra_chars"))
        .iter()
        .filter_map(|s| s.chars().next())
        .collect();

    let _ = writeln!(
        &mut out,
        "pub const TAB_DEFAULT_LABEL: &str = {default_label:?};"
    );
    let _ = writeln!(
        &mut out,
        "pub const TAB_ZOOM_SUFFIX: &str = {zoom_suffix:?};"
    );
    let _ = writeln!(
        &mut out,
        "pub const TAB_STATUS_BADGE_PREFIXES: &[&str] = &{badge_prefixes:?};"
    );
    let _ = writeln!(
        &mut out,
        "pub const TAB_REJECT_SUBSTRINGS: &[&str] = &{reject_substrings:?};"
    );
    let _ = writeln!(
        &mut out,
        "pub const SPINNER_BRAILLE_START: u32 = {braille_start};"
    );
    let _ = writeln!(
        &mut out,
        "pub const SPINNER_BRAILLE_END: u32 = {braille_end};"
    );
    let _ = writeln!(
        &mut out,
        "pub const SPINNER_HALF_CIRCLE_START: u32 = {half_start};"
    );
    let _ = writeln!(
        &mut out,
        "pub const SPINNER_HALF_CIRCLE_END: u32 = {half_end};"
    );
    let _ = writeln!(
        &mut out,
        "pub const SPINNER_MAX_PREFIX_CHARS: usize = {max_prefix};"
    );
    let _ = writeln!(
        &mut out,
        "pub const SPINNER_EXTRA_CHARS: &[char] = &{extra_chars:?};"
    );

    Ok(out)
}

fn str_array(val: Option<&Value>) -> Vec<String> {
    val.and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default()
}
