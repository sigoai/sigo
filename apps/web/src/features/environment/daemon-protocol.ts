import { EnvironmentHelloRefused, EnvironmentUpdateRequired } from "@sigo/environment/client";
import type { EnvironmentHello } from "@sigo/environment/contract";
import { createLoopbackChannelCarrier } from "@sigo/relay/channel-client";
import { LOCAL_CHANNEL_PATH } from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";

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
