import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import { pushGatewayPath } from "./contract.ts";
import type { PushContent } from "./contract.ts";
import { CREDENTIAL_VIA_PREFIX } from "./gateway-credentials.ts";
import type { GatewayCredentials } from "./gateway-credentials.ts";
import type { PushGatewayClient } from "./push-gateway-client.ts";
import {
  PUSH_TTL_SECONDS,
  RECEIPT_RETRY_MS,
  gatewayRowSchema,
  pushMessage,
  receiptRequestSchema,
  seal,
  ticketSchema,
  type Recipient,
} from "./server-types.ts";

export interface PushTransportOptions {
  db: DatabaseSync;
  gateway: PushGatewayClient | undefined;
  credentials: GatewayCredentials | undefined;
  provider: URL;
  accessToken: string | undefined;
  onWake(): void;
}

/** Routes sealed pushes through credentials, the linked gateway, or Expo directly, and tracks receipts. */
export class PushTransport {
  private readonly db: DatabaseSync;
  private readonly gateway: PushGatewayClient | undefined;
  private readonly credentials: GatewayCredentials | undefined;
  private readonly provider: URL;
  private readonly accessToken: string | undefined;
  private readonly onWake: () => void;

  constructor(options: PushTransportOptions) {
    this.db = options.db;
    this.gateway = options.gateway;
    this.credentials = options.credentials;
    this.provider = options.provider;
    this.accessToken = options.accessToken;
    this.onWake = () => options.onWake();
  }

  async send(
    recipient: Recipient,
    id: string,
    content: PushContent,
    badges: (device: string) => number,
    signal: AbortSignal,
  ): Promise<void> {
    const update = this.db.prepare(
      "UPDATE deliveries SET state = ?, ticket = ?, receipt_due = ?, via = ? WHERE id = ?",
    );
    try {
      const message = pushMessage(
        recipient,
        seal(recipient, content),
        content,
        badges(recipient.device),
      );
      const sent = await this.deliver(recipient, message, id, signal);
      const { data: ticket } = z.object({ data: ticketSchema }).parse(sent.body);
      if (ticket.status === "ok" && ticket.id)
        update.run("submitted", ticket.id, Date.now(), sent.via, id);
      else {
        update.run("failed", null, null, sent.via, id);
        if (ticket.details?.error === "DeviceNotRegistered")
          this.removeToken(recipient.device, recipient.token);
      }
    } catch {
      update.run("unknown", null, null, "", id);
    }
  }

  async checkReceipts(signal: AbortSignal): Promise<void> {
    const now = Date.now();
    const deliveries = this.db
      .prepare(
        `
      SELECT id, device, ticket, sent_to AS token, via
      FROM deliveries
      WHERE state = 'submitted' AND sent_at > ? AND receipt_due <= ?
      ORDER BY receipt_due LIMIT 1000
    `,
      )
      .all(now - PUSH_TTL_SECONDS * 1000, now)
      .map((row) => receiptRequestSchema.parse(row));
    if (!deliveries.length) return;
    const postpone = this.db.prepare("UPDATE deliveries SET receipt_due = ? WHERE id = ?");
    for (const { id } of deliveries) postpone.run(now + RECEIPT_RETRY_MS, id);
    // Check receipts along the exact route used for delivery: direct queries Expo, gateway queries the same gateway; give up on expiry if the service changed.
    // Credentialed routes are further grouped by device so each device checks with its own credential.
    const routes = new Map<string, typeof deliveries>();
    for (const delivery of deliveries) {
      const key = delivery.via.startsWith(CREDENTIAL_VIA_PREFIX)
        ? `${delivery.via}\n${delivery.device}`
        : delivery.via;
      routes.set(key, [...(routes.get(key) ?? []), delivery]);
    }
    const update = this.db.prepare("UPDATE deliveries SET state = ? WHERE id = ?");
    for (const [via, group] of routes) {
      try {
        const ids = group.map(({ ticket }) => ticket);
        const body = via.startsWith(CREDENTIAL_VIA_PREFIX)
          ? await this.credentialReceipts(via, group[0]?.device, ids, signal)
          : via
            ? await this.gatewayReceipts(via, ids, signal)
            : await this.expo("getReceipts", { ids }, signal);
        if (body === undefined) continue;
        const { data } = z.object({ data: z.record(z.string(), ticketSchema) }).parse(body);
        for (const { id, device, ticket, token } of group) {
          const receipt = data[ticket];
          if (!receipt) continue;
          update.run(receipt.status === "ok" ? "provider_accepted" : "failed", id);
          if (receipt.details?.error === "DeviceNotRegistered") this.removeToken(device, token);
        }
      } catch {
        // Receipt checks are safe to retry.
      }
    }
  }

  /** Check credentialed receipts using the device's current credential (works even after credential rotation for forwards under the same registration). */
  async credentialReceipts(
    via: string,
    device: string | undefined,
    ids: string[],
    signal: AbortSignal,
  ): Promise<unknown> {
    const registration = this.db
      .prepare("SELECT registration FROM registrations WHERE device = ?")
      .get(device ?? "")?.registration;
    const route =
      typeof registration === "string" && device
        ? this.credentials?.route(device, registration)
        : undefined;
    if (!route || `${CREDENTIAL_VIA_PREFIX}${route.gateway.origin}` !== via.split("\n")[0]) return;
    const reply = await this.credentials?.receipts(route, ids, signal);
    if (reply?.kind !== "ok") throw new Error("Push gateway receipts failed.");
    return reply.body;
  }

