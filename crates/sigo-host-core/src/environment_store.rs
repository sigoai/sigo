//! Canonical single owner of `environment.sqlite` and `account-link.lock` (ADR-0082).
//!
//! Every crate in the workspace reads and writes `environment.sqlite` exclusively through
//! [`EnvironmentStore`] and its [`ENVIRONMENT_SCHEMA_PLAN`].

use std::fs::{self, Metadata};
use std::io;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::{Connection, ErrorCode as SqliteErrorCode, OpenFlags, params};
use sigo_service_client::signing::{
    CHANNEL_KEY_CERTIFICATE_LIFETIME_MS, ChannelKeyCertificate, EnvironmentSigner,
    random_token_b64u,
};
use sigo_service_client::{ServiceError, ServiceOrigin};
use sigo_store::{
    Migration, SchemaPlan, StoreError, enforce_private_file_mode, rehearse_and_apply,
    verify_migration_ledger,
};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::secret::{SecretBytes, SecretString};
use sigo_types::time::{Clock, SystemClock};
use thiserror::Error;
use url::Url;
use uuid::Uuid;

use crate::environment_origin::default_environment_name;

/// Filename of the canonical per-Computer environment SQLite database inside `<state_dir>`.
pub const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";

const ACCOUNT_LINK_LOCK_FILE: &str = "account-link.lock";
const LOCAL_ENV_ID_FILE: &str = "local-environment-id";
pub(crate) const COMPUTER_NAME_MAX_LEN: usize = 64;
const CHANNEL_KEY_ROTATE_BEFORE_MS: i64 = 86_400_000;
const P256_UNCOMPRESSED_POINT_SIZE: usize = 65;

const ENVIRONMENT_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_environment_schema",
        sql: "
CREATE TABLE IF NOT EXISTS environment (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS relay_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    secret BLOB NOT NULL,
    public TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS relay_channel_keys (
    identity_pin TEXT NOT NULL,
    not_after INTEGER NOT NULL,
    secret BLOB NOT NULL,
    certificate TEXT NOT NULL,
    PRIMARY KEY (identity_pin, not_after)
);
CREATE TABLE IF NOT EXISTS account_link (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    service TEXT NOT NULL,
    account_id TEXT NOT NULL,
    linked_at INTEGER NOT NULL,
    unlinked_at INTEGER,
    account_name TEXT
);
CREATE TABLE IF NOT EXISTS core_selection (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    socket TEXT NOT NULL,
    selected_at INTEGER NOT NULL
);
",
    },
    Migration {
        version: 2,
        name: "host_key_fallback",
        sql: "
CREATE TABLE IF NOT EXISTS host_key_fallback (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    secret TEXT NOT NULL
);
",
    },
    Migration {
        version: 3,
        name: "listed_name",
        sql: "
CREATE TABLE IF NOT EXISTS listed_name (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    service TEXT NOT NULL,
    account_id TEXT NOT NULL,
    name TEXT NOT NULL
);
",
    },
    Migration {
        version: 4,
        name: "account_link_superseded",
        sql: "ALTER TABLE account_link ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;",
    },
];

/// Canonical `sigo-store` migration plan for `environment.sqlite` (ADR-0082).
pub const ENVIRONMENT_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "environment",
    migrations: ENVIRONMENT_MIGRATIONS,
};

/// Failure reading or writing `environment.sqlite`, the keys it holds, or `account-link.lock`.
#[derive(Debug, Error)]
pub enum EnvironmentStoreError {
    #[error("failed to create state directory: {0}")]
    CreateStateDir(#[source] io::Error),

    #[error("failed to open environment.sqlite: {0}")]
    Open(#[source] rusqlite::Error),

    #[error("could not read this user from the account database: {0}")]
    AccountDatabase(#[source] io::Error),

    #[error("failed to open account-link.lock: {0}")]
    OpenLock(#[source] rusqlite::Error),

    #[error("failed to acquire account link lock: {0}")]
    AcquireLock(#[source] rusqlite::Error),

    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),

    #[error(transparent)]
    Store(#[from] StoreError),

    #[error(transparent)]
    Signing(#[from] ServiceError),

    #[error(transparent)]
    Certificate(#[from] serde_json::Error),

    #[error("no active channel key found after rotation")]
    MissingChannelKey,
}

impl IntoDomainError for EnvironmentStoreError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Signing(err) => err.into(),
            Self::Store(err) => err.into(),
            other => DomainError::new(
                ErrorKind::Internal,
                codes::LOCAL_STATE_FAILED,
                other.to_string(),
            ),
        }
    }
}

/// Why an account link of this computer ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkEnd {
    Unlinked,
    /// Another Environment took the place of this one in the Account (ADR-0100).
    Superseded,
}

/// The end of an account link of this computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EndedLink {
    pub at: i64,
    pub reason: LinkEnd,
}

impl EndedLink {
    pub fn now(reason: LinkEnd) -> Self {
        Self {
            at: SystemClock.now().0,
            reason,
        }
    }

    /// State of an `account_link` row as `StatusResponse.link_state` and the CLI report it.
    pub const fn link_state(ended: Option<Self>) -> &'static str {
        match ended {
            None => "linked",
            Some(Self {
                reason: LinkEnd::Superseded,
                ..
            }) => "superseded",
            Some(Self {
                reason: LinkEnd::Unlinked,
                ..
            }) => "unlinked",
        }
    }
}

/// Persisted `account_link` row in `environment.sqlite`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountLinkRecord {
    pub service: String,
    pub account_id: String,
    pub linked_at: i64,
    pub ended: Option<EndedLink>,
    pub account_name: Option<String>,
}

