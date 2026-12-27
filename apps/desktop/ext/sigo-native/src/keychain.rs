//! Keychain adapter wiring for production, Desktop development, and automation.

#[cfg(any(debug_assertions, feature = "automation", test))]
use std::collections::BTreeMap;
#[cfg(all(unix, any(debug_assertions, feature = "automation", test)))]
use std::os::unix::fs::PermissionsExt;
#[cfg(any(debug_assertions, feature = "automation", test))]
use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(any(debug_assertions, feature = "automation", test))]
use std::sync::RwLock;

use sigo_account_client::DESKTOP_KEYCHAIN_SERVICE;
use sigo_account_client::{AccountError, KeychainPort, PlatformKeychainPort, StoredDesktopSession};
use sigo_platform::keychain::{KeychainBackend, KeychainError, SystemKeychain};
use sigo_types::secret::SecretString;

/// Environment variable backing the isolated file keychain in automation/test builds (`DF-02`).
#[cfg(any(debug_assertions, feature = "automation", test))]
pub const TEST_KEYCHAIN_FILE_ENV: &str = "SIGO_TEST_KEYCHAIN_FILE";

/// Opts a debug build into the OS credential store when set to `system`.
///
/// Debug builds are signed ad hoc by default and are also what `nsh test` and `cargo test` load, so
/// they stay in memory unless a launcher asks for the real store (`pnpm dev:desktop`).
#[cfg(debug_assertions)]
pub const DEV_KEYCHAIN_ENV: &str = "SIGO_DEV_KEYCHAIN";

/// OS credential store service. Debug builds never share items with the installed app: macOS ties
/// each item to the code signature that created it, and sharing one session would let either app
/// sign the other out.
#[cfg(not(debug_assertions))]
const SYSTEM_SERVICE: &str = DESKTOP_KEYCHAIN_SERVICE;
#[cfg(debug_assertions)]
const SYSTEM_SERVICE: &str = "sh.sigo.desktop.dev";

/// Isolated `KeychainBackend` for signed-out development and automation tests.
///
/// Persists secrets as JSON inside the temp directory specified by `SIGO_TEST_KEYCHAIN_FILE`
/// without ever touching macOS Keychain or Linux Secret Service.
#[cfg(any(debug_assertions, feature = "automation", test))]
#[derive(Debug, Clone)]
pub struct FileTestKeychain {
    path: Option<PathBuf>,
    entries: Arc<RwLock<BTreeMap<String, String>>>,
}

