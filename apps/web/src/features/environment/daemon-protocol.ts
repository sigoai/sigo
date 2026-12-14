import { requestEnvironmentHello } from "@sigo/environment/client";
import { ENVIRONMENT_HELLO_PATH, type EnvironmentHello } from "@sigo/environment/contract";
import { createLoopbackChannelCarrier } from "@sigo/relay/channel-client";
import type { Carrier } from "@sigo/secure-channel";

export type DaemonProtocol = "orpc" | "proto";

/** Build-time daemon protocol switch (ADR-0072, SIGO-823): defaults to `"orpc"`. */
export const DAEMON_PROTOCOL: DaemonProtocol =
  import.meta.env.VITE_SIGO_DAEMON_PROTOCOL === "proto" ? "proto" : "orpc";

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
): (hello: EnvironmentHello, signal: AbortSignal) => Promise<unknown> {
  return async (hello, signal) => {
    const { requestProtoEnvironmentHello } = await import("@sigo/environment/proto-hello");
    return requestProtoEnvironmentHello(
      (active) => createCarrier(new URL(origin()), active),
      hello,
      signal,
    );
  };
}
