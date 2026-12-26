//! Shared test-only Host daemon state construction.

use sigo_access::{
    AccessManager, AccessPolicy, Config, DeviceId, OfflineAccess, TicketRedemptionOutcome,
};
use std::path::Path;
/// Trusts one device for a test whose subject is not New-device approval, which is on by default.
pub(crate) async fn trust_device(state_dir: &Path, access: &AccessManager, device_id: &DeviceId) {
    OfflineAccess::new(Config::new(state_dir))
        .set_policy(AccessPolicy::Trust)
        .unwrap();
    let ticket = access.issue_add_device_code().await.unwrap().code;
    assert_eq!(
        access.redeem_channel_ticket(device_id, &ticket, None).await,
        TicketRedemptionOutcome::Trusted
    );
}
