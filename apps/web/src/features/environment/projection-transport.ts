import {
  EnvironmentHelloRefused,
  type EnvironmentApproval,
  type ProjectionFailure,
  type ProjectionTransport,
} from "@sigo/environment/client";
import { ENVIRONMENT_STREAM_PATH, readEnvironmentStreamEvents } from "@sigo/environment/contract";
import { measureTopic } from "@sigo/relay/client";
import { HTTPError } from "ky";

import { clearWebEnvironment } from "../security/access-scopes.ts";
import { getOrCreateDeviceKey } from "./device-key.ts";
import { proveDevice } from "./device-proof.ts";
import {
  joinSession,
  leaseSession,
  type EnvironmentClient,
  type EnvironmentLease,
} from "./environment-api.ts";
import {
  clearWaitingApproval,
  loadWaitingApproval,
  readApprovalStatus,
  RemoteAccessRefused,
  remoteRefusal,
  type WaitingApproval,
} from "./remote-access.ts";

class RejectedProjectionSession extends Error {
  readonly lease: EnvironmentLease;

  constructor(lease: EnvironmentLease, cause: HTTPError) {
    super(cause.message, { cause });
    this.lease = lease;
  }
}

async function* decodeChunks(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  signal: AbortSignal,
  resetProtocol?: () => void,
): AsyncGenerator<string> {
  const reader = body.pipeThrough(new TextDecoderStream(), { signal }).getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    if (!signal.aborted) resetProtocol?.();
  }
}

async function pollApproval(client: EnvironmentClient, signal: AbortSignal) {
  if (client.target.via !== "relay") return undefined;
  try {
    const status = await readApprovalStatus(client, signal);
    if (status.state === "approved" || status.state === "expired")
      clearWaitingApproval(client.target);
    return status;
  } catch (error) {
    if (!(error instanceof HTTPError) || error.response.status !== 401) throw error;
    clearWaitingApproval(client.target);
    return undefined;
  }
}

async function namedApproval(
  client: EnvironmentClient,
  waiting: WaitingApproval,
): Promise<EnvironmentApproval> {
  if (!client.connection) throw new Error("Missing remote environment connection.");
  return { waiting, environmentName: (await client.connection.environment()).name };
}

async function renewSession(lease: EnvironmentLease, signal: AbortSignal) {
  const { client } = lease;
  if (client.target.via !== "relay") throw new Error("Missing remote environment connection.");
  const pending = loadWaitingApproval(client.target);
  if (pending) {
    const status = await pollApproval(client, signal);
    if (status?.state === "approved") return { kind: "joined" } as const;
    if (status?.state === "pending") {
      return {
        kind: "approval",
        approval: await namedApproval(client, { ...pending, expiresAt: status.expiresAt }),
      } as const;
    }
    // Keep a denied record across refreshes so the tab can still display the denial.
    if (status?.state === "denied") return { kind: "refused", reason: "approval_denied" } as const;
  }
  const waiting = await joinSession(client, signal, lease);
  return waiting
    ? ({ kind: "approval", approval: await namedApproval(client, waiting) } as const)
    : ({ kind: "joined" } as const);
}

async function* timedProjection(
  events: ReturnType<typeof readEnvironmentStreamEvents>,
  environmentId: string,
): ReturnType<typeof readEnvironmentStreamEvents> {
  const timing = measureTopic(environmentId, "environment");
  for await (const event of events) {
    if (event.kind === "snapshot") timing.snapshot();
    if (
      (event.kind === "snapshot" && event.localCore.freshness === "fresh") ||
      ((event.kind === "status" || event.kind === "delta") && event.freshness === "fresh")
    )
      timing.live();
    yield event;
  }
}

export function webProjectionTransport(
  via: EnvironmentClient["target"]["via"],
  current: () => EnvironmentClient,
): ProjectionTransport {
  return {
    via,
    async open(signal) {
      // Directory challenge and stream share a pinned session so a rejected request does not rejoin after another client has replaced it.
      const client = current();
      const lease = leaseSession(client);
      try {
        const proof =
          via === "relay"
            ? await proveDevice(
                lease,
                "directory",
                await getOrCreateDeviceKey(client.keyScope),
                signal,
              )
            : {};
        const response = await lease.api.post(ENVIRONMENT_STREAM_PATH, {
          json: proof,
          signal,
          timeout: false,
        });
        if (!response.body) throw new Error("Missing environment projection stream body.");
        const events = readEnvironmentStreamEvents(
          decodeChunks(response.body, signal, client.resetProtocol),
        );
        if (
          (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") &&
          client.target.via === "relay"
        )
          return timedProjection(events, client.target.environmentId);
        return events;
      } catch (error) {
        if (via === "relay" && error instanceof HTTPError && error.response.status === 401) {
          throw new RejectedProjectionSession(lease, error);
        }
        throw error;
      }
    },
    async classify(error): Promise<ProjectionFailure> {
      const refusal = remoteRefusal(error);
      if (refusal) return { kind: "refused", reason: refusal };
      if (error instanceof RejectedProjectionSession) {
        return { kind: "unauthorized", renew: (signal) => renewSession(error.lease, signal) };
      }
      if (
        error instanceof EnvironmentHelloRefused &&
        (error.status === 401 || error.status === 403)
      )
        return { kind: "unauthorized" };
      if (!(error instanceof HTTPError)) return { kind: "transport" };
      const status = error.response.status;
      if (status === 401 || status === 403) return { kind: "unauthorized" };
      if (status === 503) {
        const body: unknown = await error.response
          .clone()
          .json()
          .catch(() => undefined);
        if (
          body &&
          typeof body === "object" &&
          "error" in body &&
          body.error === "core_unavailable"
        ) {
          return { kind: "core_unavailable" };
        }
      }
      return { kind: "transport" };
    },
    pollApproval: (signal) => pollApproval(current(), signal),
    onRefused(reason) {
      const client = current();
      if (client.access) void clearWebEnvironment(client.access, new RemoteAccessRefused(reason));
    },
  };
}
