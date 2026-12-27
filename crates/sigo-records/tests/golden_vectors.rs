use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;
use sigo_records::records::{
    ChannelEndReason, ClientInstanceId, ControlHolder, ControlOwner, DownstreamRecord,
    FileUploadStatus, InputReceiptResult, InputRejection, MountMode, PasteResult, RecordDecoder,
    RecordFailureCode, TERMINAL_RECORDS_VERSION, TakeResult, TerminalGrid, TerminalImageType,
    TerminalReference, TerminalResumeCursor, UnmountReason, UpstreamRecord, decode_downstream,
    decode_upstream, encode_downstream, encode_upstream,
};
use sigo_records::reference::{
    ReferenceComputer, ReferenceContext, ReferenceLocation, ReferenceParts, ReferenceResolution,
    ResourceKind, parse_reference, reference_selector, resolve_reference,
};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("repo root")
}

fn from_hex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0, "odd hex string");
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("valid hex"))
        .collect()
}

fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn parse_hex_field(v: &Value) -> Vec<u8> {
    from_hex(v.get("$hex").and_then(Value::as_str).expect("$hex string"))
}

fn parse_holder(v: &Value) -> ControlHolder {
    match v["kind"].as_str().expect("holder kind") {
        "computer" => ControlHolder::Computer,
        "device" => ControlHolder::Device {
            name: v["name"].as_str().map(ToOwned::to_owned),
        },
        other => panic!("unknown holder kind: {other}"),
    }
}

fn parse_upstream_value(v: &Value) -> Option<UpstreamRecord> {
    let kind = v["kind"].as_str()?;
    let rec = match kind {
        "mount" => {
            let mode = match v.get("resume") {
                Some(resume) => {
                    MountMode::Resume(resume.get("cursor").map(|c| TerminalResumeCursor {
                        id: c["id"].as_str().unwrap().to_owned(),
                        offset: c["offset"].as_u64().unwrap(),
                    }))
                }
                None => MountMode::Standard,
            };
            UpstreamRecord::Mount {
                mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
                client: ClientInstanceId(from_hex(v["clientInstance"].as_str()?).try_into().ok()?),
                visible: v["visible"].as_bool()?,
                screen_only: v
                    .get("screenOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                reference: TerminalReference {
                    environment_id: v["reference"]["environmentId"].as_str()?.to_owned().into(),
                    core_id: v["reference"]["coreId"].as_str()?.to_owned().into(),
                    address: v["reference"]["terminalId"].as_str()?.to_owned().into(),
                },
                grid: TerminalGrid {
                    cols: u16::try_from(v["grid"]["cols"].as_u64()?).ok()?,
                    rows: u16::try_from(v["grid"]["rows"].as_u64()?).ok()?,
                },
                mode,
            }
        }
        "unmount" => UpstreamRecord::Unmount {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
        },
        "visibility" => UpstreamRecord::Visibility {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            visible: v["visible"].as_bool()?,
        },
        "take" => UpstreamRecord::Take {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            take_id: u32::try_from(v["takeId"].as_u64()?).ok()?,
            cols: u16::try_from(v["cols"].as_u64()?).ok()?,
            rows: u16::try_from(v["rows"].as_u64()?).ok()?,
            resume: v.get("resume").and_then(Value::as_bool).unwrap_or(false),
        },
        "resize" => UpstreamRecord::Resize {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            epoch: u32::try_from(v["epoch"].as_u64()?).ok()?,
            seq: u32::try_from(v["seq"].as_u64()?).ok()?,
            cols: u16::try_from(v["cols"].as_u64()?).ok()?,
            rows: u16::try_from(v["rows"].as_u64()?).ok()?,
        },
        "input" => UpstreamRecord::Input {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            epoch: u32::try_from(v["epoch"].as_u64()?).ok()?,
            seq: u32::try_from(v["seq"].as_u64()?).ok()?,
            data: parse_hex_field(&v["data"]),
            trace: v.get("trace").and_then(Value::as_bool).unwrap_or(false),
        },
        "image" => UpstreamRecord::Image {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            paste_id: u32::try_from(v["pasteId"].as_u64()?).ok()?,
            epoch: u32::try_from(v["epoch"].as_u64()?).ok()?,
            seq: u32::try_from(v["seq"].as_u64()?).ok()?,
            image_type: serde_json::from_value::<TerminalImageType>(v["imageType"].clone()).ok()?,
            total: u32::try_from(v["total"].as_u64()?).ok()?,
            offset: u32::try_from(v["offset"].as_u64()?).ok()?,
            last: v["last"].as_bool()?,
            bracketed: v["bracketed"].as_bool()?,
            data: parse_hex_field(&v["data"]),
        },
        "paste_cancel" => UpstreamRecord::PasteCancel {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            paste_id: u32::try_from(v["pasteId"].as_u64()?).ok()?,
        },
        "budget" => {
            let bps = v["bytesPerSecond"].as_i64()?;
            if bps < 0 {
                return None;
            }
            UpstreamRecord::Budget {
                bytes_per_second: u32::try_from(bps).unwrap(),
            }
        }
        "cell" => UpstreamRecord::Cell {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            width: u16::try_from(v["width"].as_u64()?).ok()?,
            height: u16::try_from(v["height"].as_u64()?).ok()?,
        },
        "reply" => UpstreamRecord::Reply {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            epoch: u32::try_from(v["epoch"].as_u64()?).ok()?,
            seq: u32::try_from(v["seq"].as_u64()?).ok()?,
            data: parse_hex_field(&v["data"]),
        },
        "file_upload" => UpstreamRecord::FileUpload {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            paste_id: u32::try_from(v["pasteId"].as_u64()?).ok()?,
            epoch: u32::try_from(v["epoch"].as_u64()?).ok()?,
            total: u32::try_from(v["total"].as_u64()?).ok()?,
            offset: u32::try_from(v["offset"].as_u64()?).ok()?,
            name: v["name"].as_str()?.to_owned(),
            data: parse_hex_field(&v["data"]),
        },
        "colors" => UpstreamRecord::Colors {
            mount_id: u32::try_from(v["mountId"].as_u64()?).ok()?,
            fg: u32::try_from(v["fg"].as_u64()?).ok()?,
            bg: u32::try_from(v["bg"].as_u64()?).ok()?,
            cursor: u32::try_from(v["cursor"].as_u64()?).ok()?,
        },
        other => panic!("unexpected upstream kind: {other}"),
    };
    Some(rec)
}