impl AccountLinkRecord {
    pub const fn state(&self) -> &'static str {
        EndedLink::link_state(self.ended)
    }

    /// Reads the columns of [`account_link_columns`].
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        let reason = if row.get(5)? {
            LinkEnd::Superseded
        } else {
            LinkEnd::Unlinked
        };
        Ok(Self {
            service: row.get(0)?,
            account_id: row.get(1)?,
            linked_at: row.get(2)?,
            ended: row
                .get::<_, Option<i64>>(3)?
                .map(|at| EndedLink { at, reason }),
            account_name: row.get::<_, Option<String>>(4)?.filter(|s| !s.is_empty()),
        })
    }
}

/// Persisted `relay_identity` row in `environment.sqlite`.
#[derive(Debug, Clone)]
pub struct StoredRelayIdentity {
    pub secret: SecretBytes,
    pub public: String,
}

impl PartialEq for StoredRelayIdentity {
    fn eq(&self, other: &Self) -> bool {
        self.public == other.public && self.secret.expose_secret() == other.secret.expose_secret()
    }
}

impl Eq for StoredRelayIdentity {}

/// One persisted `relay_channel_keys` entry.
#[derive(Debug, Clone)]
pub struct StoredChannelKey {
    pub not_after: i64,
    pub secret: SecretBytes,
    pub certificate: ChannelKeyCertificate,
}

/// Active `[current, previous]` static channel keys loaded or rotated from `environment.sqlite`.
#[derive(Debug, Clone)]
pub struct StoredChannelKeyPair {
    pub current: StoredChannelKey,
    pub previous: Option<StoredChannelKey>,
}

/// Combined read-only snapshot of `environment`, `account_link`, and `relay_identity`.
#[derive(Debug, Clone)]
pub struct EnvironmentLinkSnapshot {
    pub environment_id: String,
    pub service_origin: String,
    pub account_id: String,
    pub linked_at: i64,
    pub ended: Option<EndedLink>,
    pub account_name: Option<String>,
    pub identity_pkcs8: Option<SecretBytes>,
}

/// Active linked environment identity ready to sign outbound Service/Relay requests.
#[derive(Debug, Clone)]
pub struct LinkedEnvironmentSigner {
    pub environment_id: String,
    pub service_origin: ServiceOrigin,
    pub signer: Arc<EnvironmentSigner>,
}

/// Exclusive cross-process lock on `<state_dir>/account-link.lock`. Dropping releases the lock.
pub struct AccountLinkLock {
    _conn: Connection,
}

/// Canonical facade owning `environment.sqlite` and `account-link.lock` inside one state directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentStore {
    state_dir: PathBuf,
}

impl EnvironmentStore {
    pub fn new(state_dir: impl Into<PathBuf>) -> Self {
        Self {
            state_dir: state_dir.into(),
        }
    }

    pub fn state_dir(&self) -> &Path {
        &self.state_dir
    }

    pub fn db_path(&self) -> PathBuf {
        self.state_dir.join(ENVIRONMENT_DB_FILE)
    }

