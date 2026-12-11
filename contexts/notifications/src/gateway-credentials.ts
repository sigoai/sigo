import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import { pushCredentialPath, type GatewayCredential, type LiveActivityReport } from "./contract.ts";
import type { GatewayReply, PushGatewayClient } from "./push-gateway-client.ts";

// Environment-side push credentials (ADR-0007, SIGO-83): the official app signed into a self-hosted service attaches a gateway-issued credential
// inside its push registration, and Host daemon uses it to send sealed deliveries and Live Activity reports to the official gateway.
// All three credential invalidation paths converge here: delete at the gateway when a device is revoked or re-registered,
// and stop using a credential when the gateway reports it invalid (app signed out or rotated).

/** For deliveries sent via a credential, `deliveries.via` stores this prefix followed by the gateway origin. */
export const CREDENTIAL_VIA_PREFIX = "credential ";

/** Active credential route currently usable for a device. */
export interface CredentialRoute {
  gateway: URL;
  credential: string;
}

/** Live Activity heartbeat: how often to re-report unchanged content (matches service gateway reporting). */
export const LIVE_ACTIVITY_HEARTBEAT_MS: number = 10 * 60 * 1000;

const rowSchema = z.object({
  credential: z.string(),
  device: z.string(),
  gateway: z.string(),
  registration: z.string(),
  current: z.number(),
});

export class GatewayCredentials {
  readonly #db: DatabaseSync;
  readonly #client: PushGatewayClient;
  /** Last successfully reported Live Activity content per credential (in-memory only): re-report only on heartbeat if unchanged. */
  readonly #reported = new Map<string, { gateway: string; signature: string; at: number }>();

  constructor(db: DatabaseSync, client: PushGatewayClient) {
    this.#db = db;
    this.#client = client;
    // Do not cascade-delete on device revocation: keep rows so we know which credentials must be invalidated at the gateway.
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS gateway_credentials (
        credential TEXT PRIMARY KEY, device TEXT NOT NULL, gateway TEXT NOT NULL,
        registration TEXT NOT NULL, current INTEGER NOT NULL
      );
    `);
  }

  /** On device (re-)registration: deactivate prior credentials and record the new one if provided. */
  remember(device: string, registration: string, credential: GatewayCredential | undefined): void {
    this.#db.prepare("UPDATE gateway_credentials SET current = 0 WHERE device = ?").run(device);
    if (!credential) return;
    this.#db
      .prepare(
        `INSERT INTO gateway_credentials (credential, device, gateway, registration, current)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(credential) DO UPDATE SET device=excluded.device, gateway=excluded.gateway,
           registration=excluded.registration, current=1`,
      )
      .run(credential.credential, device, credential.gateway, registration);
  }

  /** Active credential route for this device and registration; skipped if the gateway is marked unsupported. */
  route(device: string, registration: string): CredentialRoute | undefined {
    const row = this.#db
      .prepare(
        `SELECT gateway, credential FROM gateway_credentials
         WHERE device = ? AND registration = ? AND current = 1`,
      )
      .get(device, registration);
    const parsed = z.object({ gateway: z.string(), credential: z.string() }).safeParse(row);
    if (!parsed.success) return;
    const gateway = new URL(parsed.data.gateway);
    return this.#client.supports(gateway)
      ? { gateway, credential: parsed.data.credential }
      : undefined;
  }

  async #call(
    route: CredentialRoute,
    method: "PUT" | "DELETE" | "POST",
    path: string,
    body: object | undefined,
    signal: AbortSignal,
  ): Promise<GatewayReply> {
    const reply = await this.#client.credentialRequest(
      route.gateway,
      route.credential,
      method,
      path,
      body,
      signal,
    );
    // Credential invalidated (app signed out, rotated, or revoked): drop it locally and wait for the phone to re-register.
    if (reply.kind === "error" && reply.error === "invalid_credential")
      this.#forget(route.credential);
    return reply;
  }

  #forget(credential: string) {
    this.#db.prepare("DELETE FROM gateway_credentials WHERE credential = ?").run(credential);
    this.#reported.delete(credential);
  }

  send(
    route: CredentialRoute,
    forwardId: string,
    message: object,
    signal: AbortSignal,
  ): Promise<GatewayReply> {
    return this.#call(
      route,
      "POST",
      pushCredentialPath("send"),
      { id: forwardId, message },
      signal,
    );
  }

  receipts(route: CredentialRoute, ids: string[], signal: AbortSignal): Promise<GatewayReply> {
    return this.#call(route, "POST", pushCredentialPath("receipts"), { ids }, signal);
  }

  /**
   * Invalidate unused credentials: devices no longer trusted or lacking a push registration, changed registrations, or replaced credentials.
   * Delete locally only after the gateway confirms deletion or reports the credential already invalid; retry network failures on the next pass.
   */
  async sync(
    registrationOf: (device: string) => string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const rows = this.#db
      .prepare("SELECT credential, device, gateway, registration, current FROM gateway_credentials")
      .all()
      .map((row) => rowSchema.parse(row));
    for (const row of rows) {
      if (row.current === 1 && registrationOf(row.device) === row.registration) continue;
      const route = { gateway: new URL(row.gateway), credential: row.credential };
      const reply = await this.#call(
        route,
        "DELETE",
        pushCredentialPath(),
        undefined,
        signal,
      ).catch(() => undefined);
      if (reply && (reply.kind === "ok" || reply.kind === "unsupported"))
        this.#forget(row.credential);
    }
  }

  /**
   * Report Live Activity per credentialed phone with a registered display key: each receives only its own ciphertext.
   * `signature` summarizes this computer's current counts and leading item; unchanged entries only re-report on heartbeat.
   */
  async reportLiveActivity(
    recipients: readonly { device: string; registration: string; installation: string }[],
    report: (installation: string) => LiveActivityReport,
    signature: string,
    signal: AbortSignal,
  ): Promise<void> {
    const now = Date.now();
    for (const { device, registration, installation } of recipients) {
      const route = this.route(device, registration);
      if (!route) continue;
      const own = `${signature}\n${installation}`;
      const reported = this.#reported.get(route.credential);
      if (
        reported?.gateway === route.gateway.origin &&
        reported.signature === own &&
        now - reported.at < LIVE_ACTIVITY_HEARTBEAT_MS
      )
        continue;
      const reply = await this.#call(
        route,
        "PUT",
        pushCredentialPath("live-activity"),
        report(installation),
        signal,
      ).catch(() => undefined);
      if (reply?.kind === "ok")
        this.#reported.set(route.credential, {
          gateway: route.gateway.origin,
          signature: own,
          at: now,
        });
      else this.#reported.delete(route.credential);
    }
  }

  /** Earliest timestamp at which a credential needs a heartbeat re-report. */
  nextHeartbeat(): number | undefined {
    let next: number | undefined;
    for (const { at } of this.#reported.values())
      next = Math.min(next ?? Infinity, at + LIVE_ACTIVITY_HEARTBEAT_MS);
    return next;
  }

  /** Clear credential-reported counts when the push loop stops. Best-effort; stale reports are also ignored by the gateway. */
  async retireLiveActivity(): Promise<void> {
    const reported = [...this.#reported];
    this.#reported.clear();
    await Promise.all(
      reported.map(([credential, { gateway }]) =>
        this.#client
          .credentialRequest(
            new URL(gateway),
            credential,
            "DELETE",
            pushCredentialPath("live-activity"),
            undefined,
            AbortSignal.timeout(2000),
          )
          .catch(() => undefined),
      ),
    );
  }
}
