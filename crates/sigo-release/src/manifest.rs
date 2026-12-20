//! Signed release manifest schema and Ed25519 signing/verification (ADR-0062, ADR-0068, ADR-0072).

use std::cmp::Ordering;
use std::collections::HashSet;
use std::fmt;

use aws_lc_rs::signature::{ED25519, Ed25519KeyPair, KeyPair, UnparsedPublicKey};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};

use crate::ReleaseError;
use crate::time::{now_unix_secs, parse_rfc3339_utc};

/// Schema version for signed Rust release archive manifests.
pub const MANIFEST_SCHEMA_VERSION: u32 = 2;

/// Maximum permitted manifest validity lifetime (365 days).
pub const MAX_MANIFEST_LIFETIME_SECS: u64 = 365 * 24 * 60 * 60;

/// Maximum serialized manifest payload size in bytes (16 KiB).
pub const MAX_MANIFEST_PAYLOAD_BYTES: usize = 16 * 1024;

/// Maximum permitted archive size recorded in a manifest (512 MiB).
pub const MAX_MANIFEST_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

/// Supported release target platforms (ADR-0072: macOS and Linux ship first).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetPlatform {
    Darwin,
    Linux,
}

impl TargetPlatform {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Darwin => "darwin",
            Self::Linux => "linux",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, ReleaseError> {
        match raw {
            "darwin" => Ok(Self::Darwin),
            "linux" => Ok(Self::Linux),
            other => Err(ReleaseError::InvalidManifest(format!(
                "unsupported platform: {other}"
            ))),
        }
    }

    /// Returns the compile-time target platform for this binary.
    pub fn current() -> Result<Self, ReleaseError> {
        if cfg!(target_os = "macos") {
            Ok(Self::Darwin)
        } else if cfg!(target_os = "linux") {
            Ok(Self::Linux)
        } else {
            Err(ReleaseError::InvalidManifest(format!(
                "unsupported platform: {}",
                std::env::consts::OS
            )))
        }
    }
}

impl fmt::Display for TargetPlatform {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Supported release target CPU architectures.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetArch {
    Arm64,
    X64,
}

impl TargetArch {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Arm64 => "arm64",
            Self::X64 => "x64",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, ReleaseError> {
        match raw {
            "arm64" => Ok(Self::Arm64),
            "x64" => Ok(Self::X64),
            other => Err(ReleaseError::InvalidManifest(format!(
                "unsupported architecture: {other}"
            ))),
        }
    }

    /// Returns the compile-time target CPU architecture for this binary.
    pub fn current() -> Result<Self, ReleaseError> {
        if cfg!(target_arch = "aarch64") {
            Ok(Self::Arm64)
        } else if cfg!(target_arch = "x86_64") {
            Ok(Self::X64)
        } else {
            Err(ReleaseError::InvalidManifest(format!(
                "unsupported architecture: {}",
                std::env::consts::ARCH
            )))
        }
    }
}

impl fmt::Display for TargetArch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Strictly validated `major.minor.patch` semantic version (non-zero, no leading zeros).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SemVer {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
}

impl SemVer {
    pub fn parse(raw: &str) -> Result<Self, ReleaseError> {
        let mut parts = raw.split('.');
        let major = parse_semver_component(parts.next(), raw)?;
        let minor = parse_semver_component(parts.next(), raw)?;
        let patch = parse_semver_component(parts.next(), raw)?;
        if parts.next().is_some() || (major == 0 && minor == 0 && patch == 0) {
            return Err(ReleaseError::InvalidVersion(raw.to_owned()));
        }
        Ok(Self {
            major,
            minor,
            patch,
        })
    }

    /// Returns `true` if `candidate` is strictly older than `installed`.
    pub fn is_downgrade(candidate: Self, installed: Self) -> bool {
        candidate < installed
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch))
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl fmt::Display for SemVer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

fn parse_semver_component(raw: Option<&str>, full: &str) -> Result<u32, ReleaseError> {
    let part = raw.ok_or_else(|| ReleaseError::InvalidVersion(full.to_owned()))?;
    if part.is_empty()
        || part.len() > 9
        || (part.len() > 1 && part.starts_with('0'))
        || !part.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(ReleaseError::InvalidVersion(full.to_owned()));
    }
    part.parse::<u32>()
        .map_err(|_| ReleaseError::InvalidVersion(full.to_owned()))
}

