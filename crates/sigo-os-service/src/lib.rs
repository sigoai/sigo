//! OS user-service lifecycle and verified runtime launch.

mod bundled_runtime;
mod command;
mod service;
mod shell_path;

pub use bundled_runtime::{BundledRuntime, BundledRuntimeError, VerifiedRuntime};
pub use command::{CommandState, SigoCommand, install_command, remove_command};
pub use service::{
    InstallServiceOutcome, RegistrationLock, ServiceController, ServiceError, ServiceManagerKind,
    ServiceRegistration, ServiceState, ServiceStatus, TeamId, daemon_registration,
    has_service_definition, installed_runtime_version, query_service_status, query_systemd_linger,
    read_service_logs, render_launchd_plist, render_systemd_unit, resolve_current_runtime,
    signing_team, unregister_legacy_ts_services, verify_runtime_signature,
    verify_runtime_signature_for_team,
};
