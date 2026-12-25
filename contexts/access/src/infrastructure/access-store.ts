import { watch } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import {
  accessPolicySchema,
  APPROVAL_LIFETIME_MS,
  deviceAdditionSchema,
  deviceKindSchema,
  type AccessPolicy,
  type ApprovalStatus,
  type DeviceAddition,
  type DeviceLabel,
  type PendingApproval,
} from "../contract.ts";
import {
  ACCESS_DATABASE_FILE,
  digest,
  newToken,
  openAccessDatabase,
  touchDevice,
  transaction,
  type RevocationCascade,
} from "./access-database.ts";
import { AddDeviceTickets } from "./ticket-store.ts";

/** Retain denied or expired approval requests for one hour so waiting devices can observe "denied" or "expired". */
const APPROVAL_RETENTION_MS = 60 * 60 * 1000;
/** A row from the devices table (excluding `online`, which is determined by active connections). */
export interface StoredDevice {
  id: string;
  name: string | null;
  kind: DeviceLabel["kind"] | null;
  addedVia: DeviceAddition;
  addedAt: number | null;
  lastActiveAt: number | null;
  confirmed: boolean;
}

function storedDevice(row: Record<string, unknown>): StoredDevice | undefined {
  const { id, name, kind, added_via, added_at, last_active_at, confirmed } = row;
  const via = deviceAdditionSchema.safeParse(added_via);
  if (typeof id !== "string" || !via.success) return undefined;
  const parsedKind = deviceKindSchema.safeParse(kind);
  return {
    id,
    name: typeof name === "string" ? name : null,
    kind: parsedKind.success ? parsedKind.data : null,
    addedVia: via.data,
    addedAt: typeof added_at === "number" ? added_at : null,
    lastActiveAt: typeof last_active_at === "number" ? last_active_at : null,
    confirmed: confirmed !== 0,
  };
}

function pendingApproval(row: Record<string, unknown>): PendingApproval | undefined {
  const { device_id, name, kind, code, expires_at } = row;
  if (typeof device_id !== "string" || typeof code !== "string" || typeof expires_at !== "number")
    return undefined;
  const parsedKind = deviceKindSchema.safeParse(kind);
  return {
    deviceId: device_id,
    name: typeof name === "string" ? name : null,
    kind: parsedKind.success ? parsedKind.data : null,
    code,
    expiresAt: expires_at,
  };
}

/** Outcome of redeeming a grant: trusted directly, pending approval, or rejected. */
export type GrantRedemptionResult =
  | { kind: "trusted"; newDevice: boolean }
  | { kind: "pending"; receipt: string; request: PendingApproval }
  | "replayed"
  | "revoked";

export interface GrantLink {
  service: string;
  accountId: string;
  generation?: string;
}

/** Devices, sessions, grants, AccessPolicy, and approval requests in access.sqlite; see `tickets` for tickets. */
export class AccessStore {
  readonly #db: DatabaseSync;
  readonly #cascades: readonly RevocationCascade[];
  readonly #directory: string;
  readonly tickets: AddDeviceTickets;

