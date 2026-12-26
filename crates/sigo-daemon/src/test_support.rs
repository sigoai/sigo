//! Shared test-only Host daemon state construction.

use crate::rpc_router::DaemonRouter;
use crate::rpc_server::HostRuntime;
use crate::streams::TerminalStreamManager;
use sigo_access::{
    AccessManager, AccessPolicy, Config, DeviceId, OfflineAccess, TicketRedemptionOutcome,
};
use sigo_host_state::SupervisionRegistry;
use sigo_runtime_supervisor::{RuntimeSupervisor, RuntimeSupervisorConfig};
use sigo_types::id::EnvironmentId;
use std::path::Path;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

pub(crate) const TEST_PID: u32 = 4242;

/// The same service assembly as startup, with an isolated socket-free test host.
pub(crate) fn test_router(
    state_dir: &Path,
    environment_id: &EnvironmentId,
    streams: &TerminalStreamManager,
    supervision: SupervisionRegistry,
    features: &[&str],
    allow_remote_writes: bool,
    explainer_outbox: Option<sigo_explainers::ExplainerOutbox>,
) -> DaemonRouter {
    let tasks = TaskTracker::new();
    let shutdown = CancellationToken::new();
    let access = crate::access_ports::daemon_access(state_dir);
    let inbox = crate::inbox_wiring::wire_inbox_default(
        environment_id.clone(),
        "This computer".to_owned(),
        state_dir,
        streams,
        supervision.clone(),
        sigo_inbox::DEFAULT_SNOOZE_MS,
        access.clone(),
        shutdown.clone(),
        tasks.clone(),
        None,
    );
    let runtime = RuntimeSupervisor::new(
        RuntimeSupervisorConfig::from_env(state_dir.to_owned(), environment_id.clone()),
        supervision.clone(),
    );
    let host = HostRuntime {
        state_dir: state_dir.to_owned(),
        relay_state: sigo_relay_host::RelayState::new(),
        supervision,
        access,
        inbox: inbox.inbox.clone(),
        runtime,
        explainer_outbox,
    };
    let peer = sigo_peer_environment::Config::new(state_dir, tasks)
        .with_app_version("0.1.0")
        .with_features(features.iter().map(ToString::to_string).collect())
        .with_workbench_origin("http://127.0.0.1:1")
        .with_allow_remote_writes(allow_remote_writes)
        .with_shutdown(shutdown.clone());
    let holder = sigo_store::HolderRecord {
        host: "cli".into(),
        pid: TEST_PID,
        started_at: 1_700_000_000_000,
    };
    let environment = crate::daemon::environment_dependencies(
        &host,
        streams,
        &inbox,
        &holder,
        &peer,
        sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS,
        None,
    );
    DaemonRouter::assemble(
        host,
        streams,
        &inbox,
        environment_id.clone(),
        environment,
        peer,
        crate::new_workspace_replica_manager(state_dir, None, &shutdown),
    )
}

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
