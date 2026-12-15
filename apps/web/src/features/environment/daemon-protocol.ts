import {
  EnvironmentHelloRefused,
  EnvironmentUpdateRequired,
  requestEnvironmentHello,
} from "@sigo/environment/client";
import {
  ENVIRONMENT_HELLO_PATH,
  type EnvironmentHello,
  type EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { createLoopbackChannelCarrier, TopicUnavailable } from "@sigo/relay/channel-client";
import { LOCAL_CHANNEL_PATH } from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";

import { LocalOwnerRequired } from "./channel-port.ts";

export type DaemonProtocol = "orpc" | "proto";

/** Build-time daemon protocol switch (ADR-0072, SIGO-873): defaults to `"proto"`; `"orpc"` remains explicit opt-out until SIGO-874. */
export const DAEMON_PROTOCOL: DaemonProtocol =
  import.meta.env.VITE_SIGO_DAEMON_PROTOCOL === "orpc" ? "orpc" : "proto";

async function probeLocalChannelFailure(
  origin: URL,
  signal: AbortSignal,
  fetchFn?: typeof fetch,
): Promise<EnvironmentHelloRefused | EnvironmentUpdateRequired | undefined> {
  const probeFetch = fetchFn ?? globalThis.fetch;
  if (typeof probeFetch !== "function") return undefined;
  try {
    const response = await probeFetch(new URL(LOCAL_CHANNEL_PATH, origin), {
      method: "POST",
      credentials: "same-origin",
      signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 403) return new EnvironmentHelloRefused(403);
    if (response.status === 404) return new EnvironmentUpdateRequired("update_daemon");
  } catch {
    // Network error or abort while probing: preserve the original WebSocket error.
  }
  return undefined;
}

export function createOrpcLocalProtocolExchange(
  origin: () => string,
  fetchFn?: typeof fetch,
): (hello: EnvironmentHello, signal: AbortSignal) => Promise<unknown> {
  return (hello, signal) =>
    requestEnvironmentHello(
      // Resolve global fetch lazily so test stubs installed after module load are honored.
      fetchFn ?? globalThis.fetch,
      new URL(ENVIRONMENT_HELLO_PATH, origin()),
      hello,
      signal,
    );
}

export function createProtoLocalProtocolExchange(
  origin: () => string,
  createCarrier: (origin: URL, signal: AbortSignal) => Carrier = createLoopbackChannelCarrier,
  fetchFn?: typeof fetch,
): (hello: EnvironmentHello, signal: AbortSignal) => Promise<unknown> {
  return async (hello, signal) => {
    const { requestProtoEnvironmentHello } = await import("@sigo/environment/proto-hello");
    const target = new URL(origin());
    try {
      return await requestProtoEnvironmentHello(
        (active) => createCarrier(target, active),
        hello,
        signal,
      );
    } catch (error) {
      if (
        error instanceof EnvironmentUpdateRequired ||
        error instanceof EnvironmentHelloRefused ||
        signal.aborted
      ) {
        throw error;
      }
      if (createCarrier === createLoopbackChannelCarrier || fetchFn !== undefined) {
        const mapped = await probeLocalChannelFailure(target, signal, fetchFn);
        if (mapped) throw mapped;
      }
      throw error;
    }
  };
}

/**
 * Subscribe to the Local workbench `EnvironmentStreamService/StreamEnvironment` Protobuf stream
 * over the authenticated loopback WebSocket mux (`/api/channel/local`).
 */
export async function* openProtoLocalEnvironmentStream(
  origin: URL,
  signal: AbortSignal,
  createCarrier: (origin: URL, signal: AbortSignal) => Carrier = createLoopbackChannelCarrier,
  fetchFn?: typeof fetch,
): AsyncGenerator<EnvironmentStreamEvent, void, undefined> {
  const { openProtoEnvironmentStream, ProtoCoreUnavailableError } =
    await import("@sigo/environment/proto-hello");
  try {
    yield* openProtoEnvironmentStream((active) => createCarrier(origin, active), signal);
  } catch (error) {
    if (error instanceof ProtoCoreUnavailableError) {
      throw new TopicUnavailable();
    }
    if (error instanceof EnvironmentHelloRefused && error.status === 403) {
      throw new LocalOwnerRequired();
    }
    if (error instanceof EnvironmentUpdateRequired || signal.aborted) {
      throw error;
    }
    if (createCarrier === createLoopbackChannelCarrier || fetchFn !== undefined) {
      const mapped = await probeLocalChannelFailure(origin, signal, fetchFn);
      if (mapped instanceof EnvironmentHelloRefused && mapped.status === 403) {
        throw new LocalOwnerRequired();
      }
      if (mapped) throw mapped;
    }
    throw error;
  }
}
