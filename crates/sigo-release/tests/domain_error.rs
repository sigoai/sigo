use sigo_release::{ReleaseError, SemVer, TargetArch, TargetPlatform};
use sigo_types::error::{DomainError, ErrorKind};

#[test]
fn release_errors_project_to_domain_errors() {
    use ErrorKind::{FailedPrecondition, Internal, InvalidArgument, NotFound};
    let text = || "bad".to_owned();
    let cases = [
        (
            ReleaseError::InvalidVersion(text()),
            InvalidArgument,
            "release_version_invalid",
        ),
        (
            ReleaseError::InvalidTimestamp(text()),
            InvalidArgument,
            "release_manifest_invalid",
        ),
        (
            ReleaseError::InvalidKey(text()),
            InvalidArgument,
            "release_key_invalid",
        ),
        (
            ReleaseError::InvalidManifest(text()),
            InvalidArgument,
            "release_manifest_invalid",
        ),
        (
            ReleaseError::InvalidEnvelope,
            InvalidArgument,
            "release_signature_invalid",
        ),
        (
            ReleaseError::InvalidSignature,
            InvalidArgument,
            "release_signature_invalid",
        ),
        (
            ReleaseError::ManifestExpired { expires_at: text() },
            FailedPrecondition,
            "release_manifest_expired",
        ),
        (
            ReleaseError::DowngradeRejected {
                installed: SemVer::parse("2.0.0").unwrap(),
                candidate: SemVer::parse("1.0.0").unwrap(),
            },
            FailedPrecondition,
            "release_downgrade_rejected",
        ),
        (
            ReleaseError::TargetNotFound {
                platform: TargetPlatform::Linux,
                arch: TargetArch::X64,
            },
            NotFound,
            "release_target_not_found",
        ),
        (
            ReleaseError::ArchiveSizeMismatch {
                expected: 1,
                actual: 2,
            },
            InvalidArgument,
            "release_archive_invalid",
        ),
        (
            ReleaseError::ArchiveDigestMismatch {
                expected: text(),
                actual: text(),
            },
            InvalidArgument,
            "release_archive_invalid",
        ),
        (
            ReleaseError::UnsafeArchiveEntry(text()),
            InvalidArgument,
            "release_archive_invalid",
        ),
        (
            ReleaseError::ArchiveLimitExceeded(text()),
            InvalidArgument,
            "release_archive_invalid",
        ),
        (
            ReleaseError::IncompleteArchive(text()),
            InvalidArgument,
            "release_archive_invalid",
        ),
        (
            ReleaseError::Io(std::io::Error::other("disk")),
            Internal,
            "internal_error",
        ),
    ];
    for (err, kind, code) in cases {
        let message = err.to_string();
        let domain = DomainError::from(err);
        assert_eq!((domain.kind, domain.code.as_ref()), (kind, code));
        assert_eq!(domain.message, message);
    }
}
