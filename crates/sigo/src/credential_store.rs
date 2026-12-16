//! Platform credential storage for Sigo CLI accounts (`sigo login`, `whoami`, `logout`).
//!
//! - macOS: loads `Security.framework` and `CoreFoundation.framework` lazily via `dlopen`
//!   so startup paths (`--help`, `version`, `status`, `__complete`) never link or load them.
//! - Linux: uses pure-Rust `secret-service` over D-Bus (`zbus` + RustCrypto), falling back to
//!   an owner-only `0600` file when Secret Service is unavailable while preserving locked/denied
//!   keychain errors.
//! - Windows: platform trait stub.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

use rusqlite::{Connection, ErrorCode as SqliteErrorCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_types::secret::SecretString;
use uuid::Uuid;
use zeroize::Zeroizing;

pub const KEYCHAIN_SERVICE: &str = "sh.sigo.cli";
pub const FALLBACK_WARNING: &str = "Secret Service is unavailable. Sigo uses a private plaintext credential file. Your OS user, administrators, and backups can access it.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialKind {
    Session,
    PersonalAccessToken,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoredAccountCredential {
    pub kind: CredentialKind,
    pub bearer: SecretString,
    pub account_id: String,
    #[serde(default)]
    pub receipt_id: Option<String>,
}

/// Borrowed stored form of [`StoredAccountCredential`], built only when it is written to the
/// credential store.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CredentialRecord<'a> {
    kind: CredentialKind,
    bearer: &'a str,
    account_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    receipt_id: Option<&'a str>,
}

impl StoredAccountCredential {
    pub fn receipt_id(&self) -> &str {
        self.receipt_id.as_deref().unwrap_or("legacy")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeychainError {
    /// Keychain / Secret Service daemon is not present on this host (eligible for Linux file fallback).
    Unavailable(String),
    /// Keychain exists but refused access (locked, prompt dismissed, user canceled). NEVER falls back.
    AccessDenied(String),
    /// Unexpected storage or I/O error.
    Other(String),
}

impl std::fmt::Display for KeychainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable(msg) => write!(f, "keychain unavailable: {msg}"),
            Self::AccessDenied(msg) => write!(f, "keychain access denied: {msg}"),
            Self::Other(msg) => write!(f, "keychain error: {msg}"),
        }
    }
}

impl std::error::Error for KeychainError {}

/// Platform keychain seam used by [`AccountCredentialStore`].
pub trait KeychainBackend: Send + Sync {
    fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError>;
    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError>;
    fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError>;
}

/// Platform-native keychain backend selected at compile time.
pub struct SystemKeychain;

