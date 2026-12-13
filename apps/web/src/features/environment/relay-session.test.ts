import type { RelayTunnelResponse, RelayTunnelTarget } from "@sigo/relay/client";
import type { TunnelRequest } from "@sigo/relay/contract";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { environmentClient, type EnvironmentClient } from "./environment-api.ts";
import { relayRecordsOffer } from "./relay-records.ts";
import { readRemoteEnvironment } from "./use-environment.ts";

// Cold start on Web (SIGO-306): the directory read, the Inbox stream, and the terminal data channel each discover
// the missing AccessSession at once. Environment challenges bind to the session that issued them, so a proof must be
// presented on that same session even if another flow rotates the session in between, and concurrent joins must
// coalesce so a later join does not strand proofs signed under the first one.

vi.mock("./device-key.ts", () => {
  const publicKey = { kty: "EC" as const, crv: "P-256" as const, x: "x", y: "y" };
  const pair = {} as CryptoKeyPair;
  return {
    getOrCreateDeviceKey: async () => pair,
    loadDeviceKey: async () => pair,
    devicePublicKey: async () => publicKey,
    signChallenge: async (_key: CryptoKeyPair, _purpose: string, challenge: string) => ({
      challenge,
      key: publicKey,
      signature: "A".repeat(86),
    }),
  };
});

const relay = vi.hoisted(() => ({
  request: undefined as
    | ((request: TunnelRequest, signal: AbortSignal) => Promise<RelayTunnelResponse>)
    | undefined,
  targets: [] as RelayTunnelTarget[],
}));

vi.mock("@sigo/relay/client", () => ({
  requestThroughRelay: (target: RelayTunnelTarget, request: TunnelRequest, signal: AbortSignal) => {
    if (!relay.request) throw new Error("Relay stub is not installed.");
    relay.targets.push(target);
    return relay.request(request, signal);
  },
}));

const SERVICE = new URL("https://api.example.test");
const RELAY = new URL("https://relay.example.test");

let tokens = 0;
function token() {
  tokens += 1;
  return String(tokens).padStart(43, "a");
}

/** Yield a few macrotasks to simulate Relay round trips and interleave concurrent requests. */
async function hop(times = 1) {
  for (let index = 0; index < times; index += 1)
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

const directory = {
  environmentId: "env-306",
  name: "Lab Mac",
  freshness: "fresh",
  coreStatus: { state: "connected", generation: 1, freshness: "fresh", lastSyncedAt: 1_000 },
  cores: [],
};

/**
 * Environment stub following Host daemon's rules: challenges bind to the issuing session and are single use; every
 * `/api/connect` creates a new session while older sessions stay valid.
 */
function fakeEnvironment(afterChallenge?: (purpose: string) => Promise<void>) {
  const sessions = new Set<string>();
  const challenges = new Map<string, { purpose: string; session: string | null }>();
  const rejected: string[] = [];
  let connects = 0;

  function reply(status: number, body: object, session?: string | null): RelayTunnelResponse {
    return {
      head: {
        status,
        contentType: "application/json",
        ...(session !== undefined && { session }),
      },
      body: (async function* () {
        yield new TextEncoder().encode(JSON.stringify(body));
      })(),
      close() {},
    };
  }

  function consume(body: unknown, purpose: string, session: string | null) {
    const challenge =
      typeof body === "object" &&
      body !== null &&
      "challenge" in body &&
      typeof body.challenge === "string" &&
      body.challenge;
    const issued = challenge && challenges.get(challenge);
    if (challenge) challenges.delete(challenge);
    return Boolean(issued && issued.purpose === purpose && issued.session === session);
  }

  async function request({ path, body: text, session }: TunnelRequest) {
    await hop();
    const body: unknown = JSON.parse(text);
    if (path === "/api/protocol/hello")
      return reply(200, {
        daemon: { protocolVersion: [1], appVersion: "1.0.0", features: [] },
        result: { kind: "compatible", protocolVersion: 1, features: [] },
      });
    if (path === "/api/challenge") {
      const { purpose } = body as { purpose: string };
      if (purpose !== "connect" && !(session && sessions.has(session)))
        return reply(401, { error: "session_required" });
      const challenge = token();
      challenges.set(challenge, { purpose, session: purpose === "connect" ? null : session });
      await afterChallenge?.(purpose);
      return reply(200, { challenge });
    }
    if (path === "/api/connect") {
      connects += 1;
      await hop(2);
      if (!consume(body, "connect", null)) return reply(401, { error: "invalid_proof" });
      const created = token();
      sessions.add(created);
      return reply(200, {}, created);
    }
    if (path === "/api/terminals") {
      if (!(session && sessions.has(session)) || !consume(body, "directory", session)) {
        rejected.push(path);
        return reply(401, { error: "invalid_proof" });
      }
      return reply(200, directory);
    }
    return reply(404, { error: "not_found" });
  }

  /** The data channel handshake the worker performs with an offer (Host daemon answers 403 -> Relay 502 on mismatch). */
  function openRecords(offer: { session: string | null; proof: string }) {
    const accepted =
      offer.session !== null &&
      sessions.has(offer.session) &&
      consume(JSON.parse(offer.proof), "observe", offer.session);
    if (!accepted) rejected.push("records");
    return accepted;
  }

  return { request, openRecords, rejected, connects: () => connects };
}

function relayClient(): EnvironmentClient {
  const environmentId = `env-306-${token().slice(-6)}`;
  return environmentClient({
    via: "relay",
    service: SERVICE,
    environmentId,
    account: {
      relay: async () => RELAY,
      environments: async () => [
        {
          id: environmentId,
          name: "Lab Mac",
          publicKey: "pin-306",
          linkedAt: new Date(1_000),
          online: true,
          latencyMs: 12,
          lastSeenAt: new Date(1_000),
        },
      ],
      token: async () => "jwt-token",
      grant: async () => {
        throw new Error("A Trusted device never asks for a grant.");
      },
      label: () => ({ name: "Chrome", kind: "browser" }),
    },
  });
}

beforeEach(() => {
  const NodeRequest = Request;
  vi.stubGlobal(
    "Request",
    class extends NodeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, window.location.href) : input, init);
      }
    },
  );
  sessionStorage.clear();
});

