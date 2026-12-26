//! SQLite persistence for `access.sqlite`: Trusted devices, pending approvals, revoked devices,
//! used grants, Access policy, and Add-device codes (ADR-0002, ADR-0014, ADR-0072, ADR-0082).

mod codes;

use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use sigo_service_client::signing::random_token_b64u;
use sigo_store::{
    Migration, SchemaPlan, open_query_only_existing, rehearse_and_apply, verify_migration_ledger,
};
use sigo_types::id::{AccountId, DeviceId};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, UnixMs};

use crate::grant::{
    APPROVAL_LIFETIME_MS, AcceptedGrant, ValidatedDeviceLabel, is_valid_device_kind,
};
use crate::model::{
    AccessError, AccessPolicy, ApprovalPollStatus, DeviceTrust, GrantLink, GrantRedemptionOutcome,
    PendingApproval, PendingApprovalLink, RevokedDevice, TrustedDevice,
};

pub(crate) const ACCESS_DB_FILE: &str = "access.sqlite";
const EPOCH_READ_TIMEOUT: Duration = Duration::from_millis(500);
const APPROVAL_RETENTION_MS: i64 = 60 * 60 * 1000;
const TICKET_RETENTION_MS: i64 = 60 * 60 * 1000;
const ACTIVITY_RESOLUTION_MS: i64 = 60 * 1000;
const LEGACY_ADDITION: &str = "invite";

const ACCESS_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_access_schema",
        sql: "
CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES devices(id),
    expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS used_grants (
    jti TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS revoked_devices (
    id TEXT PRIMARY KEY,
    revoked_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS access_policy (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    policy TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_approvals (
    device_id TEXT PRIMARY KEY,
    session_digest TEXT NOT NULL UNIQUE,
    name TEXT,
    kind TEXT,
    code TEXT NOT NULL,
    requested_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    denied_at INTEGER
);
CREATE TABLE IF NOT EXISTS pending_approval_links (
    session_digest TEXT PRIMARY KEY REFERENCES pending_approvals(session_digest) ON DELETE CASCADE,
    service TEXT NOT NULL,
    account_id TEXT NOT NULL,
    generation TEXT
);
CREATE TABLE IF NOT EXISTS add_device_tickets (
    digest TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    redeemed_at INTEGER,
    device_id TEXT
);
",
    },
    Migration {
        version: 2,
        name: "add_device_enrollment_outcomes",
        sql: "
ALTER TABLE add_device_tickets ADD COLUMN outcome TEXT
    CHECK (outcome IN ('pending', 'approved', 'denied', 'cancelled', 'revoked'));
ALTER TABLE add_device_tickets ADD COLUMN service TEXT;
ALTER TABLE add_device_tickets ADD COLUMN account_id TEXT;
CREATE INDEX add_device_tickets_by_device ON add_device_tickets (device_id);
",
    },
    // Restoring a device deletes its row in `revoked_devices`, so that table cannot tell a reader
    // whether a revocation happened since it last looked. An existing revocation starts at 1.
    Migration {
        version: 3,
        name: "count_revocations",
        sql: "
CREATE TABLE revocation_epoch (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    epoch INTEGER NOT NULL
);
INSERT INTO revocation_epoch (singleton, epoch)
SELECT 1, EXISTS (SELECT 1 FROM revoked_devices);
",
    },
];

const ACCESS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "access",
    migrations: ACCESS_MIGRATIONS,
};