    pub const fn schema_plan() -> &'static SchemaPlan {
        &ENVIRONMENT_SCHEMA_PLAN
    }

    async fn read<T: Send + 'static>(
        &self,
        read: impl FnOnce(&Connection) -> Result<Option<T>, EnvironmentStoreError> + Send + 'static,
    ) -> Result<Option<T>, EnvironmentStoreError> {
        let path = self.db_path();
        sigo_store::store::read_existing_async(path.clone(), Duration::from_secs(2), move |conn| {
            verify_migration_ledger(&path, conn, &ENVIRONMENT_SCHEMA_PLAN)?;
            read(conn)
        })
        .await
        .map(Option::flatten)
    }

    async fn ensure_state_dir(&self) -> Result<(), EnvironmentStoreError> {
        let mut builder = tokio::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        builder.mode(0o700);
        builder
            .create(&self.state_dir)
            .await
            .map_err(EnvironmentStoreError::CreateStateDir)
    }

    async fn write<T: Send + 'static>(
        &self,
        write: impl FnOnce(&Connection) -> Result<T, EnvironmentStoreError> + Send + 'static,
    ) -> Result<T, EnvironmentStoreError> {
        let path = self.db_path();
        self.ensure_state_dir().await?;
        sigo_store::store::write_once_async(path.clone(), move |mut conn| {
            enforce_private_file_mode(&path)?;
            let _ = conn.busy_timeout(Duration::from_secs(5));
            let _ = conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
            rehearse_and_apply(&path, &mut conn, &ENVIRONMENT_SCHEMA_PLAN)?;
            ensure_account_name_column(&conn)?;
            write(&conn)
        })
        .await
    }

    /// Zero-Tokio CLI overview and stopped status inspect the existing database.
    fn offline<T>(
        &self,
        read: impl FnOnce(&Connection) -> Result<Option<T>, EnvironmentStoreError>,
    ) -> Result<Option<T>, EnvironmentStoreError> {
        let path = self.db_path();
        if !path.exists() {
            return Ok(None);
        }
        let conn = sigo_store::open_query_only_existing(&path, -1024, Duration::from_secs(2))?;
        verify_migration_ledger(&path, &conn, &ENVIRONMENT_SCHEMA_PLAN)?;
        read(&conn)
    }

    pub fn read_account_link_offline(
        &self,
    ) -> Result<Option<AccountLinkRecord>, EnvironmentStoreError> {
        self.offline(read_account_link_from_conn)
    }

    pub fn read_environment_id_offline(&self) -> Result<Option<String>, EnvironmentStoreError> {
        self.offline(Self::environment_id)
    }

    /// Reads the persisted `environment.id` without creating any files.
    pub async fn read_environment_id(&self) -> Result<Option<String>, EnvironmentStoreError> {
        self.read(Self::environment_id).await
    }

    fn environment_id(conn: &Connection) -> Result<Option<String>, EnvironmentStoreError> {
        if !table_exists(conn, "environment") {
            return Ok(None);
        }
        match conn.query_row(
            "SELECT id FROM environment WHERE singleton = 1",
            [],
            |row| row.get(0),
        ) {
            Ok(id) => Ok(Some(id)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(err) => Err(EnvironmentStoreError::from(err)),
        }
    }

    /// Loads or creates the canonical `environment.id`.
    ///
    /// Adopts a valid UUID from `<state_dir>/local-environment-id` when present so an unlinked
    /// Local workbench Environment ID stays stable across account linking.
    pub async fn load_or_create_environment_id(&self) -> Result<String, EnvironmentStoreError> {
        if let Some(existing) = self.read_environment_id().await?
            && !existing.is_empty()
        {
            return Ok(existing);
        }

        let seed = self
            .read_local_environment_id_file()
            .await
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        self.write(move |conn| {
            conn.execute(
                "INSERT OR IGNORE INTO environment (singleton, id) VALUES (1, ?1)",
                params![seed],
            )?;
            conn.query_row(
                "SELECT id FROM environment WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .map_err(EnvironmentStoreError::from)
        })
        .await
    }

    async fn read_local_environment_id_file(&self) -> Option<String> {
        tokio::fs::read_to_string(self.state_dir.join(LOCAL_ENV_ID_FILE))
            .await
            .ok()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| Uuid::parse_str(s).is_ok())
    }

    /// The Environment ID while the store cannot be read. Terminal references carry it, so it is
    /// kept in `<state_dir>/local-environment-id`, which a new store later adopts.
    pub async fn fallback_environment_id(&self) -> String {
        if let Some(id) = self.read_local_environment_id_file().await {
            return id;
        }
        let id = Uuid::new_v4().to_string();
        let path = self.state_dir.join(LOCAL_ENV_ID_FILE);
        // Linking a complete file into place never replaces the ID of a concurrent caller.
        let temporary = self.state_dir.join(format!("{LOCAL_ENV_ID_FILE}.{id}"));
        let _ = tokio::fs::write(&temporary, &id).await;
        let _ = tokio::fs::hard_link(&temporary, &path).await;
        let _ = tokio::fs::remove_file(&temporary).await;
        self.read_local_environment_id_file().await.unwrap_or(id)
    }

    /// Explicitly sets or replaces the canonical `environment.id`.
    pub async fn set_environment_id(&self, id: &str) -> Result<(), EnvironmentStoreError> {
        let id = id.to_owned();
        self.write(move |conn| {
            conn.execute(
                "INSERT OR REPLACE INTO environment (singleton, id) VALUES (1, ?1)",
                params![id],
            )?;
            Ok(())
        })
        .await
    }

    /// Reads `relay_identity` without creating any files.
    pub async fn read_relay_identity(
        &self,
    ) -> Result<Option<StoredRelayIdentity>, EnvironmentStoreError> {
        self.read(|conn| {
            if !table_exists(conn, "relay_identity") {
                return Ok(None);
            }
            match conn.query_row(
                "SELECT secret, public FROM relay_identity WHERE singleton = 1",
                [],
                |row| {
                    Ok(StoredRelayIdentity {
                        secret: SecretBytes::new(row.get(0)?),
                        public: row.get(1)?,
                    })
                },
            ) {
                Ok(row) => Ok(Some(row)),
                Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
                Err(err) => Err(EnvironmentStoreError::from(err)),
            }
        })
        .await
    }

    /// Reads the validated Environment P-256 identity public key (87-char base64url) without
    /// creating files or initializing `aws-lc-rs` when the stored `public` column is valid.
    pub async fn read_environment_public_key_b64u(
        &self,
    ) -> Result<Option<String>, EnvironmentStoreError> {
        self.read(|conn| {
            if !table_exists(conn, "relay_identity") {
                return Ok(None);
            }
            let row: Option<(Option<String>, Option<SecretBytes>)> = match conn.query_row(
                "SELECT public, secret FROM relay_identity WHERE singleton = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<Vec<u8>>>(1)?.map(SecretBytes::new),
                    ))
                },
            ) {
                Ok(pair) => Some(pair),
                Err(rusqlite::Error::QueryReturnedNoRows) => None,
                Err(err) => return Err(EnvironmentStoreError::from(err)),
            };

            let Some((public, secret)) = row else {
                return Ok(None);
            };
            if let Some(pin) = public.filter(|p| !p.is_empty())
                && URL_SAFE_NO_PAD.decode(pin.as_bytes()).is_ok_and(|raw| {
                    raw.len() == P256_UNCOMPRESSED_POINT_SIZE && raw.first() == Some(&0x04)
                })
            {
                return Ok(Some(pin));
            }
            if let Some(pkcs8) = secret
                && let Ok(signer) = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret())
            {
                return Ok(Some(signer.public_key_b64u().to_owned()));
            }
            Ok(None)
        })
        .await
    }

    /// Loads or creates the persistent ECDSA P-256 `relay_identity` keypair.
    pub async fn load_or_create_relay_identity(
        &self,
    ) -> Result<EnvironmentSigner, EnvironmentStoreError> {
        self.write(move |conn| {
            let existing = conn
                .query_row(
                    "SELECT secret FROM relay_identity WHERE singleton = 1",
                    [],
                    |row| row.get(0).map(SecretBytes::new),
                )
                .ok();
            if let Some(secret) = existing {
                return Ok(EnvironmentSigner::from_pkcs8(secret.expose_secret())?);
            }

            let generated = EnvironmentSigner::generate()?;
            conn.execute(
            "INSERT OR IGNORE INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
            params![
                generated.pkcs8_der().expose_secret(),
                generated.public_key_b64u()
            ],
        )?;

            let stored_secret = conn.query_row(
                "SELECT secret FROM relay_identity WHERE singleton = 1",
                [],
                |row| row.get(0).map(SecretBytes::new),
            )?;
            Ok(EnvironmentSigner::from_pkcs8(
                stored_secret.expose_secret(),
            )?)
        })
        .await
    }

    /// Persists an explicit `relay_identity` keypair.
    pub async fn save_relay_identity(
        &self,
        signer: &EnvironmentSigner,
    ) -> Result<(), EnvironmentStoreError> {
        let signer = EnvironmentSigner::from_pkcs8(signer.pkcs8_der().expose_secret())?;
        self.write(move |conn| {
            conn.execute(
            "INSERT OR REPLACE INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
            params![signer.pkcs8_der().expose_secret(), signer.public_key_b64u()],
        )?;
            Ok(())
        })
        .await
    }

    /// Loads or creates the active signed `ChannelKeyCertificate` for `identity`.
    pub async fn load_or_create_channel_key_certificate(
        &self,
        environment_id: &str,
        identity: &EnvironmentSigner,
    ) -> Result<ChannelKeyCertificate, EnvironmentStoreError> {
        let pair = self
            .load_or_rotate_channel_keys(environment_id, identity)
            .await?;
        Ok(pair.current.certificate)
    }

    /// Loads (and rotates if missing or expiring within 24 hours) the `[current, previous]`
    /// static channel keys from `environment.sqlite`.
    pub async fn load_or_rotate_channel_keys(
        &self,
        environment_id: &str,
        identity: &EnvironmentSigner,
    ) -> Result<StoredChannelKeyPair, EnvironmentStoreError> {
        let environment_id = environment_id.to_owned();
        let identity = EnvironmentSigner::from_pkcs8(identity.pkcs8_der().expose_secret())?;
        self.write(move |conn| {
            let now = SystemClock.now().0;
            let pin = identity.public_key_b64u();
            let rotate_at = now + CHANNEL_KEY_ROTATE_BEFORE_MS;

            let _ = conn.execute(
                "DELETE FROM relay_channel_keys WHERE not_after <= ?1",
                params![now],
            );

            let existing = read_top_two_channel_keys(conn, pin, now)?;
            let newest_not_after = existing.first().map_or(0, |row| row.0);
            let newest_valid = existing
                .first()
                .is_some_and(|row| serde_json::from_str::<ChannelKeyCertificate>(&row.2).is_ok());

            if newest_not_after <= rotate_at || !newest_valid {
                let channel_key = EnvironmentSigner::generate()?;
                let cert = ChannelKeyCertificate::sign(
                    &identity,
                    &environment_id,
                    channel_key.public_key_b64u(),
                    now + CHANNEL_KEY_CERTIFICATE_LIFETIME_MS,
                )?;
                let cert_json = serde_json::to_string(&cert)?;
                conn.execute(
                    "INSERT INTO relay_channel_keys (identity_pin, not_after, secret, certificate)
                 SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
                     SELECT 1 FROM relay_channel_keys WHERE identity_pin = ?1 AND not_after > ?5
                 )",
                    params![
                        pin,
                        cert.not_after,
                        channel_key.pkcs8_der().expose_secret(),
                        cert_json,
                        rotate_at
                    ],
                )?;
            }

            let rows = read_top_two_channel_keys(conn, pin, now)?;
            let mut iter = rows.into_iter();
            let first = iter
                .next()
                .ok_or(EnvironmentStoreError::MissingChannelKey)?;
            let current = StoredChannelKey {
                not_after: first.0,
                secret: first.1,
                certificate: serde_json::from_str(&first.2)?,
            };
            let previous = iter.next().and_then(|row| {
                let certificate = serde_json::from_str(&row.2).ok()?;
                Some(StoredChannelKey {
                    not_after: row.0,
                    secret: row.1,
                    certificate,
                })
            });
            Ok(StoredChannelKeyPair { current, previous })
        })
        .await
    }

    /// Reads the `account_link` row without creating any files.
    pub async fn read_account_link(
        &self,
    ) -> Result<Option<AccountLinkRecord>, EnvironmentStoreError> {
        self.read(|conn| read_account_link_from_conn(conn)).await
    }

    /// Reads the active (not unlinked) `account_link` row without creating any files.
    pub async fn read_active_account_link(
        &self,
    ) -> Result<Option<AccountLinkRecord>, EnvironmentStoreError> {
        Ok(self
            .read_account_link()
            .await?
            .filter(|link| link.ended.is_none()))
    }

    /// Zero-timeout immutable/WAL-aware snapshot read of `account_link` for CLI completion fast
    /// paths. Returns `Some(None)` if the DB or row does not exist, `Some(Some(row))` on success,
    /// and `None` if the database could not be safely snapshotted.
    pub fn read_account_link_snapshot_fast(&self) -> Option<Option<AccountLinkRecord>> {
        let path = self.db_path();
        let info = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Some(None),
            Err(_) => return None,
        };
        if !info.is_file() {
            return None;
        }
        read_sqlite_snapshot(&path, &info, |conn| {
            verify_migration_ledger(&path, conn, &ENVIRONMENT_SCHEMA_PLAN)
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
            let sql = format!(
                "SELECT {} FROM account_link WHERE singleton = 1",
                account_link_columns(conn)
            );
            match conn.query_row(&sql, [], AccountLinkRecord::from_row) {
                Ok(row) => Ok(Some(row)),
                Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
                Err(err) if err.to_string().contains("no such table: account_link") => Ok(None),
                Err(err) => Err(err),
            }
        })
    }

    /// Saves or updates the local `account_link` row with monotonically increasing `linked_at`.
    pub async fn save_account_link(
        &self,
        service: &str,
        account_id: &str,
        account_name: Option<&str>,
    ) -> Result<(), EnvironmentStoreError> {
        let service = service.to_owned();
        let account_id = account_id.to_owned();
        let account_name = account_name.map(str::to_owned);
        self.write(move |conn| {
        let trimmed_name = account_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
        conn.execute(
            "INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
             VALUES (1, ?1, ?2, ?3, NULL, ?4)
             ON CONFLICT (singleton) DO UPDATE SET
               service = excluded.service,
               account_id = excluded.account_id,
               linked_at = max(account_link.linked_at + 1, excluded.linked_at),
               unlinked_at = NULL,
               superseded = 0,
               account_name = excluded.account_name",
            params![service, account_id, SystemClock.now().0, trimmed_name],
        )?;
        Ok(())
    }).await
    }

    /// Persists an explicit `account_link` row with caller-chosen timestamps.
    pub async fn save_account_link_at(
        &self,
        service: &str,
        account_id: &str,
        linked_at: i64,
        unlinked_at: Option<i64>,
        account_name: Option<&str>,
    ) -> Result<(), EnvironmentStoreError> {
        let service = service.to_owned();
        let account_id = account_id.to_owned();
        let account_name = account_name.map(str::to_owned);
        self.write(move |conn| {
            let trimmed_name = account_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            conn.execute(
                "INSERT OR REPLACE INTO account_link
             (singleton, service, account_id, linked_at, unlinked_at, account_name)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)",
                params![service, account_id, linked_at, unlinked_at, trimmed_name],
            )?;
            Ok(())
        })
        .await
    }

    /// The name that every client shows for this Computer: the one that the Service lists it under
    /// in the linked Account, else the default name.
    pub async fn computer_name(&self) -> String {
        self.read_listed_name()
            .await
            .ok()
            .flatten()
            .unwrap_or_else(|| default_environment_name(&self.state_dir))
    }

    async fn read_listed_name(&self) -> Result<Option<String>, EnvironmentStoreError> {
        self.read(|conn| {
        if !table_exists(conn, "listed_name") || !table_exists(conn, "account_link") {
            return Ok(None);
        }
        match conn.query_row(
            "SELECT listed_name.name FROM listed_name JOIN account_link USING (singleton, service, account_id)
             WHERE singleton = 1 AND unlinked_at IS NULL",
            [],
            |row| row.get(0),
        ) {
            Ok(name) => Ok(Some(name)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(err) => Err(err.into()),
        }
    }).await
    }

    /// Records the name that the Service lists this Computer under in one Account.
    pub async fn save_listed_name(
        &self,
        service: &str,
        account_id: &str,
        name: &str,
    ) -> Result<(), EnvironmentStoreError> {
        let service = service.to_owned();
        let account_id = account_id.to_owned();
        let name = name.to_owned();
        self.write(move |conn| {
        conn.execute(
            "INSERT OR REPLACE INTO listed_name (singleton, service, account_id, name) VALUES (1, ?1, ?2, ?3)",
            params![service, account_id, name],
        )?;
        Ok(())
    }).await
    }

    /// Marks the active `account_link` row as ended using CAS semantics on
    /// `(service, account_id, linked_at)`. Returns `true` if a row was updated.
    pub async fn mark_account_link_ended_cas(
        &self,
        service: &str,
        account_id: &str,
        linked_at: i64,
        ended: EndedLink,
    ) -> Result<bool, EnvironmentStoreError> {
        if !tokio::fs::try_exists(self.db_path()).await.unwrap_or(false) {
            return Ok(false);
        }
        let service = service.to_owned();
        let account_id = account_id.to_owned();
        self.write(move |conn| {
        let updated = conn.execute(
            "UPDATE account_link SET unlinked_at = ?1, superseded = ?5
             WHERE singleton = 1 AND service = ?2 AND account_id = ?3 AND linked_at = ?4 AND unlinked_at IS NULL",
            params![
                ended.at,
                service,
                account_id,
                linked_at,
                ended.reason == LinkEnd::Superseded
            ],
        )?;
        Ok(updated > 0)
    }).await
    }

    /// Reads a combined read-only snapshot of `environment`, `account_link`, and `relay_identity`
    /// without creating or mutating any database files.
    pub async fn read_link_snapshot(
        &self,
    ) -> Result<Option<EnvironmentLinkSnapshot>, EnvironmentStoreError> {
        self.read(|conn| Self::link_snapshot(conn)).await
    }

    fn link_snapshot(
        conn: &Connection,
    ) -> Result<Option<EnvironmentLinkSnapshot>, EnvironmentStoreError> {
        if !table_exists(conn, "environment") || !table_exists(conn, "account_link") {
            return Ok(None);
        }
        let sql = format!(
            "SELECT {}, environment.id FROM environment JOIN account_link USING (singleton)
             WHERE singleton = 1",
            account_link_columns(conn)
        );
        let (link, environment_id) = match conn.query_row(&sql, [], |row| {
            Ok((AccountLinkRecord::from_row(row)?, row.get::<_, String>(6)?))
        }) {
            Ok(row) => row,
            Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
            Err(err) => return Err(EnvironmentStoreError::from(err)),
        };

        let identity_pkcs8 = if table_exists(conn, "relay_identity") {
            conn.query_row(
                "SELECT secret FROM relay_identity WHERE singleton = 1",
                [],
                |r| r.get(0).map(SecretBytes::new),
            )
            .ok()
        } else {
            None
        };

        Ok(Some(EnvironmentLinkSnapshot {
            environment_id,
            service_origin: link.service,
            account_id: link.account_id,
            linked_at: link.linked_at,
            ended: link.ended,
            account_name: link.account_name,
            identity_pkcs8,
        }))
    }

    /// Reads active linked environment credentials (`environment_id`, parsed `ServiceOrigin`, and
    /// `EnvironmentSigner`) in query-only mode without creating files.
    pub async fn read_linked_signer(
        &self,
    ) -> Result<Option<LinkedEnvironmentSigner>, EnvironmentStoreError> {
        Ok(Self::linked_signer(self.read_link_snapshot().await?))
    }

    fn linked_signer(snapshot: Option<EnvironmentLinkSnapshot>) -> Option<LinkedEnvironmentSigner> {
        let snapshot = snapshot?;
        if snapshot.ended.is_some() {
            return None;
        }
        let pkcs8 = snapshot.identity_pkcs8?;
        let Ok(service_origin) = ServiceOrigin::parse(&snapshot.service_origin) else {
            return None;
        };
        let Ok(signer) = EnvironmentSigner::from_pkcs8(pkcs8.expose_secret()) else {
            return None;
        };
        Some(LinkedEnvironmentSigner {
            environment_id: snapshot.environment_id,
            service_origin,
            signer: Arc::new(signer),
        })
    }

    /// Reads the persisted `core_selection.socket` without creating files.
    pub async fn read_core_selection(&self) -> Result<Option<String>, EnvironmentStoreError> {
        self.read(|conn| {
            if !table_exists(conn, "core_selection") {
                return Ok(None);
            }
            match conn.query_row(
                "SELECT socket FROM core_selection WHERE singleton = 1",
                [],
                |row| row.get(0),
            ) {
                Ok(socket) => Ok(Some(socket)),
                Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
                Err(err) => Err(EnvironmentStoreError::from(err)),
            }
        })
        .await
    }

    /// Persists the selected `herdr-core` socket path into `core_selection`.
    pub async fn save_core_selection(&self, socket: &str) -> Result<(), EnvironmentStoreError> {
        let socket = socket.to_owned();
        self.write(move |conn| {
        conn.execute(
            "INSERT OR REPLACE INTO core_selection (singleton, socket, selected_at) VALUES (1, ?1, ?2)",
            params![socket, SystemClock.now().0],
        )?;
        Ok(())
    }).await
    }

    /// Loads or creates the random secret that stands in for the platform ID on a computer without a
    /// readable one (ADR-0100). It lives as long as this state directory.
    pub(crate) async fn load_or_create_host_key_fallback(
        &self,
    ) -> Result<SecretString, EnvironmentStoreError> {
        self.write(move |conn| {
            let read = |conn: &Connection| {
                conn.query_row(
                    "SELECT secret FROM host_key_fallback WHERE singleton = 1",
                    [],
                    |row| row.get::<_, String>(0),
                )
            };
            let secret = match read(conn) {
                Err(rusqlite::Error::QueryReturnedNoRows) => {
                    conn.execute(
                    "INSERT OR IGNORE INTO host_key_fallback (singleton, secret) VALUES (1, ?1)",
                    params![random_token_b64u()?],
                )?;
                    read(conn)?
                }
                other => other?,
            };
            Ok(SecretString::new(secret))
        })
        .await
    }

    /// Acquires the cross-process `account-link.lock` (`BEGIN IMMEDIATE`) waiting up to `timeout`.
    pub async fn acquire_account_link_lock(
        &self,
        timeout: Duration,
    ) -> Result<AccountLinkLock, EnvironmentStoreError> {
        self.ensure_state_dir().await?;
        let lock_path = self.state_dir.join(ACCOUNT_LINK_LOCK_FILE);
        sigo_store::store::write_once_async(lock_path.clone(), move |conn| {
            let _ = enforce_private_file_mode(&lock_path);
            let _ = conn.busy_timeout(Duration::from_millis(0));
            let deadline = Instant::now() + timeout;
            loop {
                match conn.execute_batch("BEGIN IMMEDIATE") {
                    Ok(()) => return Ok(AccountLinkLock { _conn: conn }),
                    Err(rusqlite::Error::SqliteFailure(err, _))
                        if matches!(
                            err.code,
                            SqliteErrorCode::DatabaseBusy | SqliteErrorCode::DatabaseLocked
                        ) && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    Err(err) => return Err(EnvironmentStoreError::AcquireLock(err)),
                }
            }
        })
        .await
    }
}

