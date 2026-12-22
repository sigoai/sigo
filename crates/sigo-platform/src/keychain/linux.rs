//! Secret Service over D-Bus in pure Rust, so the static musl build needs no C library.

use std::collections::HashMap;

use secret_service::{EncryptionType, Error as SsError, SecretService};

use super::{KeychainError, SecretString};

fn run_async<F, T>(fut: F) -> Result<T, KeychainError>
where
    F: Future<Output = Result<T, KeychainError>> + Send,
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

fn classify_ss_error(err: &SsError) -> KeychainError {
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

pub(super) fn get(service: &str, name: &str) -> Result<Option<SecretString>, KeychainError> {
    run_async(async {
        let ss = SecretService::connect(EncryptionType::Dh)
            .await
            .map_err(|err| classify_ss_error(&err))?;
        let search = ss
            .search_items(attrs(service, name))
            .await
            .map_err(|err| classify_ss_error(&err))?;
        let item = if let Some(item) = search.unlocked.into_iter().next() {
            item
        } else if let Some(item) = search.locked.into_iter().next() {
            item.unlock().await.map_err(|err| classify_ss_error(&err))?;
            item
        } else {
            return Ok(None);
        };
        let bytes = item
            .get_secret()
            .await
            .map_err(|err| classify_ss_error(&err))?;
        String::from_utf8(bytes)
            .map(|value| Some(SecretString::new(value)))
            .map_err(|_| KeychainError::Other("secret item is not valid UTF-8".to_owned()))
    })
}

pub(super) fn set(service: &str, name: &str, value: &str) -> Result<(), KeychainError> {
    run_async(async {
        let ss = SecretService::connect(EncryptionType::Dh)
            .await
            .map_err(|err| classify_ss_error(&err))?;
        let collection = ss
            .get_default_collection()
            .await
            .map_err(|err| classify_ss_error(&err))?;
        if collection
            .is_locked()
            .await
            .map_err(|err| classify_ss_error(&err))?
        {
            collection
                .unlock()
                .await
                .map_err(|err| classify_ss_error(&err))?;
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
            .map_err(|err| classify_ss_error(&err))?;
        Ok(())
    })
}

pub(super) fn delete(service: &str, name: &str) -> Result<bool, KeychainError> {
    run_async(async {
        let ss = SecretService::connect(EncryptionType::Dh)
            .await
            .map_err(|err| classify_ss_error(&err))?;
        let search = ss
            .search_items(attrs(service, name))
            .await
            .map_err(|err| classify_ss_error(&err))?;
        let mut deleted = false;
        for item in search.unlocked.into_iter().chain(search.locked) {
            if item
                .is_locked()
                .await
                .map_err(|err| classify_ss_error(&err))?
            {
                item.unlock().await.map_err(|err| classify_ss_error(&err))?;
            }
            item.delete().await.map_err(|err| classify_ss_error(&err))?;
            deleted = true;
        }
        Ok(deleted)
    })
}
