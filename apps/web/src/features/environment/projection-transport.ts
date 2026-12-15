import {
  EnvironmentUpdateRequired,
  type ProjectionFailure,
  type ProjectionTransport,
} from "@sigo/environment/client";
import {
  ENVIRONMENT_STREAM_PATH,
  environmentStreamEventSchema,
  readEnvironmentStreamEvents,
  type EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { measureTopic, TopicUnavailable } from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import { offlineSnapshotMatches } from "@sigo/state";
import { HTTPError } from "ky";

import { pageOrigin } from "../account/page-location.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import { clearWebEnvironment } from "../security/access-scopes.ts";
import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import { LocalOwnerRequired } from "./channel-port.ts";
import { WebApprovalPending } from "./channel-worker-bridge.ts";
import { DAEMON_PROTOCOL, openProtoLocalEnvironmentStream } from "./daemon-protocol.ts";
import { ensureLocalProtocolReady, type EnvironmentClient } from "./environment-api.ts";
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
  events: AsyncIterable<EnvironmentStreamEvent>,
  environmentId: string,
): AsyncGenerator<EnvironmentStreamEvent> {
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
  let seed: { cursor: TopicCursor; value: unknown } | undefined;
  let persist: ReturnType<typeof webOfflineSnapshot>;
  let hydration: ReturnType<NonNullable<ProjectionTransport["loadSnapshot"]>> | undefined;

  function loadSnapshot(signal: AbortSignal) {
    if (hydration) return hydration;
    const request = (async () => {
      persist ??= webOfflineSnapshot(current().access, "environment", 512 * 1024);
      const cached = await persist?.read();
      if (!cached || signal.aborted) return undefined;
      const event = environmentStreamEventSchema.safeParse(cached.value);
      if (!event.success || event.data.kind !== "snapshot") return undefined;
      if (cached.cursor && !seed) seed = { cursor: cached.cursor, value: cached.value };
      return {
        event: { ...event.data, ...(cached.cursor && { incarnation: cached.cursor.generation }) },
        savedAt: cached.savedAt,
      };
    })();
    hydration = request;
    void request
      .finally(() => {
        if (hydration === request) hydration = undefined;
      })
      .catch(() => {});
    return request;
  }
  return {
    via,
    loadSnapshot,
    async open(signal) {
      await loadSnapshot(signal);
      signal.throwIfAborted();
      const client = current();
      async function* followEnvironment() {
        if (DAEMON_PROTOCOL === "proto" && via === "local" && !readDesktopBridge()) {
          await ensureLocalProtocolReady(signal);
          yield* openProtoLocalEnvironmentStream(new URL(pageOrigin()), signal);
          return;
        }
        if (!client.topic) {
          const response = await client.api.post(ENVIRONMENT_STREAM_PATH, {
            json: {},
            signal,
            timeout: false,
          });
          if (!response.body) throw new Error("Missing Environment projection stream.");
          yield* readEnvironmentStreamEvents(decodeChunks(response.body, signal));
          return;
        }
        let wasLive = false;
        for await (const state of client.topic({ path: ENVIRONMENT_STREAM_PATH }, signal, seed)) {
          if (!state.live) {
            if (state.unavailable) throw new TopicUnavailable();
            if (wasLive) throw new Error("Environment subscription disconnected.");
            continue;
          }
          if (!state.cursor || state.value === undefined) continue;
          const event = environmentStreamEventSchema.parse(state.value);
          if (event.kind !== "snapshot") throw new Error("Invalid Environment topic publication.");
          seed = { cursor: state.cursor, value: state.value };
          persist ??= webOfflineSnapshot(client.access, "environment", 512 * 1024);
          if (persist) {
            const exact = offlineSnapshotMatches(event, state.value);
            persist.save(event, exact ? state.cursor : undefined);
          }
          wasLive = true;
          yield { ...event, incarnation: state.cursor.generation };
        }
      }
      const events = followEnvironment();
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
      if (error instanceof TopicUnavailable) return { kind: "core_unavailable" };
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
