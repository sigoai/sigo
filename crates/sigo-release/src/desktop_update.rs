//! Signed NSH Desktop update feed (`latest.json` + `latest.json.sig`) and Sigo-owned signed
//! minimum-version policy (`minimum-version.json`) verification (ADR-0087 section 7).
//!
//! Reuses `sigo-release`'s Ed25519 (`aws-lc-rs`) and SHA-256 primitives so `sigo-native` and
//! release tooling share one cryptographic implementation with zero duplication.

use std::collections::BTreeMap;

use aws_lc_rs::signature::{ED25519, UnparsedPublicKey};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::ReleaseError;
use crate::manifest::{
    MAX_MANIFEST_ARCHIVE_BYTES, MAX_MANIFEST_LIFETIME_SECS, MAX_MANIFEST_PAYLOAD_BYTES,
    ReleaseKeyPair, SemVer, SignedManifestEnvelope,
};
use crate::time::{now_unix_secs, parse_rfc3339_utc};

/// Expected bundle identifier for Sigo's native macOS Desktop app (`apps/desktop/nsh.json`).
pub const NSH_DESKTOP_APP_ID: &str = "sh.sigo.desktop";

/// Canonical `nsh/updater` platform key for Apple Silicon macOS (ADR-0087 section 1).
pub const NSH_MACOS_ARM64_PLATFORM: &str = "macos-aarch64";

/// Signature domain separation prefix matching `nsh-updater` 0.10.1 (`CONTEXT`).
pub const NSH_UPDATER_SIGNATURE_CONTEXT: &[u8] = b"nsh-updater-manifest\0";

/// Schema version for Sigo's signed desktop `minimum-version.json` policy file.
pub const MINIMUM_VERSION_SCHEMA_VERSION: u32 = 1;

/// Maximum serialized `latest.json` byte size accepted from an update feed (64 KiB).
pub const MAX_NSH_MANIFEST_BYTES: usize = 64 * 1024;

/// Single platform archive entry inside an NSH `latest.json` manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NshPlatformAsset {
    /// Archive download URL (absolute or relative to `latest.json`).
    pub url: String,
    /// Lowercase 64-character hex SHA-256 digest of the complete-app update archive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    /// Exact byte size of the complete-app update archive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// Complete-app NSH update manifest (`latest.json`) matching `nsh_updater::Manifest`.
///
/// Sigo forbids `.nshpkg` OTA updates (ADR-0087 section 7): any manifest containing a `package`
/// field is rejected during verification.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NshManifest {
    /// Application bundle identifier (`sh.sigo.desktop`).
    pub id: String,
    /// Release semantic version (`major.minor.patch`).
    pub version: String,
    /// Optional human-readable release notes summary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    /// Optional validated release notes URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_notes_url: Option<String>,
    /// Platform assets keyed by `<os>-<arch>` (Apple Silicon macOS: `macos-aarch64`).
    #[serde(default)]
    pub platforms: BTreeMap<String, NshPlatformAsset>,
    /// Must always remain `None`; Sigo never ships `.nshpkg` OTA packages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package: Option<serde_json::Value>,
}

impl NshManifest {
    /// Validates structural invariants, forbids `.nshpkg` OTA packages, and validates the
    /// `macos-aarch64` asset entry when present.
    pub fn validate(&self, allow_loopback_http: bool) -> Result<SemVer, ReleaseError> {
        if self.id != NSH_DESKTOP_APP_ID {
            return Err(ReleaseError::InvalidManifest(format!(
                "unexpected desktop app id: {}",
                self.id
            )));
        }
        if self.package.is_some() {
            return Err(ReleaseError::InvalidManifest(
                "OTA .nshpkg package updates are forbidden (ADR-0087 section 7)".to_owned(),
            ));
        }
        let semver = SemVer::parse(&self.version)?;
        if let Some(url) = &self.release_notes_url {
            validate_feed_url(url, allow_loopback_http)?;
        }
        for (platform, asset) in &self.platforms {
            if platform != NSH_MACOS_ARM64_PLATFORM {
                return Err(ReleaseError::InvalidManifest(format!(
                    "unsupported desktop platform target in NSH feed: {platform}"
                )));
            }
            validate_asset(asset, allow_loopback_http)?;
        }
        Ok(semver)
    }

    /// Returns the Apple Silicon macOS asset entry, if present.
    pub fn macos_arm64_asset(&self) -> Option<&NshPlatformAsset> {
        self.platforms.get(NSH_MACOS_ARM64_PLATFORM)
    }
}

