//! Encrypted Bot snapshots, generational R2 cold archive pages, and Local <-> Cloud Bot migration
//! inside `sigo-runtime` (ADR-0030, ADR-0072, SIGO-867).

pub mod crypto;
pub mod migration;
pub mod publisher;
pub mod service;

pub use crypto::{
    SNAPSHOT_KEY_FILE, SnapshotKeyMaterial, bot_archive_page_aad, bot_migration_bundle_aad,
    bot_migration_snapshot_aad, bot_presence_snapshot_aad, bot_read_snapshot_aad, decrypt_e2e_json,
    encrypt_e2e_json, generate_snapshot_key, is_valid_snapshot_key, load_or_create_snapshot_key,
    sha256_hex_str,
};
pub use migration::{BotMigrationBundle, build_migration_bundle};
pub use publisher::{
    BotSnapshotPublisher, DEFAULT_ARCHIVE_PAGE_SIZE, DEFAULT_HOT_WINDOW_SIZE,
    DEFAULT_PUBLISH_DEBOUNCE_MS, SnapshotPublisherConfig, split_conversation_archive_pages,
};
pub use service::{BotSnapshotsServiceState, register_bot_snapshots_handlers};
