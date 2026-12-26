//! Cryptography, vault encryption, sealed webhook unsealing (X25519 + HKDF-SHA-256 + AES-256-GCM),
//! HMAC-SHA-256 verification, and webhook URL/dedup helpers matching `@sigo/routines` and
//! `@sigo/cloud-environments/contract` (`sealed-box.ts` & `vault.ts`).

use sigo_types::id::{WebhookDeliveryId, WebhookRouteId};

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;
use std::{fs, io};

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::agreement::{PrivateKey, UnparsedPublicKey, X25519, agree};
use aws_lc_rs::hkdf::{HKDF_SHA256, KeyType, Salt};
use aws_lc_rs::hmac;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_store::{StoreError, enforce_private_file_mode, ensure_private_dir};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::secret::{SecretBytes, SecretKey32, SecretString};
use thiserror::Error;
use url::Url;
use zeroize::Zeroizing;

/// Failure in the Routine vault, webhook key generation, or sealed webhook box handling.
#[derive(Debug, Error)]
pub enum RoutineCryptoError {
    #[error("{action}: {source}")]
    Permissions {
        action: &'static str,
        source: StoreError,
    },

    #[error("{action} routines-vault.key: {source}")]
    KeyFile {
        action: &'static str,
        source: io::Error,
    },

    #[error("{action}: {source}")]
    Json {
        action: &'static str,
        source: serde_json::Error,
    },

