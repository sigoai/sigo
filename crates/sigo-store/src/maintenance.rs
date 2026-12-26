//! File-scoped maintenance for startup checks and upgrade copies.
//! A caller can choose a state directory, but cannot supply an arbitrary database path.

use std::path::Path;
use std::time::Duration;

use crate::{
    MigrationDrift, SchemaPlan, SqliteStore, StoreConfig, StoreError, open_query_only_existing,
    snapshot_sqlite_database, verify_existing_wal_database, verify_migration_ledger,
};

#[derive(Clone, Copy)]
pub enum Database {
    Access,
    Environment,
    ExplainerOutbox,
    Inbox,
    Notifications,
    WorkspaceReplica,
    Bots,
    DaemonState,
}

impl Database {
    pub const fn filename(self) -> &'static str {
        match self {
            Self::Access => "access.sqlite",
            Self::Environment => "environment.sqlite",
            Self::ExplainerOutbox => "explainer-outbox.sqlite",
            Self::Inbox => "inbox.sqlite",
            Self::Notifications => "notifications.sqlite",
            Self::WorkspaceReplica => "workspace-replica.sqlite",
            Self::Bots => "bots.sqlite",
            Self::DaemonState => "daemon-state.sqlite",
        }
    }

    /// Check a present database without creating it or applying migrations.
    pub fn verify(self, dir: &Path) -> Result<(), StoreError> {
        verify_existing_wal_database(&dir.join(self.filename()))
    }

    /// Copy the live database, including committed WAL frames, into the rehearsal directory.
    pub fn snapshot(self, state_dir: &Path, copy_dir: &Path) -> Result<(), StoreError> {
        let name = self.filename();
        snapshot_sqlite_database(&state_dir.join(name), &copy_dir.join(name))
    }

    /// Inspect a ledger without creating a file or changing its contents.
    pub fn inspect_ledger(self, state_dir: &Path, plan: &SchemaPlan) -> Option<MigrationDrift> {
        let path = state_dir.join(self.filename());
        if !path.exists() {
            return None;
        }
        let conn = open_query_only_existing(&path, -1024, Duration::from_millis(500)).ok()?;
        let err = verify_migration_ledger(&path, &conn, plan).err()?;
        err.migration_drift().cloned()
    }

    /// Run the owner's plan in the isolated candidate directory and close the writer.
    pub fn rehearse(self, copy_dir: &Path, plan: &SchemaPlan) -> Result<(), StoreError> {
        SqliteStore::open(
            copy_dir.join(self.filename()),
            Some(plan),
            StoreConfig::default(),
        )
        .map(|store| store.close())
    }
}