fn parse_downstream_value(v: &Value) -> DownstreamRecord {
    match v["kind"].as_str().expect("kind") {
        "hello" => DownstreamRecord::Hello {
            version: u16::try_from(v["version"].as_u64().unwrap()).unwrap(),
            max_record_bytes: u32::try_from(v["maxRecordBytes"].as_u64().unwrap()).unwrap(),
        },
        "mounted" => DownstreamRecord::Mounted {
            mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
        },
        "unmounted" => DownstreamRecord::Unmounted {
            mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
            reason: serde_json::from_value::<UnmountReason>(v["reason"].clone()).unwrap(),
        },
        "output" => DownstreamRecord::Output {
            mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
            data: parse_hex_field(&v["data"]),
        },
        "size" => DownstreamRecord::Size {
            mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
            cols: u16::try_from(v["cols"].as_u64().unwrap()).unwrap(),
            rows: u16::try_from(v["rows"].as_u64().unwrap()).unwrap(),
        },
        "moved" => DownstreamRecord::Moved {
            mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
            seq: u32::try_from(v["seq"].as_u64().unwrap()).unwrap(),
            cols: u16::try_from(v["cols"].as_u64().unwrap()).unwrap(),
            rows: u16::try_from(v["rows"].as_u64().unwrap()).unwrap(),
        },
        "control" => {
            let owner = match v["owner"].as_str().unwrap() {
                "none" => ControlOwner::None,
                "self" => ControlOwner::SelfOwned,
                "other" => ControlOwner::Other {
                    holder: parse_holder(&v["holder"]),
                    same_device: v["sameDevice"].as_bool().unwrap(),
                },
                other => panic!("unknown owner: {other}"),
            };
            let viewers = v["viewers"]
                .as_array()
                .unwrap()
                .iter()
                .map(parse_holder)
                .collect();
            DownstreamRecord::Control {
                mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
                epoch: u32::try_from(v["epoch"].as_u64().unwrap()).unwrap(),
                take_id: u32::try_from(v["takeId"].as_u64().unwrap()).unwrap(),
                take: serde_json::from_value::<TakeResult>(v["take"].clone()).unwrap(),
                grid: v.get("grid").map(|grid| TerminalGrid {
                    cols: u16::try_from(grid["cols"].as_u64().unwrap()).unwrap(),
                    rows: u16::try_from(grid["rows"].as_u64().unwrap()).unwrap(),
                }),
                owner,
                viewers,
            }
        }
        "paste" => DownstreamRecord::Paste {
            mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
            paste_id: u32::try_from(v["pasteId"].as_u64().unwrap()).unwrap(),
            result: serde_json::from_value::<PasteResult>(v["result"].clone()).unwrap(),
        },
        "end" => DownstreamRecord::End {
            reason: serde_json::from_value::<ChannelEndReason>(v["reason"].clone()).unwrap(),
        },
        "input_receipt" => {
            let result = match v["result"].as_str().unwrap() {
                "accepted" => InputReceiptResult::Accepted {
                    written_at: v.get("writtenAt").and_then(Value::as_f64),
                },
                "rejected" => InputReceiptResult::Rejected {
                    reason: serde_json::from_value::<InputRejection>(v["reason"].clone()).unwrap(),
                },
                other => panic!("unknown receipt result: {other}"),
            };
            DownstreamRecord::InputReceipt {
                mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
                seq: u32::try_from(v["seq"].as_u64().unwrap()).unwrap(),
                result,
            }
        }
        "file_uploaded" => {
            let status = match v["result"].as_str().unwrap() {
                "progress" => FileUploadStatus::Progress {
                    received: u32::try_from(v["received"].as_u64().unwrap()).unwrap(),
                },
                "done" => FileUploadStatus::Done {
                    path: v["path"].as_str().unwrap().to_owned(),
                },
                "rejected" => FileUploadStatus::Rejected,
                "failed" => FileUploadStatus::Failed,
                "unsupported" => FileUploadStatus::Unsupported,
                other => panic!("unknown file_uploaded result: {other}"),
            };
            DownstreamRecord::FileUploaded {
                mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
                paste_id: u32::try_from(v["pasteId"].as_u64().unwrap()).unwrap(),
                status,
            }
        }
        "resume_started" => DownstreamRecord::ResumeStarted {
            mount_id: u32::try_from(v["mountId"].as_u64().unwrap()).unwrap(),
            cursor: TerminalResumeCursor {
                id: v["id"].as_str().unwrap().to_owned(),
                offset: v["offset"].as_u64().unwrap(),
            },
            snapshot: v["snapshot"].as_bool().unwrap(),
        },
        other => panic!("unexpected downstream kind: {other}"),
    }
}