    /// Key, envelope, or sealed box material is malformed or fails authentication.
    #[error("{0}")]
    Invalid(&'static str),

    /// The cryptography library could not generate, derive, or seal.
    #[error("{0}")]
    Operation(&'static str),
}

impl IntoDomainError for RoutineCryptoError {
    fn into_domain_error(self) -> DomainError {
        // RPC clients receive these failures without a domain code.
        DomainError::new(ErrorKind::Internal, "", self.to_string())
    }
}

const VAULT_KEY_FILENAME: &str = "routines-vault.key";

const DEFAULT_HMAC_HEADERS: &[&str] = &[
    "x-hub-signature-256",
    "x-sigo-signature-256",
    "x-signature-256",
    "x-webhook-signature",
];

const DEDUP_HEADERS: &[&str] = &[
    "x-github-delivery",
    "x-webhook-id",
    "x-sigo-delivery-id",
    "idempotency-key",
    "x-request-id",
];

#[derive(Debug, Serialize, Deserialize)]
struct EncryptedVaultEnvelope {
    v: u32,
    iv: String,
    tag: String,
    ct: String,
}

/// Environment-local AES-256-GCM vault encrypting webhook X25519 private keys and optional HMAC
/// secrets at rest inside `bots.sqlite` (`routines-vault.key`, `0600`).
#[derive(Clone, Debug)]
pub(crate) struct RoutineVault {
    master_key: SecretKey32,
}

impl RoutineVault {
    /// Loads or creates `<state_dir>/routines-vault.key` (`0600`).
    pub(crate) fn load_or_create(state_dir: &Path) -> Result<Self, RoutineCryptoError> {
        ensure_private_dir(state_dir).map_err(|source| RoutineCryptoError::Permissions {
            action: "create state dir",
            source,
        })?;
        let key_path = state_dir.join(VAULT_KEY_FILENAME);
        if key_path.exists() {
            let raw = fs::read(&key_path).map(Zeroizing::new).map_err(|source| {
                RoutineCryptoError::KeyFile {
                    action: "read",
                    source,
                }
            })?;
            if let Ok(master_key) = SecretKey32::try_from(raw.as_slice()) {
                return Ok(Self { master_key });
            }
            if let Ok(text) = std::str::from_utf8(&raw)
                && let Ok(decoded) = URL_SAFE_NO_PAD.decode(text.trim()).map(Zeroizing::new)
                && let Ok(master_key) = SecretKey32::try_from(decoded.as_slice())
            {
                return Ok(Self { master_key });
            }
            return Err(RoutineCryptoError::Invalid(
                "Corrupted routines-vault.key length.",
            ));
        }
        let rng = SystemRandom::new();
        let master_key = SecretKey32::try_init(|key| {
            rng.fill(key)
                .map_err(|_| RoutineCryptoError::Operation("failed to generate routine vault key"))
        })?;
        fs::write(&key_path, master_key.expose_secret()).map_err(|source| {
            RoutineCryptoError::KeyFile {
                action: "write",
                source,
            }
        })?;
        enforce_private_file_mode(&key_path).map_err(|source| RoutineCryptoError::Permissions {
            action: "chmod routines-vault.key",
            source,
        })?;
        Ok(Self { master_key })
    }

    pub(crate) fn encrypt(&self, plaintext: &str) -> Result<String, RoutineCryptoError> {
        let rng = SystemRandom::new();
        let mut iv = [0u8; 12];
        rng.fill(&mut iv)
            .map_err(|_| RoutineCryptoError::Operation("failed to generate vault IV"))?;

        let unbound = UnboundKey::new(&AES_256_GCM, self.master_key.expose_secret())
            .map_err(|_| RoutineCryptoError::Invalid("invalid vault AES key"))?;
        let key = LessSafeKey::new(unbound);
        let mut buf = plaintext.as_bytes().to_vec();
        let tag = key
            .seal_in_place_separate_tag(Nonce::assume_unique_for_key(iv), Aad::empty(), &mut buf)
            .map_err(|_| RoutineCryptoError::Operation("vault AES-GCM seal failed"))?;

        let envelope = EncryptedVaultEnvelope {
            v: 1,
            iv: URL_SAFE_NO_PAD.encode(iv),
            tag: URL_SAFE_NO_PAD.encode(tag.as_ref()),
            ct: URL_SAFE_NO_PAD.encode(&buf),
        };
        serde_json::to_string(&envelope).map_err(|source| RoutineCryptoError::Json {
            action: "encode vault envelope",
            source,
        })
    }

    pub(crate) fn decrypt(&self, envelope_json: &str) -> Result<SecretString, RoutineCryptoError> {
        let envelope: EncryptedVaultEnvelope =
            serde_json::from_str(envelope_json).map_err(|source| RoutineCryptoError::Json {
                action: "parse vault envelope",
                source,
            })?;
        if envelope.v != 1 {
            return Err(RoutineCryptoError::Invalid(
                "unsupported vault envelope version",
            ));
        }
        let iv_bytes = URL_SAFE_NO_PAD
            .decode(&envelope.iv)
            .map_err(|_| RoutineCryptoError::Invalid("invalid vault IV"))?;
        let iv: [u8; 12] = iv_bytes
            .try_into()
            .map_err(|_| RoutineCryptoError::Invalid("vault IV must be 12 bytes"))?;
        let tag_bytes = URL_SAFE_NO_PAD
            .decode(&envelope.tag)
            .map_err(|_| RoutineCryptoError::Invalid("invalid vault tag"))?;
        if tag_bytes.len() != 16 {
            return Err(RoutineCryptoError::Invalid("vault tag must be 16 bytes"));
        }
        let mut ct = URL_SAFE_NO_PAD
            .decode(&envelope.ct)
            .map(Zeroizing::new)
            .map_err(|_| RoutineCryptoError::Invalid("invalid vault ciphertext"))?;
        ct.extend_from_slice(&tag_bytes);

        let unbound = UnboundKey::new(&AES_256_GCM, self.master_key.expose_secret())
            .map_err(|_| RoutineCryptoError::Invalid("invalid vault AES key"))?;
        let key = LessSafeKey::new(unbound);
        let plain = key
            .open_in_place(
                Nonce::assume_unique_for_key(iv),
                Aad::empty(),
                ct.as_mut_slice(),
            )
            .map_err(|_| RoutineCryptoError::Invalid("vault AES-GCM open failed"))?;
        std::str::from_utf8(plain)
            .map(|text| SecretString::new(text.to_owned()))
            .map_err(|_| RoutineCryptoError::Invalid("vault plaintext is not valid UTF-8"))
    }
}

/// Generated X25519 + token material for a newly created or rotated Webhook endpoint.
#[derive(Debug, Clone)]
pub struct GeneratedWebhookCrypto {
    pub raw_token: SecretString,
    pub token_hash: String,
    pub ingress_public_key: String,
    pub ingress_private_key_pkcs8_b64: SecretString,
}

/// RFC 8410 PKCS#8 v1 DER prefix for a 32-byte X25519 private key (OID 1.3.101.110),
/// matching Node WebCrypto `crypto.subtle.exportKey("pkcs8", x25519PrivateKey)`.
const X25519_PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
];

fn encode_x25519_pkcs8(raw_private_key: &[u8; 32]) -> Zeroizing<[u8; 48]> {
    let mut der = Zeroizing::new([0u8; 48]);
    for (slot, &byte) in der
        .iter_mut()
        .zip(X25519_PKCS8_PREFIX.iter().chain(raw_private_key))
    {
        *slot = byte;
    }
    der
}

fn import_x25519_private_key(pkcs8_der: &[u8]) -> Result<PrivateKey, RoutineCryptoError> {
    if pkcs8_der.len() == 48
        && let Some((&prefix, raw_private_key)) = pkcs8_der.split_first_chunk::<16>()
        && prefix == X25519_PKCS8_PREFIX
    {
        return PrivateKey::from_private_key(&X25519, raw_private_key)
            .map_err(|_| RoutineCryptoError::Invalid("invalid X25519 raw key in PKCS#8"));
    }
    if pkcs8_der.len() == 32 {
        return PrivateKey::from_private_key(&X25519, pkcs8_der)
            .map_err(|_| RoutineCryptoError::Invalid("invalid raw 32-byte X25519 key"));
    }
    PrivateKey::from_private_key_der(&X25519, pkcs8_der)
        .map_err(|_| RoutineCryptoError::Invalid("invalid X25519 PKCS#8 private key"))
}

/// Generates a fresh `wh_<32-char>` token, its SHA-256 hex digest, and a reusable X25519 key pair.
pub fn generate_webhook_crypto_material() -> Result<GeneratedWebhookCrypto, RoutineCryptoError> {
    let rng = SystemRandom::new();
    let mut token_bytes = Zeroizing::new([0u8; 24]);
    rng.fill(token_bytes.as_mut_slice())
        .map_err(|_| RoutineCryptoError::Operation("failed to generate webhook token"))?;
    let raw_token = SecretString::new(format!(
        "wh_{}",
        URL_SAFE_NO_PAD.encode(token_bytes.as_slice())
    ));
    let token_hash = sha256_hex(raw_token.expose_secret().as_bytes());

    let raw_private = SecretKey32::try_init(|key| {
        rng.fill(key)
            .map_err(|_| RoutineCryptoError::Operation("failed to generate X25519 private key"))
    })?;
    let private_key = PrivateKey::from_private_key(&X25519, raw_private.expose_secret())
        .map_err(|_| RoutineCryptoError::Operation("X25519 keygen failed"))?;
    let public_key = private_key
        .compute_public_key()
        .map_err(|_| RoutineCryptoError::Operation("X25519 compute_public_key failed"))?;
    let pkcs8 = encode_x25519_pkcs8(raw_private.expose_secret());

    Ok(GeneratedWebhookCrypto {
        raw_token,
        token_hash,
        ingress_public_key: URL_SAFE_NO_PAD.encode(public_key.as_ref()),
        ingress_private_key_pkcs8_b64: SecretString::new(BASE64_STD.encode(pkcs8.as_slice())),
    })
}

/// Sealed box wire shape matching `SealedWebhookBox` in `@sigo/cloud-environments/contract`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SealedBoxWire {
    pub version: u32,
    pub epk: String,
    pub ciphertext: String,
}

