//! Isolated Desktop keychain for development and automation. Release builds do not contain it.

use std::collections::BTreeMap;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use sigo_platform::keychain::{KeychainBackend, KeychainError};
use sigo_types::secret::SecretString;

/// Isolated `KeychainBackend` for signed-out development and automation tests.
///
/// Persists secrets as JSON inside the temp directory specified by `SIGO_TEST_KEYCHAIN_FILE`
/// without ever touching macOS Keychain or Linux Secret Service.
#[derive(Debug, Clone)]
pub struct FileTestKeychain {
    path: Option<PathBuf>,
    entries: Arc<RwLock<BTreeMap<String, String>>>,
}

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