/// Single platform release archive entry inside a signed manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseArtifact {
    pub platform: TargetPlatform,
    pub arch: TargetArch,
    pub filename: String,
    pub format: String,
    pub bytes: u64,
    pub sha256: String,
}

impl ReleaseArtifact {
    /// Returns the canonical release server download path for this validated artifact.
    pub fn download_path(&self, version: &str) -> Result<String, ReleaseError> {
        let semver = SemVer::parse(version)?;
        self.validate()?;
        Ok(format!("/cli/releases/{semver}/{}", self.filename))
    }

    pub fn validate(&self) -> Result<(), ReleaseError> {
        if self.format != "tar.gz" {
            return Err(ReleaseError::InvalidManifest(format!(
                "unsupported archive format: {}",
                self.format
            )));
        }
        if !is_safe_archive_filename(&self.filename) {
            return Err(ReleaseError::InvalidManifest(format!(
                "unsafe archive filename: {}",
                self.filename
            )));
        }
        if self.bytes == 0 || self.bytes > MAX_MANIFEST_ARCHIVE_BYTES {
            return Err(ReleaseError::InvalidManifest(format!(
                "archive byte size out of range: {}",
                self.bytes
            )));
        }
        if self.sha256.len() != 64
            || !self
                .sha256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(ReleaseError::InvalidManifest(format!(
                "invalid sha256 hex digest: {}",
                self.sha256
            )));
        }
        Ok(())
    }
}

fn is_safe_archive_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name.ends_with(".tar.gz")
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// Unsigned release manifest payload before Ed25519 envelope signing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseManifest {
    pub schema_version: u32,
    pub version: String,
    pub published_at: String,
    pub expires_at: String,
    pub artifacts: Vec<ReleaseArtifact>,
}

impl ReleaseManifest {
    /// Validates every structural invariant on the manifest (independent of clock and signature).
    pub fn validate(&self) -> Result<(SemVer, u64, u64), ReleaseError> {
        if self.schema_version != MANIFEST_SCHEMA_VERSION {
            return Err(ReleaseError::InvalidManifest(format!(
                "unsupported schemaVersion: {}",
                self.schema_version
            )));
        }
        let semver = SemVer::parse(&self.version)?;
        let published_secs = parse_rfc3339_utc(&self.published_at)?;
        let expires_secs = parse_rfc3339_utc(&self.expires_at)?;
        if expires_secs <= published_secs {
            return Err(ReleaseError::InvalidManifest(
                "expiresAt must be strictly after publishedAt".to_owned(),
            ));
        }
        if expires_secs - published_secs > MAX_MANIFEST_LIFETIME_SECS {
            return Err(ReleaseError::InvalidManifest(
                "manifest validity lifetime exceeds maximum allowed duration".to_owned(),
            ));
        }
        if self.artifacts.is_empty() || self.artifacts.len() > 4 {
            return Err(ReleaseError::InvalidManifest(format!(
                "manifest must contain between 1 and 4 artifacts, found {}",
                self.artifacts.len()
            )));
        }
        let mut seen = HashSet::new();
        for artifact in &self.artifacts {
            artifact.validate()?;
            if !seen.insert((artifact.platform, artifact.arch)) {
                return Err(ReleaseError::InvalidManifest(format!(
                    "duplicate artifact target {}-{}",
                    artifact.platform, artifact.arch
                )));
            }
        }
        Ok((semver, published_secs, expires_secs))
    }

    /// Looks up the artifact for a specific `(platform, arch)` target.
    pub fn artifact_for(
        &self,
        platform: TargetPlatform,
        arch: TargetArch,
    ) -> Result<&ReleaseArtifact, ReleaseError> {
        self.artifacts
            .iter()
            .find(|a| a.platform == platform && a.arch == arch)
            .ok_or(ReleaseError::TargetNotFound { platform, arch })
    }
}

