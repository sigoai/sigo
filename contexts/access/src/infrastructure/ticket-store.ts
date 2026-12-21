import type { DatabaseSync } from "node:sqlite";

import {
  ADD_DEVICE_CODE_LIFETIME_MS,
  deviceKindSchema,
  type AddDeviceCodeStatus,
  type DeviceLabel,
} from "../contract.ts";
import { digest, newToken, transaction } from "./access-database.ts";

// AddDeviceTicket ("Add phone" QR code): issued locally by the environment; the fixture accepts immediate trust only when the policy permits it.

/** Retain expired or redeemed tickets for an extra hour so the desktop can show "Connected" or "Expired". */
const TICKET_RETENTION_MS = 60 * 60 * 1000;

export class AddDeviceTickets {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Issues an Add-device code: stores only its digest, valid for 5 minutes. Also prunes codes expired for over an hour. */
  issue(): { code: string; expiresAt: number } {
    const code = newToken();
    const now = Date.now();
    const expiresAt = now + ADD_DEVICE_CODE_LIFETIME_MS;
    this.#db
      .prepare("DELETE FROM add_device_tickets WHERE expires_at <= ?")
      .run(now - TICKET_RETENTION_MS);
    this.#db
      .prepare("INSERT INTO add_device_tickets (digest, expires_at) VALUES (?, ?)")
      .run(digest(code), expiresAt);
    return { code, expiresAt };
  }

  /**
   * Redeems a ticket (equivalent to approval): in a single transaction, consumes the ticket,
   * registers the device as a confirmed trusted device (or marks an already-trusted device as confirmed),
   * and withdraws any pending approval requests for it.
   * Returns "invalid" if the ticket is missing, already redeemed, or expired; returns "revoked" if the device was revoked locally without consuming the ticket.
   */
  redeem(
    ticket: string,
    deviceId: string,
    label: DeviceLabel | undefined,
  ): "trusted" | "invalid" | "revoked" | "update_required" {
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
      const policy = this.#db.prepare("SELECT policy FROM access_policy WHERE singleton = 1").get();
      const trusted = this.#db.prepare("SELECT 1 FROM devices WHERE id = ?").get(deviceId);
      if (policy && policy.policy !== "trust" && !trusted) return "update_required";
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
      return "trusted";
    });
  }

  /** Local status lookup: waiting, redeemed by which device, or expired (missing counts as expired). */
  status(code: string): AddDeviceCodeStatus {
    const row = this.#db
      .prepare(
        "SELECT t.expires_at, t.redeemed_at, d.name, d.kind, d.confirmed, r.id AS revoked FROM add_device_tickets t LEFT JOIN devices d ON d.id = t.device_id LEFT JOIN revoked_devices r ON r.id = t.device_id WHERE t.digest = ?",
      )
      .get(digest(code));
    if (typeof row?.revoked === "string") return { state: "revoked" };
    if (typeof row?.redeemed_at === "number") {
      if (row.confirmed !== 1) return { state: "expired" };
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
