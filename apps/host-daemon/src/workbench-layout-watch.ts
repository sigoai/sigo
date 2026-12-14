import { homedir } from "node:os";

import type { CoreSession } from "@sigo/environment/server";
import { spacePlaces, layoutWatchTargetSchema, type VersionedLayout } from "@sigo/layout/contract";
import { topicRequestSchema } from "@sigo/relay/contract";

import { streamLayoutTopic } from "./layout-topic.ts";
import type { LayoutSubscription } from "./layout-watch.ts";
import type { WorkbenchAccess, WorkbenchOptions, WorkbenchRequest } from "./workbench-contract.ts";
import { layoutEvent, reject, STREAM_HEADERS, STREAM_HIGH_WATER_BYTES } from "./workbench-http.ts";
import { projectSpaceRepositories } from "./workbench-repositories.ts";

/** NDJSON layout watch streams for one or many cores. */
/**
 * Layout stream (NDJSON, SIGO-196): emits the current snapshot first, then re-reads and emits another whenever
 * core notifies of a document change. Writes from external clients (Herdr App, rodeo), this Environment, and
 * concurrent clients all converge on the same document version; ends on session expiry, window close, or caller
 * disconnect, and clients recover from a fresh snapshot on resubscribe. Slow consumers are throttled by stream
 * backpressure, and the hub retains only the latest snapshot without queuing history per client.
 */
export async function watchLayoutStream(
  request: WorkbenchRequest,
  options: WorkbenchOptions,
  access: WorkbenchAccess,
): Promise<Response> {
  if (!access.active()) return reject(401, "session_required");
  const body = await request.json();
  if (await access.authorize("layout-read", body)) return reject(403, "invalid_proof");
  const target = layoutWatchTargetSchema.safeParse(body);
  if (!target.success) return reject(400, "invalid_request");
  if (typeof body === "object" && body !== null && "subscription" in body) {
    const topic = topicRequestSchema.safeParse(body);
    const hub = options.layoutWatches;
    if (!topic.success) return reject(400, "invalid_request");
    if (!hub) return reject(503, "layout_unavailable");
    const { repositories, coreSessions } = options;
    return streamLayoutTopic({
      hub,
      findCore: (id, signal) => coreSessions.find(id, signal),
      requested: "coreIds" in target.data ? target.data.coreIds : [target.data.coreId],
      cursor: topic.data.cursor,
      signal: request.signal,
      access,
      ...(repositories?.subscribe && {
        subscribe: (notify) => repositories.subscribe?.(notify) ?? (() => {}),
      }),
      async project(core, layout, signal) {
        const projected = repositories
          ? await projectSpaceRepositories(repositories, core, layout.value, signal)
          : undefined;
        return {
          ...layout,
          home: homedir(),
          ...(projected && {
            repositories: projected.repositories,
            places: projected.places,
            pendingRepositories: projected.pending,
          }),
        };
      },
    });
  }

  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  if (request.signal?.aborted) abort();
  else request.signal?.addEventListener("abort", abort, { once: true });
  const unwatch = access.watch(controller);
  let released = false;
  function release() {
    if (released) return;
    released = true;
    controller.abort();
    unwatch();
    request.signal?.removeEventListener("abort", abort);
  }

  if ("coreIds" in target.data) {
    return watchMultiCoreLayoutStream(
      Array.from(new Set(target.data.coreIds)),
      options,
      access,
      signal,
      release,
    );
  }

  const coreId = target.data.coreId;
  let subscription: LayoutSubscription | undefined;
  let first: VersionedLayout | undefined;
  try {
    const core = await options.coreSessions.find(coreId, signal);
    if (!core) {
      release();
      return reject(404, "core_unavailable");
    }
    if (!options.layoutWatches || !options.layoutWatches.canWatch(core, signal)) {
      release();
      return reject(501, "watch_unavailable");
    }
    subscription = await options.layoutWatches.subscribe(core, signal);
    first = (await subscription.snapshots.next()).value;
  } catch {
    subscription?.close();
    release();
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  }
  if (!first || signal.aborted || !access.active()) {
    subscription.close();
    release();
    return reject(503, "layout_unavailable");
  }

  let open = true;
  let sink!: ReadableStreamDefaultController<Uint8Array>;
  function finish(failure?: Error) {
    if (!open) return;
    open = false;
    subscription?.close();
    release();
    if (failure) sink.error(failure);
    else sink.close();
  }
  /** Look up places from the terminal cwd table only without running Git; repository projections still refresh on full reads. */
  const event = (snapshot: VersionedLayout) =>
    layoutEvent(
      snapshot,
      options.repositories
        ? spacePlaces(snapshot.value, options.repositories.cwds(coreId))
        : undefined,
    );
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller: ReadableStreamDefaultController<Uint8Array>) {
        sink = controller;
        controller.enqueue(event(first));
        signal.addEventListener("abort", () => finish(), { once: true });
      },
      async pull(controller) {
        try {
          // Each consumer reads only the latest snapshot; slow consumers are throttled by stream backpressure without queuing history in the hub.
          const next = await subscription.snapshots.next();
          if (!open) return;
          if (next.done || signal.aborted || !access.active()) return finish();
          controller.enqueue(event(next.value));
        } catch {
          finish();
        }
      },
      cancel() {
        if (!open) return;
        open = false;
        subscription?.close();
        release();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_HIGH_WATER_BYTES }),
  );
  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}

