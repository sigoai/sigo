import { z } from "zod";

import type { Origins } from "./plan.ts";

const discoverySchema = z.object({
  service: z.literal("sigo"),
  version: z.literal(2),
  relay: z.string(),
  web: z.string(),
});
const fixtureId = "00000000-0000-4000-8000-000000000000";

export function requestPublic(url: string, method = "GET") {
  return fetch(url, {
    method,
    headers: { "Cache-Control": "no-cache" },
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
}

async function expectStatus(url: string, status: number, method?: string) {
  const response = await requestPublic(url, method);
  await response.body?.cancel();
  if (response.status !== status) {
    throw new Error(`Smoke check of ${url} expected HTTP ${status}, got ${response.status}`);
  }
}

export async function smoke(origins: Origins): Promise<void> {
  const response = await requestPublic(`${origins.api}/.well-known/sigo`);
  const body: unknown = await response.json().catch(() => null);
  const discovery = discoverySchema.safeParse(body);
  if (
    response.status !== 200 ||
    !discovery.success ||
    discovery.data.relay.replace(/\/$/u, "") !== origins.relay ||
    discovery.data.web.replace(/\/$/u, "") !== origins.web
  ) {
    throw new Error(
      `Smoke check of ${origins.api}/.well-known/sigo returned invalid discovery metadata`,
    );
  }

  await expectStatus(`${origins.api}/v1/account/environments/${fixtureId}/grant`, 401, "POST");
  await expectStatus(`${origins.relay}/v1/environments/${fixtureId}/browser`, 426);
  await expectStatus(`${origins.relay}/.well-known/sigo`, 404);
  await expectStatus(`${origins.web}/`, 200);
}