/// Wire envelope carrying a base64url-encoded JSON manifest payload and its 64-byte Ed25519 signature.
///
/// Uses the exact same envelope layout as `apps/cli/src/runtime-manifest.ts` so both Rust and Node
/// tooling interoperate seamlessly.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignedManifestEnvelope {
    pub payload: String,
    pub signature: String,
}

/// Ed25519 signing keypair compatible with `SIGO_RUNTIME_SIGNING_KEY` (PKCS#8 DER base64) and
/// `SIGO_RUNTIME_PUBLIC_KEY` (43-char base64url raw 32-byte Ed25519 public key).
pub struct ReleaseKeyPair {
    inner: Ed25519KeyPair,
}

impl ReleaseKeyPair {
    /// Generates a fresh random Ed25519 keypair and returns `(keypair, pkcs8_base64)`.
    pub fn generate() -> Result<(Self, String), ReleaseError> {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&aws_lc_rs::rand::SystemRandom::new())
            .map_err(|_| ReleaseError::InvalidKey("failed to generate Ed25519 keypair".into()))?;
        let pkcs8_b64 = STANDARD.encode(pkcs8.as_ref());
        let inner = Ed25519KeyPair::from_pkcs8_maybe_unchecked(pkcs8.as_ref())
            .map_err(|_| ReleaseError::InvalidKey("failed to load generated PKCS#8 key".into()))?;
        Ok((Self { inner }, pkcs8_b64))
    }

    /// Loads an Ed25519 signing key from base64-encoded PKCS#8 DER (`SIGO_RUNTIME_SIGNING_KEY`).
    pub fn from_pkcs8_base64(encoded: &str) -> Result<Self, ReleaseError> {
        let der = STANDARD
            .decode(encoded.trim())
            .map_err(|_| ReleaseError::InvalidKey("signing key is not valid base64".into()))?;
        let inner = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&der)
            .map_err(|_| ReleaseError::InvalidKey("invalid Ed25519 PKCS#8 DER key".into()))?;
        Ok(Self { inner })
    }

    /// Returns the pinned 43-character base64url public key (`SIGO_RUNTIME_PUBLIC_KEY` / JWK `x`).
    pub fn public_key_base64url(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.inner.public_key().as_ref())
    }

    /// Returns the raw 32-byte Ed25519 public key in standard base64 (`nsh keygen` / `nsh/updater` format).
    pub fn public_key_base64(&self) -> String {
        STANDARD.encode(self.inner.public_key().as_ref())
    }

    pub(crate) fn sign_bytes(&self, payload: &[u8]) -> [u8; 64] {
        let sig = self.inner.sign(payload);
        let mut out = [0u8; 64];
        out.copy_from_slice(sig.as_ref());
        out
    }
}

/// Signs a validated [`ReleaseManifest`] into a [`SignedManifestEnvelope`].
pub fn sign_manifest(
    manifest: &ReleaseManifest,
    keypair: &ReleaseKeyPair,
) -> Result<SignedManifestEnvelope, ReleaseError> {
    manifest.validate()?;
    let payload_bytes = serde_json::to_vec(manifest)
        .map_err(|err| ReleaseError::InvalidManifest(err.to_string()))?;
    if payload_bytes.len() > MAX_MANIFEST_PAYLOAD_BYTES {
        return Err(ReleaseError::InvalidManifest(
            "serialized manifest exceeds maximum allowed size".to_owned(),
        ));
    }
    let signature = keypair.sign_bytes(&payload_bytes);
    Ok(SignedManifestEnvelope {
        payload: URL_SAFE_NO_PAD.encode(&payload_bytes),
        signature: URL_SAFE_NO_PAD.encode(signature),
    })
}

/// Options controlling manifest verification (clock injection for deterministic tests + downgrade guard).
#[derive(Debug, Clone, Default)]
pub struct VerifyOptions {
    /// Current Unix timestamp in seconds; defaults to system wall clock when `None`.
    pub now_unix_secs: Option<u64>,
    /// Currently installed version; when set, any candidate strictly older is rejected.
    pub installed_version: Option<SemVer>,
}