/**
 * Multiplex multiple cores onto a single `/api/layout/watch` connection (protects the browser's 6-connection
 * HTTP/1.1 pool per origin): filters to currently available cores that support push, merges them into one
 * NDJSON stream, and tags each frame with `coreId`.
 */
export async function watchMultiCoreLayoutStream(
  coreIds: readonly string[],
  options: WorkbenchOptions,
  access: WorkbenchAccess,
  signal: AbortSignal,
  release: () => void,
): Promise<Response> {
  const found: CoreSession[] = [];
  for (const coreId of coreIds) {
    try {
      const core = await options.coreSessions.find(coreId, signal);
      if (core) found.push(core);
    } catch {
      // Continue trying remaining cores if looking up one core fails.
    }
  }
  if (found.length === 0) {
    release();
    return reject(404, "core_unavailable");
  }
  const watchable = options.layoutWatches
    ? found.filter((core) => options.layoutWatches!.canWatch(core, signal))
    : [];
  if (watchable.length === 0) {
    release();
    return reject(501, "watch_unavailable");
  }

  const entries: { coreId: string; subscription: LayoutSubscription; first: VersionedLayout }[] =
    [];
  const closeAll = () => {
    for (const entry of entries) entry.subscription.close();
  };
  try {
    for (const core of watchable) {
      let subscription: LayoutSubscription | undefined;
      try {
        subscription = await options.layoutWatches!.subscribe(core, signal);
        const first = (await subscription.snapshots.next()).value;
        if (first) {
          entries.push({ coreId: core.coreId, subscription, first });
        } else {
          subscription.close();
        }
      } catch {
        subscription?.close();
      }
    }
  } catch {
    closeAll();
    release();
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  }
  if (entries.length === 0 || signal.aborted || !access.active()) {
    closeAll();
    release();
    if (!access.active()) return reject(401, "session_required");
    return reject(503, "layout_unavailable");
  }

  const eventFor = (coreId: string, snapshot: VersionedLayout) =>
    layoutEvent(
      snapshot,
      options.repositories
        ? spacePlaces(snapshot.value, options.repositories.cwds(coreId))
        : undefined,
      coreId,
    );

  let open = true;
  let remaining = entries.length;
  let sink!: ReadableStreamDefaultController<Uint8Array>;
  function finish(failure?: Error) {
    if (!open) return;
    open = false;
    closeAll();
    release();
    if (failure) sink.error(failure);
    else sink.close();
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller: ReadableStreamDefaultController<Uint8Array>) {
        sink = controller;
        for (const entry of entries) {
          controller.enqueue(eventFor(entry.coreId, entry.first));
        }
        signal.addEventListener("abort", () => finish(), { once: true });
        for (const entry of entries) {
          void (async () => {
            try {
              while (!signal.aborted) {
                const next = await entry.subscription.snapshots.next();
                if (!open || signal.aborted) return;
                if (next.done || !access.active()) return;
                controller.enqueue(eventFor(entry.coreId, next.value));
              }
            } catch {
              // Exit this pump when a single core subscription ends; close the whole stream once all end so clients reconnect.
            } finally {
              entry.subscription.close();
              remaining -= 1;
              if (remaining <= 0) finish();
            }
          })();
        }
      },
      cancel() {
        if (!open) return;
        open = false;
        closeAll();
        release();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_HIGH_WATER_BYTES }),
  );
  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}