/// The valid `SIGO_COMPUTER_NAME` override, if there is one.
pub(crate) fn computer_name_override() -> Option<String> {
    let raw = std::env::var("SIGO_COMPUTER_NAME").ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return None;
    }
    Some(trimmed.chars().take(COMPUTER_NAME_MAX_LEN).collect())
}

/// The name in the macOS System Settings, else the hostname.
pub(crate) fn system_computer_name() -> String {
    #[cfg(unix)]
    if let Some(name) = sigo_platform::host::computer_name() {
        return normalize_environment_name(&name);
    }
    name_from_hostname(&read_hostname())
}

/// Bonjour adds `.local` to the hostname; it is not part of the name.
fn name_from_hostname(hostname: &str) -> String {
    let hostname = hostname.trim();
    normalize_environment_name(hostname.strip_suffix(".local").unwrap_or(hostname))
}

/// Normalizes a Computer display name to the 64-character ceiling with `"Sigo"` fallback.
pub fn normalize_environment_name(raw: &str) -> String {
    let printable: String = raw.chars().filter(|ch| !ch.is_control()).collect();
    let truncated: String = printable
        .trim()
        .chars()
        .take(COMPUTER_NAME_MAX_LEN)
        .collect();
    match truncated.trim_end() {
        "" => "Sigo".to_owned(),
        name => name.to_owned(),
    }
}

