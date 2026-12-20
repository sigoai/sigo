//! Add-device code persistence (`add_device_tickets`) inside `access.sqlite`.

use rusqlite::{Connection, OptionalExtension, params};
use sigo_service_client::signing::random_token_b64u;
use sigo_types::id::DeviceId;
use sigo_types::time::UnixMs;

use super::{
    AccessStore, is_revoked_on_conn, is_trusted_on_conn, open_rw, record_pending_approval,
    sha256_hex, ticket_retention_ms, with_immediate_tx,
};
use crate::grant::{ADD_DEVICE_TICKET_LIFETIME_MS, ValidatedDeviceLabel, is_valid_device_kind};
use crate::model::{
    AccessError, AccessPolicy, AddDeviceCodePollStatus, GrantLink, IssuedAddDeviceCode,
    PendingApproval, TicketRedemptionOutcome,
};

struct Ticket {
    expires_at_ms: i64,
    redeemed_at: Option<i64>,
    device_id: Option<String>,
    outcome: Option<String>,
    service: Option<String>,
    account_id: Option<String>,
}

fn load_ticket(conn: &Connection, digest: &str) -> rusqlite::Result<Option<Ticket>> {
    conn.query_row(
        "SELECT expires_at, redeemed_at, device_id, outcome, service, account_id FROM add_device_tickets WHERE digest = ?1",
        params![digest],
        |row| Ok(Ticket {
            expires_at_ms: row.get(0)?,
            redeemed_at: row.get(1)?,
            device_id: row.get(2)?,
            outcome: row.get(3)?,
            service: row.get(4)?,
            account_id: row.get(5)?,
        }),
    ).optional()
}

fn pending_ticket(
    conn: &Connection,
    digest: &str,
    device_id: &DeviceId,
    now: UnixMs,
) -> rusqlite::Result<Option<PendingApproval>> {
    conn.query_row(
        "SELECT name, kind, code, expires_at FROM pending_approvals
         WHERE session_digest = ?1 AND device_id = ?2 AND denied_at IS NULL AND expires_at > ?3
           AND device_id NOT IN (SELECT id FROM devices)",
        params![digest, device_id.as_str(), now.0],
        |row| {
            Ok(PendingApproval {
                device_id: device_id.clone(),
                name: row.get(0)?,
                kind: row
                    .get::<_, Option<String>>(1)?
                    .filter(|kind| is_valid_device_kind(kind)),
                code: row.get(2)?,
                expires_at: UnixMs(row.get(3)?),
            })
        },
    )
    .optional()
}

