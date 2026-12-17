//! Local CLI state helpers for `environment.sqlite` and best-effort replica cleanup.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;

use rusqlite::{Connection, ErrorCode as SqliteErrorCode, params};
use sigo_service_client::ServiceError;
use sigo_service_client::signing::{
    CHANNEL_KEY_CERTIFICATE_LIFETIME_MS, ChannelKeyCertificate, EnvironmentSigner,
};
use sigo_store::open_query_only_existing;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError};
use sigo_types::secret::SecretBytes;
use sigo_types::time::{Clock, SystemClock, UnixMs, format_rfc3339_millis};
use uuid::Uuid;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const ACCOUNT_LINK_LOCK_FILE: &str = "account-link.lock";
const REPLICA_DB_FILE: &str = "workspace-replica.sqlite";
const ROTATE_BEFORE_MS: i64 = 86_400_000;

/// A failure to read or write this Computer's local identity and account link.
#[derive(Debug, thiserror::Error)]
pub enum LocalStateError {
    #[error("failed to create state directory: {0}")]
    CreateDirectory(std::io::Error),
    #[error("failed to open environment.sqlite: {0}")]
    OpenEnvironment(rusqlite::Error),
    #[error("failed to open account-link.lock: {0}")]
    OpenLinkLock(rusqlite::Error),
    #[error("failed to acquire account link lock: {0}")]
    AcquireLinkLock(rusqlite::Error),
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Signing(#[from] ServiceError),
    #[error(transparent)]
    Certificate(#[from] serde_json::Error),
}

impl IntoDomainError for LocalStateError {
    fn into_domain_error(self) -> DomainError {
        if let Self::Signing(err) = self {
            return err.into();
        }
        DomainError::new(
            ErrorKind::Internal,
            sigo_types::error::codes::LOCAL_STATE_FAILED,
            self.to_string(),
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalAccountLink {
    pub service: String,
    pub account_id: String,
    pub linked_at: i64,
    pub unlinked_at: Option<i64>,
    pub account_name: Option<String>,
}

pub fn cli_state_dir() -> PathBuf {
    sigo_daemon::paths::default_state_dir()
}

/// Formats a Unix epoch timestamp in milliseconds as an ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SS.sssZ`).
pub fn format_iso_utc_ms(ms: i64) -> String {
    format_rfc3339_millis(UnixMs(ms.max(0)))
}

fn ensure_state_dir(state_dir: &Path) -> Result<(), LocalStateError> {
    if state_dir.exists() {
        return Ok(());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder
        .create(state_dir)
        .map_err(LocalStateError::CreateDirectory)
}

/// Reads the local account link from `environment.sqlite` without creating the database.
pub fn read_local_account_link(state_dir: &Path) -> Option<LocalAccountLink> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_millis(5000)).ok()?;
    let has_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'account_link'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return None;
    }
    let mut has_account_name = false;
    if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(account_link)")
        && let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1))
    {
        for col in rows.flatten() {
            if col == "account_name" {
                has_account_name = true;
            }
        }
    }
    let sql = if has_account_name {
        "SELECT service, account_id, linked_at, unlinked_at, account_name FROM account_link WHERE singleton = 1"
    } else {
        "SELECT service, account_id, linked_at, unlinked_at, NULL FROM account_link WHERE singleton = 1"
    };
    conn.query_row(sql, [], |row| {
        Ok(LocalAccountLink {
            service: row.get(0)?,
            account_id: row.get(1)?,
            linked_at: row.get(2)?,
            unlinked_at: row.get(3)?,
            account_name: row.get(4)?,
        })
    })
    .ok()
}

/// Reads the local active (not unlinked) account link, if any.
pub fn read_active_account_link(state_dir: &Path) -> Option<LocalAccountLink> {
    read_local_account_link(state_dir).filter(|link| link.unlinked_at.is_none())
}

pub fn read_environment_id_if_exists(state_dir: &Path) -> Option<String> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_millis(5000)).ok()?;
    conn.query_row(
        "SELECT id FROM environment WHERE singleton = 1",
        [],
        |row| row.get(0),
    )
    .ok()
}

fn open_environment_db_rw(state_dir: &Path) -> Result<Connection, LocalStateError> {
    ensure_state_dir(state_dir)?;
    let conn = Connection::open(state_dir.join(ENVIRONMENT_DB_FILE))
        .map_err(LocalStateError::OpenEnvironment)?;
    let _ = conn.busy_timeout(Duration::from_millis(5000));
    Ok(conn)
}

pub fn load_or_create_environment_id(state_dir: &Path) -> Result<String, LocalStateError> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS environment (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            id TEXT NOT NULL
        );",
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO environment (singleton, id) VALUES (1, ?1)",
        params![Uuid::new_v4().to_string()],
    )?;
    conn.query_row(
        "SELECT id FROM environment WHERE singleton = 1",
        [],
        |row| row.get(0),
    )
    .map_err(LocalStateError::from)
}

pub fn load_or_create_relay_identity(
    state_dir: &Path,
) -> Result<EnvironmentSigner, LocalStateError> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS relay_identity (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            secret BLOB NOT NULL,
            public TEXT NOT NULL
        );",
    )?;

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
}