/// Sigo-owned signed minimum-version policy placed beside `latest.json` on R2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopMinimumVersion {
    /// Policy schema version (`MINIMUM_VERSION_SCHEMA_VERSION`).
    pub schema_version: u32,
    /// Release channel name (e.g. `"stable"`).
    pub channel: String,
    /// Minimum permitted desktop semantic version; older builds must update.
    pub minimum_version: String,
    /// RFC 3339 UTC publication timestamp.
    pub published_at: String,
    /// RFC 3339 UTC expiration timestamp preventing indefinite replay.
    pub expires_at: String,
    /// Validated download page URL shown in the blocking update banner.
    pub download_url: String,
    /// Optional validated release notes URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_notes_url: Option<String>,
    /// Optional short English explanation shown in diagnostics.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl DesktopMinimumVersion {
    /// Validates schema, semantic version, timestamps, and URLs.
    pub fn validate(&self, allow_loopback_http: bool) -> Result<(SemVer, u64, u64), ReleaseError> {
        if self.schema_version != MINIMUM_VERSION_SCHEMA_VERSION {
            return Err(ReleaseError::InvalidManifest(format!(
                "unsupported minimum-version schemaVersion: {}",
                self.schema_version
            )));
        }
        if self.channel.is_empty()
            || !self
                .channel
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(ReleaseError::InvalidManifest(format!(
                "invalid release channel: {}",
                self.channel
            )));
        }
        let min_semver = SemVer::parse(&self.minimum_version)?;
        let published_secs = parse_rfc3339_utc(&self.published_at)?;
        let expires_secs = parse_rfc3339_utc(&self.expires_at)?;
        if expires_secs <= published_secs {
            return Err(ReleaseError::InvalidManifest(
                "minimum-version expiresAt must be strictly after publishedAt".to_owned(),
            ));
        }
        if expires_secs - published_secs > MAX_MANIFEST_LIFETIME_SECS {
            return Err(ReleaseError::InvalidManifest(
                "minimum-version validity lifetime exceeds maximum allowed duration".to_owned(),
            ));
        }
        validate_feed_url(&self.download_url, allow_loopback_http)?;
        if let Some(notes_url) = &self.release_notes_url {
            validate_feed_url(notes_url, allow_loopback_http)?;
        }
        Ok((min_semver, published_secs, expires_secs))
    }
}

/// Options controlling verification of NSH `latest.json` and `minimum-version.json`.
#[derive(Debug, Clone, Default)]
pub struct DesktopVerifyOptions {
    /// Current Unix timestamp in seconds; defaults to system wall clock when `None`.
    pub now_unix_secs: Option<u64>,
    /// Permits `http://127.0.0.1` / `http://localhost` / `http://[::1]` URLs for isolated tests.
    pub allow_loopback_http: bool,
}

/// Computes the lowercase hex SHA-256 digest of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Signs raw `latest.json` bytes with `nsh-updater`'s exact domain-separated Ed25519 signature
/// (`b"nsh-updater-manifest\0" || manifest_bytes`), returning standard base64 (`latest.json.sig`).
pub fn sign_nsh_manifest(manifest_bytes: &[u8], keypair: &ReleaseKeyPair) -> String {
    let mut framed = Vec::with_capacity(NSH_UPDATER_SIGNATURE_CONTEXT.len() + manifest_bytes.len());
    framed.extend_from_slice(NSH_UPDATER_SIGNATURE_CONTEXT);
    framed.extend_from_slice(manifest_bytes);
    STANDARD.encode(keypair.sign_bytes(&framed))
}

/// Verifies `latest.json` against its detached `latest.json.sig` Ed25519 signature and validates
/// the manifest schema (including forbidding `.nshpkg` OTA updates).
pub fn verify_nsh_manifest(
    manifest_bytes: &[u8],
    signature_b64: &str,
    public_key: &str,
    options: &DesktopVerifyOptions,
) -> Result<NshManifest, ReleaseError> {
    if manifest_bytes.is_empty() || manifest_bytes.len() > MAX_NSH_MANIFEST_BYTES {
        return Err(ReleaseError::InvalidEnvelope);
    }
    let pub_key_bytes = decode_ed25519_public_key(public_key)?;
    let sig_bytes = STANDARD
        .decode(signature_b64.trim().as_bytes())
        .map_err(|_| ReleaseError::InvalidSignature)?;
    if sig_bytes.len() != 64 {
        return Err(ReleaseError::InvalidSignature);
    }

    let mut framed = Vec::with_capacity(NSH_UPDATER_SIGNATURE_CONTEXT.len() + manifest_bytes.len());
    framed.extend_from_slice(NSH_UPDATER_SIGNATURE_CONTEXT);
    framed.extend_from_slice(manifest_bytes);

    let verifier = UnparsedPublicKey::new(&ED25519, &pub_key_bytes);
    verifier
        .verify(&framed, &sig_bytes)
        .map_err(|_| ReleaseError::InvalidSignature)?;

    let manifest: NshManifest = serde_json::from_slice(manifest_bytes)
        .map_err(|err| ReleaseError::InvalidManifest(err.to_string()))?;
    manifest.validate(options.allow_loopback_http)?;
    Ok(manifest)
}

