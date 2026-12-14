import type { BotApiTransport } from "@sigo/bots/client";
import type { CloudClientOptions } from "@sigo/cloud-environments/client";
import { z } from "zod";

import { readAccountBearerToken } from "../account/account-api.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { type EnvironmentClient, workbenchProof } from "../environment/environment-api.ts";
import {
  canUseWebLease,
  getWebAccessLease,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import type { Workbench } from "../workbench/workbench-context.ts";

const desktopCloudResponseSchema = z.object({
  status: z.number().int(),
  body: z.string(),
});

export function snapshotLease(service: URL | undefined, environmentId: string) {
  return service && getWebAccessLease({ origin: service.origin, environmentId });
}

/** Access fence for snapshot reads: true while the Web access lease is still usable. */
export function leaseLive(lease: WebAccessLease): () => boolean {
  return () => canUseWebLease(lease);
}

/** Build `CloudClientOptions` for either browser (Bearer token) or Desktop (main-process IPC proxy via router context bridge). */
export function resolveCloudClientOptions(
  workbench: Workbench,
  bridge?: DesktopWorkbench,
): CloudClientOptions | undefined {
  const { host, service } = workbench;
  if (!service) return undefined;
  if (host) {
    const cloudBridge = bridge?.cloud;
    if (!cloudBridge) return undefined;
    const desktopFetch: typeof globalThis.fetch = async (input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, service);
      const rawMethod = (init?.method ?? "GET").toUpperCase();
      const method =
        rawMethod === "POST" || rawMethod === "PUT" || rawMethod === "DELETE" ? rawMethod : "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      const reply = await cloudBridge.request({
        method,
        path: `${url.pathname}${url.search}`,
        ...(body !== undefined && { body }),
      });
      if (!reply) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      const parsed = desktopCloudResponseSchema.parse(reply);
      return new Response(parsed.body, {
        status: parsed.status,
        headers: { "Content-Type": "application/json" },
      });
    };
    return {
      serviceOrigin: service.origin,
      bearerToken: "desktop-ipc-proxied",
      fetch: desktopFetch,
    };
  }
  const bearerToken = readAccountBearerToken(service);
  if (!bearerToken) return undefined;
  return {
    serviceOrigin: service.origin,
    bearerToken,
  };
}

export function createBotTransport(client: EnvironmentClient): BotApiTransport {
  return {
    async postJson(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      return lease.api
        .post(path, {
          json: { ...proof, ...body },
          ...(signal && { signal }),
        })
        .json();
    },
    async openStream(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      return lease.api.post(path, {
        json: { ...proof, ...body },
        ...(signal && { signal }),
        timeout: false,
      });
    },
  };
}
