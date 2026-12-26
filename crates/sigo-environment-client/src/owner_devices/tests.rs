use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Default)]
struct Owner {
    revocations: AtomicUsize,
    sign_outs: AtomicUsize,
}

impl OwnerDevicePort for Owner {
    type Error = ();
    fn confirm(&self, prompt: OwnerPrompt) -> BoxFuture<'_, Result<bool, ()>> {
        Box::pin(async move { Ok(!matches!(prompt, OwnerPrompt::Revoke(_))) })
    }
    fn decide(&self, action: OwnerDeviceAction) -> BoxFuture<'_, Result<bool, ()>> {
        assert!(matches!(action, OwnerDeviceAction::Revoke { .. }));
        self.revocations.fetch_add(1, Ordering::Relaxed);
        Box::pin(async { Ok(true) })
    }
    fn can_sign_out_others(&self) -> bool {
        true
    }
    fn sign_out_others(&self) -> BoxFuture<'_, Result<(), ()>> {
        let previous = self.sign_outs.fetch_add(1, Ordering::Relaxed);
        Box::pin(async move { if previous == 0 { Err(()) } else { Ok(()) } })
    }
}

#[tokio::test]
async fn retrying_sign_out_never_replays_revocation() {
    let owner = Owner::default();
    let device_id: DeviceId = "1".repeat(64).parse().unwrap();
    let named = OwnerDeviceAction::Revoke {
        device_id: device_id.clone(),
        ask_as: Some("Pixel".into()),
    };
    assert!(!named.apply(&owner).await.unwrap());
    assert_eq!(owner.revocations.load(Ordering::Relaxed), 0);
    let immediate = OwnerDeviceAction::Revoke {
        device_id,
        ask_as: None,
    };
    assert!(immediate.apply(&owner).await.unwrap());
    assert_eq!(owner.revocations.load(Ordering::Relaxed), 1);
    assert_eq!(owner.sign_outs.load(Ordering::Relaxed), 2);
}

use crate::{DeviceAccessInfo, PendingDeviceApprovalInfo};

#[test]
fn maps_policy_and_treats_missing_names_as_absent() {
    let device = DeviceAccessInfo {
        id: "1".repeat(64).parse().unwrap(),
        name: Some(String::new()),
        kind: None,
        added_via: "ticket".into(),
        added_at_ms: Some(1),
        last_active_at_ms: None,
        online: true,
        confirmed: false,
    };
    let approval = PendingDeviceApprovalInfo {
        device_id: "2".repeat(64).parse().unwrap(),
        name: Some("Pixel 8".into()),
        kind: Some("phone".into()),
        code: "K7QM-2XFD".into(),
        expires_at_ms: 9,
    };
    let devices = OwnerDevices::from(EnvironmentDevicesInfo {
        policy: "approve".into(),
        devices: vec![device],
        approvals: vec![approval],
        ..EnvironmentDevicesInfo::default()
    });
    assert!(devices.ask_before_connecting);
    assert_eq!(devices.devices[0].name, None);
    assert_eq!(devices.devices[0].kind, None);
    assert!(devices.devices[0].added_with_ticket);
    assert_eq!(devices.approvals[0].name.as_deref(), Some("Pixel 8"));
    assert!(!OwnerDevices::from(EnvironmentDevicesInfo::default()).ask_before_connecting);
}