afterEach(() => {
  relay.request = undefined;
  relay.targets = [];
  vi.unstubAllGlobals();
});

describe("Web relay origin (ADR-0040)", () => {
  test("API tunnels and the data channel offer use the discovered Relay origin, not the Service origin", async () => {
    const environment = fakeEnvironment();
    relay.request = environment.request;
    const client = relayClient();

    const [read, offer] = await Promise.all([
      readRemoteEnvironment(client, "terminals", new AbortController().signal),
      relayRecordsOffer(client),
    ]);

    expect(read.kind).toBe("directory");
    expect(relay.targets.length).toBeGreaterThan(0);
    expect(relay.targets.map((target) => target.relay.origin)).toEqual(
      relay.targets.map(() => "https://relay.example.test"),
    );
    expect(offer.relay).toBe("https://relay.example.test/");
  });
});

describe("Web relay session lease", () => {
  test("cold start: directory read and data channel join once and both succeed", async () => {
    const environment = fakeEnvironment();
    relay.request = environment.request;
    const client = relayClient();
    const signal = new AbortController().signal;

    const [read, offer] = await Promise.all([
      readRemoteEnvironment(client, "terminals", signal),
      relayRecordsOffer(client),
    ]);

    expect(read.kind).toBe("directory");
    expect(environment.openRecords(offer)).toBe(true);
    expect(environment.rejected).toEqual([]);
    expect(environment.connects()).toBe(1);
  });

  test("a proof is presented on the session that issued its challenge after another join rotates it", async () => {
    let rotate: (() => Promise<unknown>) | undefined;
    const environment = fakeEnvironment(async (purpose) => {
      // After the data channel obtains its observe challenge and before it presents the proof, another flow
      // (for example "Reconnect") joins again and rotates the session.
      if (purpose === "observe") await rotate?.();
    });
    relay.request = environment.request;
    const client = relayClient();
    const signal = new AbortController().signal;
    expect((await readRemoteEnvironment(client, "terminals", signal)).kind).toBe("directory");
    rotate = async () => {
      rotate = undefined;
      // A rejected request whose session is still current forces a fresh join.
      sessionStorage.clear();
      await readRemoteEnvironment(client, "terminals", signal);
    };

    const offer = await relayRecordsOffer(client);

    expect(environment.openRecords(offer)).toBe(true);
    expect(environment.rejected).toEqual([]);
    expect(environment.connects()).toBe(2);
  });
});
