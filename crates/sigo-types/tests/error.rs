use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};

/// Reads the enum from `rpc.proto` as text, so this crate needs no Protobuf dependency.
fn proto_status_codes() -> BTreeSet<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../proto/sigo/rpc/v1/rpc.proto");
    let proto = fs::read_to_string(path).unwrap();
    let (_, rest) = proto.split_once("enum StatusCode {").unwrap();
    let (body, _) = rest.split_once('}').unwrap();
    body.lines()
        .map(|line| line.split("//").next().unwrap_or_default())
        .filter_map(|line| line.split_once('='))
        .map(|(name, _)| name.trim().to_owned())
        .collect()
}

#[test]
fn error_kind_matches_every_non_ok_rpc_status_code() {
    let mut expected = proto_status_codes();
    // Neither the proto3 zero sentinel nor success is an error.
    assert!(expected.remove("STATUS_CODE_UNSPECIFIED"));
    assert!(expected.remove("STATUS_CODE_OK"));

    let actual: BTreeSet<String> = ErrorKind::ALL
        .iter()
        .map(|kind| format!("STATUS_CODE_{}", kind.as_str().to_ascii_uppercase()))
        .collect();
    assert_eq!(actual, expected);
    assert_eq!(ErrorKind::ALL.len(), 12);
}

#[test]
fn domain_error_carries_code_message_and_details() {
    let err = DomainError::new(ErrorKind::Conflict, "stale_version", "Document changed.")
        .with_detail("revision", "7");
    assert_eq!(err.kind, ErrorKind::Conflict);
    assert_eq!(err.code, "stale_version");
    assert_eq!(err.to_string(), "Document changed.");
    assert_eq!(err.details.get("revision").map(String::as_str), Some("7"));
}

#[test]
fn question_mark_projects_narrow_errors_at_a_boundary() {
    struct Narrow;
    impl IntoDomainError for Narrow {
        fn into_domain_error(self) -> DomainError {
            DomainError::new(ErrorKind::NotFound, "not_found", "Missing.")
        }
    }
    fn boundary() -> Result<(), DomainError> {
        Err(Narrow)?
    }
    assert_eq!(boundary().unwrap_err().kind, ErrorKind::NotFound);
}
