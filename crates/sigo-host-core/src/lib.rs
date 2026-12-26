//! Shared Layer 2 host infrastructure for Sigo (ADR-0082).
//!
//! Owns the canonical `environment.sqlite` schema and queries, host path and socket inspection,
//! owner-only startup health records, module supervision registry, redacting rotating log
//! initialization, Unix-socket `LocalDaemonClient`, OS service management facade, and signed
//! release updater primitives.

/// Four zero bytes prefixing JSON control notices on the `AttachTerminal` record stream.
pub const ATTACH_NOTICE_SENTINEL: [u8; 4] = [0, 0, 0, 0];

#[cfg(unix)]
mod bundled_runtime;
mod client;
mod command_shim;
mod diff_support;
mod environment_origin;
mod environment_store;
pub mod explainer_sources;
mod files_root;
pub mod git_support;
mod health;
mod logging;
mod paths;
mod service;
mod service_cutover;
mod supervisor;
mod update_lines;
mod updater;
#[cfg(unix)]
pub use bundled_runtime::{BundledRuntime, BundledRuntimeError, VerifiedRuntime};
mod worker;
pub use worker::OwnedWorker;

pub use client::{
    IssuedAddDeviceCode, LocalAccountLink, LocalClientError, LocalComputerIdentity,
    LocalDaemonClient, OwnerAddDeviceStatus,
};
pub use command_shim::{CommandShimError, install_command_shim};
pub use environment_origin::{
    OriginHost, account_state_dir, default_environment_name, default_environment_name_on,
    resolve_environment_origin, resolve_environment_origin_on,
};
pub use environment_store::channel_keys::{
    ChannelKeyError, ChannelKeySet, EnvironmentChannelKey, load_or_rotate_channel_keys,
};
pub use environment_store::{
    AccountLinkLock, AccountLinkRecord, ENVIRONMENT_DB_FILE, ENVIRONMENT_SCHEMA_PLAN, EndedLink,
    EnvironmentLinkSnapshot, EnvironmentStore, EnvironmentStoreError, LinkEnd,
    LinkedEnvironmentSigner, StoredChannelKey, StoredChannelKeyPair, StoredRelayIdentity,
    new_environment_id, normalize_environment_name,
};
pub use files_root::{ResolvedFilesRootPath, resolve_local_root_path};
pub use health::{
    DEFAULT_FIRST_RETRY_MS, DEFAULT_MAX_RETRY_MS, DaemonExitClass, RuntimeVersion,
    STARTUP_HEALTH_FILE, StartupHealth, read_startup_health, record_failure_and_backoff,
    record_startup_failure, record_startup_serving, startup_retry_delay_ms,
    startup_retry_delay_ms_with_bounds,
};
pub use logging::{
    DAEMON_LOG_DIR_NAME, DAEMON_LOG_FILE_NAME, DEFAULT_MAX_LOG_FILE_BYTES, DEFAULT_MAX_LOG_FILES,
    DESKTOP_LOG_FILE_NAME, DESKTOP_MAX_LOG_FILES, DesktopLogGuard, LogForwarder, LogRotationConfig,
    MAX_LOG_LINE_BYTES, RUNTIME_LOG_FILE_NAME, RedactedTerminalPayload, RedactingEventWriter,
    RotatingOwnerLogWriter, build_daemon_subscriber, build_desktop_subscriber, daemon_log_path,
    desktop_log_path, init_daemon_logging, init_desktop_logging, init_runtime_logging,
    parse_log_filter, read_daemon_log_tail, redact_log_message, rotated_log_path, runtime_log_path,
};
#[cfg(unix)]
pub use paths::current_euid;
pub use paths::{
    DAEMON_SOCKET_FILE, DEFAULT_STATE_DIR_NAME, ENV_HANDOFF_PATH, HANDOFF_STATE_FILE,
    MAX_DIRECT_SOCKET_PATH_BYTES, SocketEndpoint, SocketPermissionError, canonical_path,
    default_state_dir, ensure_private_socket_dir, fallback_socket_dir, inspect_native_socket,
    installed_state_dir, now_ms_u64, resolve_socket_endpoint, runtime_store_dir, sha256_hex,
};
pub use service::{
    ASSOCIATED_BUNDLE_ID, InstallServiceOutcome, LEGACY_TS_SERVICE_PREFIX, RUST_SERVICE_PREFIX,
    ServiceController, ServiceError, ServiceManagerKind, ServiceRegistration, ServiceState,
    ServiceStatus, TeamId, daemon_registration, has_service_definition, install_service,
    query_service_status, query_systemd_linger, read_service_logs, render_launchd_plist,
    render_systemd_unit, resolve_current_runtime, restart_service, signing_team, start_service,
    stop_service, systemd_user_dir, uninstall_service, unregister_legacy_ts_services,
    unregister_legacy_ts_services_with, verify_runtime_signature,
    verify_runtime_signature_for_team, verify_runtime_signature_with,
};
pub use supervisor::{DegradedCode, SupervisionRegistry, degraded_code_str};

pub use update_lines::{
    ServiceOutcome, UPDATE_SCHEMA_VERSION, UpdateErrorCode, UpdateLine, UpdateLineError,
    UpdateLineParseError, UpdateProgress, UpdateStage,
};
pub use updater::{
    ActivationOutcome, ActivationRollbackPorts, CutoverOptions, DaemonOwner,
    ENV_CUTOVER_FALLBACK_EXE, INTERNAL_CUTOVER_ARGUMENT, INTERNAL_MIGRATE_ARGUMENT,
    MIGRATION_PROGRESS_PREFIX, MigrationRehearsalOptions, MigrationRehearsalResult,
    PlatformVerifier, REHEARSED_SQLITE_STORES, REMOTE_RUNTIME_UPDATE_FEATURE, RemoteUpdateCallback,
    RemoteUpdateError, RemoteUpdaterGuard, RuntimeInstallResult, RuntimeStoreTransaction,
    StagedCandidateHandoff, UpdateError, activate_staged_candidate, default_platform_verifier,
    get_remote_updater, has_remote_updater, install_bundled_runtime,
    install_verified_archive_release, installed_runtime_version, is_valid_version_link,
    noop_platform_verifier, register_remote_updater, rehearse_store_migrations_on_copy,
    rollback_failed_activation, run_internal_runtime_cutover, spawn_detached_runtime_cutover,
    stage_and_rehearse_verified_archive, stage_bundled_release, stage_downloaded_archive,
    stage_verified_archive, swap_symlink, unregister_remote_updater,
};