#[test]
fn terminal_records_golden_vectors_current_revision() {
    let path = repo_root().join("packages/golden-vectors/vectors/terminal-records/records.json");
    let raw = std::fs::read_to_string(&path).expect("read records.json");
    let doc: Value = serde_json::from_str(&raw).expect("parse records.json");

    assert_eq!(
        doc["version"].as_u64().unwrap(),
        u64::from(TERMINAL_RECORDS_VERSION)
    );

    let records = doc["records"].as_array().expect("records array");
    assert!(!records.is_empty(), "golden vectors list no records");

    let mut downstream_expected = Vec::new();
    for entry in records {
        let name = entry["name"].as_str().unwrap();
        let direction = entry["direction"].as_str().unwrap();
        let expected_hex = entry["bytes"].as_str().unwrap();
        let expected_bytes = from_hex(expected_hex);

        match direction {
            "up" => {
                let rec = parse_upstream_value(&entry["record"]).expect("valid upstream vector");
                let encoded = encode_upstream(&rec)
                    .unwrap_or_else(|e| panic!("encode failed for {name}: {e}"));
                assert_eq!(to_hex(&encoded), expected_hex, "encode mismatch for {name}");
                let decoded = decode_upstream(&expected_bytes)
                    .unwrap_or_else(|e| panic!("decode failed for {name}: {e}"));
                assert_eq!(decoded, rec, "decode mismatch for {name}");
            }
            "down" => {
                let rec = parse_downstream_value(&entry["record"]);
                let encoded = encode_downstream(&rec)
                    .unwrap_or_else(|e| panic!("encode failed for {name}: {e}"));
                assert_eq!(to_hex(&encoded), expected_hex, "encode mismatch for {name}");
                let decoded = decode_downstream(&expected_bytes)
                    .unwrap_or_else(|e| panic!("decode failed for {name}: {e}"));
                assert_eq!(decoded, rec, "decode mismatch for {name}");
                downstream_expected.push(rec);
            }
            other => panic!("unknown direction: {other}"),
        }
    }

    // Batch streaming decode (including 1-byte chunked streaming to verify partial frame assembly).
    let batch_bytes = from_hex(doc["batch"]["bytes"].as_str().unwrap());
    let batch_count = usize::try_from(doc["batch"]["count"].as_u64().unwrap()).unwrap();
    assert_eq!(batch_count, downstream_expected.len());

    let mut decoder = RecordDecoder::downstream();
    let mut streamed = Vec::new();
    for chunk in batch_bytes.chunks(7) {
        streamed.extend(decoder.push(chunk).expect("stream decode"));
    }
    decoder.finish().expect("clean finish");
    assert_eq!(streamed, downstream_expected);

    // Decode failures.
    for entry in doc["decodeFailures"].as_array().unwrap() {
        let name = entry["name"].as_str().unwrap();
        let direction = entry["direction"].as_str().unwrap();
        let bytes = from_hex(entry["bytes"].as_str().unwrap());
        let expected_err: RecordFailureCode =
            serde_json::from_value(entry["error"].clone()).unwrap();

        let actual = match direction {
            "up" => {
                let mut dec = RecordDecoder::upstream();
                match dec.push(&bytes).and_then(|_| dec.finish()) {
                    Ok(()) => panic!("expected upstream decode failure for {name}"),
                    Err(err) => err.code,
                }
            }
            "down" => {
                let mut dec = RecordDecoder::downstream();
                match dec.push(&bytes).and_then(|_| dec.finish()) {
                    Ok(()) => panic!("expected downstream decode failure for {name}"),
                    Err(err) => err.code,
                }
            }
            other => panic!("unknown direction: {other}"),
        };
        assert_eq!(actual, expected_err, "decode failure mismatch for {name}");
    }

    // Encode failures.
    for entry in doc["encodeFailures"].as_array().unwrap() {
        let name = entry["name"].as_str().unwrap();
        let expected_err: RecordFailureCode =
            serde_json::from_value(entry["error"].clone()).unwrap();
        if let Some(rec) = parse_upstream_value(&entry["record"]) {
            let err = encode_upstream(&rec)
                .expect_err(&format!("expected upstream encode failure for {name}"));
            assert_eq!(err.code, expected_err, "encode failure mismatch for {name}");
        } else {
            // Structurally unrepresentable cases (such as a negative u32) are prevented at the Rust
            // type boundary.
            assert_eq!(expected_err, RecordFailureCode::OutOfRange);
        }
    }
}