/// Canonical `sigo-store` schema plan for `access.sqlite` (ADR-0082).
pub const fn schema_plan() -> &'static SchemaPlan {
    &ACCESS_SCHEMA_PLAN
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn open_rw(state_dir: &Path) -> Result<Connection, AccessError> {
    if !state_dir.exists() {
        fs::create_dir_all(state_dir).map_err(AccessError::StateDir)?;
        #[cfg(unix)]
        let _ = fs::set_permissions(state_dir, fs::Permissions::from_mode(0o700));
    }
    let db_path = state_dir.join(ACCESS_DB_FILE);
    let mut conn = Connection::open(&db_path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.pragma_update(None, "foreign_keys", true)?;
    rehearse_and_apply(&db_path, &mut conn, &ACCESS_SCHEMA_PLAN)?;

    // Migrate legacy `devices` columns if needed (matching TS `access-database.ts`).
    let mut existing_cols = Vec::new();
    {
        let mut stmt = conn.prepare("PRAGMA table_info(devices)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col in rows.flatten() {
            existing_cols.push(col);
        }
    }
    let columns = [
        ("name", "name TEXT"),
        ("kind", "kind TEXT"),
        ("added_via", "added_via TEXT NOT NULL DEFAULT 'invite'"),
        ("added_at", "added_at INTEGER"),
        ("last_active_at", "last_active_at INTEGER"),
        ("confirmed", "confirmed INTEGER NOT NULL DEFAULT 1"),
    ];
    for (col, def) in columns {
        if !existing_cols.iter().any(|c| c == col) {
            conn.execute(&format!("ALTER TABLE devices ADD COLUMN {def}"), [])?;
        }
    }
    conn.execute_batch(&format!(
        "DROP TABLE IF EXISTS invites;
         DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE added_via = '{LEGACY_ADDITION}');
         DELETE FROM devices WHERE added_via = '{LEGACY_ADDITION}';"
    ))?;

    Ok(conn)
}

/// Opens an existing database whose schema this build knows. Trust read from any other schema could
/// let a revoked device in, so migration drift is an error here, and callers then trust nobody.
fn open_ro_verified(state_dir: &Path) -> Result<Option<Connection>, AccessError> {
    let db_path = state_dir.join(ACCESS_DB_FILE);
    if !db_path.exists() {
        return Ok(None);
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_millis(500))?;
    verify_migration_ledger(&db_path, &conn, &ACCESS_SCHEMA_PLAN)?;
    Ok(Some(conn))
}

fn open_ro_existing(state_dir: &Path) -> Option<Connection> {
    open_ro_verified(state_dir).ok().flatten()
}

fn with_immediate_tx<T>(
    conn: &Connection,
    run: impl FnOnce(&Connection) -> Result<T, AccessError>,
) -> Result<T, AccessError> {
    conn.execute_batch("BEGIN IMMEDIATE")?;
    match run(conn) {
        Ok(val) => {
            conn.execute_batch("COMMIT")?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(err)
        }
    }
}

fn revocation_epoch_on_conn(conn: &Connection) -> Result<i64, AccessError> {
    let migrated = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'revocation_epoch'",
            [],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    // A database that no writer opened since the update reports what its migration will store.
    let sql = if migrated {
        "SELECT epoch FROM revocation_epoch WHERE singleton = 1"
    } else {
        "SELECT EXISTS (SELECT 1 FROM revoked_devices)"
    };
    Ok(conn.query_row(sql, [], |row| row.get(0))?)
}

fn enrollment_policy_on_conn(conn: &Connection) -> Result<AccessPolicy, AccessError> {
    let stored = conn
        .query_row(
            "SELECT policy FROM access_policy WHERE singleton = 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    match stored {
        None => Ok(AccessPolicy::default()),
        Some(policy) => AccessPolicy::parse(&policy).ok_or(AccessError::InvalidPolicy),
    }
}

fn set_policy_on_conn(conn: &Connection, policy: AccessPolicy) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO access_policy (singleton, policy) VALUES (1, ?1)",
        params![policy.as_str()],
    )
    .map(|_| ())
}

/// Keeps `device_id` out. A revocation names one device key, and whoever holds the account session
/// can present another, so new devices ask for approval from here on, also where the owner had
/// stored `trust`. The owner can store `trust` again.
fn keep_out_on_conn(conn: &Connection, device_id: &DeviceId, now: UnixMs) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO revoked_devices (id, revoked_at) VALUES (?1, ?2)",
        params![device_id.as_str(), now.0],
    )?;
    set_policy_on_conn(conn, AccessPolicy::Approve)
}

/// Who ended a device's trust.
#[derive(Clone, Copy)]
enum TrustEnd {
    /// Someone else, or the owner: the device is kept out.
    Revoked,
    /// The device itself.
    SignedOut,
}

fn is_revoked_on_conn(conn: &Connection, device_id: &DeviceId) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT 1 FROM revoked_devices WHERE id = ?1",
        params![device_id.as_str()],
        |_| Ok(true),
    )
    .optional()
    .map(|row| row.is_some())
}

fn is_trusted_on_conn(conn: &Connection, device_id: &DeviceId) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT 1 FROM devices WHERE id = ?1",
        params![device_id.as_str()],
        |_| Ok(true),
    )
    .optional()
    .map(|row| row.is_some())
}

