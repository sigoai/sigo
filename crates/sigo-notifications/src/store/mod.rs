//! Lazy SQLite store for `<state_dir>/notifications.sqlite` (registrations, deliveries,
//! gateway registrations, gateway credentials, Live Activity keys, and daily done turns).
//!
//! Device revocation cleanup reacts to Access `DeviceRevoked` events (no cross-database SQL).
//! Never creates `notifications.sqlite` until the first push registration write.

mod gateway;
mod records;

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sigo_store::{StoreError, rehearse_and_apply};
use sigo_types::id::DeviceId;
use sigo_types::secret::SecretString;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock, UnixMs};

use crate::config::{NOTIFICATIONS_DB_FILE, SQL_BUSY_TIMEOUT, schema_plan};
use crate::crypto::{PushPlatform, request_key};
use crate::ids::{AlertKey, DeliveryId, DoneTurnKey, ProviderTicket, RegistrationId};
use sigo_inbox::InboxRequest;

use records::TerminalTargetWrapper;
pub use records::{
    DeliveryRecord, DeliveryState, GatewayCredentialInput, LiveActivityKeyInput,
    NotificationsStoreError, OpenTarget, PushRegistrationInput, Recipient,
};
pub(crate) use records::{
    DueReceipt, GatewayCredentialRow, GatewaySyncRow, LiveActivityKeyRow, WithdrawableBotDelivery,
    WithdrawableDelivery,
};

fn to_sql_u64(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn from_sql_opt_ms(value: Option<i64>) -> Option<UnixMs> {
    value.map(UnixMs)
}

fn from_sql_opt_u64(value: Option<i64>) -> Option<u64> {
    value.and_then(|v| u64::try_from(v).ok())
}

fn read_device(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<DeviceId> {
    let value: String = row.get(column)?;
    value.parse().map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            Box::new(err),
        )
    })
}

fn recipient_from_columns(
    device: DeviceId,
    registration: RegistrationId,
    encryption_key: SecretString,
    token: SecretString,
    platform_raw: &str,
    registered_at: i64,
    done_only: i64,
) -> Option<Recipient> {
    let platform = PushPlatform::parse(platform_raw)?;
    Some(Recipient {
        device,
        registration,
        encryption_key,
        token,
        platform,
        registered_at: UnixMs(registered_at),
        done_only_when_away: done_only != 0,
    })
}

/// Brings the schema up to date through the migration ledger, or refuses a drifted one.
///
/// Releases before the ledger covered this file wrote no history. Their tables get the columns
/// that those releases added in place, and the first migration then records them as the baseline.
fn migrate(path: &Path, conn: &mut Connection, now_ms: u64) -> Result<(), StoreError> {
    conn.busy_timeout(SQL_BUSY_TIMEOUT)?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    if has_table(conn, "registrations")? && !has_ledger(conn)? {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        add_columns_of_earlier_releases(&tx, now_ms)?;
        tx.commit()?;
    }
    rehearse_and_apply(path, conn, schema_plan())?;
    Ok(())
}

/// Migrates the copy of `notifications.sqlite` at `path` the way the first use of it does.
pub fn rehearse_store(path: &Path) -> Result<(), StoreError> {
    let now_ms = u64::try_from(SystemClock.now().0).unwrap_or(0);
    migrate(path, &mut Connection::open(path)?, now_ms)
}

fn has_table(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        params![table],
        |row| row.get(0),
    )
}

fn has_ledger(conn: &Connection) -> rusqlite::Result<bool> {
    Ok(has_table(conn, "schema_migrations")?
        && conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE namespace = ?1)",
            params![schema_plan().namespace],
            |row| row.get(0),
        )?)
}