/// Plaintext webhook envelope decrypted from a `SealedBoxWire`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookPlaintextEnvelope {
    pub method: String,
    pub path: String,
    pub query: String,
    pub headers: BTreeMap<String, String>,
    pub body_base64: String,
    pub received_at: i64,
}

struct DerivedLen(usize);

impl KeyType for DerivedLen {
    fn len(&self) -> usize {
        self.0
    }
}

struct BoxKeyMaterial {
    aes_key: SecretKey32,
    iv: [u8; 12],
    aad: Vec<u8>,
}

fn derive_box_key_iv_aad(
    shared_secret: &[u8],
    ephemeral_public: &[u8],
    recipient_public: &[u8],
    route_id: &WebhookRouteId,
) -> Result<BoxKeyMaterial, RoutineCryptoError> {
    let mut salt_bytes = Vec::with_capacity(64);
    salt_bytes.extend_from_slice(ephemeral_public);
    salt_bytes.extend_from_slice(recipient_public);

    let mut info = Vec::with_capacity(32 + route_id.as_str().len());
    info.extend_from_slice(b"Sigo webhook sealed-box v1\0");
    info.extend_from_slice(route_id.as_str().as_bytes());

    let prk = Salt::new(HKDF_SHA256, &salt_bytes).extract(shared_secret);
    let info_slices = [info.as_slice()];
    let okm = prk
        .expand(&info_slices, DerivedLen(44))
        .map_err(|_| RoutineCryptoError::Operation("HKDF expand failed"))?;
    let mut derived = Zeroizing::new([0u8; 44]);
    okm.fill(derived.as_mut_slice())
        .map_err(|_| RoutineCryptoError::Operation("HKDF fill failed"))?;

    let wrong_length = || RoutineCryptoError::Operation("HKDF output has the wrong length");
    let (aes_bytes, iv_bytes) = derived.split_first_chunk::<32>().ok_or_else(wrong_length)?;
    let aes_key = SecretKey32::try_from(aes_bytes.as_slice()).map_err(|_| wrong_length())?;
    let iv: [u8; 12] = iv_bytes.try_into().map_err(|_| wrong_length())?;

    let mut aad = Vec::with_capacity(1 + 32 + 32 + route_id.as_str().len());
    aad.push(1u8);
    aad.extend_from_slice(ephemeral_public);
    aad.extend_from_slice(recipient_public);
    aad.extend_from_slice(route_id.as_str().as_bytes());

    Ok(BoxKeyMaterial { aes_key, iv, aad })
}

