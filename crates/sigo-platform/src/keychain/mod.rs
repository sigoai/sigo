//! Secrets in the user's OS credential store: macOS Keychain or Linux Secret Service.

use std::fmt;

use sigo_types::secret::SecretString;

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeychainError {
    /// This host has no credential store, so a caller may use its own fallback.
    Unavailable(String),
    /// The store exists but refused access: locked, denied, or the prompt was dismissed. A caller
    /// must not fall back.
    AccessDenied(String),
    Other(String),
}

impl fmt::Display for KeychainError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable(message) => write!(f, "keychain unavailable: {message}"),
            Self::AccessDenied(message) => write!(f, "keychain access denied: {message}"),
            Self::Other(message) => write!(f, "keychain error: {message}"),
        }
    }
}

impl std::error::Error for KeychainError {}

/// Credential store that addresses each secret by service and account name.
pub trait KeychainBackend: Send + Sync {
    fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError>;
    /// Creates or replaces the secret.
    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError>;
    /// Returns whether the secret existed.
    fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError>;
}

/// The credential store of the current user. Nothing is loaded or contacted before the first call.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemKeychain;

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl KeychainBackend for SystemKeychain {
    fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
        platform::get(service, name)
    }

    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
        platform::set(service, name, value)
    }

    fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError> {
        platform::delete(service, name)
    }
}

/// Secrets by service and account name.
#[cfg(feature = "test-support")]
type FakeItems = std::collections::HashMap<(String, String), SecretString>;

/// In-memory credential store that can refuse every call.
#[cfg(feature = "test-support")]
#[derive(Debug, Default)]
pub struct FakeKeychain {
    items: std::sync::Mutex<FakeItems>,
    failure: Option<KeychainError>,
}

#[cfg(feature = "test-support")]
impl FakeKeychain {
    pub fn failing(error: KeychainError) -> Self {
        Self {
            failure: Some(error),
            ..Self::default()
        }
    }

    fn items(&self) -> Result<std::sync::MutexGuard<'_, FakeItems>, KeychainError> {
        use sigo_types::sync::MutexExt;
        match &self.failure {
            Some(error) => Err(error.clone()),
            None => Ok(self.items.lock_unpoisoned()),
        }
    }
}

#[cfg(feature = "test-support")]
impl KeychainBackend for FakeKeychain {
    fn get(&self, service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
        let key = (service.to_owned(), name.to_owned());
        Ok(self.items()?.get(&key).cloned())
    }

    fn set(&self, service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
        let key = (service.to_owned(), name.to_owned());
        self.items()?
            .insert(key, SecretString::new(value.to_owned()));
        Ok(())
    }

    fn delete(&self, service: &str, name: &str) -> Result<bool, KeychainError> {
        let key = (service.to_owned(), name.to_owned());
        Ok(self.items()?.remove(&key).is_some())
    }
}