fn add_columns_of_earlier_releases(conn: &Connection, now_ms: u64) -> rusqlite::Result<()> {
    add_column_if_missing(
        conn,
        "registrations",
        "platform",
        "TEXT NOT NULL DEFAULT 'unknown'",
    )?;
    if add_column_if_missing(
        conn,
        "registrations",
        "registered_at",
        "INTEGER NOT NULL DEFAULT 0",
    )? {
        conn.execute(
            "UPDATE registrations SET registered_at = ?1",
            params![to_sql_u64(now_ms)],
        )?;
    }
    add_column_if_missing(
        conn,
        "deliveries",
        "alert",
        "TEXT NOT NULL DEFAULT 'blocked'",
    )?;
    add_column_if_missing(conn, "deliveries", "replaced_at", "INTEGER")?;
    add_column_if_missing(conn, "deliveries", "via", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(
        conn,
        "registrations",
        "done_only_when_away",
        "INTEGER NOT NULL DEFAULT 1",
    )?;
    Ok(())
}

fn add_column_if_missing(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(Result::ok)
        .collect();
    if cols.iter().any(|c| c == column) {
        return Ok(false);
    }
    conn.execute(
        &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
        [],
    )?;
    Ok(true)
}

/// Lazy SQLite handle for `notifications.sqlite`.
pub(crate) struct NotificationsStore {
    state_dir: PathBuf,
    db_path: PathBuf,
    clock: Arc<dyn Clock>,
    conn: Mutex<Option<Connection>>,
}

impl NotificationsStore {
    pub(crate) fn new(state_dir: PathBuf, clock: Arc<dyn Clock>) -> Self {
        let db_path = state_dir.join(NOTIFICATIONS_DB_FILE);
        Self {
            state_dir,
            db_path,
            clock,
            conn: Mutex::new(None),
        }
    }

    pub(crate) fn now_ms(&self) -> u64 {
        let now = self.clock.now().0;
        u64::try_from(now.max(0)).unwrap_or(0)
    }

    pub(crate) fn db_exists(&self) -> bool {
        self.db_path.exists()
    }

    fn with_existing<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Option<T> {
        let mut guard = self.conn.lock_unpoisoned();
        if guard.is_none() {
            if !self.db_path.exists() {
                return None;
            }
            let mut conn = Connection::open(&self.db_path).ok()?;
            migrate(&self.db_path, &mut conn, self.now_ms()).ok()?;
            *guard = Some(conn);
        }
        let conn = guard.as_ref()?;
        f(conn).ok()
    }

    fn open_rw(&self) -> Result<Connection, NotificationsStoreError> {
        if !self.state_dir.exists() {
            fs::create_dir_all(&self.state_dir)?;
            #[cfg(unix)]
            let _ = fs::set_permissions(&self.state_dir, fs::Permissions::from_mode(0o700));
        }
        let mut conn = Connection::open(&self.db_path)?;
        migrate(&self.db_path, &mut conn, self.now_ms())?;
        Ok(conn)
    }

    fn with_rw<T>(
        &self,
        f: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> Result<T, NotificationsStoreError> {
        let mut guard = self.conn.lock_unpoisoned();
        let conn = match guard.take() {
            Some(conn) => conn,
            None => self.open_rw()?,
        };
        f(guard.insert(conn)).map_err(NotificationsStoreError::from)
    }

    /// Startup recovery: any `pending` delivery left by a crashed process becomes `unknown`.
    pub(crate) fn reset_pending_to_unknown(&self) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "UPDATE deliveries SET state = 'unknown' WHERE state = 'pending'",
                [],
            )
        });
    }

    /// Persists a device's push registration (creates `notifications.sqlite` lazily if absent).
    pub(crate) fn register(
        &self,
        device: &DeviceId,
        input: &PushRegistrationInput,
        store_gateway_credentials: bool,
    ) -> Result<(), NotificationsStoreError> {
        let now = to_sql_u64(self.now_ms());
        let done_only = i64::from(input.done_only_when_away);
        self.with_rw(|conn| {
            conn.execute(
                "INSERT INTO registrations
                   (device, registration, key, token, platform, registered_at, done_only_when_away)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(device) DO UPDATE SET
                   registration = excluded.registration,
                   key = excluded.key,
                   token = excluded.token,
                   platform = excluded.platform,
                   done_only_when_away = excluded.done_only_when_away,
                   registered_at = CASE WHEN registered_at = 0 THEN excluded.registered_at ELSE registered_at END",
                params![
                    device.as_str(),
                    input.registration,
                    input.encryption_key.expose_secret(),
                    input.token.expose_secret(),
                    input.platform.as_str(),
                    now,
                    done_only,
                ],
            )?;
            if let Some(ref la) = input.live_activity {
                conn.execute(
                    "INSERT INTO live_activity_keys (device, installation, key)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT(device) DO UPDATE SET
                       installation = excluded.installation,
                       key = excluded.key",
                    params![device.as_str(), la.installation, la.display_key.expose_secret()],
                )?;
            } else {
                conn.execute(
                    "DELETE FROM live_activity_keys WHERE device = ?1",
                    params![device.as_str()],
                )?;
            }
            if store_gateway_credentials {
                conn.execute(
                    "UPDATE gateway_credentials SET current = 0 WHERE device = ?1",
                    params![device.as_str()],
                )?;
                if let Some(ref cred) = input.gateway_credential {
                    conn.execute(
                        "INSERT INTO gateway_credentials
                           (credential, device, gateway, registration, current)
                         VALUES (?1, ?2, ?3, ?4, 1)
                         ON CONFLICT(credential) DO UPDATE SET
                           device = excluded.device,
                           gateway = excluded.gateway,
                           registration = excluded.registration,
                           current = 1",
                        params![
                            cred.credential.expose_secret(),
                            device.as_str(),
                            cred.gateway,
                            input.registration
                        ],
                    )?;
                }
            }
            Ok(())
        })
    }

    /// Removes the push registration (and cascading deliveries) for `device`.
    pub(crate) fn delete_registration(&self, device: &DeviceId) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "DELETE FROM registrations WHERE device = ?1",
                params![device.as_str()],
            )
        });
    }

    /// Removes registrations belonging to devices that are no longer trusted.
    pub(crate) fn prune_untrusted(&self, trusted: &HashSet<DeviceId>) {
        let _ = self.with_existing(|conn| {
            let mut stmt = conn.prepare("SELECT device FROM registrations")?;
            let devices: Vec<String> = stmt
                .query_map([], |row| row.get::<_, String>(0))?
                .filter_map(Result::ok)
                .collect();
            for dev in devices {
                if !trusted.contains(dev.as_str()) {
                    let _ =
                        conn.execute("DELETE FROM registrations WHERE device = ?1", params![dev]);
                }
            }
            Ok(())
        });
    }

    pub(crate) fn has_trusted_recipient(&self, trusted: &HashSet<DeviceId>) -> bool {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare("SELECT device FROM registrations")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let dev: String = row.get(0)?;
                if trusted.contains(dev.as_str()) {
                    return Ok(true);
                }
            }
            Ok(false)
        })
        .unwrap_or(false)
    }

    pub(crate) fn list_recipients(&self, trusted: &HashSet<DeviceId>) -> Vec<Recipient> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT device, registration, key, token, platform, registered_at, done_only_when_away
                 FROM registrations
                 WHERE token <> '' AND platform IN ('ios', 'android')",
            )?;
            let mapped = stmt.query_map([], |row| {
                let device = read_device(row, 0)?;
                let registration: RegistrationId = row.get(1)?;
                let encryption_key = SecretString::new(row.get(2)?);
                let token = SecretString::new(row.get(3)?);
                let platform_raw: String = row.get(4)?;
                let registered_at: i64 = row.get(5)?;
                let done_only_int: i64 = row.get(6)?;
                Ok((
                    device,
                    registration,
                    encryption_key,
                    token,
                    platform_raw,
                    registered_at,
                    done_only_int,
                ))
            })?;
            let mut out = Vec::new();
            for item in mapped {
                let Ok((device, registration, encryption_key, token, platform_raw, registered_at, done_only_int)) = item else { continue };
                if !trusted.contains(&device) {
                    continue;
                }
                if let Some(recipient) = recipient_from_columns(
                    device,
                    registration,
                    encryption_key,
                    token,
                    &platform_raw,
                    registered_at,
                    done_only_int,
                ) {
                    out.push(recipient);
                }
            }
            Ok(out)
        })
        .unwrap_or_default()
    }

    /// Resolves a stored delivery ID to its target (`InboxRequest` or `TerminalReference`).
    pub(crate) fn open(&self, device: &DeviceId, delivery_id: &DeliveryId) -> Option<OpenTarget> {
        let raw: String = self.with_existing(|conn| {
            conn.query_row(
                "SELECT request FROM deliveries WHERE id = ?1 AND device = ?2",
                params![delivery_id, device.as_str()],
                |row| row.get::<_, String>(0),
            )
            .optional()
        })??;
        let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
        if value.get("terminal").is_some() {
            let wrapper: TerminalTargetWrapper = serde_json::from_value(value).ok()?;
            Some(OpenTarget::Terminal(wrapper.terminal))
        } else {
            let request: InboxRequest = serde_json::from_value(value).ok()?;
            Some(OpenTarget::Request(request))
        }
    }

    /// Records `read_at` (and `handled_at` for blocked requests that resolved as handled).
    pub(crate) fn record_read(
        &self,
        device: &DeviceId,
        delivery_id: &DeliveryId,
        is_handled: bool,
    ) -> Option<DeliveryRecord> {
        let now = to_sql_u64(self.now_ms());
        let handled_param: Option<i64> = is_handled.then_some(now);
        self.with_existing(|conn| {
            conn.execute(
                "UPDATE deliveries
                 SET read_at = COALESCE(read_at, ?1),
                     handled_at = CASE WHEN alert = 'blocked' THEN COALESCE(handled_at, ?2) ELSE handled_at END
                 WHERE id = ?3 AND device = ?4",
                params![now, handled_param, delivery_id, device.as_str()],
            )?;
            conn.query_row(
                "SELECT state, read_at, handled_at FROM deliveries WHERE id = ?1 AND device = ?2",
                params![delivery_id, device.as_str()],
                |row| {
                    let state_str: String = row.get(0)?;
                    let read_at: Option<i64> = row.get(1)?;
                    let handled_at: Option<i64> = row.get(2)?;
                    Ok(DeliveryRecord {
                        state: DeliveryState::parse(&state_str),
                        read_at: from_sql_opt_ms(read_at),
                        handled_at: from_sql_opt_ms(handled_at),
                    })
                },
            )
            .optional()
        })?
    }

    /// Marks unread blocked deliveries on `device` for `request` as read so Quick reply does not
    /// trigger a "Handled elsewhere" replacement push on the replying device.
    pub(crate) fn record_replied(&self, device: &DeviceId, request: &InboxRequest) {
        let target_key = request_key(request);
        let now = to_sql_u64(self.now_ms());
        let _ = self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, request FROM deliveries
                 WHERE device = ?1 AND alert = 'blocked' AND read_at IS NULL",
            )?;
            let rows: Vec<(DeliveryId, String)> = stmt
                .query_map(params![device.as_str()], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })?
                .filter_map(Result::ok)
                .collect();
            for (id, stored) in rows {
                if let Ok(req) = serde_json::from_str::<InboxRequest>(&stored)
                    && request_key(&req) == target_key
                {
                    let _ = conn.execute(
                        "UPDATE deliveries SET read_at = ?1 WHERE id = ?2",
                        params![now, id],
                    );
                }
            }
            Ok(())
        });
    }

    pub(crate) fn record_handled_blocked(
        &self,
        cutoff_ms: u64,
        is_handled: impl Fn(&InboxRequest) -> bool,
    ) {
        let now = to_sql_u64(self.now_ms());
        let _ = self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, request FROM deliveries
                 WHERE alert = 'blocked' AND handled_at IS NULL AND sent_at > ?1",
            )?;
            let rows: Vec<(DeliveryId, String)> = stmt
                .query_map(params![to_sql_u64(cutoff_ms)], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })?
                .filter_map(Result::ok)
                .collect();
            for (id, stored) in rows {
                if let Ok(req) = serde_json::from_str::<InboxRequest>(&stored)
                    && is_handled(&req)
                {
                    let _ = conn.execute(
                        "UPDATE deliveries SET handled_at = ?1 WHERE id = ?2",
                        params![now, id],
                    );
                }
            }
            Ok(())
        });
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(crate) fn reserve_delivery(
        &self,
        id: &DeliveryId,
        device: &DeviceId,
        req_key: &AlertKey,
        request_json: &str,
        state: DeliveryState,
        sent_to: &str,
        sent_at: u64,
        alert: &str,
        read_at: Option<u64>,
    ) -> bool {
        self.with_existing(|conn| {
            let changes = conn.execute(
                "INSERT OR IGNORE INTO deliveries
                   (id, device, request_key, request, state, sent_to, sent_at, alert, read_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    id,
                    device.as_str(),
                    req_key,
                    request_json,
                    state.as_str(),
                    sent_to,
                    to_sql_u64(sent_at),
                    alert,
                    read_at.map(to_sql_u64),
                ],
            )?;
            Ok(changes > 0)
        })
        .unwrap_or(false)
    }

    pub(crate) fn update_delivery_sent(
        &self,
        id: &DeliveryId,
        state: DeliveryState,
        ticket: Option<&ProviderTicket>,
        receipt_due: Option<u64>,
        via: &str,
    ) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "UPDATE deliveries SET state = ?1, ticket = ?2, receipt_due = ?3, via = ?4 WHERE id = ?5",
                params![
                    state.as_str(),
                    ticket,
                    receipt_due.map(to_sql_u64),
                    via,
                    id,
                ],
            )
        });
    }

    pub(crate) fn update_delivery_state(&self, id: &DeliveryId, state: DeliveryState) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "UPDATE deliveries SET state = ?1 WHERE id = ?2",
                params![state.as_str(), id],
            )
        });
    }

    pub(crate) fn remove_token(&self, device: &DeviceId, token: &str) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "UPDATE registrations SET token = '' WHERE device = ?1 AND token = ?2",
                params![device.as_str(), token],
            )
        });
    }

    pub(crate) fn unread_blocked_keys(
        &self,
        device: &DeviceId,
        cutoff_ms: u64,
    ) -> HashSet<AlertKey> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT request_key FROM deliveries
                 WHERE device = ?1 AND alert = 'blocked' AND state <> 'suppressed'
                   AND read_at IS NULL AND handled_at IS NULL AND sent_at > ?2",
            )?;
            let keys = stmt
                .query_map(params![device.as_str(), to_sql_u64(cutoff_ms)], |row| {
                    row.get::<_, AlertKey>(0)
                })?
                .filter_map(Result::ok)
                .collect();
            Ok(keys)
        })
        .unwrap_or_default()
    }

    pub(crate) fn list_withdrawable_blocked(&self, cutoff_ms: u64) -> Vec<WithdrawableDelivery> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT d.id, d.device, d.request, r.registration, r.key, r.token,
                        r.platform, r.registered_at, r.done_only_when_away
                 FROM deliveries d JOIN registrations r ON r.device = d.device
                 WHERE d.alert = 'blocked' AND d.read_at IS NULL
                   AND d.replaced_at IS NULL AND d.state IN ('submitted', 'provider_accepted', 'unknown')
                   AND d.sent_at > ?1 AND r.token <> '' AND r.platform IN ('ios', 'android')",
            )?;
            let rows = stmt.query_map(params![to_sql_u64(cutoff_ms)], |row| {
                let id: DeliveryId = row.get(0)?;
                let device = read_device(row, 1)?;
                let request_json: String = row.get(2)?;
                let registration: RegistrationId = row.get(3)?;
                let encryption_key = SecretString::new(row.get(4)?);
                let token = SecretString::new(row.get(5)?);
                let platform_raw: String = row.get(6)?;
                let registered_at: i64 = row.get(7)?;
                let done_only_int: i64 = row.get(8)?;
                Ok((
                    id,
                    device,
                    request_json,
                    registration,
                    encryption_key,
                    token,
                    platform_raw,
                    registered_at,
                    done_only_int,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let Ok((
                    id,
                    device,
                    request_json,
                    registration,
                    encryption_key,
                    token,
                    platform_raw,
                    registered_at,
                    done_only_int,
                )) = row else { continue };
                if let Some(recipient) = recipient_from_columns(
                    device,
                    registration,
                    encryption_key,
                    token,
                    &platform_raw,
                    registered_at,
                    done_only_int,
                ) {
                    out.push(WithdrawableDelivery {
                        id,
                        request_json,
                        recipient,
                    });
                }
            }
            Ok(out)
        })
        .unwrap_or_default()
    }

    pub(crate) fn mark_replaced(&self, id: &DeliveryId, now_ms: u64) {
        let _ = self.with_existing(|conn| {
            conn.execute(
                "UPDATE deliveries SET replaced_at = ?1 WHERE id = ?2",
                params![to_sql_u64(now_ms), id],
            )
        });
    }

    pub(crate) fn list_withdrawable_bots(&self, cutoff_ms: u64) -> Vec<WithdrawableBotDelivery> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT d.id, d.device, d.request_key, d.request, r.registration, r.key, r.token,
                        r.platform, r.registered_at, r.done_only_when_away
                 FROM deliveries d JOIN registrations r ON r.device = d.device
                 WHERE d.alert LIKE 'bot:%' AND d.alert <> 'bot:reply' AND d.read_at IS NULL
                   AND d.replaced_at IS NULL AND d.state IN ('submitted', 'provider_accepted', 'unknown')
                   AND d.sent_at > ?1 AND r.token <> '' AND r.platform IN ('ios', 'android')",
            )?;
            let rows = stmt.query_map(params![to_sql_u64(cutoff_ms)], |row| {
                Ok((
                    row.get::<_, DeliveryId>(0)?,
                    read_device(row, 1)?,
                    row.get::<_, AlertKey>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, RegistrationId>(4)?,
                    SecretString::new(row.get(5)?),
                    SecretString::new(row.get(6)?),
                    row.get::<_, String>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, i64>(9)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let Ok((
                    id,
                    device,
                    req_key,
                    request_json,
                    registration,
                    encryption_key,
                    token,
                    platform_raw,
                    registered_at,
                    done_only_int,
                )) = row else { continue };
                if let Some(recipient) = recipient_from_columns(
                    device,
                    registration,
                    encryption_key,
                    token,
                    &platform_raw,
                    registered_at,
                    done_only_int,
                ) {
                    out.push(WithdrawableBotDelivery {
                        id,
                        request_key: req_key,
                        request_json,
                        recipient,
                    });
                }
            }
            Ok(out)
        })
        .unwrap_or_default()
    }

    pub(crate) fn mark_bot_replaced(&self, id: &DeliveryId, now_ms: u64) {
        let ts = to_sql_u64(now_ms);
        let _ = self.with_existing(|conn| {
            conn.execute(
                "UPDATE deliveries SET replaced_at = ?1, handled_at = ?1 WHERE id = ?2",
                params![ts, id],
            )
        });
    }

    pub(crate) fn list_due_receipts(&self, cutoff_ms: u64, now_ms: u64) -> Vec<DueReceipt> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, device, ticket, sent_to, via
                 FROM deliveries
                 WHERE state = 'submitted' AND ticket IS NOT NULL
                   AND sent_at > ?1 AND receipt_due <= ?2
                 ORDER BY receipt_due LIMIT 1000",
            )?;
            let rows = stmt
                .query_map(params![to_sql_u64(cutoff_ms), to_sql_u64(now_ms)], |row| {
                    Ok(DueReceipt {
                        id: row.get(0)?,
                        device: read_device(row, 1)?,
                        ticket: row.get(2)?,
                        token: SecretString::new(row.get(3)?),
                        via: row.get(4)?,
                    })
                })?
                .filter_map(Result::ok)
                .collect();
            Ok(rows)
        })
        .unwrap_or_default()
    }

    pub(crate) fn postpone_receipts(&self, ids: &[DeliveryId], next_due_ms: u64) {
        let next = to_sql_u64(next_due_ms);
        let _ = self.with_existing(|conn| {
            for id in ids {
                let _ = conn.execute(
                    "UPDATE deliveries SET receipt_due = ?1 WHERE id = ?2",
                    params![next, id],
                );
            }
            Ok(())
        });
    }

    pub(crate) fn earliest_receipt_due(&self, cutoff_ms: u64) -> Option<u64> {
        let raw: Option<i64> = self.with_existing(|conn| {
            conn.query_row(
                "SELECT MIN(receipt_due) FROM deliveries WHERE state = 'submitted' AND sent_at > ?1",
                params![to_sql_u64(cutoff_ms)],
                |row| row.get::<_, Option<i64>>(0),
            )
        })?;
        from_sql_opt_u64(raw)
    }

    pub(crate) fn record_done_turns_and_count(
        &self,
        today: &str,
        turn_keys: &[DoneTurnKey],
    ) -> u32 {
        self.with_existing(|conn| {
            conn.execute("DELETE FROM done_turns WHERE day <> ?1", params![today])?;
            for key in turn_keys {
                conn.execute(
                    "INSERT OR IGNORE INTO done_turns (day, turn) VALUES (?1, ?2)",
                    params![today, key.0],
                )?;
            }
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM done_turns WHERE day = ?1",
                params![today],
                |row| row.get(0),
            )?;
            Ok(u32::try_from(count).unwrap_or(0).min(9999))
        })
        .unwrap_or(0)
    }

    pub(crate) fn list_live_activity_keys(
        &self,
        trusted: &HashSet<DeviceId>,
        limit: usize,
    ) -> Vec<LiveActivityKeyRow> {
        self.with_existing(|conn| {
            let mut stmt = conn.prepare(
                "SELECT k.device, k.installation, k.key, r.registration
                 FROM live_activity_keys k
                 JOIN registrations r ON r.device = k.device
                 ORDER BY k.device",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(LiveActivityKeyRow {
                    device: read_device(row, 0)?,
                    installation: row.get(1)?,
                    key: SecretString::new(row.get(2)?),
                    registration: row.get(3)?,
                })
            })?;
            let mut out = Vec::new();
            for row in rows {
                let Ok(item) = row else { continue };
                if !trusted.contains(&item.device) {
                    continue;
                }
                out.push(item);
                if out.len() >= limit {
                    break;
                }
            }
            Ok(out)
        })
        .unwrap_or_default()
    }

    pub(crate) fn close(&self) {
        let mut guard = self.conn.lock_unpoisoned();
        *guard = None;
    }
}
