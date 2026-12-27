//! OS user-service lifecycle and verified runtime launch.

mod bundled_runtime;
mod command_shim;
mod service;

pub use bundled_runtime::{BundledRuntime, BundledRuntimeError, VerifiedRuntime};
pub use command_shim::{CommandShimError, install_command_shim};
pub use service::{
    InstallServiceOutcome, RegistrationLock, ServiceController, ServiceError, ServiceManagerKind,
    ServiceRegistration, ServiceState, ServiceStatus, TeamId, daemon_registration,
    has_service_definition, installed_runtime_version, query_service_status, query_systemd_linger,
    read_service_logs, render_launchd_plist, render_systemd_unit, resolve_current_runtime,
    signing_team, unregister_legacy_ts_services, verify_runtime_signature,
    verify_runtime_signature_for_team,
};