/// Signs a validated [`DesktopMinimumVersion`] policy into a [`SignedManifestEnvelope`].
pub fn sign_minimum_version(
    policy: &DesktopMinimumVersion,
    keypair: &ReleaseKeyPair,
) -> Result<SignedManifestEnvelope, ReleaseError> {
    policy.validate(false)?;
    sign_minimum_version_unchecked_urls(policy, keypair)
}

/// Signs a [`DesktopMinimumVersion`] policy allowing loopback HTTP URLs (for local test fixtures).
pub fn sign_minimum_version_with_options(
    policy: &DesktopMinimumVersion,
    keypair: &ReleaseKeyPair,
    allow_loopback_http: bool,
) -> Result<SignedManifestEnvelope, ReleaseError> {
    policy.validate(allow_loopback_http)?;
    sign_minimum_version_unchecked_urls(policy, keypair)
}

fn sign_minimum_version_unchecked_urls(
    policy: &DesktopMinimumVersion,
    keypair: &ReleaseKeyPair,
) -> Result<SignedManifestEnvelope, ReleaseError> {
    let payload_bytes = serde_json::to_vec(policy)
        .map_err(|err| ReleaseError::InvalidManifest(err.to_string()))?;
    if payload_bytes.len() > MAX_MANIFEST_PAYLOAD_BYTES {
        return Err(ReleaseError::InvalidManifest(
            "serialized minimum-version policy exceeds maximum allowed size".to_owned(),
        ));
    }
    let signature = keypair.sign_bytes(&payload_bytes);
    Ok(SignedManifestEnvelope {
        payload: URL_SAFE_NO_PAD.encode(&payload_bytes),
        signature: URL_SAFE_NO_PAD.encode(signature),
    })
}

/// Verifies a signed `minimum-version.json` [`SignedManifestEnvelope`] against the pinned Ed25519
/// public key, validating signature, schema, expiry timestamp, and URLs.
pub fn verify_minimum_version(
    envelope: &SignedManifestEnvelope,
    public_key: &str,
    options: &DesktopVerifyOptions,
) -> Result<DesktopMinimumVersion, ReleaseError> {
    let pub_key_bytes = decode_ed25519_public_key(public_key)?;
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

    let policy: DesktopMinimumVersion = serde_json::from_slice(&payload_bytes)
        .map_err(|err| ReleaseError::InvalidManifest(err.to_string()))?;
    let (_min_ver, _published_secs, expires_secs) = policy.validate(options.allow_loopback_http)?;

    let now = options.now_unix_secs.unwrap_or_else(now_unix_secs);
    if now >= expires_secs {
        return Err(ReleaseError::ManifestExpired {
            expires_at: policy.expires_at,
        });
    }

    Ok(policy)
}

/// Decodes a 32-byte raw Ed25519 public key in either 43-char base64url (`sigo-release` pin)
/// or 44-char standard base64 (`nsh keygen` / `nsh/updater` format).
pub fn decode_ed25519_public_key(raw: &str) -> Result<[u8; 32], ReleaseError> {
    let trimmed = raw.trim();
    let bytes = if trimmed.len() == 43 {
        URL_SAFE_NO_PAD
            .decode(trimmed.as_bytes())
            .map_err(|_| ReleaseError::InvalidKey("invalid base64url Ed25519 public key".into()))?
    } else if trimmed.len() == 44 {
        STANDARD
            .decode(trimmed.as_bytes())
            .map_err(|_| ReleaseError::InvalidKey("invalid base64 Ed25519 public key".into()))?
    } else {
        return Err(ReleaseError::InvalidKey(
            "Ed25519 public key must be 43 base64url or 44 base64 characters".to_owned(),
        ));
    };
    bytes
        .try_into()
        .map_err(|_| ReleaseError::InvalidKey("Ed25519 public key must be 32 bytes".to_owned()))
}

