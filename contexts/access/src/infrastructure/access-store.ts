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
  createSession,
  digest,
  newToken,
  openAccessDatabase,
  SESSION_LIFETIME_SECONDS,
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

/** Outcome of redeeming a grant: trusted directly (including an existing TrustedDevice refreshing its session), pending approval, or rejected. */
export type GrantRedemptionResult =
  | { kind: "trusted"; session: string | undefined; newDevice: boolean }
  | { kind: "pending"; session: string; request: PendingApproval }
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
   * Already-trusted devices receive an AccessSession directly. New devices follow AccessPolicy:
   * `"trust"` inserts them as unconfirmed and creates a session (`newDevice: true`); `"approve"`
   * creates a PendingApproval (replacing any prior request for the same device), whose issued token
   * is not registered as an AccessSession until the approval transaction runs.
   */
  redeemGrant(
    grant: { jti: string; expiresAt: number },
    link: GrantLink,
    deviceId: string,
    label: DeviceLabel | undefined,
    code: string,
    legacyLease: boolean,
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
        const session = newToken();
        const sessionDigest = digest(session);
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
          .run(deviceId, sessionDigest, request.name, request.kind, code, now, request.expiresAt);
        this.#db
          .prepare("INSERT INTO pending_approval_links VALUES (?, ?, ?, ?)")
          .run(sessionDigest, link.service, link.accountId, link.generation ?? null);
        result = { kind: "pending", session, request };
      } else {
        const inserted = this.#db
          .prepare(
            "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed) VALUES (?, ?, ?, 'account', ?, 0)",
          )
          .run(deviceId, label?.name ?? null, label?.kind ?? null, now);
        const session = legacyLease ? this.createSession(deviceId) : undefined;
        if (legacyLease && !session) throw new Error("Could not create an access session.");
        result = { kind: "trusted", session, newDevice: inserted.changes === 1 };
      }
      return result;
    });
  }

  /** AccessPolicy; defaults to `"trust"` (trust directly) when unset. */
  policy(): AccessPolicy {
    const parsed = accessPolicySchema.safeParse(
      this.#db.prepare("SELECT policy FROM access_policy WHERE singleton = 1").get()?.policy,
    );
    return parsed.success ? parsed.data : "trust";
  }

  setPolicy(policy: AccessPolicy): void {
    this.#db.prepare("INSERT OR REPLACE INTO access_policy VALUES (1, ?)").run(policy);
  }

  /** Unexpired, un-denied approval requests ordered by request time. */
  pendingApprovals(): PendingApproval[] {
    return this.#db
      .prepare(
        "SELECT device_id, name, kind, code, expires_at FROM pending_approvals WHERE denied_at IS NULL AND expires_at > ? ORDER BY requested_at, device_id",
      )
      .all(Date.now())
      .flatMap((row) => pendingApproval(row) ?? []);
  }

  pendingApprovalLink(deviceId: string):
    | {
        sessionDigest: string;
        code: string;
        expiresAt: number;
        link?: GrantLink;
      }
    | undefined {
    const row = this.#db
      .prepare(`
      SELECT p.session_digest, p.code, p.expires_at, l.service, l.account_id, l.generation
      FROM pending_approvals p LEFT JOIN pending_approval_links l USING (session_digest)
      WHERE p.device_id = ? AND p.denied_at IS NULL AND p.expires_at > ?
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
      sessionDigest: row.session_digest,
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
   * Approve: in one transaction, consume PendingApproval, create a confirmed TrustedDevice, and
   * register the token issued with the request as an AccessSession. Returns false if the request is
   * missing, expired, or already denied.
   */
  approve(deviceId: string, expectedSessionDigest?: string): boolean {
    return transaction(this.#db, () => {
      const now = Date.now();
      const row = this.#db
        .prepare(
          "SELECT session_digest, name, kind FROM pending_approvals WHERE device_id = ? AND denied_at IS NULL AND expires_at > ?",
        )
        .get(deviceId, now);
      let approved = false;
      if (
        typeof row?.session_digest === "string" &&
        (expectedSessionDigest === undefined || row.session_digest === expectedSessionDigest)
      ) {
        this.#db.prepare("DELETE FROM pending_approvals WHERE device_id = ?").run(deviceId);
        this.#db
          .prepare(
            "INSERT INTO devices (id, name, kind, added_via, added_at, confirmed) VALUES (?, ?, ?, 'account', ?, 1)",
          )
          .run(deviceId, row.name ?? null, row.kind ?? null, now);
        this.#db
          .prepare("INSERT INTO sessions VALUES (?, ?, ?)")
          .run(row.session_digest, deviceId, now + SESSION_LIFETIME_SECONDS * 1000);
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
            "UPDATE pending_approvals SET denied_at = ? WHERE device_id = ? AND denied_at IS NULL AND expires_at > ?",
          )
          .run(now, deviceId, now).changes === 1;
      if (denied)
        this.#db.prepare("INSERT OR REPLACE INTO revoked_devices VALUES (?, ?)").run(deviceId, now);
      return denied;
    });
  }

  /** Waiting device polls status using the token issued with the request; returns approved once it is a valid session, or expired if not found. */
  approvalStatus(session: string): ApprovalStatus {
    if (this.sessionDevice(session)) return { state: "approved" };
    const row = this.#db
      .prepare("SELECT expires_at, denied_at FROM pending_approvals WHERE session_digest = ?")
      .get(digest(session));
    if (typeof row?.denied_at === "number") return { state: "denied" };
    if (typeof row?.expires_at === "number" && row.expires_at > Date.now())
      return { state: "pending", expiresAt: row.expires_at };
    return { state: "expired" };
  }

  trustedDevice(deviceId: string): { name: string | null } | undefined {
    const row = this.#db.prepare("SELECT name FROM devices WHERE id = ?").get(deviceId);
    if (row) return { name: typeof row.name === "string" ? row.name : null };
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
      this.#db.prepare("DELETE FROM sessions WHERE device_id = ?").run(deviceId);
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

  sessionDevice(session: string): string | undefined {
    const deviceId = this.#db
      .prepare("SELECT device_id FROM sessions WHERE digest = ? AND expires_at > ?")
      .get(digest(session), Date.now())?.device_id;
    return typeof deviceId === "string" ? deviceId : undefined;
  }

  /** Session expiry timestamp (ms); undefined if the session is invalid. */
  sessionExpiresAt(session: string): number | undefined {
    const expiresAt = this.#db
      .prepare("SELECT expires_at FROM sessions WHERE digest = ? AND expires_at > ?")
      .get(digest(session), Date.now())?.expires_at;
    return typeof expiresAt === "number" ? expiresAt : undefined;
  }

  /** Disconnect: delete the session, and withdraw any pending approval request when cancelled by a waiting device. */
  disconnect(session: string): void {
    this.#db.prepare("DELETE FROM sessions WHERE digest = ?").run(digest(session));
    this.#db
      .prepare("DELETE FROM pending_approvals WHERE session_digest = ? AND denied_at IS NULL")
      .run(digest(session));
  }

  close(): void {
    this.#db.close();
  }

  createSession(deviceId: string): string | undefined {
    return createSession(this.#db, deviceId);
  }

  /** Record device last-active time at one-minute granularity. */
  touchDevice(deviceId: string): void {
    touchDevice(this.#db, deviceId);
  }
}
