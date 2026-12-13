import type { RelayTunnelTarget } from "@sigo/relay/client";
import { afterEach, expect, test, vi } from "vitest";

// ADR-0040: the app reads the Relay origin from the Service's discovery document and opens every tunnel there; the
// Account JWT and pin still come from the Service (API) origin.

const calls = vi.hoisted(() => ({
  targets: [] as RelayTunnelTarget[],
  paths: [] as string[],
  helloStatus: 200,
  relayLookups: [] as string[],
  accountServices: [] as string[],
  streams: [] as { path: string; maxMessageBytes?: number; downstreamFraming?: string }[],
}));

vi.mock("@sigo/relay/client", () => ({
  requestThroughRelay: async (target: RelayTunnelTarget, request: { path: string }) => {
    calls.targets.push(target);
    calls.paths.push(request.path);
    return {
      head: {
        status: request.path === "/api/protocol/hello" ? calls.helloStatus : 200,
        contentType: "application/json",
      },
      body: (async function* () {
        if (request.path === "/api/protocol/hello") {
          yield new TextEncoder().encode(
            JSON.stringify({
              daemon: { protocolVersion: [1], appVersion: "1.0.0", features: [] },
              result: { kind: "compatible", protocolVersion: 1, features: [] },
            }),
          );
        }
      })(),
      close: () => undefined,
    };
  },
  openStreamThroughRelay: async (
    _target: RelayTunnelTarget,
    request: { path: string; maxMessageBytes?: number; downstreamFraming?: string },
  ) => {
    calls.streams.push({
      path: request.path,
      ...(request.maxMessageBytes !== undefined && { maxMessageBytes: request.maxMessageBytes }),
      ...(request.downstreamFraming !== undefined && {
        downstreamFraming: request.downstreamFraming,
      }),
    });
    return {
      head: { status: 200 },
      body: (async function* () {})(),
      send: vi.fn(),
      close: vi.fn(),
    };
  },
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
  calls.paths.length = 0;
  calls.helloStatus = 200;
  calls.relayLookups.length = 0;
  calls.accountServices.length = 0;
  calls.streams.length = 0;
});

test("tunnels connect to the Relay origin from Service discovery, not the Service origin", async () => {
  const service = new URL("https://api.example.test");
  const connection = relayConnection(service, "env-1", "pin-1");

  const reply = await connection.post("/api/terminals", {}, new AbortController().signal);

  expect(reply.status).toBe(200);
  expect(calls.relayLookups).toEqual(["https://api.example.test", "https://api.example.test"]);
  expect(calls.accountServices).toEqual(["https://api.example.test"]);
  expect(calls.targets.map((target) => target.relay.origin)).toEqual([
    "https://relay.example.test",
    "https://relay.example.test",
  ]);
  expect(calls.paths).toEqual(["/api/protocol/hello", "/api/terminals"]);
});

test("streams open the terminal records channel by default and the Chat channel message-framed", async () => {
  const connection = relayConnection(new URL("https://api.example.test"), "env-1", "pin-1");
  const signal = new AbortController().signal;

  await connection.openRecords?.("{}", signal);
  await connection.openRecords?.("{}", signal, "conversations");

  expect(calls.paths).toEqual(["/api/protocol/hello"]);
  expect(calls.streams).toEqual([
    { path: "/api/terminal/records", maxMessageBytes: 1024 * 1024 },
    {
      path: "/api/conversations/channel",
      maxMessageBytes: 1024 * 1024,
      downstreamFraming: "message",
    },
  ]);
});

test("an older Computer service gets an update action before any procedure or stream opens", async () => {
  calls.helloStatus = 404;
  const connection = relayConnection(new URL("https://api.example.test"), "env-1", "pin-1");
  const signal = AbortSignal.timeout(1000);
  await expect(connection.post("/api/terminals", {}, signal)).rejects.toMatchObject({
    name: "EnvironmentUpdateRequired",
    action: "update_daemon",
  });
  await expect(connection.openRecords?.("{}", signal)).rejects.toMatchObject({
    action: "update_daemon",
  });
  expect(calls.paths).toEqual(["/api/protocol/hello", "/api/protocol/hello"]);
  expect(calls.streams).toEqual([]);
});