impl KeychainBackend for SystemKeychain {
    fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
        #[cfg(target_os = "macos")]
        {
            macos::get(service, name)
        }
        #[cfg(target_os = "linux")]
        {
            linux::get(service, name)
        }
        #[cfg(target_os = "windows")]
        {
            let _ = (service, name);
            Err(KeychainError::Other(
                "Windows Credential Manager is not yet implemented.".to_owned(),
            ))
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = (service, name);
            Err(KeychainError::Other(
                "Unsupported platform credential store.".to_owned(),
            ))
        }
    }

    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
        #[cfg(target_os = "macos")]
        {
            macos::set(service, name, value)
        }
        #[cfg(target_os = "linux")]
        {
            linux::set(service, name, value)
        }
        #[cfg(target_os = "windows")]
        {
            let _ = (service, name, value);
            Err(KeychainError::Other(
                "Windows Credential Manager is not yet implemented.".to_owned(),
            ))
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = (service, name, value);
            Err(KeychainError::Other(
                "Unsupported platform credential store.".to_owned(),
            ))
        }
    }

    fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError> {
        #[cfg(target_os = "macos")]
        {
            macos::delete(service, name)
        }
        #[cfg(target_os = "linux")]
        {
            linux::delete(service, name)
        }
        #[cfg(target_os = "windows")]
        {
            let _ = (service, name);
            Err(KeychainError::Other(
                "Windows Credential Manager is not yet implemented.".to_owned(),
            ))
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = (service, name);
            Err(KeychainError::Other(
                "Unsupported platform credential store.".to_owned(),
            ))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteStorageMode {
    Keychain,
    PrivateFileFallback,
}

/// High-level CLI account credential store handling keychain access, Linux owner-only file
/// fallback, cross-process SQLite lock, and completion scope cache publishing.
pub struct AccountCredentialStore<K: KeychainBackend = SystemKeychain> {
    state_dir: PathBuf,
    service_origin: String,
    keychain_name: String,
    fallback_dir: PathBuf,
    fallback_file: PathBuf,
    allow_file_fallback: bool,
    backend: K,
}

impl AccountCredentialStore<SystemKeychain> {
    pub fn open(state_dir: &Path, service_origin: &str) -> Self {
        Self::with_backend(
            state_dir,
            service_origin,
            SystemKeychain,
            cfg!(target_os = "linux"),
        )
    }
}

impl<K: KeychainBackend> AccountCredentialStore<K> {
    pub fn with_backend(
        state_dir: &Path,
        service_origin: &str,
        backend: K,
        allow_file_fallback: bool,
    ) -> Self {
        let resolved = resolve_path(state_dir);
        let canonical = fs::canonicalize(&resolved).unwrap_or_else(|_| resolved.clone());
        let keychain_name = sha256_hex_parts(&[
            canonical.to_string_lossy().as_bytes(),
            b"\0",
            service_origin.as_bytes(),
        ]);
        let fallback_dir = resolved.join("cli-credentials");
        let fallback_file = fallback_dir.join(format!(
            "{}.json",
            sha256_hex_parts(&[service_origin.as_bytes()])
        ));
        Self {
            state_dir: resolved,
            service_origin: service_origin.to_owned(),
            keychain_name,
            fallback_dir,
            fallback_file,
            allow_file_fallback,
            backend,
        }
    }

    pub fn fallback_file_path(&self) -> &Path {
        &self.fallback_file
    }

    pub fn read(&self) -> Result<Option<StoredAccountCredential>, KeychainError> {
        let credential = self.read_raw()?;
        if credential.is_some()
            && !has_completion_scope(&self.state_dir, &self.service_origin)
            && std::env::var_os("SIGO_TOKEN").is_none()
        {
            let _ = self.with_lock(|| {
                if let Ok(Some(current)) = self.read_raw() {
                    let _ =
                        publish_completion_scope(&self.state_dir, &self.service_origin, &current);
                }
                Ok(())
            });
        }
        Ok(credential)
    }

    pub fn write(
        &self,
        credential: &StoredAccountCredential,
    ) -> Result<WriteStorageMode, KeychainError> {
        self.with_lock(|| {
            let encoded = serde_json::to_string(&CredentialRecord {
                kind: credential.kind,
                bearer: credential.bearer.expose_secret(),
                account_id: &credential.account_id,
                receipt_id: credential.receipt_id.as_deref(),
            })
            .map(Zeroizing::new)
            .map_err(|err| KeychainError::Other(err.to_string()))?;
            clear_completion_scope(&self.state_dir, &self.service_origin);
            match self
                .backend
                .set(KEYCHAIN_SERVICE, &self.keychain_name, &encoded)
            {
                Ok(()) => {
                    self.remove_fallback()?;
                    let _ =
                        publish_completion_scope(&self.state_dir, &self.service_origin, credential);
                    Ok(WriteStorageMode::Keychain)
                }
                Err(KeychainError::Unavailable(_)) if self.allow_file_fallback => {
                    if !self.ensure_fallback_dirs(true)? {
                        return Err(KeychainError::Other(
                            "Credential directory unavailable.".to_owned(),
                        ));
                    }
                    write_private_file(&self.fallback_file, &encoded)?;
                    let _ =
                        publish_completion_scope(&self.state_dir, &self.service_origin, credential);
                    Ok(WriteStorageMode::PrivateFileFallback)
                }
                Err(err) => Err(err),
            }
        })
    }

    pub fn clear(&self) -> Result<(), KeychainError> {
        self.with_lock(|| {
            clear_completion_scope(&self.state_dir, &self.service_origin);
            match self.backend.delete(KEYCHAIN_SERVICE, &self.keychain_name) {
                Ok(_) => {}
                Err(KeychainError::Unavailable(_)) if self.allow_file_fallback => {}
                Err(err) => return Err(err),
            }
            self.remove_fallback()?;
            Ok(())
        })
    }

    fn read_raw(&self) -> Result<Option<StoredAccountCredential>, KeychainError> {
        let raw = match self.backend.get(KEYCHAIN_SERVICE, &self.keychain_name) {
            Ok(value) => value,
            Err(KeychainError::Unavailable(_)) if self.allow_file_fallback => {
                if self.ensure_fallback_dirs(false)? {
                    read_private_file(&self.fallback_file)?.map(SecretString::new)
                } else {
                    None
                }
            }
            Err(err) => return Err(err),
        };
        Ok(raw.and_then(|value| parse_credential(value.expose_secret())))
    }

    fn ensure_fallback_dirs(&self, create: bool) -> Result<bool, KeychainError> {
        Ok(ensure_private_directory(&self.state_dir, create)?
            && ensure_private_directory(&self.fallback_dir, create)?)
    }

    fn remove_fallback(&self) -> Result<(), KeychainError> {
        if !self.allow_file_fallback {
            return Ok(());
        }
        match fs::symlink_metadata(&self.fallback_dir) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(KeychainError::Other(err.to_string())),
            Ok(_) => {}
        }
        if self.ensure_fallback_dirs(false)? {
            remove_if_exists(&self.fallback_file)?;
        }
        Ok(())
    }

    fn with_lock<T>(
        &self,
        op: impl FnOnce() -> Result<T, KeychainError>,
    ) -> Result<T, KeychainError> {
        create_private_dir_all(&self.state_dir)?;
        let private = is_private_directory(&self.state_dir).unwrap_or(false);
        if !private {
            return op();
        }
        let lock_path = self.state_dir.join("cli-credentials.lock");
        let conn = Connection::open(&lock_path).map_err(|err| {
            KeychainError::Other(format!("failed to open credential lock: {err}"))
        })?;
        let _ = conn.busy_timeout(Duration::from_millis(0));
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match conn.execute_batch("BEGIN IMMEDIATE") {
                Ok(()) => break,
                Err(rusqlite::Error::SqliteFailure(err, _))
                    if err.code == SqliteErrorCode::DatabaseBusy && Instant::now() < deadline =>
                {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(err) => {
                    return Err(KeychainError::Other(format!(
                        "failed to acquire credential lock: {err}"
                    )));
                }
            }
        }
        let result = op();
        let _ = conn.execute_batch("ROLLBACK");
        result
    }
}

fn parse_credential(value: &str) -> Option<StoredAccountCredential> {
    let parsed: StoredAccountCredential = serde_json::from_str(value).ok()?;
    if parsed.bearer.expose_secret().is_empty() || parsed.account_id.is_empty() {
        return None;
    }
    Some(parsed)
}

fn resolve_path(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    }
}

