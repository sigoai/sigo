//! Signed release archive format, Ed25519 manifest signing/verification, and hardened extraction
//! for Sigo Rust releases (ADR-0062, ADR-0068, ADR-0072).

pub mod archive;
pub mod desktop_update;
pub mod manifest;
pub mod time;

pub use archive::{
    ArchiveLimits, ExtractedRelease, PackOptions, PackedArchive, pack_release_archive,
    verify_and_extract_archive, verify_archive_digest,
};
pub use desktop_update::{
    DesktopMinimumVersion, DesktopVerifyOptions, MINIMUM_VERSION_SCHEMA_VERSION,
    NSH_DESKTOP_APP_ID, NSH_MACOS_ARM64_PLATFORM, NSH_UPDATER_SIGNATURE_CONTEXT, NshManifest,
    NshPlatformAsset, decode_ed25519_public_key, sha256_hex, sign_minimum_version,
    sign_minimum_version_with_options, sign_nsh_manifest, verify_minimum_version,
    verify_nsh_manifest,
};
pub use manifest::{
    MANIFEST_SCHEMA_VERSION, MAX_MANIFEST_LIFETIME_SECS, ReleaseArtifact, ReleaseKeyPair,
    ReleaseManifest, SignedManifestEnvelope, TargetArch, TargetPlatform, VerifyOptions,
    sign_manifest, verify_manifest,
};
pub use sigo_types::version::SemVer;
pub use time::{format_rfc3339_utc, now_unix_secs, parse_rfc3339_utc};

use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::version::InvalidSemVer;
use thiserror::Error;

/// Errors produced during release manifest signing, verification, archive packing, or extraction.
#[derive(Debug, Error)]
pub enum ReleaseError {
    #[error("invalid semantic version: {0}")]
    InvalidVersion(String),

    #[error("invalid timestamp: {0}")]
    InvalidTimestamp(String),

    #[error("invalid signing or verification key: {0}")]
    InvalidKey(String),

    #[error("invalid manifest schema: {0}")]
    InvalidManifest(String),

    #[error("invalid release signature envelope")]
    InvalidEnvelope,

    #[error("release manifest signature verification failed")]
    InvalidSignature,

    #[error("release manifest expired at {expires_at}")]
    ManifestExpired { expires_at: String },

    #[error("refusing downgrade from installed version {installed} to {candidate}")]
    DowngradeRejected {
        installed: SemVer,
        candidate: SemVer,
    },

    #[error("no artifact found in manifest for target {platform}-{arch}")]
    TargetNotFound {
        platform: TargetPlatform,
        arch: TargetArch,
    },

    #[error("archive size mismatch: expected {expected} bytes, got {actual} bytes")]
    ArchiveSizeMismatch { expected: u64, actual: u64 },

    #[error("archive SHA-256 digest mismatch: expected {expected}, got {actual}")]
    ArchiveDigestMismatch { expected: String, actual: String },

    #[error("unsafe archive entry rejected: {0}")]
    UnsafeArchiveEntry(String),

    #[error("archive limit exceeded: {0}")]
    ArchiveLimitExceeded(String),

    #[error("incomplete release archive: {0}")]
    IncompleteArchive(String),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

impl From<InvalidSemVer> for ReleaseError {
    fn from(error: InvalidSemVer) -> Self {
        Self::InvalidVersion(error.0)
    }
}

impl IntoDomainError for ReleaseError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match &self {
            Self::InvalidVersion(_) => (ErrorKind::InvalidArgument, codes::RELEASE_VERSION_INVALID),
            Self::InvalidKey(_) => (ErrorKind::InvalidArgument, codes::RELEASE_KEY_INVALID),
            Self::InvalidTimestamp(_) | Self::InvalidManifest(_) => {
                (ErrorKind::InvalidArgument, codes::RELEASE_MANIFEST_INVALID)
            }
            Self::InvalidEnvelope | Self::InvalidSignature => {
                (ErrorKind::InvalidArgument, codes::RELEASE_SIGNATURE_INVALID)
            }
            Self::ManifestExpired { .. } => (
                ErrorKind::FailedPrecondition,
                codes::RELEASE_MANIFEST_EXPIRED,
            ),
            Self::DowngradeRejected { .. } => (
                ErrorKind::FailedPrecondition,
                codes::RELEASE_DOWNGRADE_REJECTED,
            ),
            Self::TargetNotFound { .. } => (ErrorKind::NotFound, codes::RELEASE_TARGET_NOT_FOUND),
            Self::ArchiveSizeMismatch { .. }
            | Self::ArchiveDigestMismatch { .. }
            | Self::UnsafeArchiveEntry(_)
            | Self::ArchiveLimitExceeded(_)
            | Self::IncompleteArchive(_) => {
                (ErrorKind::InvalidArgument, codes::RELEASE_ARCHIVE_INVALID)
            }
            Self::Io(_) => (ErrorKind::Internal, codes::INTERNAL_ERROR),
        };
        DomainError::new(kind, code, self.to_string())
    }
}