/// Unseals a webhook box using the endpoint's X25519 PKCS#8 private key, matching `openWebhookPayload`
/// in `contexts/cloud-environments/src/domain/sealed-box.ts` byte-for-byte.
pub(crate) fn open_webhook_payload(
    private_key_pkcs8_b64: &str,
    ingress_public_key: &str,
    route_id: &WebhookRouteId,
    sealed_box: &SealedBoxWire,
) -> Result<WebhookPlaintextEnvelope, RoutineCryptoError> {
    if sealed_box.version != 1 {
        return Err(RoutineCryptoError::Invalid(
            "unsupported sealed webhook box version",
        ));
    }
    let pkcs8_der = BASE64_STD
        .decode(private_key_pkcs8_b64)
        .map(SecretBytes::new)
        .map_err(|_| RoutineCryptoError::Invalid("invalid X25519 PKCS#8 base64"))?;
    let private_key = import_x25519_private_key(pkcs8_der.expose_secret())?;

    let epk_bytes = URL_SAFE_NO_PAD
        .decode(&sealed_box.epk)
        .map_err(|_| RoutineCryptoError::Invalid("invalid ephemeral public key"))?;
    let recipient_bytes = URL_SAFE_NO_PAD
        .decode(ingress_public_key)
        .map_err(|_| RoutineCryptoError::Invalid("invalid recipient public key"))?;
    if epk_bytes.len() != 32 || recipient_bytes.len() != 32 {
        return Err(RoutineCryptoError::Invalid(
            "invalid X25519 key length in sealed webhook box",
        ));
    }

    let peer_pub = UnparsedPublicKey::new(&X25519, &epk_bytes);
    let shared_secret = agree(
        &private_key,
        peer_pub,
        RoutineCryptoError::Operation("X25519 key agreement failed"),
        |secret| Ok(SecretBytes::new(secret.to_vec())),
    )?;

    let material = derive_box_key_iv_aad(
        shared_secret.expose_secret(),
        &epk_bytes,
        &recipient_bytes,
        route_id,
    )?;

    let mut ciphertext = URL_SAFE_NO_PAD
        .decode(&sealed_box.ciphertext)
        .map_err(|_| RoutineCryptoError::Invalid("invalid sealed box ciphertext"))?;
    let unbound = UnboundKey::new(&AES_256_GCM, material.aes_key.expose_secret())
        .map_err(|_| RoutineCryptoError::Invalid("invalid AES-GCM key"))?;
    let key = LessSafeKey::new(unbound);
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(material.iv),
            Aad::from(&material.aad),
            &mut ciphertext,
        )
        .map_err(|_| RoutineCryptoError::Invalid("sealed box decryption failed"))?;

    let envelope: WebhookPlaintextEnvelope =
        serde_json::from_slice(plaintext).map_err(|source| RoutineCryptoError::Json {
            action: "invalid webhook plaintext envelope",
            source,
        })?;
    if envelope.method.is_empty()
        || envelope.method.len() > 16
        || envelope.path.is_empty()
        || envelope.path.len() > 512
        || envelope.query.len() > 4096
        || envelope.received_at < 0
    {
        return Err(RoutineCryptoError::Invalid(
            "invalid webhook plaintext envelope fields",
        ));
    }
    Ok(envelope)
}

