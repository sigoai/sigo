//! Follows the new devices that wait to be let in to one Computer.
//!
//! shortcut: asks the Computer again and again, subscribe when its Host publishes these requests.

use std::time::Duration;

use sigo_environment_client::EnvironmentClient;
use sigo_types::id::EnvironmentId;

use super::{ComputerWatch, connected};
use crate::{DeviceAnswer, DeviceRequest, WorkbenchProjection};

/// The person holds the new device in their hand and looks at this Mac.
const OWN_INTERVAL: Duration = Duration::from_secs(2);
/// Another Computer is asked over the network.
const REMOTE_INTERVAL: Duration = Duration::from_secs(10);

impl ComputerWatch {
    pub(super) async fn follow_devices(&self, id: &EnvironmentId, env: &EnvironmentClient) {
        let own = self
            .port
            .local_environment()
            .is_some_and(|local| local.same_client(env));
        let pause = if own { OWN_INTERVAL } else { REMOTE_INTERVAL };
        loop {
            connected(env).await;
            read_device_requests(&self.driver.projection, id, env).await;
            tokio::time::sleep(pause).await;
        }
    }
}

/// Without an answer the known requests stay, and each ends by itself when its time runs out.
async fn read_device_requests(
    projection: &WorkbenchProjection,
    environment_id: &EnvironmentId,
    env: &EnvironmentClient,
) {
    let Ok(devices) = env.list_devices().await else {
        return;
    };
    let requests = devices.approvals.into_iter().map(|asked| DeviceRequest {
        device_id: asked.device_id,
        name: asked.name.unwrap_or_default(),
        kind: asked.kind.unwrap_or_default(),
        code: asked.code,
        expires_at_ms: asked.expires_at_ms,
    });
    let answer = DeviceAnswer {
        requests: requests.collect(),
        trusted: devices.devices.into_iter().map(|one| one.id).collect(),
        refused: devices.revoked_ids,
    };
    projection.set_device_requests(environment_id, answer);
}
