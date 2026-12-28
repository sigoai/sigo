//! What was typed to a Bot before signing in goes along (decision 0227: signing in loses nothing).
//!
//! The page without an account keeps its storage in memory only, and the account has a store of its
//! own. So the unsent messages, and nothing else, are read before the first page goes away and are
//! written before the next one starts. The page itself gives them to the account
//! (`bot-draft-storage.ts`). Nothing is carried the other way: signing out erases the store.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::time::Duration;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2_foundation::NSString;
use tokio::sync::oneshot;

use super::ACTIVE_WEBVIEW;

/// `localStorage` keys of the unsent messages (`docs/agents/storage-dictionary.md`).
const KEY_PREFIX: &str = "sigo:bot-draft:v1:";
/// Signing in never waits for a page that does not answer.
const READ_TIMEOUT: Duration = Duration::from_millis(500);

/// Unsent messages by their `localStorage` key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SignedOutDrafts(BTreeMap<String, String>);

impl SignedOutDrafts {
    fn parse(json: &str) -> Option<Self> {
        let mut kept: BTreeMap<String, String> = serde_json::from_str(json).ok()?;
        kept.retain(|key, _| key.starts_with(KEY_PREFIX));
        (!kept.is_empty()).then_some(Self(kept))
    }

    /// Writes them at the start of the first document of a view. `sessionStorage` lives as long as
    /// the view, so a reload does not bring back what was sent since.
    pub(super) fn restore_script(&self) -> String {
        let drafts = serde_json::to_string(&self.0).unwrap_or_else(|_| "{}".to_owned());
        format!(
            ";(() => {{ try {{
                if (sessionStorage.getItem('sigo:signed-out-drafts')) return;
                sessionStorage.setItem('sigo:signed-out-drafts', '1');
                for (const [key, value] of Object.entries({drafts})) {{
                    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
                }}
            }} catch {{}} }})();"
        )
    }

    /// Reads them from the page on screen. `None` without a page, or when nothing is unsent.
    pub(crate) async fn read() -> Option<Self> {
        let (tx, rx) = oneshot::channel();
        DispatchQueue::main().exec_async(move || {
            let web = ACTIVE_WEBVIEW.with(|slot| {
                let guard = slot.borrow();
                let state = guard.as_ref()?.0.borrow();
                state.live.as_ref().map(|live| live.web.clone())
            });
            let Some(web) = web else { return };
            let tx = RefCell::new(Some(tx));
            let callback = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
                let Some(tx) = tx.borrow_mut().take() else {
                    return;
                };
                if error.is_null() && !result.is_null() {
                    // SAFETY: The script returns a string, bridged as an NSString.
                    let json: Retained<NSString> = unsafe { msg_send![result, description] };
                    let _ = tx.send(json.to_string());
                }
            });
            let script = NSString::from_str(&format!(
                "JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('{KEY_PREFIX}'))))"
            ));
            // SAFETY: The retained Web view is on the AppKit main thread. WebKit copies the callback.
            unsafe {
                let _: () =
                    msg_send![&web, evaluateJavaScript: &*script, completionHandler: &*callback];
            }
        });
        let json = tokio::time::timeout(READ_TIMEOUT, rx).await.ok()?.ok()?;
        Self::parse(&json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_unsent_messages_are_carried() {
        let read =
            r#"{"sigo:bot-draft:v1:o:signed-out:e:b":"\"hi </script>\"","sigo-account:token":"x"}"#;
        let drafts = SignedOutDrafts::parse(read).expect("one draft");
        let script = drafts.restore_script();
        assert!(script.contains(r#""sigo:bot-draft:v1:o:signed-out:e:b":"\"hi </script>\"""#));
        assert!(!script.contains("sigo-account"));
    }

    #[test]
    fn nothing_unsent_is_nothing_to_carry() {
        for read in ["{}", r#"{"sigo:other":"x"}"#, "null", ""] {
            assert_eq!(SignedOutDrafts::parse(read), None, "{read}");
        }
    }
}
