//! Add-device code persistence (`add_device_tickets`) inside `access.sqlite`.

use rusqlite::{OptionalExtension, params};
use sigo_service_client::signing::random_token_b64u;
use sigo_types::id::DeviceId;
use sigo_types::time::UnixMs;

use super::{
    AccessStore, open_ro_existing, open_rw, sha256_hex, ticket_retention_ms, with_immediate_tx,
};
use crate::grant::{ADD_DEVICE_TICKET_LIFETIME_MS, ValidatedDeviceLabel, is_valid_device_kind};
use crate::model::{
    AccessError, AddDeviceCodePollStatus, IssuedAddDeviceCode, TicketRedemptionOutcome,
};

impl AccessStore {
    pub(crate) fn issue_ticket(&self) -> Result<IssuedAddDeviceCode, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let ticket = random_token_b64u()?;
        let now = self.now();
        let expires_at_ms = now.0 + ADD_DEVICE_TICKET_LIFETIME_MS;
        with_immediate_tx(&conn, |conn| {
            let _ = conn.execute(
                "DELETE FROM add_device_tickets WHERE expires_at <= ?1",
                params![now.0 - ticket_retention_ms()],
            );
            conn.execute(
                "INSERT INTO add_device_tickets (digest, expires_at, redeemed_at, device_id)
                 VALUES (?1, ?2, NULL, NULL)",
                params![sha256_hex(&ticket), expires_at_ms],
            )?;
            Ok(IssuedAddDeviceCode {
                code: ticket,
                expires_at: UnixMs(expires_at_ms),
            })
        })
    }

    pub(crate) fn redeem_ticket(
        &self,
        ticket: &str,
        device_id: &DeviceId,
        label: Option<&ValidatedDeviceLabel>,
    ) -> Result<TicketRedemptionOutcome, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let ticket_digest = sha256_hex(ticket);
        let now = self.now();
        with_immediate_tx(&conn, |conn| {
            let valid: bool = conn
                .query_row(
                    "SELECT 1 FROM add_device_tickets
                     WHERE digest = ?1 AND redeemed_at IS NULL AND expires_at > ?2",
                    params![ticket_digest, now.0],
                    |_| Ok(true),
                )
                .unwrap_or(false);
            if !valid {
                return Ok(TicketRedemptionOutcome::Invalid);
            }
            if super::is_revoked_on_conn(conn, device_id.as_str()) {
                return Ok(TicketRedemptionOutcome::Revoked);
            }
            let updated = conn.execute(
                "UPDATE add_device_tickets SET redeemed_at = ?1, device_id = ?2
                     WHERE digest = ?3 AND redeemed_at IS NULL AND expires_at > ?1",
                params![now.0, device_id.as_str(), ticket_digest],
            )?;
            if updated != 1 {
                return Ok(TicketRedemptionOutcome::Invalid);
            }
            let inserted = conn.execute(
                "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed)
                     VALUES (?1, ?2, ?3, 'ticket', ?4, 1)",
                params![
                    device_id.as_str(),
                    label.map(|l| l.name.as_str()),
                    label.map(|l| l.kind.as_str()),
                    now.0
                ],
            )?;
            if inserted == 0 {
                let _ = conn.execute(
                    "UPDATE devices SET confirmed = 1 WHERE id = ?1",
                    params![device_id.as_str()],
                );
            }
            let _ = conn.execute(
                "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NULL",
                params![device_id.as_str()],
            );
            Ok(TicketRedemptionOutcome::Trusted)
        })
    }

    pub(crate) fn ticket_status(&self, ticket: &str) -> AddDeviceCodePollStatus {
        let Some(conn) = open_ro_existing(&self.state_dir) else {
            return AddDeviceCodePollStatus::Expired;
        };
        struct TicketStatusRow {
            expires_at_ms: i64,
            redeemed_at: Option<i64>,
            trusted: bool,
            name: Option<String>,
            kind: Option<String>,
        }
        let row: Option<TicketStatusRow> = conn
            .query_row(
                "SELECT t.expires_at, t.redeemed_at, COALESCE(d.confirmed AND d.added_at <= t.redeemed_at, 0), d.name, d.kind
                 FROM add_device_tickets t
                 LEFT JOIN devices d ON d.id = t.device_id
                 WHERE t.digest = ?1",
                params![sha256_hex(ticket)],
                |r| {
                    Ok(TicketStatusRow {
                        expires_at_ms: r.get(0)?,
                        redeemed_at: r.get(1)?,
                        trusted: r.get(2)?,
                        name: r.get(3)?,
                        kind: r.get(4)?,
                    })
                },
            )
            .optional()
            .ok()
            .flatten();
        let Some(TicketStatusRow {
            expires_at_ms,
            redeemed_at,
            trusted,
            name,
            kind,
        }) = row
        else {
            return AddDeviceCodePollStatus::Expired;
        };
        if redeemed_at.is_some() {
            if !trusted {
                return AddDeviceCodePollStatus::Expired;
            }
            return AddDeviceCodePollStatus::Redeemed {
                device_name: name,
                device_kind: kind.filter(|k| is_valid_device_kind(k)),
            };
        }
        if expires_at_ms > self.now().0 {
            return AddDeviceCodePollStatus::Waiting {
                expires_at: UnixMs(expires_at_ms),
            };
        }
        AddDeviceCodePollStatus::Expired
    }

    pub(crate) fn cancel_ticket(&self, ticket: &str) -> Result<(), AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let now = self.now();
        with_immediate_tx(&conn, |conn| {
            conn.execute(
                "UPDATE add_device_tickets SET expires_at = ?1 WHERE digest = ?2 AND redeemed_at IS NULL",
                params![now.0, sha256_hex(ticket)],
            )?;
            Ok(())
        })
    }
}
