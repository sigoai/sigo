//! Local owner credentials, single-use workbench tokens, session cookies, and Local workbench
//! static web-assets resolution (ADR-0014, ADR-0068, ADR-0072, ADR-0082).

use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64_URL;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_types::secret::{SecretBytes, SecretString};
use sigo_types::sync::MutexExt;
use uuid::Uuid;
use zeroize::Zeroizing;

/// Persisted owner-only local signing key (`0600`), reused across ordinary daemon restarts so
/// open Local workbenches stay signed in (ADR-0068, ADR-0072).
pub const LOCAL_OWNER_KEY_FILE: &str = "local-owner.key";

/// Ephemeral per-run local credential (`0600`) recording the active loopback origin and secret.
pub const LOCAL_CREDENTIAL_FILE: &str = "local-credential.json";

/// Lifetime of a single-use Local owner token (5 minutes).
pub const LOCAL_TOKEN_TTL_MS: u64 = 5 * 60_000;

/// Max-Age for the Local owner cookie (30 days).
const SESSION_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;

/// Persisted / published local credential file shape (aligned with `@sigo/access/server`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOwnerInfo {
    pub origin: String,
    pub secret: SecretString,
}

/// Borrowed `local-credential.json` contents, built only when the file is published.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalCredentialFile<'a> {
    origin: &'a str,
    secret: &'a str,
}

/// Thread-safe Local owner authentication matching `@sigo/access/server`'s `LocalOwnerAuth`.
pub struct LocalOwnerAuth {
    state_dir: PathBuf,
    secret: SecretString,
    secret_bytes: SecretBytes,
    cookie_name: String,
    redeemed: Mutex<HashMap<String, u64>>,
    closed: AtomicBool,
    published: AtomicBool,
}

