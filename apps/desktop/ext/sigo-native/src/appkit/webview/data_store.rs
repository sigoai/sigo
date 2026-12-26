//! Per-account `WKWebsiteDataStore` selection and sign-out wipe (`removeDataStoreForIdentifier:`)
//! for `sigo.webview` (ADR-0087 §5, SIGO-1059).

use sigo_types::id::AccountId;
use std::sync::Arc;
use std::time::Duration;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::rc::{Allocated, Retained};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool};
use nsh_platform_macos::objc2::{msg_send, sel};
use nsh_platform_macos::objc2_foundation::NSString;

/// Maximum retries for `WKWebsiteDataStore.removeDataStoreForIdentifier:` after `WKWebView`
/// deallocation so WebKit's NetworkProcess has time to close file handles.
const MAX_REMOVE_ATTEMPTS: u8 = 4;

/// Configures `config.websiteDataStore` on the main thread for `account_id`.
///
/// - When the launch configuration keeps Web data for `account_id`, assigns the deterministic per-account
///   persistent `WKWebsiteDataStore` via `dataStoreForIdentifier:` (macOS 14+) and returns its
///   UUIDv5 string.
/// - Otherwise assigns `nonPersistentDataStore` and returns `None`.
///
/// # Safety
/// Must be called on the macOS AppKit main thread with a valid `WKWebViewConfiguration` object.
pub(crate) unsafe fn configure_website_data_store(
    config: &AnyObject,
    account_id: Option<&AccountId>,
) -> Option<String> {
    let store_cls = AnyClass::get(c"WKWebsiteDataStore")?;
    let store_uuid = account_id.and_then(|id| crate::launch::current().web_data.store_uuid(id));

    // The caller guarantees the main thread and a valid `WKWebViewConfiguration`.
    let store: Option<Retained<AnyObject>> = if let Some(uuid) = &store_uuid {
        // SAFETY: `respondsToSelector:` takes a selector and returns a BOOL.
        let responds: Bool =
            unsafe { msg_send![store_cls, respondsToSelector: sel!(dataStoreForIdentifier:)] };
        if responds.as_bool() {
            AnyClass::get(c"NSUUID").and_then(|uuid_cls| {
                // SAFETY: `+alloc` on NSUUID returns an uninitialized instance.
                let alloc: Allocated<AnyObject> = unsafe { msg_send![uuid_cls, alloc] };
                // SAFETY: `initWithUUIDString:` takes an NSString and returns nil when invalid.
                let ns_uuid: Option<Retained<AnyObject>> =
                    unsafe { msg_send![alloc, initWithUUIDString: &*NSString::from_str(uuid)] };
                // SAFETY: macOS 14+ `+dataStoreForIdentifier:` (checked above) takes an NSUUID.
                ns_uuid.map(|u| unsafe { msg_send![store_cls, dataStoreForIdentifier: &*u] })
            })
        } else {
            None
        }
    } else {
        // SAFETY: `+nonPersistentDataStore` returns a retained data store.
        Some(unsafe { msg_send![store_cls, nonPersistentDataStore] })
    };

    if let Some(store) = store {
        // SAFETY: `setWebsiteDataStore:` takes a live WKWebsiteDataStore and returns void.
        let _: () = unsafe { msg_send![config, setWebsiteDataStore: &*store] };
    }

    store_uuid
}