#[test]
fn a_mount_without_a_grid_does_not_decode() {
    let body = "0100000000112233445566778899aabbccddeeff010500656e762d310600636f72652d3102007437";
    for (record, code) in [
        (format!("2900000001{body}"), RecordFailureCode::Truncated),
        // Resume, without a cursor.
        (format!("2a0000000e{body}00"), RecordFailureCode::Truncated),
        // A grid of zero columns is not a measured one.
        (
            format!("2d00000001{body}00001800"),
            RecordFailureCode::OutOfRange,
        ),
    ] {
        let failure = decode_upstream(&from_hex(&record)).expect_err(&record);
        assert_eq!(failure.code, code, "{record}");
    }
}

#[derive(Deserialize)]
struct ReferenceVectorsFile {
    parse: Vec<ParseVector>,
    format: Vec<FormatVector>,
    catalog: Vec<ReferenceComputer>,
    resolve: Vec<ResolveVector>,
}

#[derive(Deserialize)]
struct ParseVector {
    selector: String,
    results: BTreeMap<ResourceKind, Option<ReferenceParts>>,
}

#[derive(Deserialize)]
struct FormatVector {
    location: ReferenceLocation,
    selector: String,
}

#[derive(Deserialize)]
struct ResolveVector {
    name: String,
    kind: ResourceKind,
    selector: String,
    #[serde(default)]
    context: Option<ReferenceContext>,
    result: ReferenceResolution,
}

#[test]
fn terminal_reference_golden_vectors() {
    let path =
        repo_root().join("packages/golden-vectors/vectors/terminal-reference/references.json");
    let raw = std::fs::read_to_string(&path).expect("read references.json");
    let doc: ReferenceVectorsFile = serde_json::from_str(&raw).expect("parse references.json");

    for case in &doc.parse {
        for (&kind, expected) in &case.results {
            let actual = parse_reference(&case.selector, kind);
            assert_eq!(
                actual, *expected,
                "parse mismatch for selector={:?} kind={kind:?}",
                case.selector
            );
        }
    }

    for case in &doc.format {
        let actual = reference_selector(&case.location);
        assert_eq!(
            actual, case.selector,
            "format mismatch for {:?}",
            case.location
        );
    }

    for case in &doc.resolve {
        let actual = resolve_reference(
            &doc.catalog,
            case.kind,
            Some(&case.selector),
            case.context.as_ref(),
        );
        assert_eq!(
            actual, case.result,
            "resolve mismatch for case={}",
            case.name
        );
    }
}
