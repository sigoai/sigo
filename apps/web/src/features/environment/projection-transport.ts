import {
  EnvironmentUpdateRequired,
  type ProjectionFailure,
  type ProjectionTransport,
} from "@sigo/environment/client";
import { ENVIRONMENT_STREAM_PATH, readEnvironmentStreamEvents } from "@sigo/environment/contract";
import { measureTopic } from "@sigo/relay/channel-client";
import { HTTPError } from "ky";

import { clearWebEnvironment } from "../security/access-scopes.ts";
import { LocalOwnerRequired } from "./channel-port.ts";
import { WebApprovalPending } from "./channel-worker-bridge.ts";
import type { EnvironmentClient } from "./environment-api.ts";
import { RemoteAccessRefused, remoteRefusal } from "./remote-access.ts";

async function* decodeChunks(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  signal: AbortSignal,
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
  }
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
      const client = current();
      const response = await client.api.post(ENVIRONMENT_STREAM_PATH, {
        json: {},
        signal,
        timeout: false,
      });
      if (!response.body) throw new Error("Missing Environment projection stream.");
      const events = readEnvironmentStreamEvents(decodeChunks(response.body, signal));
      if ((import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") && via === "relay")
        return timedProjection(events, client.target.environmentId);
      return events;
    },
    async classify(error): Promise<ProjectionFailure> {
      const refusal = remoteRefusal(error);
      if (refusal) return { kind: "refused", reason: refusal };
      if (error instanceof EnvironmentUpdateRequired) return { kind: "update_required" };
      if (error instanceof LocalOwnerRequired) return { kind: "unauthorized" };
      if (error instanceof WebApprovalPending) {
        const environment = await current().connection?.environment();
        if (environment)
          return {
            kind: "approval",
            approval: { waiting: error.review, environmentName: environment.name },
          };
      }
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
        )
          return { kind: "core_unavailable" };
      }
      return { kind: "transport" };
    },
    async pollApproval(signal, approval) {
      signal.throwIfAborted();
      const channel = await current().channel();
      signal.throwIfAborted();
      const { review, refusal, state } = channel.approvalStatus();
      if (refusal === "approval_denied") return { state: "denied" };
      if (refusal) throw new RemoteAccessRefused(refusal);
      if (state.status === "live") return { state: "approved" };
      if (state.status === "update-required") throw new EnvironmentUpdateRequired("update_daemon");
      if (review && review.code === approval.waiting.code && review.expiresAt > Date.now())
        return { state: "pending", expiresAt: review.expiresAt };
      return { state: "expired" };
    },
    onRefused(reason) {
      const client = current();
      if (client.access) void clearWebEnvironment(client.access, new RemoteAccessRefused(reason));
    },
  };
}