/// A device row's `added_at` enrollment stamp (a row may have none). A session compares the stamp
/// it was admitted with against the current row, so a re-enrolled device ends the old session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct EnrollmentStamp(pub(crate) Option<UnixMs>);

/// Touches the device row; `enrollment: None` matches any enrollment of the device.
fn touch_device_on_conn(
    conn: &Connection,
    device_id: &DeviceId,
    enrollment: Option<EnrollmentStamp>,
    now: UnixMs,
) {
    let any_enrollment: i64 = i64::from(enrollment.is_none());
    let expected_added_at: Option<i64> = enrollment.and_then(|stamp| stamp.0).map(|time| time.0);
    let _ = conn.execute(
        "UPDATE devices SET last_active_at = ?1
         WHERE id = ?2 AND (?3 OR added_at IS ?4)
           AND (last_active_at IS NULL OR last_active_at <= ?5)",
        params![
            now.0,
            device_id.as_str(),
            any_enrollment,
            expected_added_at,
            now.0 - ACTIVITY_RESOLUTION_MS
        ],
    );
}

fn parse_device_id(id: String) -> Option<DeviceId> {
    DeviceId::try_from(id).ok()
}

/// Both enrollment entry points use the same request identity, lifetime, and owner queue.
fn record_pending_approval(
    conn: &Connection,
    device_id: &DeviceId,
    receipt_digest: &str,
    label: Option<&ValidatedDeviceLabel>,
    code: &str,
    now: UnixMs,
    link: Option<&GrantLink>,
) -> Result<PendingApproval, AccessError> {
    let expires_at = UnixMs(now.0 + APPROVAL_LIFETIME_MS);
    let name = label.map(|label| label.name.clone());
    let kind = label.map(|label| label.kind.clone());
    conn.execute(
        "DELETE FROM pending_approvals WHERE expires_at <= ?1",
        params![now.0 - APPROVAL_RETENTION_MS],
    )?;
    conn.execute(
        "INSERT OR REPLACE INTO pending_approvals
         (device_id, session_digest, name, kind, code, requested_at, expires_at, denied_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
        params![
            device_id.as_str(),
            receipt_digest,
            name,
            kind,
            code,
            now.0,
            expires_at.0
        ],
    )?;
    if let Some(link) = link {
        conn.execute(
            "INSERT INTO pending_approval_links (session_digest, service, account_id, generation)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                receipt_digest,
                link.service,
                link.account_id.as_str(),
                link.generation
            ],
        )?;
    }
    Ok(PendingApproval {
        device_id: device_id.clone(),
        name,
        kind,
        code: code.to_owned(),
        expires_at,
    })
}

/// Read/write store façade over `<state_dir>/access.sqlite`.
///
/// Opens connections lazily so daemon cold start never creates or touches `access.sqlite` until
/// an Access operation actually occurs.
#[derive(Clone)]
pub(crate) struct AccessStore {
    state_dir: PathBuf,
    clock: Arc<dyn Clock>,
}

impl AccessStore {
    pub(crate) fn new(state_dir: PathBuf, clock: Arc<dyn Clock>) -> Self {
        Self { state_dir, clock }
    }

    /// Fails when reads would silently report an empty store, so owner listings can say why.
    pub(crate) fn require_readable(&self) -> Result<(), AccessError> {
        open_ro_verified(&self.state_dir).map(|_| ())
    }

    pub(crate) fn now(&self) -> UnixMs {
        self.clock.now()
    }