fn sha256_hex_parts(parts: &[&[u8]]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

fn create_private_dir_all(path: &Path) -> Result<(), KeychainError> {
    if path.exists() {
        return Ok(());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder
        .create(path)
        .map_err(|err| KeychainError::Other(err.to_string()))
}

fn is_private_directory(path: &Path) -> Result<bool, KeychainError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(KeychainError::Other(err.to_string())),
    };
    if !meta.file_type().is_dir() {
        return Err(KeychainError::Other(
            "Credential directory is not private.".to_owned(),
        ));
    }
    #[cfg(unix)]
    {
        // SAFETY: `geteuid` has no preconditions and always succeeds.
        let uid = unsafe { libc::geteuid() };
        if meta.uid() != uid || (meta.permissions().mode() & 0o077) != 0 {
            return Err(KeychainError::Other(
                "Credential directory is not private.".to_owned(),
            ));
        }
    }
    Ok(true)
}

fn ensure_private_directory(path: &Path, create: bool) -> Result<bool, KeychainError> {
    if create {
        create_private_dir_all(path)?;
    }
    is_private_directory(path)
}

fn remove_if_exists(path: &Path) -> Result<(), KeychainError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(KeychainError::Other(err.to_string())),
    }
}

fn read_private_file(path: &Path) -> Result<Option<String>, KeychainError> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let mut file = match opts.open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(KeychainError::Other(err.to_string())),
    };
    let meta = file
        .metadata()
        .map_err(|err| KeychainError::Other(err.to_string()))?;
    if !meta.is_file() {
        return Err(KeychainError::Other(
            "Credential file is not private.".to_owned(),
        ));
    }
    #[cfg(unix)]
    {
        // SAFETY: `geteuid` has no preconditions and always succeeds.
        let uid = unsafe { libc::geteuid() };
        if meta.uid() != uid || (meta.permissions().mode() & 0o777) != 0o600 {
            return Err(KeychainError::Other(
                "Credential file is not private.".to_owned(),
            ));
        }
    }
    let mut content = String::new();
    file.read_to_string(&mut content)
        .map_err(|err| KeychainError::Other(err.to_string()))?;
    Ok(Some(content))
}

fn write_private_file(path: &Path, value: &str) -> Result<(), KeychainError> {
    let tmp_name = format!(
        "{}.{}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("cred"),
        Uuid::new_v4()
    );
    let tmp_path = path.with_file_name(tmp_name);
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let write_res = (|| -> Result<(), KeychainError> {
        let mut file: File = opts
            .open(&tmp_path)
            .map_err(|err| KeychainError::Other(err.to_string()))?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|err| KeychainError::Other(err.to_string()))?;
        file.write_all(value.as_bytes())
            .map_err(|err| KeychainError::Other(err.to_string()))?;
        file.sync_all()
            .map_err(|err| KeychainError::Other(err.to_string()))?;
        drop(file);
        fs::rename(&tmp_path, path).map_err(|err| KeychainError::Other(err.to_string()))?;
        Ok(())
    })();
    let _ = remove_if_exists(&tmp_path);
    write_res
}

// ---- Completion cache scope helpers (matches `crates/sigo/src/completion.rs` and `apps/cli/src/completion-cache.ts`) ----

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompletionScopeFile {
    account_id: String,
    receipt_id: String,
}

fn hashed_cache_file(prefix: &str, keys: &[&str]) -> String {
    let encoded = serde_json::to_string(keys).unwrap_or_default();
    format!("{prefix}-{}.json", sha256_hex_parts(&[encoded.as_bytes()]))
}

fn cli_cache_dir(state_dir: &Path) -> PathBuf {
    state_dir.join("cli-cache")
}

fn has_completion_scope(state_dir: &Path, service_origin: &str) -> bool {
    let path = cli_cache_dir(state_dir).join(hashed_cache_file("scope", &[service_origin]));
    fs::symlink_metadata(path).is_ok()
}

pub fn publish_completion_scope(
    state_dir: &Path,
    service_origin: &str,
    credential: &StoredAccountCredential,
) -> Result<(), KeychainError> {
    if !is_private_directory(state_dir).unwrap_or(false) {
        return Ok(());
    }
    let cache_dir = cli_cache_dir(state_dir);
    ensure_private_directory(&cache_dir, true)?;
    let scope = CompletionScopeFile {
        account_id: credential.account_id.clone(),
        receipt_id: credential.receipt_id().to_owned(),
    };
    let encoded =
        serde_json::to_string(&scope).map_err(|err| KeychainError::Other(err.to_string()))?;
    let path = cache_dir.join(hashed_cache_file("scope", &[service_origin]));
    write_private_file(&path, &encoded)
}

pub fn clear_completion_scope(state_dir: &Path, service_origin: &str) {
    let cache_dir = cli_cache_dir(state_dir);
    let scope_path = cache_dir.join(hashed_cache_file("scope", &[service_origin]));
    if let Ok(Some(text)) = read_private_file(&scope_path)
        && let Ok(scope) = serde_json::from_str::<CompletionScopeFile>(&text)
    {
        let computers_path = cache_dir.join(hashed_cache_file(
            "computers",
            &[service_origin, &scope.account_id, &scope.receipt_id],
        ));
        let _ = remove_if_exists(&computers_path);
    }
    let _ = remove_if_exists(&scope_path);
}