impl AccessStore {
    pub(crate) fn issue_ticket(
        &self,
        link: Option<&GrantLink>,
    ) -> Result<IssuedAddDeviceCode, AccessError> {
        let conn = open_rw(&self.state_dir)?;
        let ticket = random_token_b64u()?;
        with_immediate_tx(&conn, |conn| {
            let now = self.now();
            let expires_at_ms = now.0 + ADD_DEVICE_TICKET_LIFETIME_MS;
            conn.execute(
                "DELETE FROM add_device_tickets WHERE expires_at <= ?1",
                params![now.0 - ticket_retention_ms()],
            )?;
            conn.execute(
                "INSERT INTO add_device_tickets (digest, expires_at, service, account_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    sha256_hex(&ticket),
                    expires_at_ms,
                    link.map(|l| &l.service),
                    link.map(|l| &l.account_id)
                ],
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
        link: Option<&GrantLink>,
        review_code: Option<&str>,
    ) -> Result<TicketRedemptionOutcome, AccessError> {
        use TicketRedemptionOutcome::{Invalid, Pending, Revoked, Trusted, UpdateRequired};

        let conn = open_rw(&self.state_dir)?;
        let digest = sha256_hex(ticket);
        with_immediate_tx(&conn, |conn| {
            let now = self.now();
            if is_revoked_on_conn(conn, device_id.as_str())? {
                return Ok(Revoked);
            }
            let Some(ticket) = load_ticket(conn, &digest)? else {
                return Ok(Invalid);
            };
            let same_link = match (ticket.service.as_deref(), ticket.account_id.as_deref()) {
                (Some(service), Some(account_id)) => link
                    .is_some_and(|link| link.service == service && link.account_id == account_id),
                (None, None) => review_code.is_none(),
                _ => false,
            };
            if !same_link {
                return Ok(Invalid);
            }
            let trusted = is_trusted_on_conn(conn, device_id.as_str())?;
            if ticket.redeemed_at.is_some() {
                if review_code.is_none() || ticket.device_id.as_deref() != Some(device_id.as_str())
                {
                    return Ok(Invalid);
                }
                let outcome = match ticket.outcome.as_deref() {
                    Some("pending") => pending_ticket(conn, &digest, device_id, now)?.map_or(
                        TicketRedemptionOutcome::ApprovalExpired,
                        |request| Pending {
                            request,
                            created: false,
                        },
                    ),
                    Some("approved") if trusted => Trusted,
                    Some("cancelled") => TicketRedemptionOutcome::ApprovalCancelled,
                    Some("denied") => TicketRedemptionOutcome::ApprovalDenied,
                    Some("revoked") => Revoked,
                    _ => Invalid,
                };
                return Ok(outcome);
            }
            if ticket.outcome.is_some() || ticket.expires_at_ms <= now.0 {
                return Ok(Invalid);
            }
            if !trusted && super::enrollment_policy_on_conn(conn)? == AccessPolicy::Approve {
                let Some(code) = review_code else {
                    return Ok(UpdateRequired);
                };
                let pending =
                    record_pending_approval(conn, device_id, &digest, label, code, now, link)?;
                conn.execute(
                    "UPDATE add_device_tickets
                     SET redeemed_at = ?1, device_id = ?2, outcome = 'pending' WHERE digest = ?3",
                    params![now.0, device_id.as_str(), digest],
                )?;
                return Ok(Pending {
                    request: pending,
                    created: true,
                });
            }
            conn.execute(
                "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed)
                 VALUES (?1, ?2, ?3, 'ticket', ?4, 1)",
                params![
                    device_id.as_str(),
                    label.map(|l| l.name.as_str()),
                    label.map(|l| l.kind.as_str()),
                    now.0
                ],
            )?;
            conn.execute(
                "UPDATE devices SET confirmed = 1 WHERE id = ?1",
                params![device_id.as_str()],
            )?;
            conn.execute(
                "UPDATE add_device_tickets
                 SET redeemed_at = ?1, device_id = ?2, outcome = 'approved' WHERE digest = ?3",
                params![now.0, device_id.as_str(), digest],
            )?;
            Ok(Trusted)
        })
    }

    pub(crate) fn ticket_status(
        &self,
        ticket: &str,
    ) -> Result<AddDeviceCodePollStatus, AccessError> {
        use AddDeviceCodePollStatus::{
            Cancelled, Denied, Expired, Pending, Redeemed, Revoked, Waiting,
        };

        let conn = open_rw(&self.state_dir)?;
        let digest = sha256_hex(ticket);
        // Keep request and trust reads on the same snapshot as the ticket outcome.
        let tx = conn.unchecked_transaction()?;
        let now = self.now();
        let Some(ticket) = load_ticket(&tx, &digest)? else {
            return Ok(Expired);
        };
        match ticket.outcome.as_deref() {
            Some("cancelled") => return Ok(Cancelled),
            Some("denied") => return Ok(Denied),
            Some("revoked") => return Ok(Revoked),
            _ => {}
        }
        if let (Some(redeemed_at), Some(device_id)) = (
            ticket.redeemed_at,
            ticket.device_id.and_then(super::parse_device_id),
        ) {
            if is_revoked_on_conn(&tx, device_id.as_str())? {
                return Ok(Revoked);
            }
            if ticket.outcome.as_deref() == Some("pending") {
                return Ok(pending_ticket(&tx, &digest, &device_id, now)?.map_or(Expired, Pending));
            }
            let device = tx
                .query_row(
                    "SELECT name, kind FROM devices
                 WHERE id = ?1 AND confirmed AND (?2 OR added_at <= ?3)",
                    params![device_id.as_str(), ticket.outcome.is_some(), redeemed_at],
                    |row| Ok((row.get(0)?, row.get::<_, Option<String>>(1)?)),
                )
                .optional()?;
            return Ok(device.map_or(Expired, |(device_name, kind)| Redeemed {
                device_name,
                device_kind: kind.filter(|kind| is_valid_device_kind(kind)),
            }));
        }
        Ok(if ticket.expires_at_ms > now.0 {
            Waiting {
                expires_at: UnixMs(ticket.expires_at_ms),
            }
        } else {
            Expired
        })
    }

    pub(crate) fn cancel_ticket(&self, ticket: &str) -> Result<(), AccessError> {
        let conn = open_rw(&self.state_dir)?;
        with_immediate_tx(&conn, |conn| {
            conn.execute(
                "UPDATE add_device_tickets SET outcome = 'cancelled'
                 WHERE digest = ?1 AND redeemed_at IS NULL AND outcome IS NULL AND expires_at > ?2",
                params![sha256_hex(ticket), self.now().0],
            )?;
            Ok(())
        })
    }
}
