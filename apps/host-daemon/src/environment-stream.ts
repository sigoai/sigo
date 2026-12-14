import type { EnvironmentStreamEvent } from "@sigo/environment/contract";
import type {
  EnvironmentProjection,
  EnvironmentProjectionSnapshot,
} from "@sigo/environment/server";
import { diffTopicValue, topicRequestSchema } from "@sigo/relay/contract";

import { readOnChange, streamTopic, TopicReplay } from "./topic-replay.ts";
import type { WorkbenchAccess, WorkbenchRequest } from "./workbench.ts";

type ProjectionFrame = Extract<EnvironmentStreamEvent, { kind: "snapshot" }>;
const histories = new WeakMap<EnvironmentProjection, TopicReplay<ProjectionFrame>>();

const STREAM_HEADERS = {
  "Content-Type": "application/x-ndjson",
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
} as const;

const encoder = new TextEncoder();

const DEFAULT_HIGH_WATER_BYTES = 16 * 1024;
const DEFAULT_MAX_PENDING_EVENTS = 32;
const DEFAULT_HEARTBEAT_MS = 15_000;
const SESSION_CHECK_MS = 1_000;

export interface EnvironmentStreamOptions {
  /** Stream buffer high-water mark in bytes; defaults to 16 KiB. */
  highWaterBytes?: number;
  /** Collapse into a lagged marker when pending events reach this limit and resend a fresh snapshot once reading resumes (default 32). */
  maxPendingEvents?: number;
  /** Idle heartbeat interval in milliseconds; defaults to 15000. */
  heartbeatMs?: number;
}