#[cfg(any(debug_assertions, feature = "automation", test))]
impl FileTestKeychain {
    /// Creates a test keychain backed by `path` (or memory-only if `None`), loading existing
    /// entries from disk if the file already exists.
    pub fn open(path: Option<PathBuf>) -> Self {
        let initial = path
            .as_deref()
            .and_then(|file| std::fs::read_to_string(file).ok())
            .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            entries: Arc::new(RwLock::new(initial)),
        }
    }

    /// Reads an entry by raw key (used by `test.keychain.get`).
    #[cfg(any(feature = "automation", test))]
    pub fn get_raw(&self, key: &str) -> Option<String> {
        let guard = self.entries.read().ok()?;
        guard.get(key).cloned()
    }

    /// Writes an entry by raw key and persists to disk if configured (used by `test.keychain.set`).
    pub fn set_raw(&self, key: &str, value: &str) -> Result<(), KeychainError> {
        {
            let mut guard = self
                .entries
                .write()
                .map_err(|_| KeychainError::Other("test keychain lock poisoned".into()))?;
            guard.insert(key.to_owned(), value.to_owned());
        }
        self.flush()
    }

    /// Deletes an entry by raw key and persists to disk if configured (used by `test.keychain.delete`).
    pub fn delete_raw(&self, key: &str) -> Result<bool, KeychainError> {
        let removed = {
            let mut guard = self
                .entries
                .write()
                .map_err(|_| KeychainError::Other("test keychain lock poisoned".into()))?;
            guard.remove(key).is_some()
        };
        if removed {
            self.flush()?;
        }
        Ok(removed)
    }

    /// Lists all keys currently stored in the test keychain (used by `test.keychain.list`).
    #[cfg(any(feature = "automation", test))]
    pub fn list_keys(&self) -> Vec<String> {
        self.entries
            .read()
            .map(|guard| guard.keys().cloned().collect())
            .unwrap_or_default()
    }

    fn flush(&self) -> Result<(), KeychainError> {
        let Some(path) = self.path.as_deref() else {
            return Ok(());
        };
        let snapshot = self
            .entries
            .read()
            .map_err(|_| KeychainError::Other("test keychain lock poisoned".into()))?
            .clone();
        if let Some(parent) = Path::new(path).parent() {
            std::fs::create_dir_all(parent).map_err(|err| {
                KeychainError::Other(format!("create keychain dir failed: {err}"))
            })?;
        }
        let encoded = serde_json::to_string_pretty(&snapshot)
            .map_err(|err| KeychainError::Other(format!("serialize keychain failed: {err}")))?;
        std::fs::write(path, encoded)
            .map_err(|err| KeychainError::Other(format!("write keychain file failed: {err}")))?;
        #[cfg(unix)]
        {
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    fn composite_key(service: &str, name: &str) -> String {
        format!("{service}:{name}")
    }
}

#[cfg(any(debug_assertions, feature = "automation", test))]
impl KeychainBackend for FileTestKeychain {
    fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
        let key = Self::composite_key(service, name);
        let guard = self
            .entries
            .read()
            .map_err(|_| KeychainError::Other("test keychain lock poisoned".into()))?;
        Ok(guard.get(&key).cloned().map(SecretString::new))
    }

    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
        let key = Self::composite_key(service, name);
        self.set_raw(&key, value)
    }

    fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError> {
        let key = Self::composite_key(service, name);
        self.delete_raw(&key)
    }
}

/// Composition-root keychain wrapper selecting an isolated backend for signed-out development
/// and automation, and `SystemKeychain` for regular launches.
#[derive(Clone)]
pub struct DesktopKeychain {
    port: Arc<dyn KeychainPort>,
    #[cfg(any(debug_assertions, feature = "automation", test))]
    test_backend: Option<FileTestKeychain>,
}

impl DesktopKeychain {
    /// Constructs the keychain from the runtime environment.
    ///
    /// Release builds always use `sigo-platform`'s `SystemKeychain`. Automation builds honor
    /// `SIGO_TEST_KEYCHAIN_FILE` (falling back to an isolated in-memory store when `SIGO_AUTOMATION_SOCKET`
    /// is active). Debug builds use an in-memory store unless `SIGO_DEV_KEYCHAIN=system`, so tests
    /// never touch the host macOS Keychain.
    pub fn from_env() -> Self {
        #[cfg(feature = "automation")]
        {
            let file_path = std::env::var_os(TEST_KEYCHAIN_FILE_ENV)
                .map(PathBuf::from)
                .filter(|path| !path.as_os_str().is_empty());
            let automation_active =
                std::env::var_os("SIGO_AUTOMATION_SOCKET").is_some_and(|v| !v.is_empty());
            if file_path.is_some() || automation_active {
                return Self::with_isolated_backend(file_path);
            }
        }

        #[cfg(debug_assertions)]
        if !uses_system_keychain(std::env::var(DEV_KEYCHAIN_ENV).ok().as_deref()) {
            return Self::with_isolated_backend(None);
        }

        let port: Arc<dyn KeychainPort> = Arc::new(PlatformKeychainPort::with_backend(
            SystemKeychain,
            SYSTEM_SERVICE,
        ));
        Self {
            port,
            #[cfg(any(debug_assertions, feature = "automation", test))]
            test_backend: None,
        }
    }

    /// Constructs an isolated test keychain backed by `path` (or memory if `None`).
    #[cfg(any(feature = "automation", test))]
    pub fn for_test(path: Option<PathBuf>) -> Self {
        Self::with_isolated_backend(path)
    }