/// Verifies a [`SignedManifestEnvelope`]'s Ed25519 signature, schema, expiry timestamp, and
/// anti-downgrade invariant against the pinned base64url public key.
pub fn verify_manifest(
    envelope: &SignedManifestEnvelope,
    public_key_b64url: &str,
    options: &VerifyOptions,
) -> Result<ReleaseManifest, ReleaseError> {
    let pub_key_bytes = decode_public_key_pin(public_key_b64url)?;
    if envelope.payload.is_empty() || envelope.signature.len() != 86 {
        return Err(ReleaseError::InvalidEnvelope);
    }
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(envelope.payload.as_bytes())
        .map_err(|_| ReleaseError::InvalidEnvelope)?;
    if payload_bytes.is_empty() || payload_bytes.len() > MAX_MANIFEST_PAYLOAD_BYTES {
        return Err(ReleaseError::InvalidEnvelope);
    }
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(envelope.signature.as_bytes())
        .map_err(|_| ReleaseError::InvalidEnvelope)?;
    if sig_bytes.len() != 64 {
        return Err(ReleaseError::InvalidEnvelope);
    }

    let verifier = UnparsedPublicKey::new(&ED25519, &pub_key_bytes);
    verifier
        .verify(&payload_bytes, &sig_bytes)
        .map_err(|_| ReleaseError::InvalidSignature)?;

    let manifest: ReleaseManifest = serde_json::from_slice(&payload_bytes)
        .map_err(|err| ReleaseError::InvalidManifest(err.to_string()))?;
    let (candidate_version, _published_secs, expires_secs) = manifest.validate()?;

    let now = options.now_unix_secs.unwrap_or_else(now_unix_secs);
    if now >= expires_secs {
        return Err(ReleaseError::ManifestExpired {
            expires_at: manifest.expires_at,
        });
    }

    if let Some(installed) = options.installed_version
        && SemVer::is_downgrade(candidate_version, installed)
    {
        return Err(ReleaseError::DowngradeRejected {
            installed,
            candidate: candidate_version,
        });
    }

    Ok(manifest)
}

