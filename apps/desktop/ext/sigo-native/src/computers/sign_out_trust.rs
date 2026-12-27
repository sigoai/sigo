//! Bridge Account sign-out into the shell's remote trust lifecycle.

use sigo_account_client::DeviceTrustPort;
use sigo_shell_client::computers::SignOutTrust;
use sigo_types::BoxFuture;

pub(super) struct DesktopTrust(pub(super) SignOutTrust);

impl DeviceTrustPort for DesktopTrust {
    fn end_trust(&self) -> BoxFuture<'_, Vec<String>> {
        self.0.end_trust()
    }

    fn forget_device(&self) -> BoxFuture<'_, ()> {
        self.0.forget_device()
    }
}
