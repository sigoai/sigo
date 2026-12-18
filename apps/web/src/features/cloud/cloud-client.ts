import type { CloudClientOptions } from "@sigo/cloud-environments/client";
import { z } from "zod";

import { readAccountBearerToken } from "../account/account-api.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import type { DesktopWorkbench } from "../host/host-bridge.ts";
import {
  canUseWebLease,
  getWebAccessLease,
  type WebAccessLease,
} from "../security/access-scopes.ts";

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
  workbench: EnvironmentSession,
  bridge?: DesktopWorkbench,
  desktopHost?: DesktopHost,
): CloudClientOptions | undefined {
  const { host, service } = workbench;
  if (!service) return undefined;
  if (desktopHost) {
    const authFetch = desktopHost.authenticatedFetch(service);
    return {
      serviceOrigin: service.origin,
      bearerToken: "desktop-host-bridged",
      fetch: (input, init) => authFetch(new Request(input, init)),
    };
  }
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