// ---- macOS lazy dlopen Keychain backend (zero static linkage!) ----

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{CStr, c_char, c_void};
    use std::ptr;
    use std::sync::OnceLock;

    use super::{KeychainError, SecretString};

    type OSStatus = i32;
    type CFIndex = isize;
    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFDataRef = *const c_void;
    type CFMutableDictionaryRef = *mut c_void;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const ERR_SEC_SUCCESS: OSStatus = 0;
    const ERR_SEC_USER_CANCELED: OSStatus = -128;
    const ERR_SEC_NOT_AVAILABLE: OSStatus = -25291;
    const ERR_SEC_AUTH_FAILED: OSStatus = -25293;
    const ERR_SEC_DUPLICATE_ITEM: OSStatus = -25299;
    const ERR_SEC_ITEM_NOT_FOUND: OSStatus = -25300;
    const ERR_SEC_INTERACTION_NOT_ALLOWED: OSStatus = -25308;

    struct Symbols {
        cf_string_create_with_bytes:
            unsafe extern "C" fn(CFTypeRef, *const u8, CFIndex, u32, u8) -> CFStringRef,
        cf_data_create: unsafe extern "C" fn(CFTypeRef, *const u8, CFIndex) -> CFDataRef,
        cf_data_get_length: unsafe extern "C" fn(CFDataRef) -> CFIndex,
        cf_data_get_byte_ptr: unsafe extern "C" fn(CFDataRef) -> *const u8,
        cf_dictionary_create_mutable: unsafe extern "C" fn(
            CFTypeRef,
            CFIndex,
            *const c_void,
            *const c_void,
        ) -> CFMutableDictionaryRef,
        cf_dictionary_set_value: unsafe extern "C" fn(CFMutableDictionaryRef, CFTypeRef, CFTypeRef),
        cf_release: unsafe extern "C" fn(CFTypeRef),
        cf_dict_key_callbacks: *const c_void,
        cf_dict_value_callbacks: *const c_void,
        cf_boolean_true: CFTypeRef,

        sec_item_copy_matching: unsafe extern "C" fn(CFTypeRef, *mut CFTypeRef) -> OSStatus,
        sec_item_add: unsafe extern "C" fn(CFTypeRef, *mut CFTypeRef) -> OSStatus,
        sec_item_update: unsafe extern "C" fn(CFTypeRef, CFTypeRef) -> OSStatus,
        sec_item_delete: unsafe extern "C" fn(CFTypeRef) -> OSStatus,

        k_sec_class: CFTypeRef,
        k_sec_class_generic_password: CFTypeRef,
        k_sec_attr_service: CFTypeRef,
        k_sec_attr_account: CFTypeRef,
        k_sec_value_data: CFTypeRef,
        k_sec_return_data: CFTypeRef,
        k_sec_match_limit: CFTypeRef,
        k_sec_match_limit_one: CFTypeRef,
    }

    // SAFETY: CoreFoundation and Security symbols loaded from immutable system frameworks are
    // process-global function pointers and immutable constant references safe to share across threads.
    unsafe impl Send for Symbols {}
    // SAFETY: See above.
    unsafe impl Sync for Symbols {}

    fn dlsym_raw(handle: *mut c_void, name: &CStr) -> Result<*mut c_void, KeychainError> {
        // SAFETY: `handle` is a valid non-null `dlopen` handle and `name` is NUL-terminated.
        let sym = unsafe { libc::dlsym(handle, name.as_ptr()) };
        if sym.is_null() {
            return Err(KeychainError::Other(format!(
                "missing macOS framework symbol: {}",
                name.to_string_lossy()
            )));
        }
        Ok(sym)
    }

    fn dlsym_cf_const(handle: *mut c_void, name: &CStr) -> Result<CFTypeRef, KeychainError> {
        let sym = dlsym_raw(handle, name)?;
        // SAFETY: Security/CF extern constants like `kSecClass` have C type `const CFStringRef`,
        // so `dlsym` returns a pointer to the immutable `CFTypeRef` slot.
        let value = unsafe { *(sym as *const CFTypeRef) };
        if value.is_null() {
            return Err(KeychainError::Other(format!(
                "null macOS framework constant: {}",
                name.to_string_lossy()
            )));
        }
        Ok(value)
    }

    fn load_symbols() -> Result<&'static Symbols, KeychainError> {
        static SYMBOLS: OnceLock<Result<Symbols, String>> = OnceLock::new();
        let loaded = SYMBOLS.get_or_init(|| {
            const CF_PATH: &CStr =
                c"/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
            const SEC_PATH: &CStr = c"/System/Library/Frameworks/Security.framework/Security";
            // SAFETY: Static NUL-terminated framework paths passed to `dlopen` with `RTLD_LAZY`.
            let cf = unsafe { libc::dlopen(CF_PATH.as_ptr() as *const c_char, libc::RTLD_LAZY) };
            if cf.is_null() {
                return Err("failed to dlopen CoreFoundation.framework".to_owned());
            }
            // SAFETY: Static NUL-terminated framework path passed to `dlopen` with `RTLD_LAZY`.
            let sec = unsafe { libc::dlopen(SEC_PATH.as_ptr() as *const c_char, libc::RTLD_LAZY) };
            if sec.is_null() {
                return Err("failed to dlopen Security.framework".to_owned());
            }

            let init = (|| -> Result<Symbols, KeychainError> {
                // SAFETY: Each `transmute` casts a resolved C symbol from Apple's stable
                // CoreFoundation/Security ABI to its exact documented C function signature.
                unsafe {
                    Ok(Symbols {
                        cf_string_create_with_bytes: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(
                                CFTypeRef,
                                *const u8,
                                CFIndex,
                                u32,
                                u8,
                            ) -> CFStringRef,
                        >(dlsym_raw(
                            cf,
                            c"CFStringCreateWithBytes",
                        )?),
                        cf_data_create: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFTypeRef, *const u8, CFIndex) -> CFDataRef,
                        >(dlsym_raw(cf, c"CFDataCreate")?),
                        cf_data_get_length: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFDataRef) -> CFIndex,
                        >(dlsym_raw(
                            cf,
                            c"CFDataGetLength",
                        )?),
                        cf_data_get_byte_ptr: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFDataRef) -> *const u8,
                        >(dlsym_raw(
                            cf,
                            c"CFDataGetBytePtr",
                        )?),
                        cf_dictionary_create_mutable: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(
                                CFTypeRef,
                                CFIndex,
                                *const c_void,
                                *const c_void,
                            )
                                -> CFMutableDictionaryRef,
                        >(dlsym_raw(
                            cf,
                            c"CFDictionaryCreateMutable",
                        )?),
                        cf_dictionary_set_value: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFMutableDictionaryRef, CFTypeRef, CFTypeRef),
                        >(dlsym_raw(
                            cf,
                            c"CFDictionarySetValue",
                        )?),
                        cf_release: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFTypeRef),
                        >(dlsym_raw(cf, c"CFRelease")?),
                        cf_dict_key_callbacks: dlsym_raw(cf, c"kCFTypeDictionaryKeyCallBacks")?
                            as *const c_void,
                        cf_dict_value_callbacks: dlsym_raw(cf, c"kCFTypeDictionaryValueCallBacks")?
                            as *const c_void,
                        cf_boolean_true: dlsym_cf_const(cf, c"kCFBooleanTrue")?,
                        sec_item_copy_matching: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFTypeRef, *mut CFTypeRef) -> OSStatus,
                        >(dlsym_raw(
                            sec,
                            c"SecItemCopyMatching",
                        )?),
                        sec_item_add: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFTypeRef, *mut CFTypeRef) -> OSStatus,
                        >(dlsym_raw(sec, c"SecItemAdd")?),
                        sec_item_update: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFTypeRef, CFTypeRef) -> OSStatus,
                        >(dlsym_raw(
                            sec,
                            c"SecItemUpdate",
                        )?),
                        sec_item_delete: std::mem::transmute::<
                            *mut c_void,
                            unsafe extern "C" fn(CFTypeRef) -> OSStatus,
                        >(dlsym_raw(
                            sec,
                            c"SecItemDelete",
                        )?),
                        k_sec_class: dlsym_cf_const(sec, c"kSecClass")?,
                        k_sec_class_generic_password: dlsym_cf_const(
                            sec,
                            c"kSecClassGenericPassword",
                        )?,
                        k_sec_attr_service: dlsym_cf_const(sec, c"kSecAttrService")?,
                        k_sec_attr_account: dlsym_cf_const(sec, c"kSecAttrAccount")?,
                        k_sec_value_data: dlsym_cf_const(sec, c"kSecValueData")?,
                        k_sec_return_data: dlsym_cf_const(sec, c"kSecReturnData")?,
                        k_sec_match_limit: dlsym_cf_const(sec, c"kSecMatchLimit")?,
                        k_sec_match_limit_one: dlsym_cf_const(sec, c"kSecMatchLimitOne")?,
                    })
                }
            })();
            init.map_err(|err| err.to_string())
        });
        loaded
            .as_ref()
            .map_err(|msg| KeychainError::Other(msg.clone()))
    }

    struct OwnedCf {
        ptr: CFTypeRef,
        release: unsafe extern "C" fn(CFTypeRef),
    }

    impl OwnedCf {
        fn new(
            ptr: CFTypeRef,
            release: unsafe extern "C" fn(CFTypeRef),
        ) -> Result<Self, KeychainError> {
            if ptr.is_null() {
                return Err(KeychainError::Other(
                    "CoreFoundation allocation returned null".to_owned(),
                ));
            }
            Ok(Self { ptr, release })
        }

        fn as_ptr(&self) -> CFTypeRef {
            self.ptr
        }
    }

    impl Drop for OwnedCf {
        fn drop(&mut self) {
            // SAFETY: `self.ptr` is an owned non-null CoreFoundation object retained via Create/Copy.
            unsafe { (self.release)(self.ptr) };
        }
    }

    fn cf_string(syms: &Symbols, s: &str) -> Result<OwnedCf, KeychainError> {
        let bytes = s.as_bytes();
        // SAFETY: `bytes` is valid UTF-8 for `bytes.len()` bytes; allocator NULL uses default.
        let ptr = unsafe {
            (syms.cf_string_create_with_bytes)(
                ptr::null(),
                bytes.as_ptr(),
                bytes.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
                0,
            )
        };
        OwnedCf::new(ptr, syms.cf_release)
    }

    fn cf_data(syms: &Symbols, bytes: &[u8]) -> Result<OwnedCf, KeychainError> {
        // SAFETY: `bytes` is a valid slice for `bytes.len()` bytes; CFDataCreate copies the bytes.
        let ptr =
            unsafe { (syms.cf_data_create)(ptr::null(), bytes.as_ptr(), bytes.len() as CFIndex) };
        OwnedCf::new(ptr, syms.cf_release)
    }

    fn cf_dict(syms: &Symbols, capacity: isize) -> Result<OwnedCf, KeychainError> {
        // SAFETY: Uses CoreFoundation's standard key/value retain/release callbacks.
        let ptr = unsafe {
            (syms.cf_dictionary_create_mutable)(
                ptr::null(),
                capacity,
                syms.cf_dict_key_callbacks,
                syms.cf_dict_value_callbacks,
            )
        };
        OwnedCf::new(ptr as CFTypeRef, syms.cf_release)
    }

    fn dict_set(syms: &Symbols, dict: &OwnedCf, key: CFTypeRef, value: CFTypeRef) {
        // SAFETY: `dict` was created by `CFDictionaryCreateMutable` and retains `key` and `value`.
        unsafe {
            (syms.cf_dictionary_set_value)(dict.as_ptr() as CFMutableDictionaryRef, key, value)
        };
    }

    fn map_os_status(status: OSStatus) -> KeychainError {
        match status {
            ERR_SEC_USER_CANCELED | ERR_SEC_AUTH_FAILED | ERR_SEC_INTERACTION_NOT_ALLOWED => {
                KeychainError::AccessDenied(format!("macOS Keychain OSStatus {status}"))
            }
            ERR_SEC_NOT_AVAILABLE => {
                KeychainError::Unavailable(format!("macOS Keychain unavailable ({status})"))
            }
            other => KeychainError::Other(format!("macOS Keychain OSStatus {other}")),
        }
    }

    pub fn get(service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
        let syms = load_symbols()?;
        let cf_service = cf_string(syms, service)?;
        let cf_account = cf_string(syms, name)?;
        let query = cf_dict(syms, 5)?;
        dict_set(
            syms,
            &query,
            syms.k_sec_class,
            syms.k_sec_class_generic_password,
        );
        dict_set(syms, &query, syms.k_sec_attr_service, cf_service.as_ptr());
        dict_set(syms, &query, syms.k_sec_attr_account, cf_account.as_ptr());
        dict_set(syms, &query, syms.k_sec_return_data, syms.cf_boolean_true);
        dict_set(
            syms,
            &query,
            syms.k_sec_match_limit,
            syms.k_sec_match_limit_one,
        );

        let mut result: CFTypeRef = ptr::null();
        // SAFETY: `query` is a valid CFDictionaryRef and `result` receives an owned CFDataRef on success.
        let status = unsafe { (syms.sec_item_copy_matching)(query.as_ptr(), &mut result) };
        if status == ERR_SEC_ITEM_NOT_FOUND {
            return Ok(None);
        }
        if status != ERR_SEC_SUCCESS {
            return Err(map_os_status(status));
        }
        let owned = OwnedCf::new(result, syms.cf_release)?;
        // SAFETY: `owned` is a CFDataRef returned because `kSecReturnData = kCFBooleanTrue`.
        let len = unsafe { (syms.cf_data_get_length)(owned.as_ptr()) };
        if len < 0 {
            return Err(KeychainError::Other("invalid CFData length".to_owned()));
        }
        if len == 0 {
            return Ok(Some(SecretString::new(String::new())));
        }
        // SAFETY: `owned` has positive length; byte pointer is valid while `owned` is alive.
        let ptr = unsafe { (syms.cf_data_get_byte_ptr)(owned.as_ptr()) };
        if ptr.is_null() {
            return Err(KeychainError::Other("null CFData byte pointer".to_owned()));
        }
        // SAFETY: `ptr` points to `len` initialized bytes owned by `owned`.
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
        std::str::from_utf8(bytes)
            .map(|value| Some(SecretString::new(value.to_owned())))
            .map_err(|_| KeychainError::Other("keychain item is not valid UTF-8".to_owned()))
    }

    pub fn set(service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
        let syms = load_symbols()?;
        let cf_service = cf_string(syms, service)?;
        let cf_account = cf_string(syms, name)?;
        let cf_val = cf_data(syms, value.as_bytes())?;

        let attrs = cf_dict(syms, 4)?;
        dict_set(
            syms,
            &attrs,
            syms.k_sec_class,
            syms.k_sec_class_generic_password,
        );
        dict_set(syms, &attrs, syms.k_sec_attr_service, cf_service.as_ptr());
        dict_set(syms, &attrs, syms.k_sec_attr_account, cf_account.as_ptr());
        dict_set(syms, &attrs, syms.k_sec_value_data, cf_val.as_ptr());

        // SAFETY: `attrs` is a valid CFDictionaryRef; NULL result asks not to return an item reference.
        let status = unsafe { (syms.sec_item_add)(attrs.as_ptr(), ptr::null_mut()) };
        if status == ERR_SEC_SUCCESS {
            return Ok(());
        }
        if status != ERR_SEC_DUPLICATE_ITEM {
            return Err(map_os_status(status));
        }

        let query = cf_dict(syms, 3)?;
        dict_set(
            syms,
            &query,
            syms.k_sec_class,
            syms.k_sec_class_generic_password,
        );
        dict_set(syms, &query, syms.k_sec_attr_service, cf_service.as_ptr());
        dict_set(syms, &query, syms.k_sec_attr_account, cf_account.as_ptr());

        let update = cf_dict(syms, 1)?;
        dict_set(syms, &update, syms.k_sec_value_data, cf_val.as_ptr());

        // SAFETY: Both `query` and `update` are valid CFDictionaryRefs.
        let update_status = unsafe { (syms.sec_item_update)(query.as_ptr(), update.as_ptr()) };
        if update_status == ERR_SEC_SUCCESS {
            Ok(())
        } else {
            Err(map_os_status(update_status))
        }
    }

    pub fn delete(service: &str, name: &str) -> Result<bool, KeychainError> {
        let syms = load_symbols()?;
        let cf_service = cf_string(syms, service)?;
        let cf_account = cf_string(syms, name)?;
        let query = cf_dict(syms, 3)?;
        dict_set(
            syms,
            &query,
            syms.k_sec_class,
            syms.k_sec_class_generic_password,
        );
        dict_set(syms, &query, syms.k_sec_attr_service, cf_service.as_ptr());
        dict_set(syms, &query, syms.k_sec_attr_account, cf_account.as_ptr());

        // SAFETY: `query` is a valid CFDictionaryRef.
        let status = unsafe { (syms.sec_item_delete)(query.as_ptr()) };
        match status {
            ERR_SEC_SUCCESS => Ok(true),
            ERR_SEC_ITEM_NOT_FOUND => Ok(false),
            other => Err(map_os_status(other)),
        }
    }
}

