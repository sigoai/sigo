use std::collections::HashMap;

use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::{DomainError, ErrorKind};

#[test]
fn every_error_kind_maps_to_its_own_status_code() {
    let expected = [
        (ErrorKind::Cancelled, StatusCode::Cancelled),
        (ErrorKind::InvalidArgument, StatusCode::InvalidArgument),
        (ErrorKind::DeadlineExceeded, StatusCode::DeadlineExceeded),
        (ErrorKind::NotFound, StatusCode::NotFound),
        (ErrorKind::AlreadyExists, StatusCode::AlreadyExists),
        (ErrorKind::PermissionDenied, StatusCode::PermissionDenied),
        (ErrorKind::Unauthenticated, StatusCode::Unauthenticated),
        (
            ErrorKind::FailedPrecondition,
            StatusCode::FailedPrecondition,
        ),
        (ErrorKind::Conflict, StatusCode::Conflict),
        (ErrorKind::Unimplemented, StatusCode::Unimplemented),
        (ErrorKind::Internal, StatusCode::Internal),
        (ErrorKind::Unavailable, StatusCode::Unavailable),
    ];
    assert_eq!(expected.map(|(kind, _)| kind), ErrorKind::ALL);
    for (kind, status) in expected {
        let trailer = Trailer::from(DomainError::new(kind, "", ""));
        assert_eq!(trailer.status_code(), status, "{kind}");
    }
}

#[test]
fn domain_error_code_message_and_details_reach_the_trailer() {
    let err = DomainError::new(ErrorKind::Conflict, "stale_version", "Document changed.")
        .with_detail("revision", "7");
    assert_eq!(
        Trailer::from(err),
        Trailer {
            status: StatusCode::Conflict as i32,
            domain_code: "stale_version".into(),
            message: "Document changed.".into(),
            details: HashMap::from([("revision".into(), "7".into())]),
        }
    );
}