impl LocalOwnerAuth {
    pub fn new(state_dir: PathBuf, secret: SecretString) -> std::io::Result<Self> {
        if !is_valid_secret(secret.expose_secret()) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Local owner secret must be 43 base64url characters.",
            ));
        }
        let secret_bytes = BASE64_URL
            .decode(secret.expose_secret())
            .map(SecretBytes::new)
            .map_err(|_| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Local owner secret must be valid base64url.",
                )
            })?;
        let cookie_name = local_owner_cookie_name(&state_dir);
        Ok(Self {
            state_dir,
            secret,
            secret_bytes,
            cookie_name,
            redeemed: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
            published: AtomicBool::new(false),
        })
    }

    pub fn cookie_name(&self) -> &str {
        &self.cookie_name
    }

    pub fn secret(&self) -> &SecretString {
        &self.secret
    }

    /// Publishes `local-credential.json` (`0600`) atomically so `sigo open` can sign tokens.
    pub fn publish(&self, origin: &str) -> std::io::Result<LocalOwnerInfo> {
        let info = LocalOwnerInfo {
            origin: origin.to_owned(),
            secret: self.secret.clone(),
        };
        let encoded = serde_json::to_string(&LocalCredentialFile {
            origin: &info.origin,
            secret: info.secret.expose_secret(),
        })
        .map(Zeroizing::new)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
        write_private_atomic(&self.state_dir.join(LOCAL_CREDENTIAL_FILE), &encoded)?;
        self.published.store(true, Ordering::Release);
        Ok(info)
    }

    /// Signs a fresh single-use token (`<expiresMs>.<nonce>.<HMAC>`).
    pub fn issue_token(&self, now_ms: u64) -> SecretString {
        issue_local_owner_token(self.secret.expose_secret(), now_ms)
    }

    /// Redeems a single-use token into a signed session cookie value, rejecting invalid, expired,
    /// or replayed tokens.
    pub fn redeem(&self, token: &str, now_ms: u64) -> Option<SecretString> {
        if self.closed.load(Ordering::Acquire) {
            return None;
        }
        let mut parts = token.split('.');
        let expires_str = parts.next()?;
        let nonce = parts.next()?;
        let given_mac = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        if expires_str.len() != 13
            || !expires_str.bytes().all(|b| b.is_ascii_digit())
            || nonce.len() != 22
            || !is_base64url(nonce)
            || given_mac.len() != 43
            || !is_base64url(given_mac)
        {
            return None;
        }

        let payload = format!("{expires_str}.{nonce}");
        let expected_mac = token_mac(self.secret_bytes.expose_secret(), &payload);
        if !constant_time_eq(given_mac.as_bytes(), expected_mac.as_bytes()) {
            return None;
        }

        let expires: u64 = expires_str.parse().ok()?;
        if expires <= now_ms || expires > now_ms.saturating_add(LOCAL_TOKEN_TTL_MS) {
            return None;
        }

        let mut redeemed = self.redeemed.lock_unpoisoned();
        redeemed.retain(|_, &mut until| until > now_ms);
        if redeemed.contains_key(nonce) {
            return None;
        }
        redeemed.insert(nonce.to_owned(), expires);
        drop(redeemed);

        let session_nonce = BASE64_URL.encode(random_bytes_16());
        let mac = session_mac(self.secret_bytes.expose_secret(), &session_nonce);
        Some(SecretString::new(format!("{session_nonce}.{mac}")))
    }

    /// Extracts and verifies this instance's Local owner session from an HTTP `Cookie` header.
    pub fn verify_cookie(&self, cookie_header: Option<&str>) -> Option<SecretString> {
        if self.closed.load(Ordering::Acquire) {
            return None;
        }
        let header = cookie_header?;
        let prefix = format!("{}=", self.cookie_name);
        for part in header.split(';') {
            let trimmed = part.trim();
            if let Some(value) = trimmed.strip_prefix(&prefix)
                && self.verify_session(value)
            {
                return Some(SecretString::new(value.to_owned()));
            }
        }
        None
    }

    /// Verifies a raw session cookie value (`<22-char-nonce>.<43-char-mac>`).
    pub fn verify_session(&self, session: &str) -> bool {
        if self.closed.load(Ordering::Acquire) {
            return false;
        }
        let Some((nonce, given_mac)) = session.split_once('.') else {
            return false;
        };
        if nonce.len() != 22
            || !is_base64url(nonce)
            || given_mac.len() != 43
            || !is_base64url(given_mac)
        {
            return false;
        }
        let expected_mac = session_mac(self.secret_bytes.expose_secret(), nonce);
        constant_time_eq(given_mac.as_bytes(), expected_mac.as_bytes())
    }

    /// Builds the `Set-Cookie` header value establishing this session.
    pub fn set_cookie_header(&self, session: &str) -> String {
        format!(
            "{}={session}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_MAX_AGE_SECS}",
            self.cookie_name
        )
    }

    /// Invalidates in-memory sessions and deletes `local-credential.json` if still owned by this
    /// instance. Leaves `local-owner.key` intact so ordinary restarts preserve browser cookies.
    pub fn close(&self) {
        self.closed.store(true, Ordering::Release);
        if !self.published.swap(false, Ordering::AcqRel) {
            return;
        }
        if read_local_owner_info(&self.state_dir).is_some_and(|current| {
            constant_time_eq(
                current.secret.expose_secret().as_bytes(),
                self.secret.expose_secret().as_bytes(),
            )
        }) {
            let _ = fs::remove_file(self.state_dir.join(LOCAL_CREDENTIAL_FILE));
        }
    }
}

/// Reads the published `local-credential.json` without creating files.
pub fn read_local_owner_info(state_dir: &Path) -> Option<LocalOwnerInfo> {
    let raw = Zeroizing::new(fs::read_to_string(state_dir.join(LOCAL_CREDENTIAL_FILE)).ok()?);
    let info: LocalOwnerInfo = serde_json::from_str(&raw).ok()?;
    if !is_valid_secret(info.secret.expose_secret()) || !is_loopback_origin(&info.origin) {
        return None;
    }
    Some(info)
}