// ---- Linux pure-Rust Secret Service backend (zbus + RustCrypto, static musl friendly) ----

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;

    use secret_service::{EncryptionType, Error as SsError, SecretService};

    use super::{KeychainError, SecretString};

    fn run_async<F, T>(fut: F) -> Result<T, KeychainError>
    where
        F: std::future::Future<Output = Result<T, KeychainError>> + Send,
        T: Send,
    {
        // Callers may already be inside a current-thread Tokio runtime (CLI account and workspace commands),
        // where `block_in_place` panics. Run the Secret Service future on a scoped OS thread with its own
        // current-thread runtime instead; `thread::scope` keeps borrowed inputs valid without requiring `'static`.
        std::thread::scope(|scope| {
            scope
                .spawn(move || {
                    let rt = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|err| KeychainError::Other(err.to_string()))?;
                    rt.block_on(fut)
                })
                .join()
                .map_err(|_| {
                    KeychainError::Other("Secret Service credential task panicked.".to_owned())
                })?
        })
    }

    fn classify_ss_error(err: SsError) -> KeychainError {
        let message = err.to_string();
        match err {
            SsError::Unavailable => KeychainError::Unavailable(message),
            SsError::Locked | SsError::Prompt | SsError::PromptDisconnected => {
                KeychainError::AccessDenied(message)
            }
            SsError::Zbus(_) | SsError::ZbusFdo(_) => {
                let lower = message.to_ascii_lowercase();
                if lower.contains("org.freedesktop.secrets")
                    || lower.contains("serviceunknown")
                    || lower.contains("not provided by any .service")
                    || lower.contains("no such file or directory")
                    || lower.contains("connection refused")
                    || lower.contains("dbus_session_bus_address")
                    || lower.contains("autolaunch")
                    || lower.contains("machine-id")
                    || lower.contains("unable to determine session bus")
                    || lower.contains("cannot spawn a message bus")
                {
                    KeychainError::Unavailable(message)
                } else if lower.contains("accessdenied")
                    || lower.contains("locked")
                    || lower.contains("dismissed")
                {
                    KeychainError::AccessDenied(message)
                } else {
                    KeychainError::Other(message)
                }
            }
            _ => KeychainError::Other(message),
        }
    }

    fn attrs<'a>(service: &'a str, name: &'a str) -> HashMap<&'a str, &'a str> {
        HashMap::from([
            ("application", "sigo"),
            ("service", service),
            ("account", name),
        ])
    }

    pub fn get(service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
        run_async(async {
            let ss = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(classify_ss_error)?;
            let search = ss
                .search_items(attrs(service, name))
                .await
                .map_err(classify_ss_error)?;
            let item = if let Some(item) = search.unlocked.into_iter().next() {
                item
            } else if let Some(item) = search.locked.into_iter().next() {
                item.unlock().await.map_err(classify_ss_error)?;
                item
            } else {
                return Ok(None);
            };
            let bytes = item.get_secret().await.map_err(classify_ss_error)?;
            String::from_utf8(bytes)
                .map(|value| Some(SecretString::new(value)))
                .map_err(|_| KeychainError::Other("secret item is not valid UTF-8".to_owned()))
        })
    }

    pub fn set(service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
        run_async(async {
            let ss = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(classify_ss_error)?;
            let collection = ss
                .get_default_collection()
                .await
                .map_err(classify_ss_error)?;
            if collection.is_locked().await.map_err(classify_ss_error)? {
                collection.unlock().await.map_err(classify_ss_error)?;
            }
            collection
                .create_item(
                    &format!("Sigo CLI ({service})"),
                    attrs(service, name),
                    value.as_bytes(),
                    true,
                    "application/json",
                )
                .await
                .map_err(classify_ss_error)?;
            Ok(())
        })
    }

    pub fn delete(service: &str, name: &str) -> Result<bool, KeychainError> {
        run_async(async {
            let ss = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(classify_ss_error)?;
            let search = ss
                .search_items(attrs(service, name))
                .await
                .map_err(classify_ss_error)?;
            let mut deleted = false;
            for item in search.unlocked.into_iter().chain(search.locked) {
                if item.is_locked().await.map_err(classify_ss_error)? {
                    item.unlock().await.map_err(classify_ss_error)?;
                }
                item.delete().await.map_err(classify_ss_error)?;
                deleted = true;
            }
            Ok(deleted)
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use super::*;

    struct MockKeychain {
        mode: MockMode,
        items: Mutex<HashMap<(String, String), String>>,
    }

    #[derive(Clone)]
    enum MockMode {
        Ok,
        Unavailable,
        AccessDenied,
    }

    impl MockKeychain {
        fn new(mode: MockMode) -> Self {
            Self {
                mode,
                items: Mutex::new(HashMap::new()),
            }
        }
    }

    impl KeychainBackend for MockKeychain {
        fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
            match self.mode {
                MockMode::Ok => Ok(self
                    .items
                    .lock()
                    .unwrap()
                    .get(&(service.to_owned(), name.to_owned()))
                    .cloned()
                    .map(SecretString::new)),
                MockMode::Unavailable => Err(KeychainError::Unavailable("no dbus".to_owned())),
                MockMode::AccessDenied => {
                    Err(KeychainError::AccessDenied("keyring locked".to_owned()))
                }
            }
        }

        fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
            match self.mode {
                MockMode::Ok => {
                    self.items
                        .lock()
                        .unwrap()
                        .insert((service.to_owned(), name.to_owned()), value.to_owned());
                    Ok(())
                }
                MockMode::Unavailable => Err(KeychainError::Unavailable("no dbus".to_owned())),
                MockMode::AccessDenied => {
                    Err(KeychainError::AccessDenied("keyring locked".to_owned()))
                }
            }
        }

        fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError> {
            match self.mode {
                MockMode::Ok => Ok(self
                    .items
                    .lock()
                    .unwrap()
                    .remove(&(service.to_owned(), name.to_owned()))
                    .is_some()),
                MockMode::Unavailable => Err(KeychainError::Unavailable("no dbus".to_owned())),
                MockMode::AccessDenied => {
                    Err(KeychainError::AccessDenied("keyring locked".to_owned()))
                }
            }
        }
    }

    fn temp_state_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sigo-cred-{label}-{}", Uuid::new_v4()));
        create_private_dir_all(&dir).unwrap();
        dir
    }

    fn assert_same(left: &StoredAccountCredential, right: &StoredAccountCredential) {
        assert_eq!(left.kind, right.kind);
        assert_eq!(left.bearer.expose_secret(), right.bearer.expose_secret());
        assert_eq!(left.account_id, right.account_id);
        assert_eq!(left.receipt_id, right.receipt_id);
    }

    fn sample_cred() -> StoredAccountCredential {
        StoredAccountCredential {
            kind: CredentialKind::PersonalAccessToken,
            bearer: "sigo_pat_test_secret".to_owned().into(),
            account_id: "acc-1".to_owned(),
            receipt_id: Some(Uuid::new_v4().to_string()),
        }
    }

    #[test]
    fn stores_reads_and_clears_via_keychain_and_publishes_scope() {
        let dir = temp_state_dir("keychain");
        let store = AccountCredentialStore::with_backend(
            &dir,
            "https://api.sigo.sh",
            MockKeychain::new(MockMode::Ok),
            true,
        );
        let cred = sample_cred();
        assert_eq!(store.write(&cred).unwrap(), WriteStorageMode::Keychain);
        assert_same(&store.read().unwrap().unwrap(), &cred);
        assert!(has_completion_scope(&dir, "https://api.sigo.sh"));
        assert!(!store.fallback_file_path().exists());

        store.clear().unwrap();
        assert!(store.read().unwrap().is_none());
        assert!(!has_completion_scope(&dir, "https://api.sigo.sh"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stored_credential_debug_is_redacted_and_its_stored_json_is_stable() {
        let dir = temp_state_dir("redaction");
        let store = AccountCredentialStore::with_backend(
            &dir,
            "https://api.sigo.sh",
            MockKeychain::new(MockMode::Unavailable),
            true,
        );
        let cred = StoredAccountCredential {
            receipt_id: Some("receipt-1".to_owned()),
            ..sample_cred()
        };
        let rendered = format!("{cred:?}");
        assert!(rendered.contains("bearer: [REDACTED]"), "{rendered}");
        assert!(!rendered.contains("sigo_pat_test_secret"), "{rendered}");

        store.write(&cred).unwrap();
        assert_eq!(
            fs::read_to_string(store.fallback_file_path()).unwrap(),
            r#"{"kind":"personal_access_token","bearer":"sigo_pat_test_secret","accountId":"acc-1","receiptId":"receipt-1"}"#
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn linux_fallback_writes_0600_file_when_secret_service_unavailable() {
        let dir = temp_state_dir("fallback");
        let store = AccountCredentialStore::with_backend(
            &dir,
            "https://api.sigo.sh",
            MockKeychain::new(MockMode::Unavailable),
            true,
        );
        let cred = sample_cred();
        assert_eq!(
            store.write(&cred).unwrap(),
            WriteStorageMode::PrivateFileFallback
        );
        #[cfg(unix)]
        {
            let mode = fs::metadata(store.fallback_file_path())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
        assert_same(&store.read().unwrap().unwrap(), &cred);

        // Loosening permissions on the fallback file must fail closed on read.
        #[cfg(unix)]
        {
            fs::set_permissions(
                store.fallback_file_path(),
                fs::Permissions::from_mode(0o644),
            )
            .unwrap();
            assert!(store.read().is_err());
            fs::set_permissions(
                store.fallback_file_path(),
                fs::Permissions::from_mode(0o600),
            )
            .unwrap();
        }

        store.clear().unwrap();
        assert!(!store.fallback_file_path().exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn preserves_locked_or_denied_keychain_error_without_falling_back() {
        let dir = temp_state_dir("denied");
        let store = AccountCredentialStore::with_backend(
            &dir,
            "https://api.sigo.sh",
            MockKeychain::new(MockMode::AccessDenied),
            true,
        );
        let cred = sample_cred();
        let err = store.write(&cred).unwrap_err();
        assert!(matches!(err, KeychainError::AccessDenied(_)));
        assert!(!store.fallback_file_path().exists());

        let read_err = store.read().unwrap_err();
        assert!(matches!(read_err, KeychainError::AccessDenied(_)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_dlopen_keychain_roundtrip() {
        let service = "sh.sigo.cli.unit-test";
        let name = format!("test-{}", Uuid::new_v4());
        let backend = SystemKeychain;
        assert!(backend.get(service, &name).unwrap().is_none());
        backend.set(service, &name, "secret-v1").unwrap();
        assert_eq!(
            backend
                .get(service, &name)
                .unwrap()
                .unwrap()
                .expose_secret(),
            "secret-v1"
        );
        backend.set(service, &name, "secret-v2").unwrap();
        assert_eq!(
            backend
                .get(service, &name)
                .unwrap()
                .unwrap()
                .expose_secret(),
            "secret-v2"
        );
        assert!(backend.delete(service, &name).unwrap());
        assert!(backend.get(service, &name).unwrap().is_none());
    }
}
