//! Signed Host runtime selection, rehearsal, cutover and rollback.

mod service_cutover;
mod updater;

pub use updater::{
    ActivationOutcome, ActivationRollbackPorts, CutoverOptions, DaemonOwner,
    INTERNAL_CUTOVER_ARGUMENT, INTERNAL_MIGRATE_ARGUMENT, MIGRATION_PROGRESS_PREFIX,
    PlatformVerifier, REHEARSED_SQLITE_STORES, RuntimeInstallResult, RuntimeStoreTransaction,
    StagedCandidateHandoff, UpdateError, default_platform_verifier, install_bundled_runtime,
    install_verified_archive_release, is_valid_version_link, noop_platform_verifier,
    rollback_failed_activation, run_internal_runtime_cutover, spawn_detached_runtime_cutover,
    stage_bundled_release, stage_downloaded_archive,
};
