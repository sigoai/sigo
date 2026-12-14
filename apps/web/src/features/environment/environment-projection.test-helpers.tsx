import { accessSessionKeeper } from "@sigo/access/client";
import type { EnvironmentStreamEvent } from "@sigo/environment/contract";
import { act } from "@testing-library/react";
import ky from "ky";
import { vi } from "vitest";

import { getOrCreateDeviceKey } from "./device-key.ts";
import type { EnvironmentClient } from "./environment-api.ts";
import { useEnvironmentProjection } from "./environment-projection.ts";
import { joinRemoteEnvironment } from "./remote-access.ts";

export function makeSnapshotEvent(
  revision: number,
  generation: number,
  terminals: {
    address: string;
    name?: string | null;
    title?: string;
    state: "live" | "finished";
  }[],
): EnvironmentStreamEvent {
  return {
    kind: "snapshot",
    revision,
    generation,
    reason: "initial",
    localCore: {
      state: "connected",
      generation,
      freshness: "fresh",
      lastSyncedAt: 1_000,
    },
    machines: [],
    directory: {
      environmentId: "env-web-1",
      name: "Mac",
      freshness: "fresh",
      coreStatus: {
        state: "connected",
        generation,
        freshness: "fresh",
        lastSyncedAt: 1_000,
      },
      cores: [
        {
          coreId: "core-1",
          // oxlint-disable-next-line sigo/ui-copy -- CJK terminal name fixture preserved from the original test
          name: "默认 core",
          freshness: "fresh",
          terminals: terminals.map((t) => ({
            address: t.address,
            name: t.name ?? null,
            title: t.title ?? "",
            state: t.state,
          })),
        },
      ],
    },
  };
}

export function makeStreamResponse(
  onStart: (push: (event: EnvironmentStreamEvent) => void, close: () => void) => void,
) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onStart(
        (event) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n")),
        () => controller.close(),
      );
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

export function Probe({ client, host = true }: { client: EnvironmentClient; host?: boolean }) {
  const state = useEnvironmentProjection(client, host, true);
  const terminals = state.projection?.directory.cores[0]?.terminals ?? [];
  return (
    <div>
      <span data-testid="status">{state.status}</span>
      <span data-testid="transport">{state.transportScope}</span>
      <span data-testid="core-unavailable">{String(state.coreUnavailable)}</span>
      <span data-testid="refusal">{state.refusal ?? "none"}</span>
      <span data-testid="freshness">{state.projection?.localCore.freshness ?? "none"}</span>
      <span data-testid="recoveries">{state.recoveries}</span>
      <span data-testid="terminals">
        {terminals.map((t) => `${t.address}:${t.title}`).join(",")}
      </span>
    </div>
  );
}

export function stubRelativeRequest() {
  const NodeRequest = Request;
  vi.stubGlobal(
    "Request",
    class extends NodeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, window.location.href) : input, init);
      }
    },
  );
}

export function makeRelayClient(mockFetch: typeof fetch, id = "env-relay-1"): EnvironmentClient {
  // The mock fetch ignores the session, so every lease shares the one API.
  const api = ky.create({ retry: 0, timeout: false, fetch: mockFetch });
  const client: EnvironmentClient = {
    target: {
      via: "relay",
      service: new URL("https://relay.example.test"),
      environmentId: id,
      account: {
        relay: async () => new URL("https://relay.example.test"),
        environments: async () => [
          {
            id,
            name: "Lab Mac",
            publicKey: "pin-1",
            linkedAt: new Date(1_000),
            online: true,
            latencyMs: 12,
            lastSeenAt: new Date(1_000),
          },
        ],
        token: async () => "jwt-token",
        grant: async () => "grant-token",
        label: () => ({ name: "Chrome", kind: "browser" }),
      },
    },
    api,
    connection: {
      relay: async () => new URL("https://relay.example.test"),
      environment: async () => ({ name: "Lab Mac", publicKey: "pin-1" }),
      pin: async () => "pin-1",
      credential: async () => "jwt-token",
      grant: async () => "grant-token",
      label: () => ({ name: "Chrome", kind: "browser" }),
    },
    session: {
      keeper: accessSessionKeeper({
        join: async (signal) =>
          joinRemoteEnvironment(client, await getOrCreateDeviceKey(client.keyScope), signal),
      }),
      api: () => api,
    },
    keyScope: `device:https://relay.example.test:${id}`,
  };
  return client;
}

/**
 * Negative wait: pause briefly to verify nothing further happened. Delayed timers under load only weaken the check
 * without flaking; positive state waits always use condition-based `waitFor` rather than fixed durations.
 */
export async function idle(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