fn decode_public_key_pin(raw: &str) -> Result<[u8; 32], ReleaseError> {
    let trimmed = raw.trim();
    if trimmed.len() != 43 {
        return Err(ReleaseError::InvalidKey(
            "Ed25519 public key pin must be 43 base64url characters".to_owned(),
        ));
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(trimmed.as_bytes())
        .map_err(|_| ReleaseError::InvalidKey("invalid base64url public key".to_owned()))?;
    let key: [u8; 32] = bytes
        .try_into()
        .map_err(|_| ReleaseError::InvalidKey("Ed25519 public key must be 32 bytes".to_owned()))?;
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::format_rfc3339_utc;

    fn sample_manifest(version: &str, published: u64, expires: u64) -> ReleaseManifest {
        ReleaseManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            version: version.to_owned(),
            published_at: format_rfc3339_utc(published),
            expires_at: format_rfc3339_utc(expires),
            artifacts: vec![ReleaseArtifact {
                platform: TargetPlatform::Darwin,
                arch: TargetArch::Arm64,
                filename: format!("sigo-{version}-darwin-arm64.tar.gz"),
                format: "tar.gz".to_owned(),
                bytes: 1_048_576,
                sha256: "a".repeat(64),
            }],
        }
    }

    #[test]
    fn sign_and_verify_manifest_round_trip_succeeds() {
        let (keypair, pkcs8) = ReleaseKeyPair::generate().unwrap();
        let reloaded = ReleaseKeyPair::from_pkcs8_base64(&pkcs8).unwrap();
        assert_eq!(
            keypair.public_key_base64url(),
            reloaded.public_key_base64url()
        );
        assert_eq!(reloaded.public_key_base64url().len(), 43);

        let now = 1_800_000_000;
        let manifest = sample_manifest("1.2.3", now - 60, now + 86_400);
        let envelope = sign_manifest(&manifest, &reloaded).unwrap();

        let verified = verify_manifest(
            &envelope,
            &reloaded.public_key_base64url(),
            &VerifyOptions {
                now_unix_secs: Some(now),
                installed_version: Some(SemVer::parse("1.2.2").unwrap()),
            },
        )
        .unwrap();
        assert_eq!(verified, manifest);
    }

    #[test]
    fn verify_rejects_tampered_payload_wrong_key_and_corrupted_signature() {
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let (other_keypair, _) = ReleaseKeyPair::generate().unwrap();
        let now = 1_800_000_000;
        let manifest = sample_manifest("1.2.3", now - 60, now + 86_400);
        let envelope = sign_manifest(&manifest, &keypair).unwrap();

        // Wrong public key.
        let err = verify_manifest(
            &envelope,
            &other_keypair.public_key_base64url(),
            &VerifyOptions {
                now_unix_secs: Some(now),
                installed_version: None,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ReleaseError::InvalidSignature));

        // Tampered payload with original signature.
        let tampered_manifest = sample_manifest("1.2.4", now - 60, now + 86_400);
        let tampered_envelope = SignedManifestEnvelope {
            payload: URL_SAFE_NO_PAD.encode(serde_json::to_vec(&tampered_manifest).unwrap()),
            signature: envelope.signature.clone(),
        };
        let err = verify_manifest(
            &tampered_envelope,
            &keypair.public_key_base64url(),
            &VerifyOptions {
                now_unix_secs: Some(now),
                installed_version: None,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ReleaseError::InvalidSignature));

        // Mutated signature bit.
        let mut sig_bytes = URL_SAFE_NO_PAD
            .decode(envelope.signature.as_bytes())
            .unwrap();
        sig_bytes[0] ^= 0x01;
        let bad_sig_envelope = SignedManifestEnvelope {
            payload: envelope.payload,
            signature: URL_SAFE_NO_PAD.encode(sig_bytes),
        };
        let err = verify_manifest(
            &bad_sig_envelope,
            &keypair.public_key_base64url(),
            &VerifyOptions {
                now_unix_secs: Some(now),
                installed_version: None,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ReleaseError::InvalidSignature));
    }

    #[test]
    fn verify_rejects_expired_manifest_and_downgrade() {
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let published = 1_800_000_000;
        let expires = published + 3_600;
        let manifest = sample_manifest("1.2.3", published, expires);
        let envelope = sign_manifest(&manifest, &keypair).unwrap();

        // Exact expiry boundary fails closed.
        let err = verify_manifest(
            &envelope,
            &keypair.public_key_base64url(),
            &VerifyOptions {
                now_unix_secs: Some(expires),
                installed_version: None,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ReleaseError::ManifestExpired { .. }));

        // Downgrade from 1.2.4 -> 1.2.3 is refused.
        let err = verify_manifest(
            &envelope,
            &keypair.public_key_base64url(),
            &VerifyOptions {
                now_unix_secs: Some(published + 60),
                installed_version: Some(SemVer::parse("1.2.4").unwrap()),
            },
        )
        .unwrap_err();
        assert!(matches!(err, ReleaseError::DowngradeRejected { .. }));
    }

    #[test]
    fn manifest_rejects_duplicate_targets_invalid_versions_and_unsafe_filenames() {
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let now = 1_800_000_000;

        let mut dup = sample_manifest("1.0.0", now, now + 3_600);
        dup.artifacts.push(dup.artifacts[0].clone());
        assert!(matches!(
            sign_manifest(&dup, &keypair),
            Err(ReleaseError::InvalidManifest(_))
        ));

        let bad_ver = sample_manifest("0.0.0", now, now + 3_600);
        assert!(matches!(
            sign_manifest(&bad_ver, &keypair),
            Err(ReleaseError::InvalidVersion(_))
        ));

        let mut bad_name = sample_manifest("1.0.0", now, now + 3_600);
        bad_name.artifacts[0].filename = "../evil.tar.gz".to_owned();
        assert!(matches!(
            sign_manifest(&bad_name, &keypair),
            Err(ReleaseError::InvalidManifest(_))
        ));
    }
}