fn read_hostname() -> String {
    #[cfg(unix)]
    if let Ok(name) = sigo_platform::host::hostname()
        && !name.trim().is_empty()
    {
        return name.trim().to_owned();
    }
    std::env::var("HOSTNAME").unwrap_or_else(|_| "Sigo".to_owned())
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1",
        params![table],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
    let pragma = format!("PRAGMA table_info({table})");
    if let Ok(mut stmt) = conn.prepare(&pragma)
        && let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1))
    {
        for col in rows.flatten() {
            if col == column {
                return true;
            }
        }
    }
    false
}

fn ensure_account_name_column(conn: &Connection) -> Result<(), EnvironmentStoreError> {
    if table_exists(conn, "account_link") && !has_column(conn, "account_link", "account_name") {
        conn.execute_batch("ALTER TABLE account_link ADD COLUMN account_name TEXT;")?;
    }
    Ok(())
}

/// Columns of `account_link` for [`AccountLinkRecord::from_row`]. A read-only open does not migrate,
/// so a database from an older version can lack the later columns.
fn account_link_columns(conn: &Connection) -> String {
    let optional = |column, missing| {
        if has_column(conn, "account_link", column) {
            column
        } else {
            missing
        }
    };
    format!(
        "service, account_id, linked_at, unlinked_at, {}, {}",
        optional("account_name", "NULL"),
        optional("superseded", "0")
    )
}