  async gatewayReceipts(via: string, ids: string[], signal: AbortSignal): Promise<unknown> {
    const service = this.gateway?.service();
    if (!this.gateway || service?.origin !== via) return;
    const reply = await this.gateway.request(
      service,
      "POST",
      pushGatewayPath(this.gateway.environmentId, "receipts"),
      { ids },
      signal,
    );
    if (reply.kind !== "ok") throw new Error("Push gateway receipts failed.");
    return reply.body;
  }

  /**
   * Sync device registrations to the gateway: PUT trusted devices with tokens to the currently linked service;
   * DELETE revoked devices, invalidated tokens, or registrations on other services from their original service. Network failures retry on the next pass.
   */
  async syncGateway(trusted: ReadonlySet<string>, signal: AbortSignal): Promise<void> {
    const gateway = this.gateway;
    if (!gateway) return;
    const service = gateway.service();
    const desired = new Map(
      this.db
        .prepare(
          `SELECT device, token, platform FROM registrations
           WHERE token <> '' AND platform IN ('ios', 'android')`,
        )
        .all()
        .map((row) =>
          z
            .object({ device: z.string(), token: z.string(), platform: z.enum(["ios", "android"]) })
            .parse(row),
        )
        .filter(({ device }) => trusted.has(device))
        .map((row) => [row.device, row] as const),
    );
    const synced = this.db
      .prepare("SELECT device, service, token, platform FROM gateway_registrations")
      .all()
      .map((row) => gatewayRowSchema.parse(row));
    const forget = this.db.prepare("DELETE FROM gateway_registrations WHERE device = ?");
    const current = new Set<string>();
    for (const row of synced) {
      const wanted = desired.get(row.device);
      if (wanted && row.service === service?.origin) {
        if (wanted.token === row.token && wanted.platform === row.platform) current.add(row.device);
        continue;
      }
      const reply = await gateway
        .request(
          new URL(row.service),
          "DELETE",
          pushGatewayPath(gateway.environmentId, "registrations", row.device),
          undefined,
          signal,
        )
        .catch(() => undefined);
      // 401: environment is no longer under that service's account; gateway removed the registration along with EnvironmentLink.
      if (reply && (reply.kind !== "error" || reply.status === 401)) forget.run(row.device);
    }
    if (!service) return;
    const remember = this.db.prepare(`
      INSERT INTO gateway_registrations (device, service, token, platform) VALUES (?, ?, ?, ?)
      ON CONFLICT(device) DO UPDATE SET service=excluded.service, token=excluded.token,
        platform=excluded.platform
    `);
    for (const [device, { token, platform }] of desired) {
      if (current.has(device)) continue;
      const reply = await gateway
        .request(
          service,
          "PUT",
          pushGatewayPath(gateway.environmentId, "registrations", device),
          { token, platform },
          signal,
        )
        .catch(() => undefined);
      if (reply?.kind === "ok") remember.run(device, service.origin, token, platform);
      if (reply?.kind === "unsupported") return;
    }
  }

  /**
   * Sends one Expo Push message: routes through the gateway if the device is registered there (same service and token),
   * otherwise sends directly to Expo. Returns Expo's response body and the actual route used.
   */
  async deliver(
    recipient: Recipient,
    message: { to: string },
    forwardId: string,
    signal: AbortSignal,
  ): Promise<{ body: unknown; via: string }> {
    const { to: _to, ...sealed } = message;
    // Official app signed in to a self-hosted service attached a credential: route via official gateway; fall back to standard path if revoked or legacy gateway.
    const route = this.credentials?.route(recipient.device, recipient.registration);
    if (route) {
      const reply = await this.credentials?.send(route, forwardId, sealed, signal);
      if (reply?.kind === "ok")
        return { body: reply.body, via: `${CREDENTIAL_VIA_PREFIX}${route.gateway.origin}` };
      if (reply?.kind === "error" && reply.error !== "invalid_credential")
        throw new Error("Push gateway request failed.");
    }
    const gateway = this.gateway;
    const service = gateway?.service();
    const synced =
      service &&
      this.db
        .prepare(
          "SELECT 1 FROM gateway_registrations WHERE device = ? AND service = ? AND token = ?",
        )
        .get(recipient.device, service.origin, recipient.token);
    if (gateway && service && synced) {
      const reply = await gateway.request(
        service,
        "POST",
        pushGatewayPath(gateway.environmentId, "send"),
        { id: forwardId, device: recipient.device, message: sealed },
        signal,
      );
      if (reply.kind === "ok") return { body: reply.body, via: service.origin };
      if (reply.kind === "error") {
        // Gateway lost this device's registration: re-sync on the next pass.
        if (reply.error === "device_not_registered") {
          this.db
            .prepare("DELETE FROM gateway_registrations WHERE device = ?")
            .run(recipient.device);
          this.onWake();
        }
        throw new Error("Push gateway request failed.");
      }
    }
    return { body: await this.expo("send", message, signal), via: "" };
  }

  removeToken(device: string, token: string): void {
    // Preserve historical receipts while stopping an invalidated token from receiving new alerts.
    this.db
      .prepare("UPDATE registrations SET token = '' WHERE device = ? AND token = ?")
      .run(device, token);
  }

  async expo(path: "send" | "getReceipts", body: object, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(new URL(`/--/api/v2/push/${path}`, this.provider), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Expo Push request failed.");
    }
    return response.json();
  }
}