  constructor(directory: string, cascades: readonly RevocationCascade[] = []) {
    this.#directory = directory;
    this.#db = openAccessDatabase(directory, cascades);
    this.#cascades = cascades;
    this.tickets = new AddDeviceTickets(this.#db);
  }

  writeNotificationRegistration<T>(run: (database: DatabaseSync) => T): T {
    return transaction(this.#db, () => run(this.#db));
  }

  /**
   * Redeem a BootstrapGrant: record the used jti and trust the device (or create a PendingApproval)
   * in one transaction. Returns `"replayed"` if the jti was already used, or `"revoked"` if the
   * device was revoked or denied locally (Account-signed grants cannot override local decisions).
   * New devices follow AccessPolicy. Approval creates a PendingApproval and a channel-local
   * receipt, replacing any prior request for the same device.
   */
  redeemGrant(
    grant: { jti: string; expiresAt: number },
    link: GrantLink,
    deviceId: string,
    label: DeviceLabel | undefined,
    code: string,
  ): GrantRedemptionResult {
    return transaction(this.#db, () => {
      const now = Date.now();
      this.#db.prepare("DELETE FROM used_grants WHERE expires_at <= ?").run(now);
      let result: GrantRedemptionResult;
      if (this.isDeviceRevoked(deviceId)) {
        result = "revoked";
      } else if (
        this.#db
          .prepare("INSERT OR IGNORE INTO used_grants VALUES (?, ?)")
          .run(grant.jti, grant.expiresAt).changes !== 1
      ) {
        result = "replayed";
      } else if (
        !this.#db.prepare("SELECT 1 FROM devices WHERE id = ?").get(deviceId) &&
        this.policy() === "approve"
      ) {
        const receipt = newToken();
        const receiptDigest = digest(receipt);
        const request: PendingApproval = {
          deviceId,
          name: label?.name ?? null,
          kind: label?.kind ?? null,
          code,
          expiresAt: now + APPROVAL_LIFETIME_MS,
        };
        this.#db
          .prepare("DELETE FROM pending_approvals WHERE expires_at <= ?")
          .run(now - APPROVAL_RETENTION_MS);
        this.#db
          .prepare("INSERT OR REPLACE INTO pending_approvals VALUES (?, ?, ?, ?, ?, ?, ?, NULL)")
          .run(deviceId, receiptDigest, request.name, request.kind, code, now, request.expiresAt);
        this.#db
          .prepare("INSERT INTO pending_approval_links VALUES (?, ?, ?, ?)")
          .run(receiptDigest, link.service, link.accountId, link.generation ?? null);
        result = { kind: "pending", receipt, request };
      } else {
        const inserted = this.#db
          .prepare(
            "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed) VALUES (?, ?, ?, 'account', ?, 0)",
          )
          .run(deviceId, label?.name ?? null, label?.kind ?? null, now);
        result = { kind: "trusted", newDevice: inserted.changes === 1 };
      }
      return result;
    });
  }

  /** AccessPolicy; `"approve"` when the owner stored no choice (ADR-0098). */
  policy(): AccessPolicy {
    const parsed = accessPolicySchema.safeParse(
      this.#db.prepare("SELECT policy FROM access_policy WHERE singleton = 1").get()?.policy,
    );
    return parsed.success ? parsed.data : "approve";
  }

  setPolicy(policy: AccessPolicy): void {
    this.#db.prepare("INSERT OR REPLACE INTO access_policy VALUES (1, ?)").run(policy);
  }

  /** Unexpired, un-denied approval requests ordered by request time. */
  pendingApprovals(): PendingApproval[] {
    return this.#db
      .prepare(
        "SELECT device_id, name, kind, code, expires_at FROM pending_approvals WHERE denied_at IS NULL AND expires_at > ? AND device_id NOT IN (SELECT id FROM devices) ORDER BY requested_at, device_id",
      )
      .all(Date.now())
      .flatMap((row) => pendingApproval(row) ?? []);
  }

  pendingApprovalLink(deviceId: string):
    | {
        receiptDigest: string;
        code: string;
        expiresAt: number;
        link?: GrantLink;
      }
    | undefined {
    const row = this.#db
      .prepare(`
      SELECT p.session_digest, p.code, p.expires_at, l.service, l.account_id, l.generation
      FROM pending_approvals p LEFT JOIN pending_approval_links l USING (session_digest)
      WHERE p.device_id = ? AND p.denied_at IS NULL AND p.expires_at > ? AND p.device_id NOT IN (SELECT id FROM devices)
    `)
      .get(deviceId, Date.now());
    if (
      typeof row?.session_digest !== "string" ||
      typeof row.code !== "string" ||
      typeof row.expires_at !== "number"
    )
      return undefined;
    const { service, account_id, generation } = row;
    return {
      receiptDigest: row.session_digest,
      code: row.code,
      expiresAt: row.expires_at,
      ...(typeof service === "string" &&
        typeof account_id === "string" && {
          link: {
            service,
            accountId: account_id,
            ...(typeof generation === "string" && { generation }),
          },
        }),
    };
  }

  /**
   * Approve an unexpired request by creating a confirmed TrustedDevice. The request's receipt
   * stays available until the channel observes the approval or until it expires.
   */
  approve(deviceId: string, expectedReceiptDigest?: string): boolean {
    return transaction(this.#db, () => {
      const now = Date.now();
      const row = this.#db
        .prepare(
          "SELECT session_digest, name, kind FROM pending_approvals WHERE device_id = ? AND denied_at IS NULL AND expires_at > ? AND device_id NOT IN (SELECT id FROM devices)",
        )
        .get(deviceId, now);
      let approved = false;
      if (
        typeof row?.session_digest === "string" &&
        (expectedReceiptDigest === undefined || row.session_digest === expectedReceiptDigest)
      ) {
        this.#db
          .prepare(
            "INSERT INTO devices (id, name, kind, added_via, added_at, confirmed) VALUES (?, ?, ?, 'account', ?, 1)",
          )
          .run(deviceId, row.name ?? null, row.kind ?? null, now);
        this.touchDevice(deviceId);
        approved = true;
      }
      return approved;
    });
  }

