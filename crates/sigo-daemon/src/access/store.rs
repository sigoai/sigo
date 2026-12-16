//! SQLite persistence for `access.sqlite`: Trusted devices, pending approvals, revoked devices,
//! used grants, Access policy, and AddDevice tickets (ADR-0002, ADR-0014, ADR-0072).
//!
//! Schema and transaction semantics stay 100% wire- and file-compatible with
//! `contexts/access/src/infrastructure/{access-database,access-store,ticket-store}.ts`.

use sigo_types::secret::SecretString;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use sigo_service_client::signing::random_token_b64u;
use sigo_store::open_query_only_existing;

use crate::access::grant::{
    ADD_DEVICE_TICKET_LIFETIME_MS, APPROVAL_LIFETIME_MS, AcceptedGrant, ValidatedDeviceLabel,
    is_valid_device_kind, is_valid_policy,
};
use crate::health::now_unix_ms;

pub const ACCESS_DB_FILE: &str = "access.sqlite";
const NOTIFICATIONS_DB_FILE: &str = "notifications.sqlite";
const APPROVAL_RETENTION_MS: i64 = 60 * 60 * 1000;
const TICKET_RETENTION_MS: i64 = 60 * 60 * 1000;
const ACTIVITY_RESOLUTION_MS: i64 = 60 * 1000;
const LEGACY_ADDITION: &str = "invite";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredDevice {
    pub id: String,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub added_via: String,
    pub added_at_ms: Option<i64>,
    pub last_active_at_ms: Option<i64>,
    pub confirmed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredPendingApproval {
    pub device_id: String,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub code: String,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredRevokedDevice {
    pub id: String,
    pub revoked_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrantLink {
    pub service: String,
    pub account_id: String,
    pub generation: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingApprovalLink {
    pub receipt_digest: String,
    pub code: String,
    pub expires_at_ms: i64,
    pub link: Option<GrantLink>,
}

#[derive(Debug, Clone)]
pub enum GrantRedemptionOutcome {
    Trusted {
        new_device: bool,
    },
    Pending {
        receipt: SecretString,
        request: StoredPendingApproval,
    },
    Replayed,
    Revoked,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TicketRedemptionOutcome {
    Trusted,
    Invalid,
    Revoked,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalPollStatus {
    Pending { expires_at_ms: i64 },
    Approved,
    Denied,
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TicketPollStatus {
    Waiting {
        expires_at_ms: i64,
    },
    Redeemed {
        device_name: Option<String>,
        device_kind: Option<String>,
    },
    Expired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoredDeviceTrust {
    Trusted,
    Untrusted,
    Revoked,
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn open_rw(state_dir: &Path) -> Result<Connection, String> {
    if !state_dir.exists() {
        fs::create_dir_all(state_dir).map_err(|err| format!("mkdir state dir failed: {err}"))?;
        #[cfg(unix)]
        let _ = fs::set_permissions(state_dir, fs::Permissions::from_mode(0o700));
    }
    let db_path = state_dir.join(ACCESS_DB_FILE);
    let conn = Connection::open(&db_path)
        .map_err(|err| format!("failed to open {}: {err}", db_path.display()))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|err| err.to_string())?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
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
        );",
    )
    .map_err(|err| err.to_string())?;

    // Migrate legacy `devices` columns if needed (matching TS `access-database.ts`).
    let mut existing_cols = Vec::new();
    {
        let mut stmt = conn
            .prepare("PRAGMA table_info(devices)")
            .map_err(|err| err.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|err| err.to_string())?;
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
            conn.execute(&format!("ALTER TABLE devices ADD COLUMN {def}"), [])
                .map_err(|err| err.to_string())?;
        }
    }
    conn.execute_batch(&format!(
        "DROP TABLE IF EXISTS invites;
        DELETE FROM sessions WHERE device_id IN (SELECT id FROM devices WHERE added_via = '{LEGACY_ADDITION}');
        DELETE FROM devices WHERE added_via = '{LEGACY_ADDITION}';"
    ))
    .map_err(|err| err.to_string())?;

    Ok(conn)
}

fn open_ro_existing(state_dir: &Path) -> Option<Connection> {
    let db_path = state_dir.join(ACCESS_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    open_query_only_existing(&db_path, -1024, Duration::from_millis(500)).ok()
}

fn with_immediate_tx<T>(
    conn: &Connection,
    run: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|err| err.to_string())?;
    match run(conn) {
        Ok(val) => {
            conn.execute_batch("COMMIT")
                .map_err(|err| err.to_string())?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(err)
        }
    }
}

fn policy_on_conn(conn: &Connection) -> String {
    conn.query_row(
        "SELECT policy FROM access_policy WHERE singleton = 1",
        [],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .filter(|p| is_valid_policy(p))
    .unwrap_or_else(|| "trust".to_owned())
}

fn is_revoked_on_conn(conn: &Connection, device_id: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM revoked_devices WHERE id = ?1",
        params![device_id],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn is_trusted_on_conn(conn: &Connection, device_id: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM devices WHERE id = ?1",
        params![device_id],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn touch_device_on_conn(conn: &Connection, device_id: &str, enrollment: Option<Option<i64>>) {
    let now = now_unix_ms();
    let any_enrollment: i64 = if enrollment.is_none() { 1 } else { 0 };
    let expected_added_at: Option<i64> = enrollment.flatten();
    let _ = conn.execute(
        "UPDATE devices SET last_active_at = ?1
         WHERE id = ?2 AND (?3 OR added_at IS ?4)
           AND (last_active_at IS NULL OR last_active_at <= ?5)",
        params![
            now,
            device_id,
            any_enrollment,
            expected_added_at,
            now - ACTIVITY_RESOLUTION_MS
        ],
    );
}

/// Read/write store façade over `<state_dir>/access.sqlite`.
///
/// Opens connections lazily so daemon cold start never creates or touches `access.sqlite` until
/// an Access operation actually occurs.
#[derive(Clone, Debug)]
pub struct AccessStore {
    state_dir: PathBuf,
}

impl AccessStore {
    pub fn new(state_dir: PathBuf) -> Self {
        Self { state_dir }
    }

    pub fn state_dir(&self) -> &Path {
        &self.state_dir
    }

    /// Cleans up legacy local-pairing (`invites` table, `added_via = 'invite'` devices and their
    /// sessions) on daemon startup when `access.sqlite` already exists, without creating the file
    /// on fresh cold starts.
    pub fn migrate_legacy_if_existing(&self) {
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

    pub fn check_device_trust(&self, device_id: &str) -> StoredDeviceTrust {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return StoredDeviceTrust::Untrusted;
        };
        if is_revoked_on_conn(&conn, device_id) {
            return StoredDeviceTrust::Revoked;
        }
        if is_trusted_on_conn(&conn, device_id) {
            StoredDeviceTrust::Trusted
        } else {
            StoredDeviceTrust::Untrusted
        }
    }

    pub fn is_trusted(&self, device_id: &str) -> bool {
        self.check_device_trust(device_id) == StoredDeviceTrust::Trusted
    }

    pub fn device_enrollment(&self, device_id: &str) -> Option<Option<i64>> {
        let conn = open_ro_existing(&self.state_dir)?;
        conn.query_row(
            "SELECT added_at FROM devices WHERE id = ?1",
            params![device_id],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn policy(&self) -> String {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return "trust".to_owned();
        };
        policy_on_conn(&conn)
    }

    pub fn set_policy(&self, policy: &str) -> Result<(), String> {
        if !is_valid_policy(policy) {
            return Err("invalid policy".to_owned());
        }
        let conn = open_rw(&self.state_dir)?;
        conn.execute(
            "INSERT OR REPLACE INTO access_policy (singleton, policy) VALUES (1, ?1)",
            params![policy],
        )
        .map_err(|err| err.to_string())?;
        Ok(())
    }

    pub fn list_devices(&self) -> Vec<StoredDevice> {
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
                if matches!(row.3.as_str(), "account" | "ticket") {
                    out.push(StoredDevice {
                        id: row.0,
                        name: row.1,
                        kind: row.2,
                        added_via: row.3,
                        added_at_ms: row.4,
                        last_active_at_ms: row.5,
                        confirmed: row.6,
                    });
                }
            }
        }
        out
    }

    pub fn pending_approvals(&self) -> Vec<StoredPendingApproval> {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return Vec::new();
        };
        let now = now_unix_ms();
        let mut out = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT device_id, name, kind, code, expires_at
             FROM pending_approvals
             WHERE denied_at IS NULL AND expires_at > ?1
               AND device_id NOT IN (SELECT id FROM devices)
             ORDER BY requested_at, device_id",
        ) && let Ok(rows) = stmt.query_map(params![now], |row| {
            let kind: Option<String> = row.get(2)?;
            Ok(StoredPendingApproval {
                device_id: row.get(0)?,
                name: row.get(1)?,
                kind: kind.filter(|k| is_valid_device_kind(k)),
                code: row.get(3)?,
                expires_at_ms: row.get(4)?,
            })
        }) {
            for item in rows.flatten() {
                out.push(item);
            }
        }
        out
    }

    pub fn pending_approval_link(&self, device_id: &str) -> Option<PendingApprovalLink> {
        let conn = open_ro_existing(&self.state_dir)?;
        let now = now_unix_ms();
        conn.query_row(
            "SELECT p.session_digest, p.code, p.expires_at, l.service, l.account_id, l.generation
             FROM pending_approvals p
             LEFT JOIN pending_approval_links l USING (session_digest)
             WHERE p.device_id = ?1 AND p.denied_at IS NULL AND p.expires_at > ?2
               AND p.device_id NOT IN (SELECT id FROM devices)",
            params![device_id, now],
            |row| {
                let service: Option<String> = row.get(3)?;
                let account_id: Option<String> = row.get(4)?;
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
                    expires_at_ms: row.get(2)?,
                    link,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn revoked_devices(&self) -> Vec<StoredRevokedDevice> {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        if let Ok(mut stmt) =
            conn.prepare("SELECT id, revoked_at FROM revoked_devices ORDER BY revoked_at DESC, id")
            && let Ok(rows) = stmt.query_map([], |row| {
                Ok(StoredRevokedDevice {
                    id: row.get(0)?,
                    revoked_at_ms: row.get(1)?,
                })
            })
        {
            for item in rows.flatten() {
                out.push(item);
            }
        }
        out
    }

    pub fn redeem_grant(
        &self,
        grant: &AcceptedGrant,
        link: &GrantLink,
        device_id: &str,
        label: Option<&ValidatedDeviceLabel>,
        code: &str,
    ) -> Result<GrantRedemptionOutcome, String> {
        let conn = open_rw(&self.state_dir)?;
        let receipt_token = random_token_b64u()
            .map(SecretString::new)
            .map_err(|err| err.to_string())?;
        let receipt_digest = sha256_hex(receipt_token.expose_secret());

        with_immediate_tx(&conn, |conn| {
            let now = now_unix_ms();
            let _ = conn.execute(
                "DELETE FROM used_grants WHERE expires_at <= ?1",
                params![now],
            );

            if is_revoked_on_conn(conn, device_id) {
                return Ok(GrantRedemptionOutcome::Revoked);
            }
            let used = conn
                .execute(
                    "INSERT OR IGNORE INTO used_grants (jti, expires_at) VALUES (?1, ?2)",
                    params![grant.jti, grant.expires_at_ms],
                )
                .map_err(|err| err.to_string())?;
            if used != 1 {
                return Ok(GrantRedemptionOutcome::Replayed);
            }

            let already_trusted = is_trusted_on_conn(conn, device_id);
            if !already_trusted && policy_on_conn(conn) == "approve" {
                let expires_at_ms = now + APPROVAL_LIFETIME_MS;
                let name = label.map(|l| l.name.clone());
                let kind = label.map(|l| l.kind.clone());
                let _ = conn.execute(
                    "DELETE FROM pending_approvals WHERE expires_at <= ?1",
                    params![now - APPROVAL_RETENTION_MS],
                );
                conn.execute(
                    "INSERT OR REPLACE INTO pending_approvals
                     (device_id, session_digest, name, kind, code, requested_at, expires_at, denied_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
                    params![
                        device_id,
                        receipt_digest,
                        name,
                        kind,
                        code,
                        now,
                        expires_at_ms
                    ],
                )
                .map_err(|err| err.to_string())?;
                conn.execute(
                    "INSERT INTO pending_approval_links (session_digest, service, account_id, generation)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![
                        receipt_digest,
                        link.service,
                        link.account_id,
                        link.generation
                    ],
                )
                .map_err(|err| err.to_string())?;
                Ok(GrantRedemptionOutcome::Pending {
                    receipt: receipt_token,
                    request: StoredPendingApproval {
                        device_id: device_id.to_owned(),
                        name,
                        kind,
                        code: code.to_owned(),
                        expires_at_ms,
                    },
                })
            } else {
                let inserted = conn
                    .execute(
                        "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed)
                         VALUES (?1, ?2, ?3, 'account', ?4, 0)",
                        params![
                            device_id,
                            label.map(|l| l.name.as_str()),
                            label.map(|l| l.kind.as_str()),
                            now
                        ],
                    )
                    .map_err(|err| err.to_string())?;
                Ok(GrantRedemptionOutcome::Trusted {
                    new_device: inserted == 1,
                })
            }
        })
    }

    pub fn approval_status(&self, receipt: &str) -> ApprovalPollStatus {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return ApprovalPollStatus::Expired;
        };
        let digest = sha256_hex(receipt);
        let row: Option<(i64, Option<i64>, Option<String>)> = conn
            .query_row(
                "SELECT p.expires_at, p.denied_at, d.id
                 FROM pending_approvals p
                 LEFT JOIN devices d ON p.device_id = d.id
                 WHERE p.session_digest = ?1",
                params![digest],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .ok()
            .flatten();
        let Some((expires_at_ms, denied_at, trusted)) = row else {
            return ApprovalPollStatus::Expired;
        };
        if denied_at.is_some() {
            return ApprovalPollStatus::Denied;
        }
        if expires_at_ms > now_unix_ms() {
            if trusted.is_some() {
                return ApprovalPollStatus::Approved;
            }
            return ApprovalPollStatus::Pending { expires_at_ms };
        }
        ApprovalPollStatus::Expired
    }

    pub fn clear_approval_receipt(&self, receipt: &str) {
        if let Ok(conn) = open_rw(&self.state_dir) {
            let _ = conn.execute(
                "DELETE FROM pending_approvals WHERE session_digest = ?1 AND denied_at IS NULL",
                params![sha256_hex(receipt)],
            );
        }
    }

    pub fn approve(
        &self,
        device_id: &str,
        expected_receipt_digest: Option<&str>,
    ) -> Result<bool, String> {
        let conn = open_rw(&self.state_dir)?;
        with_immediate_tx(&conn, |conn| {
            let now = now_unix_ms();
            let row: Option<(String, Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT session_digest, name, kind FROM pending_approvals
                     WHERE device_id = ?1 AND denied_at IS NULL AND expires_at > ?2
                       AND device_id NOT IN (SELECT id FROM devices)",
                    params![device_id, now],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|err| err.to_string())?;
            let Some((session_digest, name, kind)) = row else {
                return Ok(false);
            };
            if let Some(expected) = expected_receipt_digest
                && session_digest != expected
            {
                return Ok(false);
            }
            conn.execute(
                "INSERT INTO devices (id, name, kind, added_via, added_at, confirmed)
                 VALUES (?1, ?2, ?3, 'account', ?4, 1)",
                params![device_id, name, kind, now],
            )
            .map_err(|err| err.to_string())?;
            touch_device_on_conn(conn, device_id, None);
            Ok(true)
        })
    }

    pub fn deny(&self, device_id: &str) -> Result<bool, String> {
        let conn = open_rw(&self.state_dir)?;
        with_immediate_tx(&conn, |conn| {
            let now = now_unix_ms();
            let changes = conn
                .execute(
                    "UPDATE pending_approvals SET denied_at = ?1
                     WHERE device_id = ?2 AND denied_at IS NULL AND expires_at > ?1
                       AND device_id NOT IN (SELECT id FROM devices)",
                    params![now, device_id],
                )
                .map_err(|err| err.to_string())?;
            if changes == 1 {
                conn.execute(
                    "INSERT OR REPLACE INTO revoked_devices (id, revoked_at) VALUES (?1, ?2)",
                    params![device_id, now],
                )
                .map_err(|err| err.to_string())?;
                Ok(true)
            } else {
                Ok(false)
            }
        })
    }

    pub fn confirm_device(&self, device_id: &str) -> Result<bool, String> {
        let conn = open_rw(&self.state_dir)?;
        let changes = conn
            .execute(
                "UPDATE devices SET confirmed = 1 WHERE id = ?1",
                params![device_id],
            )
            .map_err(|err| err.to_string())?;
        Ok(changes == 1)
    }

    /// Revokes `device_id` atomically: deletes sessions, pending approvals, push registrations
    /// (if `notifications.sqlite` exists), deletes from `devices`, and inserts into
    /// `revoked_devices`. Returns `true` if the device was previously in `devices`.
    pub fn revoke_device(&self, device_id: &str) -> Result<bool, String> {
        let conn = open_rw(&self.state_dir)?;
        let notifications_path = self.state_dir.join(NOTIFICATIONS_DB_FILE);
        let attached_notifications = if notifications_path.exists() {
            conn.execute(
                "ATTACH DATABASE ?1 AS notifications",
                params![notifications_path.to_string_lossy().as_ref()],
            )
            .map_err(|err| format!("failed to attach notifications database: {err}"))?;
            true
        } else {
            false
        };

        let result = with_immediate_tx(&conn, |conn| {
            conn.execute(
                "DELETE FROM sessions WHERE device_id = ?1",
                params![device_id],
            )
            .map_err(|err| err.to_string())?;
            conn.execute(
                "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NULL",
                params![device_id],
            )
            .map_err(|err| err.to_string())?;
            if attached_notifications {
                let reg_table_exists = conn
                    .query_row(
                        "SELECT 1 FROM notifications.sqlite_master WHERE type = 'table' AND name = 'registrations'",
                        [],
                        |_| Ok(()),
                    )
                    .optional()
                    .map_err(|err| err.to_string())?
                    .is_some();
                if reg_table_exists {
                    conn.execute(
                        "DELETE FROM notifications.registrations WHERE device = ?1",
                        params![device_id],
                    )
                    .map_err(|err| err.to_string())?;
                }
                let legacy_push_table_exists = conn
                    .query_row(
                        "SELECT 1 FROM notifications.sqlite_master WHERE type = 'table' AND name = 'push_registrations'",
                        [],
                        |_| Ok(()),
                    )
                    .optional()
                    .map_err(|err| err.to_string())?
                    .is_some();
                if legacy_push_table_exists {
                    conn.execute(
                        "DELETE FROM notifications.push_registrations WHERE device_id = ?1",
                        params![device_id],
                    )
                    .map_err(|err| err.to_string())?;
                }
            }
            let removed = conn
                .execute("DELETE FROM devices WHERE id = ?1", params![device_id])
                .map_err(|err| err.to_string())?;
            conn.execute(
                "INSERT OR REPLACE INTO revoked_devices (id, revoked_at) VALUES (?1, ?2)",
                params![device_id, now_unix_ms()],
            )
            .map_err(|err| err.to_string())?;
            Ok(removed == 1)
        });
        if attached_notifications {
            let _ = conn.execute("DETACH DATABASE notifications", []);
        }
        result
    }

    /// Local-owner revocation targets only an existing trusted device; revoking an unknown device
    /// returns `Ok(false)` without inserting a revocation entry (matching `owner-devices` contract).
    pub fn revoke_known_device(&self, device_id: &str) -> Result<bool, String> {
        if !self.is_trusted(device_id) {
            return Ok(false);
        }
        self.revoke_device(device_id)
    }

    pub fn restore_device(&self, device_id: &str) -> Result<bool, String> {
        let conn = open_rw(&self.state_dir)?;
        with_immediate_tx(&conn, |conn| {
            let restored = conn
                .execute(
                    "DELETE FROM revoked_devices WHERE id = ?1",
                    params![device_id],
                )
                .map_err(|err| err.to_string())?;
            let _ = conn.execute(
                "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NOT NULL",
                params![device_id],
            );
            Ok(restored == 1)
        })
    }

    pub fn touch_device(&self, device_id: &str, enrollment: Option<Option<i64>>) {
        if let Ok(conn) = open_rw(&self.state_dir) {
            touch_device_on_conn(&conn, device_id, enrollment);
        }
    }

    pub fn issue_ticket(&self) -> Result<(String, i64), String> {
        let conn = open_rw(&self.state_dir)?;
        let ticket = random_token_b64u().map_err(|err| err.to_string())?;
        let now = now_unix_ms();
        let expires_at_ms = now + ADD_DEVICE_TICKET_LIFETIME_MS;
        with_immediate_tx(&conn, |conn| {
            let _ = conn.execute(
                "DELETE FROM add_device_tickets WHERE expires_at <= ?1",
                params![now - TICKET_RETENTION_MS],
            );
            conn.execute(
                "INSERT INTO add_device_tickets (digest, expires_at, redeemed_at, device_id)
                 VALUES (?1, ?2, NULL, NULL)",
                params![sha256_hex(&ticket), expires_at_ms],
            )
            .map_err(|err| err.to_string())?;
            Ok((ticket, expires_at_ms))
        })
    }

    pub fn redeem_ticket(
        &self,
        ticket: &str,
        device_id: &str,
        label: Option<&ValidatedDeviceLabel>,
    ) -> Result<TicketRedemptionOutcome, String> {
        let conn = open_rw(&self.state_dir)?;
        let ticket_digest = sha256_hex(ticket);
        with_immediate_tx(&conn, |conn| {
            let now = now_unix_ms();
            let valid: bool = conn
                .query_row(
                    "SELECT 1 FROM add_device_tickets
                     WHERE digest = ?1 AND redeemed_at IS NULL AND expires_at > ?2",
                    params![ticket_digest, now],
                    |_| Ok(true),
                )
                .unwrap_or(false);
            if !valid {
                return Ok(TicketRedemptionOutcome::Invalid);
            }
            if is_revoked_on_conn(conn, device_id) {
                return Ok(TicketRedemptionOutcome::Revoked);
            }
            let updated = conn
                .execute(
                    "UPDATE add_device_tickets SET redeemed_at = ?1, device_id = ?2
                     WHERE digest = ?3 AND redeemed_at IS NULL AND expires_at > ?1",
                    params![now, device_id, ticket_digest],
                )
                .map_err(|err| err.to_string())?;
            if updated != 1 {
                return Ok(TicketRedemptionOutcome::Invalid);
            }
            let inserted = conn
                .execute(
                    "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed)
                     VALUES (?1, ?2, ?3, 'ticket', ?4, 1)",
                    params![
                        device_id,
                        label.map(|l| l.name.as_str()),
                        label.map(|l| l.kind.as_str()),
                        now
                    ],
                )
                .map_err(|err| err.to_string())?;
            if inserted == 0 {
                let _ = conn.execute(
                    "UPDATE devices SET confirmed = 1 WHERE id = ?1",
                    params![device_id],
                );
            }
            let _ = conn.execute(
                "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NULL",
                params![device_id],
            );
            Ok(TicketRedemptionOutcome::Trusted)
        })
    }

    pub fn ticket_status(&self, ticket: &str) -> TicketPollStatus {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return TicketPollStatus::Expired;
        };
        struct TicketStatusRow {
            expires_at_ms: i64,
            redeemed_at: Option<i64>,
            name: Option<String>,
            kind: Option<String>,
        }
        let row: Option<TicketStatusRow> = conn
            .query_row(
                "SELECT t.expires_at, t.redeemed_at, d.name, d.kind
                 FROM add_device_tickets t
                 LEFT JOIN devices d ON d.id = t.device_id
                 WHERE t.digest = ?1",
                params![sha256_hex(ticket)],
                |r| {
                    Ok(TicketStatusRow {
                        expires_at_ms: r.get(0)?,
                        redeemed_at: r.get(1)?,
                        name: r.get(2)?,
                        kind: r.get(3)?,
                    })
                },
            )
            .optional()
            .ok()
            .flatten();
        let Some(TicketStatusRow {
            expires_at_ms,
            redeemed_at,
            name,
            kind,
        }) = row
        else {
            return TicketPollStatus::Expired;
        };
        if redeemed_at.is_some() {
            return TicketPollStatus::Redeemed {
                device_name: name,
                device_kind: kind.filter(|k| is_valid_device_kind(k)),
            };
        }
        if expires_at_ms > now_unix_ms() {
            return TicketPollStatus::Waiting { expires_at_ms };
        }
        TicketPollStatus::Expired
    }

    pub fn cancel_ticket(&self, ticket: &str) -> Result<(), String> {
        let conn = open_rw(&self.state_dir)?;
        with_immediate_tx(&conn, |conn| {
            conn.execute(
                "UPDATE add_device_tickets SET expires_at = ?1 WHERE digest = ?2 AND redeemed_at IS NULL",
                params![now_unix_ms(), sha256_hex(ticket)],
            )
            .map_err(|err| err.to_string())?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "sigo-access-store-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_grant(jti: &str) -> AcceptedGrant {
        AcceptedGrant {
            jti: jti.to_owned(),
            expires_at_ms: now_unix_ms() + 60_000,
            generation: Some("gen-1".to_owned()),
        }
    }

    fn sample_link() -> GrantLink {
        GrantLink {
            service: "https://api.sigo.example".to_owned(),
            account_id: "acct-1".to_owned(),
            generation: Some("gen-1".to_owned()),
        }
    }

    #[test]
    fn grant_trust_replay_confirm_revoke_and_restore_lifecycle() {
        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());
        let dev = "a".repeat(64);
        assert_eq!(store.policy(), "trust");
        assert_eq!(store.check_device_trust(&dev), StoredDeviceTrust::Untrusted);

        let label = ValidatedDeviceLabel {
            name: "MacBook".to_owned(),
            kind: "computer".to_owned(),
        };
        let outcome = store
            .redeem_grant(
                &sample_grant("jti-1"),
                &sample_link(),
                &dev,
                Some(&label),
                "ABCD-2345",
            )
            .unwrap();
        assert!(matches!(
            outcome,
            GrantRedemptionOutcome::Trusted { new_device: true }
        ));
        assert_eq!(store.check_device_trust(&dev), StoredDeviceTrust::Trusted);

        // Replay of the same jti is rejected.
        let replay = store
            .redeem_grant(
                &sample_grant("jti-1"),
                &sample_link(),
                &dev,
                Some(&label),
                "ABCD-2345",
            )
            .unwrap();
        assert!(matches!(replay, GrantRedemptionOutcome::Replayed));

        // Confirm marks device confirmed.
        assert!(!store.list_devices()[0].confirmed);
        assert!(store.confirm_device(&dev).unwrap());
        assert!(store.list_devices()[0].confirmed);

        // Revoking an unknown device via revoke_known_device leaves revoked_devices empty.
        assert!(!store.revoke_known_device(&"b".repeat(64)).unwrap());
        assert!(store.revoked_devices().is_empty());

        // Revoke removes trust and blocks subsequent grants until restored.
        assert!(store.revoke_known_device(&dev).unwrap());
        assert_eq!(store.check_device_trust(&dev), StoredDeviceTrust::Revoked);
        let blocked = store
            .redeem_grant(
                &sample_grant("jti-2"),
                &sample_link(),
                &dev,
                Some(&label),
                "ABCD-2345",
            )
            .unwrap();
        assert!(matches!(blocked, GrantRedemptionOutcome::Revoked));

        // Restore removes revocation marker and allows re-enrollment.
        assert!(store.restore_device(&dev).unwrap());
        assert_eq!(store.check_device_trust(&dev), StoredDeviceTrust::Untrusted);
        let reenrolled = store
            .redeem_grant(
                &sample_grant("jti-3"),
                &sample_link(),
                &dev,
                Some(&label),
                "ABCD-2345",
            )
            .unwrap();
        assert!(matches!(
            reenrolled,
            GrantRedemptionOutcome::Trusted { new_device: true }
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn approve_policy_pending_approve_and_deny_flows() {
        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());
        store.set_policy("approve").unwrap();
        assert_eq!(store.policy(), "approve");

        let dev_approve = "1".repeat(64);
        let dev_deny = "2".repeat(64);
        let GrantRedemptionOutcome::Pending { receipt: r1, .. } = store
            .redeem_grant(
                &sample_grant("jti-a"),
                &sample_link(),
                &dev_approve,
                None,
                "2345-6789",
            )
            .unwrap()
        else {
            panic!("expected pending");
        };
        let GrantRedemptionOutcome::Pending { receipt: r2, .. } = store
            .redeem_grant(
                &sample_grant("jti-b"),
                &sample_link(),
                &dev_deny,
                None,
                "9876-5432",
            )
            .unwrap()
        else {
            panic!("expected pending");
        };

        assert!(matches!(
            store.approval_status(r1.expose_secret()),
            ApprovalPollStatus::Pending { .. }
        ));
        assert_eq!(store.pending_approvals().len(), 2);

        assert!(store.approve(&dev_approve, None).unwrap());
        assert_eq!(
            store.approval_status(r1.expose_secret()),
            ApprovalPollStatus::Approved
        );
        assert_eq!(
            store.check_device_trust(&dev_approve),
            StoredDeviceTrust::Trusted
        );
        store.clear_approval_receipt(r1.expose_secret());
        assert_eq!(
            store.approval_status(r1.expose_secret()),
            ApprovalPollStatus::Expired
        );

        assert!(store.deny(&dev_deny).unwrap());
        assert_eq!(
            store.approval_status(r2.expose_secret()),
            ApprovalPollStatus::Denied
        );
        assert_eq!(
            store.check_device_trust(&dev_deny),
            StoredDeviceTrust::Revoked
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ticket_issue_status_cancel_and_redeem() {
        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());
        let (t1, exp1) = store.issue_ticket().unwrap();
        assert_eq!(
            store.ticket_status(&t1),
            TicketPollStatus::Waiting {
                expires_at_ms: exp1
            }
        );
        store.cancel_ticket(&t1).unwrap();
        assert_eq!(store.ticket_status(&t1), TicketPollStatus::Expired);

        let (t2, _) = store.issue_ticket().unwrap();
        let dev = "c".repeat(64);
        let label = ValidatedDeviceLabel {
            name: "Phone".to_owned(),
            kind: "phone".to_owned(),
        };
        assert_eq!(
            store.redeem_ticket(&t2, &dev, Some(&label)).unwrap(),
            TicketRedemptionOutcome::Trusted
        );
        assert_eq!(
            store.ticket_status(&t2),
            TicketPollStatus::Redeemed {
                device_name: Some("Phone".to_owned()),
                device_kind: Some("phone".to_owned()),
            }
        );
        assert_eq!(
            store.redeem_ticket(&t2, &dev, Some(&label)).unwrap(),
            TicketRedemptionOutcome::Invalid
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_legacy_if_existing_cleans_legacy_invites_without_creating_fresh_db() {
        let fresh_dir = temp_dir();
        let fresh_store = AccessStore::new(fresh_dir.clone());
        fresh_store.migrate_legacy_if_existing();
        assert!(!fresh_dir.join(ACCESS_DB_FILE).exists());
        let _ = fs::remove_dir_all(&fresh_dir);

        let legacy_dir = temp_dir();
        let db_path = legacy_dir.join(ACCESS_DB_FILE);
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE invites (digest TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
             CREATE TABLE devices (id TEXT PRIMARY KEY);
             CREATE TABLE sessions (
                 digest TEXT PRIMARY KEY,
                 device_id TEXT NOT NULL REFERENCES devices(id),
                 expires_at INTEGER NOT NULL
             );
             INSERT INTO invites VALUES ('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 0);
             INSERT INTO devices VALUES ('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
             INSERT INTO sessions VALUES ('cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 9999999999999);",
        )
        .unwrap();
        drop(conn);

        let store = AccessStore::new(legacy_dir.clone());
        store.migrate_legacy_if_existing();

        let check = Connection::open(&db_path).unwrap();
        let invites_exists: bool = check
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invites'",
                [],
                |_| Ok(true),
            )
            .unwrap_or(false);
        assert!(!invites_exists);
        let device_count: i64 = check
            .query_row("SELECT count(*) FROM devices", [], |r| r.get(0))
            .unwrap();
        let session_count: i64 = check
            .query_row("SELECT count(*) FROM sessions", [], |r| r.get(0))
            .unwrap();
        assert_eq!(device_count, 0);
        assert_eq!(session_count, 0);
        let _ = fs::remove_dir_all(&legacy_dir);
    }

    #[test]
    fn revoke_device_cascades_notifications_registrations_table() {
        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());
        let dev = "d".repeat(64);
        let (ticket, _) = store.issue_ticket().unwrap();
        assert_eq!(
            store.redeem_ticket(&ticket, &dev, None).unwrap(),
            TicketRedemptionOutcome::Trusted
        );

        let notif_path = dir.join(NOTIFICATIONS_DB_FILE);
        let notif = Connection::open(&notif_path).unwrap();
        notif
            .execute_batch(
                "CREATE TABLE registrations (
                     device TEXT PRIMARY KEY,
                     registration TEXT NOT NULL,
                     key TEXT NOT NULL,
                     token TEXT NOT NULL
                 );",
            )
            .unwrap();
        notif
            .execute(
                "INSERT INTO registrations (device, registration, key, token) VALUES (?1, 'r1', 'k1', 't1')",
                params![dev],
            )
            .unwrap();
        drop(notif);

        assert!(store.revoke_known_device(&dev).unwrap());
        let notif_check = Connection::open(&notif_path).unwrap();
        let remaining: i64 = notif_check
            .query_row("SELECT count(*) FROM registrations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(remaining, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ticket_concurrent_redemption_allows_only_one_winner() {
        use std::sync::{Arc, Barrier};

        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());
        let (ticket, _) = store.issue_ticket().unwrap();

        let workers = 12usize;
        let barrier = Arc::new(Barrier::new(workers));
        let mut handles = Vec::with_capacity(workers);
        for idx in 0..workers {
            let store = store.clone();
            let ticket = ticket.clone();
            let barrier = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                let device_id = format!("{idx:064x}");
                let label = ValidatedDeviceLabel {
                    name: format!("Phone-{idx}"),
                    kind: "phone".to_owned(),
                };
                barrier.wait();
                let outcome = store
                    .redeem_ticket(&ticket, &device_id, Some(&label))
                    .unwrap();
                (device_id, label.name, outcome)
            }));
        }

        let mut winners = Vec::new();
        let mut invalid_count = 0usize;
        for handle in handles {
            let (device_id, name, outcome) = handle.join().unwrap();
            match outcome {
                TicketRedemptionOutcome::Trusted => winners.push((device_id, name)),
                TicketRedemptionOutcome::Invalid => invalid_count += 1,
                other => panic!("unexpected ticket outcome under concurrent race: {other:?}"),
            }
        }
        assert_eq!(winners.len(), 1);
        assert_eq!(invalid_count, workers - 1);

        let (winner_id, winner_name) = &winners[0];
        let devices = store.list_devices();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].id, *winner_id);
        assert_eq!(devices[0].added_via, "ticket");
        assert!(devices[0].confirmed);
        assert_eq!(
            store.ticket_status(&ticket),
            TicketPollStatus::Redeemed {
                device_name: Some(winner_name.clone()),
                device_kind: Some("phone".to_owned()),
            }
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ticket_concurrent_cancel_and_redeem_maintains_consistent_state() {
        use std::sync::{Arc, Barrier};

        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());

        for round in 0..20usize {
            let (ticket, _) = store.issue_ticket().unwrap();
            let barrier = Arc::new(Barrier::new(2));

            let s1 = store.clone();
            let t1 = ticket.clone();
            let b1 = Arc::clone(&barrier);
            let dev_id = format!("{:064x}", round + 100);
            let redeem_handle = std::thread::spawn(move || {
                let label = ValidatedDeviceLabel {
                    name: format!("RacePhone-{round}"),
                    kind: "phone".to_owned(),
                };
                b1.wait();
                s1.redeem_ticket(&t1, &dev_id, Some(&label)).unwrap()
            });

            let s2 = store.clone();
            let t2 = ticket.clone();
            let b2 = Arc::clone(&barrier);
            let cancel_handle = std::thread::spawn(move || {
                b2.wait();
                s2.cancel_ticket(&t2).unwrap();
            });

            let outcome = redeem_handle.join().unwrap();
            cancel_handle.join().unwrap();
            let status = store.ticket_status(&ticket);
            match outcome {
                TicketRedemptionOutcome::Trusted => {
                    assert_eq!(
                        status,
                        TicketPollStatus::Redeemed {
                            device_name: Some(format!("RacePhone-{round}")),
                            device_kind: Some("phone".to_owned()),
                        }
                    );
                }
                TicketRedemptionOutcome::Invalid => {
                    assert_eq!(status, TicketPollStatus::Expired);
                }
                other => panic!("unexpected cancel/redeem outcome: {other:?}"),
            }
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ticket_revoked_device_does_not_consume_ticket_and_expiry_boundary_rejects() {
        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());

        let revoked_dev = "e".repeat(64);
        assert!(!store.revoke_device(&revoked_dev).unwrap());
        assert_eq!(
            store.check_device_trust(&revoked_dev),
            StoredDeviceTrust::Revoked
        );

        let (ticket, exp) = store.issue_ticket().unwrap();
        let label = ValidatedDeviceLabel {
            name: "Revoked Phone".to_owned(),
            kind: "phone".to_owned(),
        };
        assert_eq!(
            store
                .redeem_ticket(&ticket, &revoked_dev, Some(&label))
                .unwrap(),
            TicketRedemptionOutcome::Revoked
        );
        // Ticket must remain waiting and unconsumed so a legitimate device can still redeem it.
        assert_eq!(
            store.ticket_status(&ticket),
            TicketPollStatus::Waiting { expires_at_ms: exp }
        );
        let good_dev = "f".repeat(64);
        let good_label = ValidatedDeviceLabel {
            name: "Valid Phone".to_owned(),
            kind: "phone".to_owned(),
        };
        assert_eq!(
            store
                .redeem_ticket(&ticket, &good_dev, Some(&good_label))
                .unwrap(),
            TicketRedemptionOutcome::Trusted
        );
        // Cancelling an already-redeemed ticket preserves its redeemed state.
        store.cancel_ticket(&ticket).unwrap();
        assert_eq!(
            store.ticket_status(&ticket),
            TicketPollStatus::Redeemed {
                device_name: Some("Valid Phone".to_owned()),
                device_kind: Some("phone".to_owned()),
            }
        );

        // Expiry boundary: expires_at <= now is rejected as Expired/Invalid.
        let (expiring, _) = store.issue_ticket().unwrap();
        let conn = Connection::open(dir.join(ACCESS_DB_FILE)).unwrap();
        conn.execute(
            "UPDATE add_device_tickets SET expires_at = ?1 WHERE digest = ?2",
            params![now_unix_ms() - 1, sha256_hex(&expiring)],
        )
        .unwrap();
        drop(conn);
        assert_eq!(store.ticket_status(&expiring), TicketPollStatus::Expired);
        assert_eq!(
            store.redeem_ticket(&expiring, &revoked_dev, None).unwrap(),
            TicketRedemptionOutcome::Invalid
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ticket_redeem_confirms_existing_device_and_clears_pending_approval() {
        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());

        // 1. Existing unconfirmed device becomes confirmed when redeeming a ticket.
        let existing_dev = "3".repeat(64);
        let grant_label = ValidatedDeviceLabel {
            name: "Existing Phone".to_owned(),
            kind: "phone".to_owned(),
        };
        assert!(matches!(
            store
                .redeem_grant(
                    &sample_grant("jti-existing"),
                    &sample_link(),
                    &existing_dev,
                    Some(&grant_label),
                    "ABCD-2345",
                )
                .unwrap(),
            GrantRedemptionOutcome::Trusted { new_device: true }
        ));
        assert!(!store.list_devices()[0].confirmed);
        let (t1, _) = store.issue_ticket().unwrap();
        assert_eq!(
            store
                .redeem_ticket(&t1, &existing_dev, Some(&grant_label))
                .unwrap(),
            TicketRedemptionOutcome::Trusted
        );
        assert!(store.list_devices()[0].confirmed);

        // 2. Under `approve` policy, redeeming a ticket bypasses approval and clears pending row.
        store.set_policy("approve").unwrap();
        let pending_dev = "4".repeat(64);
        let pending_label = ValidatedDeviceLabel {
            name: "Pending Phone".to_owned(),
            kind: "phone".to_owned(),
        };
        let pending = store
            .redeem_grant(
                &sample_grant("jti-pending"),
                &sample_link(),
                &pending_dev,
                Some(&pending_label),
                "2345-6789",
            )
            .unwrap();
        assert!(matches!(pending, GrantRedemptionOutcome::Pending { .. }));
        assert_eq!(store.pending_approvals().len(), 1);

        let (t2, _) = store.issue_ticket().unwrap();
        assert_eq!(
            store
                .redeem_ticket(&t2, &pending_dev, Some(&pending_label))
                .unwrap(),
            TicketRedemptionOutcome::Trusted
        );
        assert!(store.pending_approvals().is_empty());
        assert_eq!(
            store.check_device_trust(&pending_dev),
            StoredDeviceTrust::Trusted
        );
        let found = store
            .list_devices()
            .into_iter()
            .find(|d| d.id == pending_dev)
            .unwrap();
        assert_eq!(found.added_via, "ticket");
        assert!(found.confirmed);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn revoke_device_cleans_all_tables_atomically_and_rolls_back_on_error() {
        let dir = temp_dir();
        let store = AccessStore::new(dir.clone());
        let device_id = "7".repeat(64);
        let label = ValidatedDeviceLabel {
            name: "Work Phone".to_owned(),
            kind: "phone".to_owned(),
        };
        assert!(matches!(
            store
                .redeem_grant(
                    &sample_grant("jti-atomic"),
                    &sample_link(),
                    &device_id,
                    Some(&label),
                    "1234-5678",
                )
                .unwrap(),
            GrantRedemptionOutcome::Trusted { new_device: true }
        ));

        // Seed a session row in access.sqlite and a registration row in notifications.sqlite.
        let access_conn = open_rw(&dir).unwrap();
        access_conn
            .execute(
                "INSERT INTO sessions (digest, device_id, expires_at) VALUES (?1, ?2, ?3)",
                params!["sess-digest-1", &device_id, now_unix_ms() + 60_000],
            )
            .unwrap();
        drop(access_conn);

        let notif_conn = Connection::open(dir.join(NOTIFICATIONS_DB_FILE)).unwrap();
        notif_conn
            .execute_batch(
                "CREATE TABLE registrations (
                    device TEXT NOT NULL,
                    registration TEXT NOT NULL
                );
                CREATE TRIGGER fail_reg_delete BEFORE DELETE ON registrations
                BEGIN
                    SELECT RAISE(ABORT, 'simulated delete failure');
                END;",
            )
            .unwrap();
        notif_conn
            .execute(
                "INSERT INTO registrations (device, registration) VALUES (?1, ?2)",
                params![&device_id, "reg-1"],
            )
            .unwrap();

        // Trigger causes DELETE FROM notifications.registrations to fail -> full rollback!
        let err = store.revoke_device(&device_id).unwrap_err();
        assert!(err.contains("simulated delete failure"), "got: {err}");
        assert_eq!(
            store.check_device_trust(&device_id),
            StoredDeviceTrust::Trusted
        );
        let access_conn = open_rw(&dir).unwrap();
        let remaining_sessions: i64 = access_conn
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE device_id = ?1",
                params![&device_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_sessions, 1);
        let revoked_count: i64 = access_conn
            .query_row(
                "SELECT COUNT(*) FROM revoked_devices WHERE id = ?1",
                params![&device_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(revoked_count, 0);
        drop(access_conn);

        // Remove the failure trigger: revocation now cleans sessions, registrations, and devices atomically.
        notif_conn
            .execute_batch("DROP TRIGGER fail_reg_delete;")
            .unwrap();
        assert!(store.revoke_device(&device_id).unwrap());
        assert_eq!(
            store.check_device_trust(&device_id),
            StoredDeviceTrust::Revoked
        );
        let remaining_regs: i64 = notif_conn
            .query_row(
                "SELECT COUNT(*) FROM registrations WHERE device = ?1",
                params![&device_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_regs, 0);
        drop(notif_conn);

        let _ = fs::remove_dir_all(&dir);
    }
}