function reject(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function encodeEvent(event: EnvironmentStreamEvent): Uint8Array {
  return encoder.encode(JSON.stringify(event) + "\n");
}

function toSnapshotEvent(
  snapshot: EnvironmentProjectionSnapshot,
  reason: "initial" | "lagged",
): Extract<EnvironmentStreamEvent, { kind: "snapshot" }> {
  return {
    kind: "snapshot",
    revision: snapshot.revision,
    generation: snapshot.generation,
    reason,
    directory: snapshot.directory,
    localCore: snapshot.localCore,
    machines: [...snapshot.machines],
  };
}

/**
 * Unified Environment projection stream endpoint (`POST /api/environment/stream`, NDJSON):
 * - Supports Local owner and Trusted device (reuses Access `directory` proof + `watchAccessSession` to terminate immediately on revocation).
 * - Sends a full snapshot with `revision` / `generation` as the first frame, followed by ordered `delta` / `status` / `heartbeat` events.
 * - Collapses intermediate deltas when the consumer lags and sends a fresh `snapshot` (`reason: "lagged"`) once reading resumes to converge.
 */
export async function handleEnvironmentStream(
  request: WorkbenchRequest,
  projection: EnvironmentProjection | undefined,
  access: WorkbenchAccess,
  options: EnvironmentStreamOptions = {},
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  const authError = await access.authorize("directory", body);
  if (authError) return reject(authError === "invalid_request" ? 400 : 403, authError);
  if (!projection) return reject(503, "core_unavailable");

  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  if (request.signal?.aborted) abort();
  else request.signal?.addEventListener("abort", abort, { once: true });
  const unwatch = access.watch(controller);

  let initial: EnvironmentProjectionSnapshot | undefined;
  try {
    initial = await projection.ensureReady(signal);
  } catch {
    // If core was previously connected and is reconnecting, return a snapshot with reconnecting state so the client can display it and wait for recovery;
    // return 503 / 401 if never connected or if the request was aborted.
    initial = projection.getSnapshot();
    if (!initial || signal.aborted || !access.active()) {
      unwatch();
      request.signal?.removeEventListener("abort", abort);
      if (!access.active()) return reject(401, "session_required");
      return reject(503, "core_unavailable");
    }
  }

  if (signal.aborted || !access.active()) {
    unwatch();
    request.signal?.removeEventListener("abort", abort);
    return reject(401, "session_required");
  }

  if (typeof body === "object" && body !== null && "subscription" in body) {
    unwatch();
    request.signal?.removeEventListener("abort", abort);
    const topic = topicRequestSchema.safeParse(body);
    if (!topic.success) return reject(400, "invalid_request");
    const history = histories.get(projection) ?? new TopicReplay<ProjectionFrame>();
    histories.set(projection, history);
    return streamTopic({
      source: {
        open: (topicSignal) =>
          readOnChange(
            topicSignal,
            async () => {
              const current = projection.getSnapshot();
              if (!current) throw new Error("Environment projection unavailable.");
              return toSnapshotEvent(current, "initial");
            },
            (notify) => projection.subscribeStream(notify),
          ),
      },
      replay: history,
      cursor: topic.data.cursor,
      signal: request.signal,
      access,
      snapshot: (event) => ({ value: event }),
      diff: diffTopicValue,
    });
  }

  const highWaterBytes = options.highWaterBytes ?? DEFAULT_HIGH_WATER_BYTES;
  const maxPendingEvents = options.maxPendingEvents ?? DEFAULT_MAX_PENDING_EVENTS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  let open = true;
  let lastSentRevision = initial.revision;
  let lastSentGeneration = initial.generation;
  const pendingQueue: EnvironmentStreamEvent[] = [];
  let needsLagSnapshot = false;
  let unsubscribe: (() => void) | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let sessionTimer: ReturnType<typeof setInterval> | undefined;
  let pullHandler: (() => void) | undefined;

  function release() {
    unsubscribe?.();
    unsubscribe = undefined;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    if (sessionTimer) {
      clearInterval(sessionTimer);
      sessionTimer = undefined;
    }
    unwatch();
    request.signal?.removeEventListener("abort", abort);
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        function finish() {
          if (!open) return;
          open = false;
          pendingQueue.length = 0;
          release();
          try {
            sink.close();
          } catch {
            // Ignore if the stream is already closed or canceled.
          }
        }

        function writeNow(event: EnvironmentStreamEvent): void {
          if (!open || signal.aborted) return;
          sink.enqueue(encodeEvent(event));
          lastSentRevision = event.revision;
          lastSentGeneration = event.generation;
        }

        function flush(): void {
          if (!open || signal.aborted) return;
          if (!access.active()) {
            controller.abort();
            return;
          }
          if (needsLagSnapshot) {
            if ((sink.desiredSize ?? 0) <= 0) return;
            needsLagSnapshot = false;
            pendingQueue.length = 0;
            const latest = projection!.getSnapshot();
            if (
              latest &&
              (latest.generation > lastSentGeneration || latest.revision > lastSentRevision)
            ) {
              writeNow(toSnapshotEvent(latest, "lagged"));
            }
            return;
          }
          while (pendingQueue.length > 0 && (sink.desiredSize ?? 0) > 0) {
            const next = pendingQueue.shift();
            if (!next) break;
            if (
              next.generation < lastSentGeneration ||
              (next.generation === lastSentGeneration && next.revision <= lastSentRevision)
            ) {
              continue;
            }
            writeNow(next);
          }
        }

        // Send versioned full snapshot as the first frame.
        writeNow(toSnapshotEvent(initial, "initial"));

        unsubscribe = projection.subscribeStream((event) => {
          if (!open || signal.aborted) return;
          if (!access.active()) {
            controller.abort();
            return;
          }
          if (
            event.generation < lastSentGeneration ||
            (event.generation === lastSentGeneration && event.revision <= lastSentRevision)
          ) {
            return;
          }

          // Send immediately if the consumer is keeping up and there is no lag backlog.
          if (!needsLagSnapshot && pendingQueue.length === 0 && (sink.desiredSize ?? 0) > 0) {
            writeNow(event);
            return;
          }

          // Consumer backpressure: if the incoming event is already a snapshot, replace the backlog; otherwise accumulate up to the limit before collapsing into a lagged snapshot.
          if (event.kind === "snapshot") {
            needsLagSnapshot = false;
            pendingQueue.length = 0;
            pendingQueue.push(event);
            return;
          }
          if (needsLagSnapshot) return;
          if (pendingQueue.length >= maxPendingEvents) {
            needsLagSnapshot = true;
            pendingQueue.length = 0;
            return;
          }
          pendingQueue.push(event);
        });

        if (heartbeatMs > 0) {
          heartbeatTimer = setInterval(() => {
            if (!open || signal.aborted) return;
            if (!access.active()) {
              controller.abort();
              return;
            }
            if (!needsLagSnapshot && pendingQueue.length === 0 && (sink.desiredSize ?? 0) > 0) {
              sink.enqueue(
                encodeEvent({
                  kind: "heartbeat",
                  revision: lastSentRevision,
                  generation: lastSentGeneration,
                  at: Date.now(),
                }),
              );
            }
          }, heartbeatMs);
        }

        sessionTimer = setInterval(() => {
          if (!access.active()) controller.abort();
        }, SESSION_CHECK_MS);

        if (signal.aborted) finish();
        else signal.addEventListener("abort", finish, { once: true });

        // Store flush for the pull callback.
        pullHandler = () => flush();
      },
      pull() {
        pullHandler?.();
      },
      cancel() {
        if (!open) return;
        open = false;
        pendingQueue.length = 0;
        release();
        controller.abort();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: highWaterBytes }),
  );

  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}
