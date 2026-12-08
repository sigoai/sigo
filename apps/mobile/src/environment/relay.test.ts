import type { RelayTunnelTarget } from "@sigo/relay/client";
import { afterEach, expect, test, vi } from "vitest";

// ADR-0040: the app reads the Relay origin from the Service's discovery document and opens every tunnel there; the
// Account JWT and pin still come from the Service (API) origin.

const calls = vi.hoisted(() => ({
  targets: [] as RelayTunnelTarget[],
  relayLookups: [] as string[],
  accountServices: [] as string[],
}));

vi.mock("@sigo/relay/client", () => ({
  requestThroughRelay: async (target: RelayTunnelTarget) => {
    calls.targets.push(target);
    return {
      head: { status: 200, contentType: "application/json" },
      body: (async function* () {})(),
      close: () => undefined,
    };
  },
  openRecordsThroughRelay: vi.fn(),
}));
vi.mock("../account/account-api.ts", () => ({
  accountApi: (service: URL) => {
    calls.accountServices.push(service.origin);
    return { readAccountToken: async () => "a.b.c" };
  },
}));
vi.mock("../account/service-relay.ts", () => ({
  readServiceRelay: async (service: URL) => {
    calls.relayLookups.push(service.origin);
    return new URL("https://relay.example.test");
  },
}));
vi.mock("./device-key.ts", () => ({ loadOrCreateDevice: vi.fn() }));
vi.mock("./device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "Phone", kind: "phone" }),
}));
vi.mock("./environment-projection.ts", () => ({ resetEnvironmentProjectionStores: vi.fn() }));

const { relayConnection } = await import("./relay.ts");

afterEach(() => {
  calls.targets.length = 0;
  calls.relayLookups.length = 0;
  calls.accountServices.length = 0;
});

test("tunnels connect to the Relay origin from Service discovery, not the Service origin", async () => {
  const service = new URL("https://api.example.test");
  const connection = relayConnection(service, "env-1", "pin-1");

  const reply = await connection.post("/api/terminals", {}, new AbortController().signal);

  expect(reply.status).toBe(200);
  expect(calls.relayLookups).toEqual(["https://api.example.test"]);
  expect(calls.accountServices).toEqual(["https://api.example.test"]);
  expect(calls.targets.map((target) => target.relay.origin)).toEqual([
    "https://relay.example.test",
  ]);
});