/// Seals a `WebhookPlaintextEnvelope` for a recipient X25519 `ingress_public_key` and `route_id`.
pub fn seal_webhook_payload(
    ingress_public_key: &str,
    route_id: &WebhookRouteId,
    payload: &WebhookPlaintextEnvelope,
) -> Result<SealedBoxWire, RoutineCryptoError> {
    let recipient_bytes = URL_SAFE_NO_PAD
        .decode(ingress_public_key)
        .map_err(|_| RoutineCryptoError::Invalid("invalid recipient public key"))?;
    if recipient_bytes.len() != 32 {
        return Err(RoutineCryptoError::Invalid(
            "recipient X25519 key must be 32 bytes",
        ));
    }
    let ephemeral = PrivateKey::generate(&X25519)
        .map_err(|_| RoutineCryptoError::Operation("X25519 ephemeral keygen failed"))?;
    let epk = ephemeral
        .compute_public_key()
        .map_err(|_| RoutineCryptoError::Operation("ephemeral public key failed"))?;
    let peer_pub = UnparsedPublicKey::new(&X25519, &recipient_bytes);
    let shared_secret = agree(
        &ephemeral,
        peer_pub,
        RoutineCryptoError::Operation("X25519 key agreement failed"),
        |secret| Ok(SecretBytes::new(secret.to_vec())),
    )?;

    let material = derive_box_key_iv_aad(
        shared_secret.expose_secret(),
        epk.as_ref(),
        &recipient_bytes,
        route_id,
    )?;

    let mut buf = serde_json::to_vec(payload).map_err(|source| RoutineCryptoError::Json {
        action: "encode payload",
        source,
    })?;
    let unbound = UnboundKey::new(&AES_256_GCM, material.aes_key.expose_secret())
        .map_err(|_| RoutineCryptoError::Invalid("invalid AES-GCM key"))?;
    let key = LessSafeKey::new(unbound);
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(material.iv),
        Aad::from(&material.aad),
        &mut buf,
    )
    .map_err(|_| RoutineCryptoError::Operation("AES-GCM seal failed"))?;

    Ok(SealedBoxWire {
        version: 1,
        epk: URL_SAFE_NO_PAD.encode(epk.as_ref()),
        ciphertext: URL_SAFE_NO_PAD.encode(&buf),
    })
}