/// Loads or creates the persisted owner-only local signing key (`local-owner.key`, mode `0600`).
pub fn load_or_create_local_owner_secret(state_dir: &Path) -> std::io::Result<SecretString> {
    ensure_private_dir(state_dir)?;
    let path = state_dir.join(LOCAL_OWNER_KEY_FILE);
    if let Ok(raw) = fs::read_to_string(&path).map(Zeroizing::new) {
        let trimmed = raw.trim();
        if is_valid_secret(trimmed) {
            return Ok(SecretString::new(trimmed.to_owned()));
        }
    }
    let created = random_secret_43();
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    match opts.open(&path) {
        Ok(mut file) => {
            #[cfg(unix)]
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
            file.write_all(created.expose_secret().as_bytes())?;
            Ok(created)
        }
        Err(_) => {
            if let Ok(raw) = fs::read_to_string(&path).map(Zeroizing::new) {
                let trimmed = raw.trim();
                if is_valid_secret(trimmed) {
                    return Ok(SecretString::new(trimmed.to_owned()));
                }
            }
            write_private_atomic(&path, created.expose_secret())?;
            Ok(created)
        }
    }
}

/// Computes the instance-scoped cookie name `sigo_local_<sha256(realpath(state_dir))[0..24]>`.
pub fn local_owner_cookie_name(state_dir: &Path) -> String {
    let canonical = fs::canonicalize(state_dir).unwrap_or_else(|_| state_dir.to_path_buf());
    let digest = Sha256::digest(canonical.to_string_lossy().as_bytes());
    let mut hex = String::with_capacity(24);
    for byte in &digest[..12] {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("sigo_local_{hex}")
}

/// Signs a single-use Local owner token (`<expiresMs>.<nonce>.<HMAC>`).
pub fn issue_local_owner_token(secret: &str, now_ms: u64) -> SecretString {
    let secret_bytes = SecretBytes::new(BASE64_URL.decode(secret).unwrap_or_default());
    let expires = now_ms.saturating_add(LOCAL_TOKEN_TTL_MS);
    let nonce = BASE64_URL.encode(random_bytes_16());
    let payload = format!("{expires}.{nonce}");
    let mac = token_mac(secret_bytes.expose_secret(), &payload);
    SecretString::new(format!("{payload}.{mac}"))
}

/// Formats a Local workbench URL carrying a single-use token.
pub fn local_workbench_url(origin: &str, token: &str) -> String {
    format!("{}/?token={token}", origin.trim_end_matches('/'))
}

/// Returns `true` for loopback HTTP origins (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
pub fn is_loopback_origin(origin: &str) -> bool {
    let rest = if let Some(r) = origin.strip_prefix("http://127.0.0.1:") {
        r
    } else if let Some(r) = origin.strip_prefix("http://localhost:") {
        r
    } else {
        return false;
    };
    !rest.is_empty() && rest.len() <= 5 && rest.parse::<u16>().is_ok()
}

/// Searches for Local workbench static assets per ADR-0072:
/// 1. `SIGO_WEB_ASSETS` (exclusive when set — if empty/missing `index.html`, serves diagnostic page).
/// 2. Sibling `web/` directory next to the `sigo` executable.
/// 3. Runtime store (`versions/<ver>/web` via `current` symlink in state dir or `paths::runtime_store_dir`).
/// 4. Development checkout fallback (`apps/web/dist` relative to `target/{debug,release}/sigo`).
pub fn resolve_web_assets_dir(state_dir: &Path) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_WEB_ASSETS")
        && !explicit.is_empty()
    {
        let p = PathBuf::from(explicit);
        return p.join("index.html").is_file().then_some(p);
    }

    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let next_to_exe = dir.join("web");
        if next_to_exe.join("index.html").is_file() {
            return Some(next_to_exe);
        }
    }

    if let Some(runtime_web) = resolve_runtime_store_web_assets(state_dir) {
        return Some(runtime_web);
    }

    if let Ok(exe) = std::env::current_exe()
        && let Some(root) = exe.parent().and_then(Path::parent).and_then(Path::parent)
    {
        let repo_web = root.join("apps/web/dist");
        if repo_web.join("index.html").is_file() {
            return Some(repo_web);
        }
    }

    None
}

