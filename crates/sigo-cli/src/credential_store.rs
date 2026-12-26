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
use sigo_platform::host::effective_user_id;
pub use sigo_platform::keychain::{KeychainBackend, KeychainError, SystemKeychain};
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

/// Keychain access may wait for user consent. Keep it and the private-file
/// fallback under the same cross-process lock on a credential-owned thread.
struct CredentialJob(Option<std::thread::JoinHandle<()>>);

impl Drop for CredentialJob {
    fn drop(&mut self) {
        if let Some(worker) = self.0.take() {
            let _ = worker.join();
        }
    }
}

impl AccountCredentialStore<SystemKeychain> {
    pub(crate) async fn run<T: Send + 'static>(
        state_dir: &Path,
        service_origin: &str,
        operation: impl FnOnce(&Self) -> Result<T, KeychainError> + Send + 'static,
    ) -> Result<T, KeychainError> {
        let state_dir = state_dir.to_owned();
        let service_origin = service_origin.to_owned();
        let (reply, result) = tokio::sync::oneshot::channel();
        #[expect(
            clippy::disallowed_methods,
            reason = "credential owner joins its Keychain or Secret Service operation on drop"
        )]
        let worker = std::thread::Builder::new()
            .name("sigo-account-credential".into())
            .spawn(move || {
                let store = Self::open(&state_dir, &service_origin);
                let _ = reply.send(operation(&store));
            })
            .map_err(|err| KeychainError::Other(err.to_string()))?;
        let _job = CredentialJob(Some(worker));
        result
            .await
            .map_err(|_| KeychainError::Other("Credential worker stopped.".to_owned()))?
    }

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
        if meta.uid() != effective_user_id() || (meta.permissions().mode() & 0o077) != 0 {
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
        if meta.uid() != effective_user_id() || (meta.permissions().mode() & 0o777) != 0o600 {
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

#[cfg(test)]
mod tests {
    use sigo_platform::keychain::FakeKeychain;

    use super::*;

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
            FakeKeychain::default(),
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
            FakeKeychain::failing(KeychainError::Unavailable("no dbus".to_owned())),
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
            FakeKeychain::failing(KeychainError::Unavailable("no dbus".to_owned())),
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
            FakeKeychain::failing(KeychainError::AccessDenied("keyring locked".to_owned())),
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
}