fn read_account_link_from_conn(
    conn: &Connection,
) -> Result<Option<AccountLinkRecord>, EnvironmentStoreError> {
    if !table_exists(conn, "account_link") {
        return Ok(None);
    }
    let sql = format!(
        "SELECT {} FROM account_link WHERE singleton = 1",
        account_link_columns(conn)
    );
    match conn.query_row(&sql, [], AccountLinkRecord::from_row) {
        Ok(row) => Ok(Some(row)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(err) => Err(EnvironmentStoreError::from(err)),
    }
}

fn read_top_two_channel_keys(
    conn: &Connection,
    pin: &str,
    now: i64,
) -> Result<Vec<(i64, SecretBytes, String)>, EnvironmentStoreError> {
    let mut stmt = conn.prepare(
        "SELECT not_after, secret, certificate FROM relay_channel_keys
         WHERE identity_pin = ?1 AND not_after > ?2
         ORDER BY not_after DESC LIMIT 2",
    )?;
    let rows = stmt.query_map(params![pin, now], |row| {
        Ok((row.get(0)?, SecretBytes::new(row.get(1)?), row.get(2)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn read_sqlite_snapshot<T>(
    path: &Path,
    initial: &Metadata,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Option<T> {
    let mut wal_os = path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal_path = PathBuf::from(wal_os);
    let has_wal = wal_path.exists();

    let conn = if has_wal {
        Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    } else {
        let mut uri = Url::from_file_path(path).ok()?;
        uri.set_query(Some("immutable=1"));
        Connection::open_with_flags(
            uri.as_str(),
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_URI
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    };
    let _ = conn.busy_timeout(Duration::ZERO);
    let value = read(&conn).ok()?;
    drop(conn);

    if !has_wal {
        let current = fs::symlink_metadata(path).ok()?;
        if !same_file_snapshot(initial, &current) || wal_path.exists() {
            return None;
        }
    }
    Some(value)
}

fn same_file_snapshot(a: &Metadata, b: &Metadata) -> bool {
    #[cfg(unix)]
    {
        a.ino() == b.ino()
            && a.len() == b.len()
            && a.mtime() == b.mtime()
            && a.mtime_nsec() == b.mtime_nsec()
    }
    #[cfg(not(unix))]
    {
        a.len() == b.len() && a.modified().ok() == b.modified().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_name_has_no_local_suffix_and_stays_whole() {
        assert_eq!(name_from_hostname("Adas-MacBook.local\n"), "Adas-MacBook");
        assert_eq!(name_from_hostname("vps-tokyo"), "vps-tokyo");
        assert_eq!(name_from_hostname("db.example.com"), "db.example.com");
        assert_eq!(name_from_hostname(".local"), "Sigo");
        assert_eq!(
            normalize_environment_name(&"\u{1f600}".repeat(70)),
            "\u{1f600}".repeat(64)
        );
        assert_eq!(normalize_environment_name(" Ada\u{1b}[31m "), "Ada[31m");
    }
}