fn resolve_runtime_store_web_assets(state_dir: &Path) -> Option<PathBuf> {
    let runtime_dir = if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        Some(crate::paths::runtime_store_dir(&PathBuf::from(home)))
    } else {
        std::env::var("SIGO_RUNTIME_DIR")
            .ok()
            .filter(|dir| !dir.is_empty())
            .map(PathBuf::from)
    };
    resolve_runtime_store_web_assets_in(state_dir, runtime_dir.as_deref())
}

/// Resolves Local workbench static assets from `<state_dir>/runtime/current/web` or an explicit
/// runtime store root (ignoring legacy `~/.sigo/runtime`).
pub fn resolve_runtime_store_web_assets_in(
    state_dir: &Path,
    runtime_store_dir: Option<&Path>,
) -> Option<PathBuf> {
    let mut store_roots = vec![state_dir.join("runtime")];
    if let Some(dir) = runtime_store_dir
        && !store_roots.iter().any(|existing| existing == dir)
    {
        store_roots.push(dir.to_path_buf());
    }

    for store in store_roots {
        let current = store.join("current");
        let direct_web = current.join("web");
        if direct_web.join("index.html").is_file() {
            return Some(direct_web);
        }
        if let Ok(resolved) = fs::canonicalize(&current) {
            let resolved_web = resolved.join("web");
            if resolved_web.join("index.html").is_file() {
                return Some(resolved_web);
            }
        }
    }
    None
}

fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    if dir.exists() {
        return Ok(());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(dir)
}

fn write_private_atomic(target: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = target.parent() {
        ensure_private_dir(parent)?;
    }
    let staged = target.with_file_name(format!(
        "{}.{}.tmp",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("local"),
        Uuid::new_v4()
    ));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);

    let res = (|| -> std::io::Result<()> {
        let mut file = opts.open(&staged)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(content.as_bytes())?;
        drop(file);
        fs::rename(&staged, target)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&staged);
    }
    res
}

fn random_bytes_16() -> [u8; 16] {
    Uuid::new_v4().into_bytes()
}

fn random_secret_43() -> SecretString {
    let mut bytes = Zeroizing::new([0u8; 32]);
    bytes[..16].copy_from_slice(&random_bytes_16());
    bytes[16..].copy_from_slice(&random_bytes_16());
    SecretString::new(BASE64_URL.encode(bytes.as_slice()))
}

fn is_base64url(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_secret(s: &str) -> bool {
    s.len() == 43 && is_base64url(s)
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = Zeroizing::new([0u8; BLOCK_SIZE]);
    if key.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = Zeroizing::new([0x36u8; BLOCK_SIZE]);
    let mut opad = Zeroizing::new([0x5cu8; BLOCK_SIZE]);
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad.as_slice());
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad.as_slice());
    outer.update(inner_hash);
    outer.finalize().into()
}

fn token_mac(secret_bytes: &[u8], payload: &str) -> String {
    let mut msg = Vec::with_capacity(23 + payload.len());
    msg.extend_from_slice(b"sigo-local-owner-token\0");
    msg.extend_from_slice(payload.as_bytes());
    BASE64_URL.encode(hmac_sha256(secret_bytes, &msg))
}

fn session_mac(secret_bytes: &[u8], nonce: &str) -> String {
    let mut msg = Vec::with_capacity(25 + nonce.len());
    msg.extend_from_slice(b"sigo-local-owner-session\0");
    msg.extend_from_slice(nonce.as_bytes());
    BASE64_URL.encode(hmac_sha256(secret_bytes, &msg))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