fn lookup_header_ci<'a>(headers: &'a BTreeMap<String, String>, name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

/// Verifies an inbound webhook HMAC-SHA256 signature in constant time (fail-closed).
pub(crate) fn verify_webhook_hmac(
    raw_body: &[u8],
    headers: &BTreeMap<String, String>,
    secret: &str,
    header_name: Option<&str>,
) -> Result<(), &'static str> {
    let provided = match header_name {
        Some(name) if !name.is_empty() => lookup_header_ci(headers, name),
        _ => DEFAULT_HMAC_HEADERS
            .iter()
            .find_map(|candidate| lookup_header_ci(headers, candidate)),
    };
    let Some(raw_header) = provided else {
        return Err("missing_hmac_header");
    };
    let trimmed = raw_header.trim();
    // The sender controls this header, so it can hold a character that spans byte 7.
    let hex_candidate = match trimmed.split_at_checked(7) {
        Some((prefix, digest)) if prefix.eq_ignore_ascii_case("sha256=") => digest.trim(),
        _ => trimmed,
    };
    if hex_candidate.len() != 64 || !hex_candidate.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("malformed_hmac_signature");
    }
    let provided_bytes = decode_hex_32(hex_candidate).ok_or("malformed_hmac_signature")?;
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    hmac::verify(&key, raw_body, &provided_bytes).map_err(|_| "invalid_hmac_signature")
}

/// Derives a deterministic deduplication key for an inbound webhook delivery matching TS
/// `extractWebhookDedupKey`.
pub(crate) fn extract_webhook_dedup_key(
    delivery_id: &WebhookDeliveryId,
    headers: &BTreeMap<String, String>,
    raw_body: &[u8],
) -> String {
    for &name in DEDUP_HEADERS {
        if let Some(val) = lookup_header_ci(headers, name).map(str::trim)
            && !val.is_empty()
            && val.len() <= 256
        {
            return format!("{name}:{val}");
        }
    }
    let trimmed_id = delivery_id.as_str().trim();
    if !trimmed_id.is_empty() {
        return format!("delivery:{trimmed_id}");
    }
    format!("body:{}", sha256_hex(raw_body))
}

/// Builds the public `hooks.<service>` origin matching TS `buildWebhookHooksOrigin`.
pub(crate) fn build_webhook_hooks_origin(service_origin: Option<&str>) -> String {
    let Some(raw) = service_origin.map(str::trim).filter(|s| !s.is_empty()) else {
        return "https://hooks.sigo.sh".to_owned();
    };
    let Ok(url) = Url::parse(raw) else {
        return "https://hooks.sigo.sh".to_owned();
    };
    let Some(host) = url.host_str() else {
        return "https://hooks.sigo.sh".to_owned();
    };
    let origin = url.origin().ascii_serialization();
    if host == "127.0.0.1" || host == "localhost" || host.starts_with("hooks.") {
        return origin;
    }
    let host_with_port = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    };
    let base_host = host_with_port
        .strip_prefix("relay.")
        .or_else(|| host_with_port.strip_prefix("api."))
        .unwrap_or(&host_with_port);
    format!("{}://hooks.{base_host}", url.scheme())
}

pub(crate) fn build_webhook_ingress_url(origin: &str, raw_token: &str) -> String {
    let base = origin.strip_suffix('/').unwrap_or(origin);
    format!("{base}/wh/{raw_token}")
}

