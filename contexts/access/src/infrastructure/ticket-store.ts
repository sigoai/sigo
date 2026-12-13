import type { DatabaseSync } from "node:sqlite";

import {
  ADD_DEVICE_TICKET_LIFETIME_MS,
  deviceKindSchema,
  type DeviceLabel,
  type TicketStatus,
} from "../contract.ts";
import { createSession, digest, newToken, transaction } from "./access-database.ts";

// AddDeviceTicket ("Add phone" QR code): issued locally by the environment; scanning devices redeem it to become confirmed trusted devices.

/** Retain expired or redeemed tickets for an extra hour so the desktop can show "Connected" or "Expired". */
const TICKET_RETENTION_MS = 60 * 60 * 1000;

export class AddDeviceTickets {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Issues a ticket: stores only its digest, valid for 5 minutes. Also prunes tickets expired for over an hour. */
  issue(): { ticket: string; expiresAt: number } {
    const ticket = newToken();
    const now = Date.now();
    const expiresAt = now + ADD_DEVICE_TICKET_LIFETIME_MS;
    this.#db
      .prepare("DELETE FROM add_device_tickets WHERE expires_at <= ?")
      .run(now - TICKET_RETENTION_MS);
    this.#db
      .prepare("INSERT INTO add_device_tickets VALUES (?, ?, NULL, NULL)")
      .run(digest(ticket), expiresAt);
    return { ticket, expiresAt };
  }

  /**
   * Redeems a ticket (equivalent to approval): in a single transaction, consumes the ticket,
   * registers the device as a confirmed trusted device (or marks an already-trusted device as confirmed),
   * withdraws any pending approval requests for it, and creates an AccessSession.
   * Returns "invalid" if the ticket is missing, already redeemed, or expired; returns "revoked" if the device was revoked locally without consuming the ticket.
   */
  redeem(
    ticket: string,
    deviceId: string,
    label: DeviceLabel | undefined,
    legacyLease: boolean,
  ): { session: string } | "trusted" | "invalid" | "revoked" {
    return transaction(this.#db, () => {
      const now = Date.now();
      if (
        !this.#db
          .prepare(
            "SELECT 1 FROM add_device_tickets WHERE digest = ? AND redeemed_at IS NULL AND expires_at > ?",
          )
          .get(digest(ticket), now)
      )
        return "invalid";
      if (this.#db.prepare("SELECT 1 FROM revoked_devices WHERE id = ?").get(deviceId))
        return "revoked";
      this.#db
        .prepare("UPDATE add_device_tickets SET redeemed_at = ?, device_id = ? WHERE digest = ?")
        .run(now, deviceId, digest(ticket));
      const inserted = this.#db
        .prepare(
          "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed) VALUES (?, ?, ?, 'ticket', ?, 1)",
        )
        .run(deviceId, label?.name ?? null, label?.kind ?? null, now);
      if (inserted.changes === 0)
        this.#db.prepare("UPDATE devices SET confirmed = 1 WHERE id = ?").run(deviceId);
      this.#db
        .prepare("DELETE FROM pending_approvals WHERE device_id = ? AND denied_at IS NULL")
        .run(deviceId);
      if (!legacyLease) return "trusted";
      const session = createSession(this.#db, deviceId);
      if (!session) throw new Error("Could not create an access session.");
      return { session };
    });
  }

  /** Local status lookup: waiting, redeemed by which device, or expired (missing counts as expired). */
  status(ticket: string): TicketStatus {
    const row = this.#db
      .prepare(
        "SELECT t.expires_at, t.redeemed_at, d.name, d.kind FROM add_device_tickets t LEFT JOIN devices d ON d.id = t.device_id WHERE t.digest = ?",
      )
      .get(digest(ticket));
    if (typeof row?.redeemed_at === "number") {
      const kind = deviceKindSchema.safeParse(row.kind);
      return {
        state: "redeemed",
        device: {
          name: typeof row.name === "string" ? row.name : null,
          kind: kind.success ? kind.data : null,
        },
      };
    }
    if (typeof row?.expires_at === "number" && row.expires_at > Date.now())
      return { state: "waiting", expiresAt: row.expires_at };
    return { state: "expired" };
  }

  /** Cancels an unredeemed ticket (when closing the QR code or generating a new one). */
  cancel(ticket: string): void {
    this.#db
      .prepare(
        "UPDATE add_device_tickets SET expires_at = ? WHERE digest = ? AND redeemed_at IS NULL",
      )
      .run(Date.now(), digest(ticket));
  }
}