fn validate_asset(asset: &NshPlatformAsset, allow_loopback_http: bool) -> Result<(), ReleaseError> {
    if asset.url.trim().is_empty() {
        return Err(ReleaseError::InvalidManifest(
            "platform asset url must not be empty".to_owned(),
        ));
    }
    if asset.url.ends_with(".nshpkg") {
        return Err(ReleaseError::InvalidManifest(
            "platform asset must be a complete-app archive, never .nshpkg".to_owned(),
        ));
    }
    if asset.url.contains("://") {
        validate_feed_url(&asset.url, allow_loopback_http)?;
    } else if asset.url.starts_with("//") || asset.url.contains("..") {
        return Err(ReleaseError::InvalidManifest(format!(
            "unsafe relative asset url: {}",
            asset.url
        )));
    }
    if let Some(sha) = &asset.sha256
        && (sha.len() != 64 || !sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
    {
        return Err(ReleaseError::InvalidManifest(format!(
            "invalid asset sha256 hex digest: {sha}"
        )));
    }
    if let Some(size) = asset.size
        && (size == 0 || size > MAX_MANIFEST_ARCHIVE_BYTES)
    {
        return Err(ReleaseError::InvalidManifest(format!(
            "asset size out of range: {size}"
        )));
    }
    Ok(())
}

fn validate_feed_url(raw: &str, allow_loopback_http: bool) -> Result<(), ReleaseError> {
    let trimmed = raw.trim();
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return Err(ReleaseError::InvalidManifest(format!(
            "URL must include scheme: {trimmed}"
        )));
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return Err(ReleaseError::InvalidManifest(format!(
            "URL authority is invalid or carries credentials: {trimmed}"
        )));
    }
    if scheme.eq_ignore_ascii_case("https") {
        return Ok(());
    }
    if allow_loopback_http && scheme.eq_ignore_ascii_case("http") {
        let host = if authority.starts_with('[') {
            authority
                .split_once(']')
                .map(|(h, _)| format!("{h}]"))
                .unwrap_or_default()
        } else {
            authority
                .split_once(':')
                .map(|(h, _)| h.to_owned())
                .unwrap_or_else(|| authority.to_owned())
        };
        if matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]") {
            return Ok(());
        }
    }
    Err(ReleaseError::InvalidManifest(format!(
        "URL must use https://: {trimmed}"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::format_rfc3339_utc;

    fn sample_nsh_manifest(version: &str) -> NshManifest {
        let mut platforms = BTreeMap::new();
        platforms.insert(
            NSH_MACOS_ARM64_PLATFORM.to_owned(),
            NshPlatformAsset {
                url: format!("releases/v{version}/Sigo-{version}-macos-aarch64.tar.gz"),
                sha256: Some("a".repeat(64)),
                size: Some(42_000_000),
            },
        );
        NshManifest {
            id: NSH_DESKTOP_APP_ID.to_owned(),
            version: version.to_owned(),
            notes: Some("Performance and reliability improvements.".to_owned()),
            release_notes_url: Some(format!(
                "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v{version}"
            )),
            platforms,
            package: None,
        }
    }

    fn sample_min_version(
        min_ver: &str,
        published: u64,
        expires: u64,
    ) -> DesktopMinimumVersion {
        DesktopMinimumVersion {
            schema_version: MINIMUM_VERSION_SCHEMA_VERSION,
            channel: "stable".to_owned(),
            minimum_version: min_ver.to_owned(),
            published_at: format_rfc3339_utc(published),
            expires_at: format_rfc3339_utc(expires),
            download_url: format!(
                "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v{min_ver}"
            ),
            release_notes_url: Some(format!(
                "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v{min_ver}"
            )),
            reason: Some("Security update required.".to_owned()),
        }
    }

    #[test]
    fn sign_and_verify_nsh_manifest_supports_both_base64_and_base64url_keys() {
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let manifest = sample_nsh_manifest("0.2.0");
        let bytes = serde_json::to_vec_pretty(&manifest).unwrap();
        let sig = sign_nsh_manifest(&bytes, &keypair);

        let verified_url = verify_nsh_manifest(
            &bytes,
            &sig,
            &keypair.public_key_base64url(),
            &DesktopVerifyOptions::default(),
        )
        .unwrap();
        assert_eq!(verified_url, manifest);

        let verified_std = verify_nsh_manifest(
            &bytes,
            &sig,
            &keypair.public_key_base64(),
            &DesktopVerifyOptions::default(),
        )
        .unwrap();
        assert_eq!(verified_std, manifest);
    }

    #[test]
    fn verify_nsh_manifest_rejects_tampering_wrong_key_and_nshpkg_ota() {
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let (other, _) = ReleaseKeyPair::generate().unwrap();
        let manifest = sample_nsh_manifest("0.2.0");
        let bytes = serde_json::to_vec(&manifest).unwrap();
        let sig = sign_nsh_manifest(&bytes, &keypair);

        // Wrong key rejected.
        assert!(matches!(
            verify_nsh_manifest(
                &bytes,
                &sig,
                &other.public_key_base64url(),
                &DesktopVerifyOptions::default(),
            ),
            Err(ReleaseError::InvalidSignature)
        ));

        // Tampered manifest bytes rejected.
        let mut tampered = bytes.clone();
        tampered.push(b' ');
        assert!(matches!(
            verify_nsh_manifest(
                &tampered,
                &sig,
                &keypair.public_key_base64url(),
                &DesktopVerifyOptions::default(),
            ),
            Err(ReleaseError::InvalidSignature)
        ));

        // Signed manifest attempting OTA `.nshpkg` package is rejected (ADR-0087 section 7).
        let mut ota_manifest = sample_nsh_manifest("0.2.0");
        ota_manifest.package = Some(serde_json::json!({
            "version": "0.2.0",
            "build": 2,
            "url": "Sigo.nshpkg",
            "sha256": "b".repeat(64)
        }));
        let ota_bytes = serde_json::to_vec(&ota_manifest).unwrap();
        let ota_sig = sign_nsh_manifest(&ota_bytes, &keypair);
        assert!(matches!(
            verify_nsh_manifest(
                &ota_bytes,
                &ota_sig,
                &keypair.public_key_base64url(),
                &DesktopVerifyOptions::default(),
            ),
            Err(ReleaseError::InvalidManifest(_))
        ));

        // Unsupported Intel target rejected (Apple Silicon arm64 only).
        let mut intel_manifest = sample_nsh_manifest("0.2.0");
        intel_manifest.platforms.insert(
            "macos-x86_64".to_owned(),
            NshPlatformAsset {
                url: "releases/v0.2.0/Sigo-0.2.0-macos-x86_64.tar.gz".to_owned(),
                sha256: Some("a".repeat(64)),
                size: Some(1024),
            },
        );
        let intel_bytes = serde_json::to_vec(&intel_manifest).unwrap();
        let intel_sig = sign_nsh_manifest(&intel_bytes, &keypair);
        assert!(matches!(
            verify_nsh_manifest(
                &intel_bytes,
                &intel_sig,
                &keypair.public_key_base64url(),
                &DesktopVerifyOptions::default(),
            ),
            Err(ReleaseError::InvalidManifest(_))
        ));
    }

    #[test]
    fn sign_and_verify_minimum_version_enforces_signature_expiry_and_https() {
        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let (other, _) = ReleaseKeyPair::generate().unwrap();
        let now = 1_800_000_000;
        let policy = sample_min_version("0.2.0", now - 60, now + 86_400);
        let envelope = sign_minimum_version(&policy, &keypair).unwrap();

        let verified = verify_minimum_version(
            &envelope,
            &keypair.public_key_base64url(),
            &DesktopVerifyOptions {
                now_unix_secs: Some(now),
                allow_loopback_http: false,
            },
        )
        .unwrap();
        assert_eq!(verified, policy);

        // Wrong key rejected.
        assert!(matches!(
            verify_minimum_version(
                &envelope,
                &other.public_key_base64url(),
                &DesktopVerifyOptions {
                    now_unix_secs: Some(now),
                    allow_loopback_http: false,
                },
            ),
            Err(ReleaseError::InvalidSignature)
        ));

        // Expired policy rejected.
        assert!(matches!(
            verify_minimum_version(
                &envelope,
                &keypair.public_key_base64url(),
                &DesktopVerifyOptions {
                    now_unix_secs: Some(now + 86_400),
                    allow_loopback_http: false,
                },
            ),
            Err(ReleaseError::ManifestExpired { .. })
        ));

        // Plain HTTP download URL rejected in production mode.
        let mut http_policy = sample_min_version("0.2.0", now - 60, now + 86_400);
        http_policy.download_url = "http://updates.sigo.sh/download".to_owned();
        assert!(matches!(
            sign_minimum_version(&http_policy, &keypair),
            Err(ReleaseError::InvalidManifest(_))
        ));
    }
}