pub(crate) fn build_masked_webhook_url(origin: &str) -> String {
    let base = origin.strip_suffix('/').unwrap_or(origin);
    format!("{base}/wh/••••••••")
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn is_url_char(b: u8) -> bool {
    !b.is_ascii_whitespace() && !matches!(b, b'"' | b'\'' | b'<' | b'>')
}

/// Scrubs accidentally pasted webhook URLs, `/wh/<token>` paths, or raw `wh_*` tokens from chat
/// text so secrets are never echoed in Bot conversations or sent to an LLM.
pub fn scrub_webhook_tokens(text: &str) -> (String, usize) {
    let mut redacted = 0usize;

    // Pass 1: full http(s)://.../wh/<token{12,}>
    let mut pass1 = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let here = bytes.get(i..).unwrap_or_default();
        let is_scheme = (here.starts_with(b"https://") || here.starts_with(b"http://"))
            && previous_byte(bytes, i).is_none_or(|b| !b.is_ascii_alphanumeric());
        if is_scheme {
            let end = i + here.iter().take_while(|&&b| is_url_char(b)).count();
            let slice = &text[i..end];
            if let Some(wh_pos) = slice.find("/wh/") {
                let tok_start = wh_pos + 4;
                let tok_len = slice
                    .as_bytes()
                    .get(tok_start..)
                    .unwrap_or_default()
                    .iter()
                    .take_while(|&&b| is_token_char(b))
                    .count();
                if tok_len >= 12 {
                    pass1.push_str("[redacted webhook URL]");
                    let rest = &slice[tok_start + tok_len..];
                    pass1.push_str(rest);
                    redacted += 1;
                    i = end;
                    continue;
                }
            }
        }
        let Some(ch) = text[i..].chars().next() else {
            break;
        };
        pass1.push(ch);
        i += ch.len_utf8();
    }

    // Pass 2: bare /wh/<token{12,}> after start/whitespace/quote/backtick/paren
    let mut pass2 = String::with_capacity(pass1.len());
    let bytes2 = pass1.as_bytes();
    let mut j = 0;
    while j < bytes2.len() {
        let valid_prev = previous_byte(bytes2, j)
            .is_none_or(|b| b.is_ascii_whitespace() || matches!(b, b'"' | b'\'' | b'`' | b'('));
        if let Some(after) = bytes2.get(j..).and_then(|here| here.strip_prefix(b"/wh/"))
            && valid_prev
        {
            let tok_len = after.iter().take_while(|&&b| is_token_char(b)).count();
            if tok_len >= 12 {
                pass2.push_str("[redacted webhook path]");
                redacted += 1;
                j += 4 + tok_len;
                continue;
            }
        }
        let Some(ch) = pass1[j..].chars().next() else {
            break;
        };
        pass2.push(ch);
        j += ch.len_utf8();
    }

    // Pass 3: raw wh_<token{16,}>
    let mut pass3 = String::with_capacity(pass2.len());
    let bytes3 = pass2.as_bytes();
    let mut k = 0;
    while k < bytes3.len() {
        let is_word_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        let word_start = previous_byte(bytes3, k).is_none_or(|b| !is_word_byte(b));
        if let Some(after) = bytes3.get(k..).and_then(|here| here.strip_prefix(b"wh_"))
            && word_start
        {
            let tok_len = after.iter().take_while(|&&b| is_token_char(b)).count();
            let end = k + 3 + tok_len;
            let word_end = bytes3.get(end).is_none_or(|&b| !is_word_byte(b));
            if tok_len >= 16 && word_end {
                pass3.push_str("[redacted webhook token]");
                redacted += 1;
                k = end;
                continue;
            }
        }
        let Some(ch) = pass2[k..].chars().next() else {
            break;
        };
        pass3.push(ch);
        k += ch.len_utf8();
    }

    (pass3, redacted)
}