    /// Cleans up legacy local-pairing (`invites` table, `added_via = 'invite'` devices and their
    /// sessions) on daemon startup when `access.sqlite` already exists, without creating the file
    /// on fresh cold starts.
    pub(crate) fn migrate_legacy_if_existing(&self) {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return;
        };
        let has_invites: bool = conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invites'",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false);
        let has_added_via = conn
            .prepare("PRAGMA table_info(devices)")
            .ok()
            .and_then(|mut stmt| {
                let cols: Vec<String> = stmt
                    .query_map([], |row| row.get::<_, String>(1))
                    .ok()?
                    .flatten()
                    .collect();
                Some(cols.iter().any(|c| c == "added_via"))
            })
            .unwrap_or(true);
        let has_legacy_devices: bool = if has_added_via {
            conn.query_row(
                "SELECT 1 FROM devices WHERE added_via = ?1 LIMIT 1",
                params![LEGACY_ADDITION],
                |_| Ok(true),
            )
            .unwrap_or(false)
        } else {
            true
        };
        drop(conn);
        if has_invites || !has_added_via || has_legacy_devices {
            let _ = open_rw(&self.state_dir);
        }
    }

    pub(crate) fn check_device_trust(&self, device_id: &DeviceId) -> DeviceTrust {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return DeviceTrust::Untrusted;
        };
        if is_revoked_on_conn(&conn, device_id).unwrap_or(true) {
            return DeviceTrust::Revoked;
        }
        if is_trusted_on_conn(&conn, device_id).unwrap_or(false) {
            DeviceTrust::Trusted
        } else {
            DeviceTrust::Untrusted
        }
    }

    pub(crate) fn is_trusted(&self, device_id: &DeviceId) -> bool {
        self.check_device_trust(device_id) == DeviceTrust::Trusted
    }

    pub(crate) fn device_enrollment(&self, device_id: &DeviceId) -> Option<EnrollmentStamp> {
        let conn = open_ro_existing(&self.state_dir)?;
        conn.query_row(
            "SELECT added_at FROM devices WHERE id = ?1",
            params![device_id.as_str()],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()
        .ok()
        .flatten()
        .map(|inner| EnrollmentStamp(inner.map(UnixMs)))
    }

    pub(crate) fn trusted_device_count(&self) -> u32 {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return 0;
        };
        conn.query_row("SELECT COUNT(*) FROM devices", [], |r| r.get::<_, u32>(0))
            .unwrap_or(0)
    }

    pub(crate) fn policy(&self) -> AccessPolicy {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return AccessPolicy::default();
        };
        enrollment_policy_on_conn(&conn).unwrap_or_default()
    }

    pub(crate) fn set_policy(&self, policy: AccessPolicy) -> Result<(), AccessError> {
        let conn = open_rw(&self.state_dir)?;
        set_policy_on_conn(&conn, policy)?;
        Ok(())
    }

    /// Counts revocations of devices that may have been trusted. A secret that every Trusted device
    /// holds is stale once this differs from the value it was made under.
    pub(crate) fn revocation_epoch(&self) -> Result<i64, AccessError> {
        let db_path = self.state_dir.join(ACCESS_DB_FILE);
        if !db_path.exists() {
            return Ok(0);
        }
        let conn = open_query_only_existing(&db_path, -1024, EPOCH_READ_TIMEOUT)?;
        revocation_epoch_on_conn(&conn)
    }

    pub(crate) async fn revocation_epoch_async(&self) -> Result<i64, AccessError> {
        let path = self.state_dir.join(ACCESS_DB_FILE);
        Ok(sigo_store::store::read_existing_async(
            path,
            EPOCH_READ_TIMEOUT,
            revocation_epoch_on_conn,
        )
        .await?
        .unwrap_or(0))
    }

    pub(crate) fn list_devices(&self) -> Vec<TrustedDevice> {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, name, kind, added_via, added_at, last_active_at, confirmed
             FROM devices ORDER BY added_at IS NOT NULL, added_at, id",
        ) && let Ok(rows) = stmt.query_map([], |row| {
            let added_via: String = row.get(3)?;
            let kind: Option<String> = row.get(2)?;
            let confirmed: i64 = row.get(6)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                kind.filter(|k| is_valid_device_kind(k)),
                added_via,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<i64>>(5)?,
                confirmed != 0,
            ))
        }) {
            for row in rows.flatten() {
                if matches!(row.3.as_str(), "account" | "ticket")
                    && let Some(id) = parse_device_id(row.0)
                {
                    out.push(TrustedDevice {
                        id,
                        name: row.1,
                        kind: row.2,
                        added_via: row.3,
                        added_at: row.4.map(UnixMs),
                        last_active_at: row.5.map(UnixMs),
                        confirmed: row.6,
                    });
                }
            }
        }
        out
    }

    pub(crate) fn pending_approvals(&self) -> Vec<PendingApproval> {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return Vec::new();
        };
        let now = self.now().0;
        let mut out = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT device_id, name, kind, code, expires_at
             FROM pending_approvals
             WHERE denied_at IS NULL AND expires_at > ?1
               AND device_id NOT IN (SELECT id FROM devices)
             ORDER BY requested_at, device_id",
        ) && let Ok(rows) = stmt.query_map(params![now], |row| {
            let kind: Option<String> = row.get(2)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                kind.filter(|k| is_valid_device_kind(k)),
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        }) {
            for row in rows.flatten() {
                if let Some(device_id) = parse_device_id(row.0) {
                    out.push(PendingApproval {
                        device_id,
                        name: row.1,
                        kind: row.2,
                        code: row.3,
                        expires_at: UnixMs(row.4),
                    });
                }
            }
        }
        out
    }

    pub(crate) fn pending_approval_link(
        &self,
        device_id: &DeviceId,
    ) -> Option<PendingApprovalLink> {
        let conn = open_ro_existing(&self.state_dir)?;
        let now = self.now().0;
        conn.query_row(
            "SELECT p.session_digest, p.code, p.expires_at, l.service, l.account_id, l.generation,
                    t.digest IS NOT NULL
             FROM pending_approvals p
             LEFT JOIN pending_approval_links l USING (session_digest)
             LEFT JOIN add_device_tickets t ON t.digest = p.session_digest
             WHERE p.device_id = ?1 AND p.denied_at IS NULL AND p.expires_at > ?2
               AND p.device_id NOT IN (SELECT id FROM devices)",
            params![device_id.as_str(), now],
            |row| {
                let service: Option<String> = row.get(3)?;
                let account_id: Option<AccountId> = sigo_store::row_optional_id(row, 4)?;
                let generation: Option<String> = row.get(5)?;
                let link = match (service, account_id) {
                    (Some(service), Some(account_id)) => Some(GrantLink {
                        service,
                        account_id,
                        generation,
                    }),
                    _ => None,
                };
                Ok(PendingApprovalLink {
                    receipt_digest: row.get(0)?,
                    code: row.get(1)?,
                    expires_at: UnixMs(row.get(2)?),
                    link,
                    from_ticket: row.get(6)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub(crate) fn revoked_devices(&self) -> Vec<RevokedDevice> {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        if let Ok(mut stmt) =
            conn.prepare("SELECT id, revoked_at FROM revoked_devices ORDER BY revoked_at DESC, id")
            && let Ok(rows) = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
        {
            for (id, revoked_at) in rows.flatten() {
                if let Some(id) = parse_device_id(id) {
                    out.push(RevokedDevice {
                        id,
                        revoked_at: UnixMs(revoked_at),
                    });
                }
            }
        }
        out
    }

    pub(crate) fn redeem_grant(
        &self,
        grant: &AcceptedGrant,
        link: &GrantLink,
        device_id: &DeviceId,
        label: Option<&ValidatedDeviceLabel>,
        code: &str,
    ) -> Result<GrantRedemptionOutcome, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let receipt_token = random_token_b64u().map(SecretString::new)?;
        let receipt_digest = sha256_hex(receipt_token.expose_secret());
        let now = self.now();

        with_immediate_tx(&conn, |conn| {
            let _ = conn.execute(
                "DELETE FROM used_grants WHERE expires_at <= ?1",
                params![now.0],
            );

            if is_revoked_on_conn(conn, device_id)? {
                return Ok(GrantRedemptionOutcome::Revoked);
            }
            let used = conn.execute(
                "INSERT OR IGNORE INTO used_grants (jti, expires_at) VALUES (?1, ?2)",
                params![grant.jti, grant.expires_at.0],
            )?;
            if used != 1 {
                return Ok(GrantRedemptionOutcome::Replayed);
            }

            let already_trusted = is_trusted_on_conn(conn, device_id)?;
            if !already_trusted && enrollment_policy_on_conn(conn)? == AccessPolicy::Approve {
                let request = record_pending_approval(
                    conn,
                    device_id,
                    &receipt_digest,
                    label,
                    code,
                    now,
                    Some(link),
                )?;
                Ok(GrantRedemptionOutcome::Pending {
                    receipt: receipt_token,
                    request,
                })
            } else {
                let inserted = conn.execute(
                    "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed)
                         VALUES (?1, ?2, ?3, 'account', ?4, 0)",
                    params![
                        device_id.as_str(),
                        label.map(|l| l.name.as_str()),
                        label.map(|l| l.kind.as_str()),
                        now.0
                    ],
                )?;
                Ok(GrantRedemptionOutcome::Trusted {
                    new_device: inserted == 1,
                })
            }
        })
    }

    pub(crate) fn approval_status(&self, receipt: &str) -> ApprovalPollStatus {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return ApprovalPollStatus::Expired;
        };
        let digest = sha256_hex(receipt);
        let row: Option<(Option<i64>, bool, bool, Option<String>)> = conn
            .query_row(
                "WITH receipt(digest) AS (VALUES (?1))
                 SELECT p.expires_at, p.denied_at IS NOT NULL, d.id IS NOT NULL, t.outcome
                 FROM receipt
                 LEFT JOIN pending_approvals p ON p.session_digest = receipt.digest
                 LEFT JOIN add_device_tickets t ON t.digest = receipt.digest
                 LEFT JOIN devices d ON d.id = COALESCE(p.device_id, t.device_id)",
                params![digest],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .ok()
            .flatten();
        let Some((expires_at_ms, denied_at, trusted, ticket_outcome)) = row else {
            return ApprovalPollStatus::Expired;
        };
        match ticket_outcome.as_deref() {
            Some("denied") => return ApprovalPollStatus::Denied,
            Some("revoked") => return ApprovalPollStatus::Revoked,
            Some("approved") if trusted => return ApprovalPollStatus::Approved,
            Some("pending") if !trusted => {}
            Some(_) => return ApprovalPollStatus::Expired,
            None if denied_at => return ApprovalPollStatus::Denied,
            None if trusted && expires_at_ms.is_some_and(|expires| expires > self.now().0) => {
                return ApprovalPollStatus::Approved;
            }
            None => {}
        }
        expires_at_ms
            .filter(|expires| *expires > self.now().0)
            .map_or(ApprovalPollStatus::Expired, |expires| {
                ApprovalPollStatus::Pending {
                    expires_at: UnixMs(expires),
                }
            })
    }

    pub(crate) fn clear_approval_receipt(&self, receipt: &str) -> Result<(), AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let digest = sha256_hex(receipt);
        with_immediate_tx(&conn, |conn| {
            conn.execute(
                "UPDATE add_device_tickets SET outcome = 'cancelled'
                 WHERE digest = ?1 AND outcome = 'pending'
                   AND EXISTS (SELECT 1 FROM pending_approvals
                               WHERE session_digest = ?1 AND expires_at > ?2)",
                params![digest, self.now().0],
            )?;
            conn.execute(
                "DELETE FROM pending_approvals WHERE session_digest = ?1 AND denied_at IS NULL",
                params![digest],
            )?;
            Ok(())
        })
    }

    pub(crate) fn approve(
        &self,
        device_id: &DeviceId,
        expected_receipt_digest: Option<&str>,
    ) -> Result<bool, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let now = self.now();
        with_immediate_tx(&conn, |conn| {
            let row: Option<(String, Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT session_digest, name, kind FROM pending_approvals
                     WHERE device_id = ?1 AND denied_at IS NULL AND expires_at > ?2
                       AND device_id NOT IN (SELECT id FROM devices)",
                    params![device_id.as_str(), now.0],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((session_digest, name, kind)) = row else {
                return Ok(false);
            };
            if let Some(expected) = expected_receipt_digest
                && session_digest != expected
            {
                return Ok(false);
            }
            if is_revoked_on_conn(conn, device_id)? {
                return Ok(false);
            }
            let ticket = conn.execute(
                "UPDATE add_device_tickets SET outcome = 'approved'
                 WHERE digest = ?1 AND outcome = 'pending'",
                params![session_digest],
            )?;
            let added_via = if ticket == 1 { "ticket" } else { "account" };
            conn.execute(
                "INSERT INTO devices (id, name, kind, added_via, added_at, confirmed)
                 VALUES (?1, ?2, ?3, ?4, ?5, 1)",
                params![device_id.as_str(), name, kind, added_via, now.0],
            )?;
            touch_device_on_conn(conn, device_id, None, now);
            Ok(true)
        })
    }

    pub(crate) fn deny(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let now = self.now();
        with_immediate_tx(&conn, |conn| {
            let changes = conn.execute(
                "UPDATE pending_approvals SET denied_at = ?1
                     WHERE device_id = ?2 AND denied_at IS NULL AND expires_at > ?1
                       AND device_id NOT IN (SELECT id FROM devices)",
                params![now.0, device_id.as_str()],
            )?;
            if changes == 1 {
                conn.execute(
                    "UPDATE add_device_tickets SET outcome = 'denied'
                     WHERE outcome = 'pending' AND digest IN
                       (SELECT session_digest FROM pending_approvals WHERE device_id = ?1)",
                    params![device_id.as_str()],
                )?;
                keep_out_on_conn(conn, device_id, now)?;
                Ok(true)
            } else {
                Ok(false)
            }
        })
    }

    pub(crate) fn confirm_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let changes = conn.execute(
            "UPDATE devices SET confirmed = 1 WHERE id = ?1",
            params![device_id.as_str()],
        )?;
        Ok(changes == 1)
    }

    /// Revokes `device_id`: ends its trust and keeps it out, also when it asks again, until the owner
    /// restores it.
    pub(crate) fn revoke_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        self.end_trust(device_id, TrustEnd::Revoked)
    }

    /// Ends the trust of a device that signs itself out. It is a stranger afterwards and may ask to
    /// be added again; a revocation that someone else made stays.
    pub(crate) fn sign_out_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        self.end_trust(device_id, TrustEnd::SignedOut)
    }

    /// Atomic inside `access.sqlite`: deletes sessions, pending approvals and the `devices` row, and
    /// for a revocation inserts into `revoked_devices`, requires approval for new devices and
    /// advances the revocation epoch. Cross-context push cleanup happens through
    /// `AccessEvent::DeviceRevoked` instead of cross-database `ATTACH`.
    fn end_trust(&self, device_id: &DeviceId, end: TrustEnd) -> Result<bool, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let now = self.now();
        with_immediate_tx(&conn, |conn| {
            conn.execute(
                "UPDATE add_device_tickets SET outcome = 'revoked'
                 WHERE device_id = ?1 AND (outcome = 'approved' OR outcome IS NULL
                    OR (outcome = 'pending' AND EXISTS (
                        SELECT 1 FROM pending_approvals
                        WHERE session_digest = add_device_tickets.digest AND expires_at > ?2
                    )))",
                params![device_id.as_str(), now.0],
            )?;
            conn.execute(
                "DELETE FROM sessions WHERE device_id = ?1",
                params![device_id.as_str()],
            )?;
            conn.execute(
                "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NULL",
                params![device_id.as_str()],
            )?;
            let removed = conn.execute(
                "DELETE FROM devices WHERE id = ?1",
                params![device_id.as_str()],
            )?;
            match end {
                TrustEnd::Revoked => {
                    keep_out_on_conn(conn, device_id, now)?;
                    conn.execute("UPDATE revocation_epoch SET epoch = epoch + 1", [])?;
                }
                TrustEnd::SignedOut => {}
            }
            Ok(removed == 1)
        })
    }

    /// Local-owner revocation targets only an existing trusted device; revoking an unknown device
    /// returns `Ok(false)` without inserting a revocation entry.
    pub(crate) fn revoke_known_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        if !self.is_trusted(device_id) {
            return Ok(false);
        }
        self.revoke_device(device_id)
    }

    pub(crate) fn restore_device(&self, device_id: &DeviceId) -> Result<bool, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        with_immediate_tx(&conn, |conn| {
            let restored = conn.execute(
                "DELETE FROM revoked_devices WHERE id = ?1",
                params![device_id.as_str()],
            )?;
            let _ = conn.execute(
                "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NOT NULL",
                params![device_id.as_str()],
            );
            Ok(restored == 1)
        })
    }

    pub(crate) fn touch_device(&self, device_id: &DeviceId, enrollment: Option<EnrollmentStamp>) {
        if let Ok(conn) = open_rw(&self.state_dir) {
            touch_device_on_conn(&conn, device_id, enrollment, self.now());
        }
    }
}