  /**
   * Deny: in one transaction, mark the request denied (so waiting devices show "denied") and add the
   * device to the revocation table so further Account grants cannot admit it. Returns false if the
   * request is missing, expired, or already handled.
   */
  deny(deviceId: string): boolean {
    return transaction(this.#db, () => {
      const now = Date.now();
      const denied =
        this.#db
          .prepare(
            "UPDATE pending_approvals SET denied_at = ? WHERE device_id = ? AND denied_at IS NULL AND expires_at > ? AND device_id NOT IN (SELECT id FROM devices)",
          )
          .run(now, deviceId, now).changes === 1;
      if (denied)
        this.#db.prepare("INSERT OR REPLACE INTO revoked_devices VALUES (?, ?)").run(deviceId, now);
      return denied;
    });
  }

  /** Check the approval receipt held by the authenticated channel that redeemed the grant. */
  approvalStatus(receipt: string): ApprovalStatus {
    const row = this.#db
      .prepare(
        `SELECT p.expires_at, p.denied_at, d.id AS trusted
         FROM pending_approvals p LEFT JOIN devices d ON p.device_id = d.id
         WHERE p.session_digest = ?`,
      )
      .get(digest(receipt));
    if (typeof row?.denied_at === "number") return { state: "denied" };
    if (typeof row?.expires_at === "number" && row.expires_at > Date.now()) {
      if (typeof row.trusted === "string") return { state: "approved" };
      return { state: "pending", expiresAt: row.expires_at };
    }
    return { state: "expired" };
  }

  trustedDevice(deviceId: string): { name: string | null } | undefined {
    const row = this.#db.prepare("SELECT name FROM devices WHERE id = ?").get(deviceId);
    if (row) return { name: typeof row.name === "string" ? row.name : null };
  }

  deviceEnrollment(deviceId: string): number | null | undefined {
    const row = this.#db.prepare("SELECT added_at FROM devices WHERE id = ?").get(deviceId);
    if (row) return typeof row.added_at === "number" ? row.added_at : null;
  }

  trustedDeviceIds(): string[] {
    return this.#db
      .prepare("SELECT id FROM devices ORDER BY id")
      .all()
      .flatMap(({ id }) => (typeof id === "string" ? [id] : []));
  }

  /** Devices allowed to access this Computer, ordered by connection time (legacy rows without `added_at` come first). */
  devices(): StoredDevice[] {
    return this.#db
      .prepare(
        "SELECT id, name, kind, added_via, added_at, last_active_at, confirmed FROM devices ORDER BY added_at IS NOT NULL, added_at, id",
      )
      .all()
      .flatMap((row) => storedDevice(row) ?? []);
  }

  /** "This was me": mark an Account auto-trusted device as confirmed; returns false if the device does not exist. */
  confirmDevice(deviceId: string): boolean {
    return (
      this.#db.prepare("UPDATE devices SET confirmed = 1 WHERE id = ?").run(deviceId).changes === 1
    );
  }

  /**
   * Revoke device: in one transaction, delete all sessions, delete the device, record it in the
   * revocation table, and delete per-device rows in attached databases (push registrations). Returns
   * false if the device was not trusted (still records the revocation).
   */
  revokeDevice(deviceId: string): boolean {
    return transaction(this.#db, () => {
      // Historical cookie records still carry a foreign key into the device table.
      this.#db.prepare("DELETE FROM sessions WHERE device_id = ?").run(deviceId);
      this.#db
        .prepare("DELETE FROM pending_approvals WHERE device_id = ? AND denied_at IS NULL")
        .run(deviceId);
      for (const { name, table, column } of this.#cascades) {
        const exists = this.#db
          .prepare(`SELECT 1 FROM ${name}.sqlite_master WHERE type = 'table' AND name = ?`)
          .get(table);
        if (exists)
          this.#db.prepare(`DELETE FROM ${name}.${table} WHERE ${column} = ?`).run(deviceId);
      }
      const removed =
        this.#db.prepare("DELETE FROM devices WHERE id = ?").run(deviceId).changes === 1;
      this.#db
        .prepare("INSERT OR REPLACE INTO revoked_devices VALUES (?, ?)")
        .run(deviceId, Date.now());
      return removed;
    });
  }

  /** Devices revoked or denied locally, most recent first. */
  isDeviceRevoked(deviceId: string): boolean {
    return (
      this.#db.prepare("SELECT 1 FROM revoked_devices WHERE id = ?").get(deviceId) !== undefined
    );
  }

  revokedDevices(): { id: string; revokedAt: number }[] {
    return this.#db
      .prepare("SELECT id, revoked_at FROM revoked_devices ORDER BY revoked_at DESC, id")
      .all()
      .flatMap(({ id, revoked_at }) =>
        typeof id === "string" && typeof revoked_at === "number"
          ? [{ id, revokedAt: revoked_at }]
          : [],
      );
  }

  /**
   * Un-revoke (explicit action by the Local owner): remove the revocation entry and any denied
   * approval request so the device can join via Account again later, still governed by the current
   * AccessPolicy (direct trust vs verification code). Returns false if no revocation entry exists.
   */
  restoreDevice(deviceId: string): boolean {
    return transaction(this.#db, () => {
      const restored =
        this.#db.prepare("DELETE FROM revoked_devices WHERE id = ?").run(deviceId).changes === 1;
      this.#db
        .prepare("DELETE FROM pending_approvals WHERE device_id = ? AND denied_at IS NOT NULL")
        .run(deviceId);
      return restored;
    });
  }

  /**
   * Invoke callback when the database file changes (including from another process, e.g. `sigo devices revoke`
   * opening the same database from the CLI). Uses filesystem notifications without polling; callbacks
   * may fire multiple times, so callers should re-check current database state.
   */
  watchChanges(onChange: () => void): () => void {
    const watcher = watch(this.#directory, (_event, name) => {
      if (name?.startsWith(ACCESS_DATABASE_FILE)) onChange();
    });
    watcher.unref();
    return () => watcher.close();
  }

  /** Remove the channel's pending or already-observed approval receipt. */
  clearApprovalReceipt(receipt: string): void {
    this.#db
      .prepare("DELETE FROM pending_approvals WHERE session_digest = ? AND denied_at IS NULL")
      .run(digest(receipt));
  }

  close(): void {
    this.#db.close();
  }

  /** Record device last-active time at one-minute granularity. */
  touchDevice(deviceId: string, enrollment?: number | null): void {
    touchDevice(this.#db, deviceId, enrollment);
  }
}