    #[cfg(any(debug_assertions, feature = "automation", test))]
    pub(crate) fn with_isolated_backend(path: Option<PathBuf>) -> Self {
        let backend = FileTestKeychain::open(path);
        let port: Arc<dyn KeychainPort> = Arc::new(PlatformKeychainPort::with_backend(
            backend.clone(),
            DESKTOP_KEYCHAIN_SERVICE,
        ));
        Self {
            port,
            test_backend: Some(backend),
        }
    }

    /// Returns the `KeychainPort` injected into `AccountClient`.
    pub fn port(&self) -> Arc<dyn KeychainPort> {
        Arc::clone(&self.port)
    }

    /// Returns the isolated test backend when active (used by `automation.rs` `test.keychain.*`).
    #[cfg(any(feature = "automation", test))]
    pub fn test_backend(&self) -> Option<&FileTestKeychain> {
        self.test_backend.as_ref()
    }

    /// Reads a named secret from the active Desktop keychain backend.
    pub fn get_secret(&self, name: &str) -> Result<Option<SecretString>, KeychainError> {
        #[cfg(any(debug_assertions, feature = "automation", test))]
        if let Some(backend) = &self.test_backend {
            return backend.get(DESKTOP_KEYCHAIN_SERVICE, name);
        }
        SystemKeychain.get(SYSTEM_SERVICE, name)
    }

    /// Writes a named secret to the active Desktop keychain backend.
    pub fn set_secret(&self, name: &str, value: &str) -> Result<(), KeychainError> {
        #[cfg(any(debug_assertions, feature = "automation", test))]
        if let Some(backend) = &self.test_backend {
            return backend.set(DESKTOP_KEYCHAIN_SERVICE, name, value);
        }
        SystemKeychain.set(SYSTEM_SERVICE, name, value)
    }

    /// Deletes a named secret from the active Desktop keychain backend.
    pub fn delete_secret(&self, name: &str) -> Result<bool, KeychainError> {
        #[cfg(any(debug_assertions, feature = "automation", test))]
        if let Some(backend) = &self.test_backend {
            return backend.delete(DESKTOP_KEYCHAIN_SERVICE, name);
        }
        SystemKeychain.delete(SYSTEM_SERVICE, name)
    }
}

/// Whether a debug build may use the OS credential store; anything but `system` stays isolated.
#[cfg(debug_assertions)]
fn uses_system_keychain(configured: Option<&str>) -> bool {
    configured == Some("system")
}

impl KeychainPort for DesktopKeychain {
    fn load_desktop_sign_in(&self) -> Result<Option<SecretString>, AccountError> {
        self.port.load_desktop_sign_in()
    }

    fn save_desktop_sign_in(&self, record: &SecretString) -> Result<(), AccountError> {
        self.port.save_desktop_sign_in(record)
    }

    fn clear_desktop_sign_in(&self) -> Result<(), AccountError> {
        self.port.clear_desktop_sign_in()
    }

    fn load_session(
        &self,
        service_origin: &str,
    ) -> Result<Option<StoredDesktopSession>, AccountError> {
        self.port.load_session(service_origin)
    }

    fn save_session(&self, session: &StoredDesktopSession) -> Result<(), AccountError> {
        self.port.save_session(session)
    }

    fn clear_session(&self, service_origin: &str) -> Result<bool, AccountError> {
        self.port.clear_session(service_origin)
    }
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::{DESKTOP_KEYCHAIN_SERVICE, SYSTEM_SERVICE, uses_system_keychain};

    #[test]
    fn debug_builds_need_an_explicit_opt_in_for_the_system_keychain() {
        assert!(uses_system_keychain(Some("system")));
        for configured in [None, Some(""), Some("1"), Some("memory")] {
            assert!(!uses_system_keychain(configured), "{configured:?}");
        }
    }

    #[test]
    fn debug_builds_never_share_items_with_the_installed_app() {
        assert_ne!(SYSTEM_SERVICE, DESKTOP_KEYCHAIN_SERVICE);
    }
}
