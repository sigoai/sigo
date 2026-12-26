import { z } from "zod";

import {
  ENVIRONMENT_HELLO_MAX_BYTES,
  environmentHelloReplySchema,
  negotiateEnvironmentProtocol,
  type EnvironmentHello,
  type EnvironmentProtocol,
  type EnvironmentUpdateAction,
} from "../protocol.ts";

export class EnvironmentUpdateRequired extends Error {
  readonly action: EnvironmentUpdateAction;
  readonly daemonVersion: string | undefined;
  /** The computer updates itself when this device asks (`requestComputerUpdate`). */
  readonly canUpdate: boolean;

  constructor(action: EnvironmentUpdateAction, daemonVersion?: string, canUpdate = false) {
    const version = daemonVersion ? ` (${daemonVersion})` : "";
    super(
      action === "update_client"
        ? `Update Sigo on this device to connect to the Computer service${version}.`
        : `Update the Computer service${version} to connect from this device.`,
    );
    this.name = "EnvironmentUpdateRequired";
    this.action = action;
    this.daemonVersion = daemonVersion;
    this.canUpdate = canUpdate;
  }
}

/**
 * How long to wait before an outdated side is asked again. A computer can be updated meanwhile, so its
 * work opens by itself then. This app cannot change while it runs.
 */
export function updateRecheckDelay(error: unknown): number | undefined {
  return error instanceof EnvironmentUpdateRequired && error.action === "update_daemon"
    ? 10_000
    : undefined;
}

export class EnvironmentHelloRefused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Could not negotiate Environment protocol (${status}).`);
    this.status = status;
  }
}

const updateNotice = z.object({
  error: z.literal("environment_update_required"),
  action: z.enum(["update_client", "update_daemon"]),
  daemonVersion: z.string().optional(),
});

/** Receives the structured update response across the Desktop main/renderer boundary. */
export async function assertEnvironmentCurrent(response: Response): Promise<void> {
  if (response.status !== 426) return;
  const result = updateNotice.safeParse(
    await response
      .clone()
      .json()
      .catch(() => undefined),
  );
  if (result.success) {
    await response.body?.cancel();
    throw new EnvironmentUpdateRequired(result.data.action, result.data.daemonVersion);
  }
}

export async function readEnvironmentHello(
  status: number,
  chunks: AsyncIterable<Uint8Array>,
): Promise<unknown> {
  if (status === 404 || status === 405) throw new EnvironmentUpdateRequired("update_daemon");
  if (status !== 200) throw new EnvironmentHelloRefused(status);
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > ENVIRONMENT_HELLO_MAX_BYTES)
      throw new Error("Environment hello response is too large.");
    text += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(text + decoder.decode()) as unknown;
}

export function acceptEnvironmentHello(
  client: EnvironmentHello,
  value: unknown,
): EnvironmentProtocol {
  const { daemon, result } = environmentHelloReplySchema.parse(value);
  const expected = negotiateEnvironmentProtocol(client, daemon);
  if (expected.kind === "incompatible") {
    if (result.kind !== expected.kind || result.action !== expected.action)
      throw new Error("Invalid Environment protocol negotiation.");
    throw new EnvironmentUpdateRequired(expected.action, daemon.appVersion);
  }
  if (
    result.kind !== "compatible" ||
    result.protocolVersion !== expected.protocolVersion ||
    result.features.length !== expected.features.length ||
    result.features.some((feature, index) => feature !== expected.features[index])
  )
    throw new Error("Invalid Environment protocol negotiation.");
  return expected;
}

type Exchange = (hello: EnvironmentHello, signal: AbortSignal) => Promise<unknown>;

export interface EnvironmentProtocolSession {
  ready(signal?: AbortSignal): Promise<EnvironmentProtocol>;
  reset(): void;
}

/** One pending hello is shared by concurrent operations. Short-lived invocations can stop waiting independently. */
export function environmentProtocolSession(
  hello: EnvironmentHello,
  exchange: Exchange,
  lifetime?: AbortSignal,
): EnvironmentProtocolSession {
  let pending: { controller: AbortController; result: Promise<EnvironmentProtocol> } | undefined;

  return {
    async ready(signal) {
      signal?.throwIfAborted();
      lifetime?.throwIfAborted();
      if (!pending) {
        const controller = new AbortController();
        const signals = [controller.signal, AbortSignal.timeout(10_000)];
        if (lifetime) signals.push(lifetime);
        const result = exchange(hello, AbortSignal.any(signals)).then((value) =>
          acceptEnvironmentHello(hello, value),
        );
        pending = { controller, result };
        void result.catch(() => {
          if (pending?.result === result) pending = undefined;
        });
      }
      if (!signal) return pending.result;
      const result = pending.result;
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        void result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      });
    },
    reset() {
      pending?.controller.abort();
      pending = undefined;
    },
  };
}

export async function requestEnvironmentHello(
  fetchFn: typeof fetch,
  endpoint: string | URL,
  hello: EnvironmentHello,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(hello),
    signal,
  });
  async function* chunks() {
    const reader = response.body?.getReader();
    if (!reader) return;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) return;
        yield result.value;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  try {
    return await readEnvironmentHello(response.status, chunks());
  } finally {
    await response.body?.cancel().catch(() => undefined);
  }
}