/// The byte before `index`, or `None` at the start of `bytes`.
fn previous_byte(bytes: &[u8], index: usize) -> Option<u8> {
    bytes.get(index.checked_sub(1)?).copied()
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn decode_hex_32(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (slot, &[hi, lo]) in out.iter_mut().zip(hex.as_bytes().as_chunks::<2>().0) {
        *slot = (hex_nibble(hi)? << 4) | hex_nibble(lo)?;
    }
    Some(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_encrypts_and_decrypts_in_ts_compatible_envelope() {
        let dir = std::env::temp_dir().join(format!("sigo-rtn-vault-{}", uuid::Uuid::new_v4()));
        let vault = RoutineVault::load_or_create(&dir).unwrap();
        let ct = vault.encrypt("super-secret-value").unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&ct).unwrap();
        assert_eq!(parsed["v"], 1);
        assert!(parsed["iv"].is_string());
        assert!(parsed["tag"].is_string());
        assert!(parsed["ct"].is_string());

        let reloaded = RoutineVault::load_or_create(&dir).unwrap();
        assert_eq!(
            reloaded.decrypt(&ct).unwrap().expose_secret(),
            "super-secret-value"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sealed_webhook_roundtrip_and_aad_binding() {
        let mat = generate_webhook_crypto_material().unwrap();
        assert!(mat.raw_token.expose_secret().starts_with("wh_"));
        assert_eq!(mat.token_hash.len(), 64);
        assert_eq!(mat.ingress_public_key.len(), 43);

        let route_id = &"11111111-2222-4333-8444-555555555555".parse().unwrap();
        let mut headers = BTreeMap::new();
        headers.insert("x-github-delivery".to_owned(), "evt-123".to_owned());
        let env = WebhookPlaintextEnvelope {
            method: "POST".to_owned(),
            path: "/wh/test".to_owned(),
            query: String::new(),
            headers,
            body_base64: BASE64_STD.encode(b"{\"ok\":true}"),
            received_at: 1_700_000_000_000,
        };
        let boxed = seal_webhook_payload(&mat.ingress_public_key, route_id, &env).unwrap();
        let opened = open_webhook_payload(
            mat.ingress_private_key_pkcs8_b64.expose_secret(),
            &mat.ingress_public_key,
            route_id,
            &boxed,
        )
        .unwrap();
        assert_eq!(opened.method, "POST");
        assert_eq!(opened.headers.get("x-github-delivery").unwrap(), "evt-123");

        // Wrong route_id fails AAD verification.
        assert!(
            open_webhook_payload(
                mat.ingress_private_key_pkcs8_b64.expose_secret(),
                &mat.ingress_public_key,
                &"99999999-2222-4333-8444-555555555555".parse().unwrap(),
                &boxed,
            )
            .is_err()
        );
    }

    #[test]
    fn hmac_verification_and_dedup_key_extraction() {
        let secret = "my-secret";
        let body = br#"{"hello":"world"}"#;
        let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
        let tag = hmac::sign(&key, body);
        let mut hex_sig = String::with_capacity(64);
        for b in tag.as_ref() {
            let _ = write!(&mut hex_sig, "{b:02x}");
        }

        let mut headers = BTreeMap::new();
        headers.insert(
            "X-Hub-Signature-256".to_owned(),
            format!("sha256={hex_sig}"),
        );
        assert!(verify_webhook_hmac(body, &headers, secret, None).is_ok());
        assert_eq!(
            verify_webhook_hmac(b"tampered", &headers, secret, None),
            Err("invalid_hmac_signature")
        );

        headers.insert("X-GitHub-Delivery".to_owned(), "del-99".to_owned());
        assert_eq!(
            extract_webhook_dedup_key(&"uuid-1".parse().unwrap(), &headers, body),
            "x-github-delivery:del-99"
        );
        assert_eq!(
            build_webhook_hooks_origin(Some("http://127.0.0.1:41234")),
            "http://127.0.0.1:41234"
        );
        assert_eq!(
            build_webhook_hooks_origin(Some("https://api.sigo.sh")),
            "https://hooks.sigo.sh"
        );
    }

    #[test]
    fn hmac_header_with_non_ascii_text_is_malformed() {
        // Byte 7 falls inside a character, so the prefix cannot be sliced off.
        let headers =
            BTreeMap::from([("x-signature-256".to_owned(), "sha256\u{e9}=0a1b".to_owned())]);
        assert_eq!(
            verify_webhook_hmac(b"body", &headers, "secret", None),
            Err("malformed_hmac_signature")
        );
    }
}