/// Removes the persistent per-account `WKWebsiteDataStore` on sign-out after the `WKWebView` has
/// been destroyed, retrying with short Tokio delays if WebKit's NetworkProcess is still closing.
pub(crate) fn remove_data_store_with_retry(
    spawner: &crate::runtime::RuntimeSpawner,
    account_id: AccountId,
    uuid: String,
    attempt: u8,
    on_complete: Arc<dyn Fn(AccountId, String, bool, Option<String>) + Send + Sync>,
) {
    let delay_ms: u64 = if attempt == 0 { 80 } else { 200 };
    let spawner_next = spawner.clone();
    let shutdown = spawner.shutdown_token();
    spawner.spawn_tracked(async move {
        tokio::select! {
            () = shutdown.cancelled() => return,
            () = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
        }
        DispatchQueue::main().exec_async(move || {
            let Some(store_cls) = AnyClass::get(c"WKWebsiteDataStore") else {
                on_complete(
                    account_id,
                    uuid,
                    false,
                    Some("WKWebsiteDataStore class unavailable".into()),
                );
                return;
            };
            let Some(uuid_cls) = AnyClass::get(c"NSUUID") else {
                on_complete(account_id, uuid, false, Some("NSUUID unavailable".into()));
                return;
            };

            // macOS 14+ WKWebsiteDataStore.removeDataStoreForIdentifier:completionHandler: invoked
            // on the main queue.
            {
                // SAFETY: `respondsToSelector:` takes a selector and returns a BOOL.
                let responds: Bool = unsafe {
                    msg_send![
                        store_cls,
                        respondsToSelector: sel!(removeDataStoreForIdentifier:completionHandler:)
                    ]
                };
                if !responds.as_bool() {
                    on_complete(
                        account_id,
                        uuid,
                        false,
                        Some("removeDataStoreForIdentifier: requires macOS 14+".into()),
                    );
                    return;
                }
                // SAFETY: `+alloc` on NSUUID returns an uninitialized instance.
                let alloc: Allocated<AnyObject> = unsafe { msg_send![uuid_cls, alloc] };
                // SAFETY: `initWithUUIDString:` takes an NSString and returns nil when invalid.
                let ns_uuid: Option<Retained<AnyObject>> =
                    unsafe { msg_send![alloc, initWithUUIDString: &*NSString::from_str(&uuid)] };
                let Some(ns_uuid) = ns_uuid else {
                    on_complete(account_id, uuid, false, Some("invalid NSUUID".into()));
                    return;
                };

                // WebKit creates its main run loop with the first data store object. Removal before
                // any Web surface was built would answer on a run loop that does not exist and crash.
                // SAFETY: `+nonPersistentDataStore` returns a retained data store.
                let _webkit_ready: Retained<AnyObject> =
                    unsafe { msg_send![store_cls, nonPersistentDataStore] };

                let acct_cb = account_id.clone();
                let uuid_cb = uuid.clone();
                let done_cb = Arc::clone(&on_complete);
                let spawner_retry = spawner_next.clone();
                let block = RcBlock::new(move |error: *mut AnyObject| {
                    if error.is_null() {
                        tracing::info!(
                            account_id = %acct_cb,
                            store_uuid = %uuid_cb,
                            attempt,
                            "removed per-account WKWebsiteDataStore"
                        );
                        done_cb(acct_cb.clone(), uuid_cb.clone(), true, None);
                    } else {
                        // SAFETY: Non-null NSError passed by WebKit completion handler.
                        let desc: Retained<NSString> =
                            unsafe { msg_send![error, localizedDescription] };
                        let msg = desc.to_string();
                        tracing::warn!(
                            account_id = %acct_cb,
                            store_uuid = %uuid_cb,
                            attempt,
                            error = %msg,
                            "WKWebsiteDataStore removal attempt failed"
                        );
                        if attempt < MAX_REMOVE_ATTEMPTS {
                            remove_data_store_with_retry(
                                &spawner_retry,
                                acct_cb.clone(),
                                uuid_cb.clone(),
                                attempt + 1,
                                Arc::clone(&done_cb),
                            );
                        } else {
                            done_cb(acct_cb.clone(), uuid_cb.clone(), false, Some(msg));
                        }
                    }
                });

                // SAFETY: the class responds to the selector (checked above), which takes a live
                // NSUUID and a completion block and returns void.
                unsafe {
                    let _: () = msg_send![
                        store_cls,
                        removeDataStoreForIdentifier: &*ns_uuid,
                        completionHandler: &*block
                    ];
                }
            }
        });
    });
}
