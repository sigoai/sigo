use super::run;
pub(crate) mod snapshot;

use super::signals::watch_signal;
use crate::binding_id::JsId;
use crate::composition::root;
use crate::{ShellError, add_phone};
use nsh_core::prelude::{ModuleCx, Signal, module, signal};
use sigo_types::id::DeviceId;

/// Shared Add phone controller for the workbench and Settings.
#[module]
pub struct SigoAddPhone;

#[module]
impl SigoAddPhone {
    /// Observe the shared attempt and render its current state.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<add_phone::PhonePairingSnapshot> {
        match root() {
            Ok(active) => {
                let receiver = active.add_phone.subscribe();
                let initial = receiver.borrow().clone();
                watch_signal(initial, receiver)
            }
            Err(_) => signal(add_phone::PhonePairingSnapshot::HostUnavailable),
        }
    }

    /// Attach an Add phone view.
    pub fn open(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.open(&active.runtime);
        }
    }

    /// Detach an Add phone view and cancel the attempt when the last view closes.
    pub fn close(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.close();
        }
    }

    /// Recheck the Account and Computer prerequisites.
    pub fn refresh(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.refresh(&active.runtime);
        }
    }

    /// Retry the same attempt against this Computer's Access authority.
    pub fn retry_status(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.retry_status();
        }
    }

    /// Open the Account browser flow and report a browser launch failure to Add phone.
    pub async fn sign_in(reopen: bool) -> Result<(), ShellError> {
        root()?.sign_in_for_phone(reopen).await
    }

    /// Link this Computer to the signed-in Account.
    pub fn link_computer(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.link(&active.runtime);
        }
    }

    /// Approves the exact request displayed by Add phone.
    pub async fn approve_phone(
        device_id: JsId<DeviceId>,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        run(|active| {
            active
                .add_phone
                .approve(device_id.into_inner(), code, expires_at_ms)
        })
        .await
    }

    /// Create a code for the confirmed Account and Computer.
    pub fn create_code(_cx: &mut ModuleCx) {
        if let Ok(active) = root() {
            active.add_phone.create(&active.runtime);
        }
    }
}