pub(crate) fn ticket_retention_ms() -> i64 {
    TICKET_RETENTION_MS
}

#[cfg(test)]
mod tests {
    use sigo_types::time::FakeClock;

    use super::*;

    struct Fixture {
        dir: PathBuf,
        store: AccessStore,
    }

    impl Fixture {
        fn new() -> Self {
            let dir =
                std::env::temp_dir().join(format!("sigo-access-store-{}", uuid::Uuid::new_v4()));
            let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
            let store = AccessStore::new(dir.clone(), clock);
            Self { dir, store }
        }

        /// Redeems a new grant of the same live account session for `device`.
        fn redeem(&self, device: &DeviceId, jti: &str) -> GrantRedemptionOutcome {
            let grant = AcceptedGrant {
                jti: jti.to_owned(),
                expires_at: UnixMs(2_000_000),
                generation: None,
            };
            let link = GrantLink {
                service: "https://sigo.example".to_owned(),
                account_id: "account".parse().unwrap(),
                generation: None,
            };
            self.store
                .redeem_grant(&grant, &link, device, None, "ABCD-2345")
                .unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn device(fill: char) -> DeviceId {
        DeviceId::try_from(fill.to_string().repeat(64)).unwrap()
    }

    #[test]
    fn a_revoked_holder_of_the_account_session_cannot_return_with_a_new_key() {
        let access = Fixture::new();
        let (first, second, third) = (device('a'), device('b'), device('c'));
        access.store.set_policy(AccessPolicy::Trust).unwrap();
        assert!(matches!(
            access.redeem(&first, "jti-1"),
            GrantRedemptionOutcome::Trusted { new_device: true }
        ));

        assert!(access.store.revoke_device(&first).unwrap());

        assert!(matches!(
            access.redeem(&first, "jti-2"),
            GrantRedemptionOutcome::Revoked
        ));
        assert!(matches!(
            access.redeem(&second, "jti-3"),
            GrantRedemptionOutcome::Pending { .. }
        ));
        assert!(!access.store.is_trusted(&second));
        assert_eq!(access.store.policy(), AccessPolicy::Approve);

        // Denying the new key leaves the same holder one key further, so it asks again too.
        access.store.set_policy(AccessPolicy::Trust).unwrap();
        assert!(access.store.deny(&second).unwrap());
        assert!(matches!(
            access.redeem(&third, "jti-4"),
            GrantRedemptionOutcome::Pending { .. }
        ));
    }

    #[test]
    fn signing_out_keeps_the_stored_policy_and_the_epoch() {
        let access = Fixture::new();
        let phone = device('a');
        access.store.set_policy(AccessPolicy::Trust).unwrap();
        access.redeem(&phone, "jti-1");
        assert!(access.store.sign_out_device(&phone).unwrap());
        assert_eq!(access.store.policy(), AccessPolicy::Trust);
        assert_eq!(access.store.revocation_epoch().unwrap(), 0);
    }

    #[test]
    fn the_epoch_advances_with_every_revocation_and_never_goes_back() {
        let access = Fixture::new();
        let phone = device('a');
        assert_eq!(access.store.revocation_epoch().unwrap(), 0);
        assert!(!access.dir.exists());

        access.store.revoke_device(&phone).unwrap();
        assert_eq!(access.store.revocation_epoch().unwrap(), 1);
        access.store.restore_device(&phone).unwrap();
        assert_eq!(access.store.revocation_epoch().unwrap(), 1);
        access.store.revoke_device(&phone).unwrap();
        assert_eq!(access.store.revocation_epoch().unwrap(), 2);
    }

    #[tokio::test]
    async fn an_earlier_revocation_counts_before_and_after_the_migration() {
        const BEFORE_EPOCH: SchemaPlan = SchemaPlan {
            namespace: "access",
            migrations: ACCESS_MIGRATIONS.split_at(2).0,
        };
        let access = Fixture::new();
        assert_eq!(access.store.revocation_epoch_async().await.unwrap(), 0);
        assert!(!access.dir.exists());
        fs::create_dir_all(&access.dir).unwrap();
        let path = access.dir.join(ACCESS_DB_FILE);
        let mut conn = Connection::open(&path).unwrap();
        rehearse_and_apply(&path, &mut conn, &BEFORE_EPOCH).unwrap();
        assert_eq!(access.store.revocation_epoch().unwrap(), 0);
        conn.execute(
            "INSERT INTO revoked_devices (id, revoked_at) VALUES (?1, 1)",
            params![device('a').as_str()],
        )
        .unwrap();
        drop(conn);

        assert_eq!(access.store.revocation_epoch().unwrap(), 1);
        assert_eq!(access.store.revocation_epoch_async().await.unwrap(), 1);
        drop(open_rw(&access.dir).unwrap());
        assert_eq!(access.store.revocation_epoch().unwrap(), 1);
        assert_eq!(access.store.revocation_epoch_async().await.unwrap(), 1);
    }
}