pub fn load_or_create_channel_key_certificate(
    state_dir: &Path,
    environment_id: &str,
    identity: &EnvironmentSigner,
) -> Result<ChannelKeyCertificate, LocalStateError> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS relay_channel_keys (
            identity_pin TEXT NOT NULL,
            not_after INTEGER NOT NULL,
            secret BLOB NOT NULL,
            certificate TEXT NOT NULL,
            PRIMARY KEY (identity_pin, not_after)
        );",
    )?;

    let now = SystemClock.now().0;
    let pin = identity.public_key_b64u();
    let rotate_at = now + ROTATE_BEFORE_MS;
    let _ = conn.execute(
        "DELETE FROM relay_channel_keys WHERE not_after <= ?1",
        params![now],
    );

    let existing: Option<(i64, String)> = conn
        .query_row(
            "SELECT not_after, certificate FROM relay_channel_keys
             WHERE identity_pin = ?1 AND not_after > ?2
             ORDER BY not_after DESC LIMIT 1",
            params![pin, now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok();

    if let Some((not_after, cert_json)) = existing
        && not_after > rotate_at
        && let Ok(cert) = serde_json::from_str::<ChannelKeyCertificate>(&cert_json)
    {
        return Ok(cert);
    }

    let channel_key = EnvironmentSigner::generate()?;
    let cert = ChannelKeyCertificate::sign(
        identity,
        environment_id,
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

    let latest_json: String = conn.query_row(
        "SELECT certificate FROM relay_channel_keys
             WHERE identity_pin = ?1 AND not_after > ?2
             ORDER BY not_after DESC LIMIT 1",
        params![pin, now],
        |row| row.get(0),
    )?;
    Ok(serde_json::from_str(&latest_json)?)
}

pub fn save_local_account_link(
    state_dir: &Path,
    service: &str,
    account_id: &str,
    account_name: Option<&str>,
) -> Result<(), LocalStateError> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS account_link (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            service TEXT NOT NULL,
            account_id TEXT NOT NULL,
            linked_at INTEGER NOT NULL,
            unlinked_at INTEGER,
            account_name TEXT
        );",
    )?;
    let trimmed_name = account_name.map(str::trim).filter(|s| !s.is_empty());
    conn.execute(
        "INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
         VALUES (1, ?1, ?2, ?3, NULL, ?4)
         ON CONFLICT (singleton) DO UPDATE SET
           service = excluded.service,
           account_id = excluded.account_id,
           linked_at = max(account_link.linked_at + 1, excluded.linked_at),
           unlinked_at = NULL,
           account_name = excluded.account_name",
        params![service, account_id, SystemClock.now().0, trimmed_name],
    )?;
    Ok(())
}

pub fn mark_local_account_link_unlinked(
    state_dir: &Path,
    link: &LocalAccountLink,
    unlinked_at_ms: i64,
) -> Result<(), LocalStateError> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute(
        "UPDATE account_link SET unlinked_at = ?1
         WHERE singleton = 1 AND service = ?2 AND account_id = ?3 AND linked_at = ?4 AND unlinked_at IS NULL",
        params![unlinked_at_ms, link.service, link.account_id, link.linked_at],
    )?;
    Ok(())
}

pub fn acquire_account_link_lock(state_dir: &Path) -> Result<Connection, LocalStateError> {
    ensure_state_dir(state_dir)?;
    let conn = Connection::open(state_dir.join(ACCOUNT_LINK_LOCK_FILE))
        .map_err(LocalStateError::OpenLinkLock)?;
    let _ = conn.busy_timeout(Duration::from_millis(0));
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        match conn.execute_batch("BEGIN IMMEDIATE") {
            Ok(()) => return Ok(conn),
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.code == SqliteErrorCode::DatabaseBusy && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(err) => {
                return Err(LocalStateError::AcquireLinkLock(err));
            }
        }
    }
}

/// Normalizes a Computer display name matching `contexts/environment/src/contract.ts`.
pub fn resolve_computer_name() -> String {
    if let Ok(override_name) = std::env::var("SIGO_COMPUTER_NAME") {
        let trimmed = override_name.trim();
        if !trimmed.is_empty()
            && trimmed.chars().count() <= 64
            && !trimmed.chars().any(char::is_control)
        {
            return trimmed.to_owned();
        }
    }
    let raw = read_hostname().unwrap_or_else(|| "computer".to_owned());
    normalize_computer_name(&raw)
}

fn read_hostname() -> Option<String> {
    #[cfg(unix)]
    if let Ok(name) = sigo_platform::host::hostname()
        && !name.is_empty()
    {
        return Some(name);
    }
    std::env::var("HOSTNAME").ok().filter(|s| !s.is_empty())
}

pub fn normalize_computer_name(raw: &str) -> String {
    let truncated: String = raw.chars().take(64).collect();
    if truncated.is_empty() {
        "Sigo".to_owned()
    } else {
        truncated
    }
}

/// Best-effort cleanup of local Workspace default selection and stopped replica revocation fence.
pub fn forget_local_replica_best_effort(
    state_dir: &Path,
    service_origin: &str,
    account_id: &str,
    receipt_id: &str,
) {
    crate::workspace::forget_workspace_default(state_dir, service_origin, account_id);
    let replica_path = state_dir.join(REPLICA_DB_FILE);
    if !replica_path.exists() {
        return;
    }
    let scope = sigo_daemon::workspace_replica::types::WorkspaceReplicaScope {
        service: service_origin.to_owned(),
        account_id: account_id.to_owned(),
        receipt_id: Some(receipt_id.to_owned()),
    };
    let _ = sigo_daemon::workspace_replica::forget_stopped_workspace_replica(state_dir, &scope);
}
