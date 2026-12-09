import type { LayoutView } from "@sigo/layout/client";
import { readLayoutEvents, type LayoutSnapshot } from "@sigo/layout/contract";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { useEffect } from "react";

import { workbenchProof, type EnvironmentClient } from "../environment/environment-api.ts";
import { useLocalProjectionStreams } from "../environment/local-projection-streams.ts";
import { layoutKey, layoutLiveKey, setLayoutPushLive } from "./layout-keys.ts";
import { mergeLayoutView } from "./layout-prediction.ts";

/** Layout stream reconnect interval: starts fast then backs off up to 10 s; query fallback polling keeps running while push is down. */
const LIVE_RETRY_MIN_MS = 500;
const LIVE_RETRY_MAX_MS = 10_000;

export function useLayoutPushAvailable(client: EnvironmentClient | undefined, coreId: string) {
  return (
    useQuery<boolean>({ queryKey: layoutLiveKey(client, coreId), queryFn: skipToken }).data === true
  );
}

async function* decodeBodyChunks(
  body: NonNullable<Response["body"]>,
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

interface WatchStreamCallbacks {
  readonly onLive: (targetCoreId: string) => void;
  readonly onSnapshot: (
    targetCoreId: string,
    snapshot: LayoutSnapshot,
    places: Record<string, string> | undefined,
    home: string | undefined,
  ) => void;
}

/**
 * Opens one `/api/layout/watch` stream and drains events until completion.
 * Returns `"unsupported"` when the environment lacks watch support (404/501 or multi-core 400)
 * so callers stop reconnecting and rely on fallback query polling.
 */
async function consumeLayoutWatchStream(
  client: EnvironmentClient,
  targets: readonly string[],
  firstTarget: string,
  signal: AbortSignal,
  callbacks: WatchStreamCallbacks,
): Promise<"unsupported" | "ended"> {
  const { proof, lease } = await workbenchProof(client, "layout-read", signal);
  const payload =
    targets.length === 1 ? { ...proof, coreId: firstTarget } : { ...proof, coreIds: targets };
  const response = await lease.api.post("/api/layout/watch", { json: payload, signal });
  // Older environment lacks this route (404) or does not support document notifications (501): fall back to query polling without reconnecting repeatedly.
  if (response.status === 404 || response.status === 501) return "unsupported";
  if (!response.ok || !response.body) throw new Error("Layout watch unavailable.");

  const targetSet = new Set(targets);
  const liveTargets = new Set<string>();
  for await (const event of readLayoutEvents(decodeBodyChunks(response.body, signal))) {
    const targetCoreId = event.coreId ?? firstTarget;
    if (!targetSet.has(targetCoreId)) continue;
    // Consider the stream live only after actually receiving a snapshot; a stream that closes right after 200 still backs off and reconnects as a failure.
    if (!liveTargets.has(targetCoreId)) {
      liveTargets.add(targetCoreId);
      callbacks.onLive(targetCoreId);
    }
    callbacks.onSnapshot(targetCoreId, event.snapshot, event.places, event.home);
  }
  return "ended";
}

/**
 * Subscribe to layout changes across multiple cores on a computer (sharing a single `/api/layout/watch` connection to protect the browser's HTTP/1.1 6-connection pool):
 * - Single core keeps `{ coreId }` payload for older Companion compatibility;
 * - Multiple cores merge into a `{ coreIds }` single stream and write back to each cache by `coreId`.
 */
export function useLayoutLiveBatch(
  client: EnvironmentClient | undefined,
  coreIds: readonly string[],
  /** False when computer is offline or machine target is disconnected: skip push and re-attach on recovery (SIGO-195 review A5). */
  enabled = true,
): void {
  const single = useLocalProjectionStreams();
  const streaming = enabled && (client?.target.via !== "local" || single);
  const queryClient = useQueryClient();
  const coreKey = Array.from(new Set(coreIds.filter(Boolean)))
    .sort()
    .join("\0");

  useEffect(() => {
    const targets = coreKey ? coreKey.split("\0") : [];
    const firstTarget = targets[0];
    if (!client || !streaming || !firstTarget || client.access?.signal.aborted) return;
    const activeClient = client;
    const primaryTarget = firstTarget;
    const setLive = (targetCoreId: string, value: boolean) => {
      setLayoutPushLive(layoutKey(activeClient, targetCoreId), value);
      if (!activeClient.access?.signal.aborted)
        queryClient.setQueryData(layoutLiveKey(activeClient, targetCoreId), value);
    };
    const setAllLive = (value: boolean) => {
      for (const targetCoreId of targets) setLive(targetCoreId, value);
    };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      controller.abort();
      clearTimeout(timer);
    };
    activeClient.access?.signal.addEventListener("abort", stop, { once: true });
    let attempt = 0;

    async function connect() {
      try {
        const result = await consumeLayoutWatchStream(
          activeClient,
          targets,
          primaryTarget,
          controller.signal,
          {
            onLive: (targetCoreId) => {
              attempt = 0;
              setLive(targetCoreId, true);
            },
            onSnapshot: (targetCoreId, snapshot, places, home) => {
              if (controller.signal.aborted) return;
              const queryKey = layoutKey(activeClient, targetCoreId);
              queryClient.setQueryData<LayoutView>(queryKey, (current) =>
                mergeLayoutView(current, {
                  ...snapshot,
                  ...(places && { places }),
                  ...(home && { home }),
                }),
              );
            },
          },
        );
        if (result === "unsupported") {
          setAllLive(false);
          return;
        }
        throw new Error("Layout stream ended.");
      } catch (error) {
        if (controller.signal.aborted) return;
        setAllLive(false);
        if (
          error instanceof HTTPError &&
          (error.response.status === 404 ||
            error.response.status === 501 ||
            (targets.length > 1 && error.response.status === 400))
        ) {
          return;
        }
      }
      const delay = Math.min(LIVE_RETRY_MIN_MS * 2 ** attempt, LIVE_RETRY_MAX_MS);
      attempt += 1;
      timer = setTimeout(() => void connect(), delay);
    }

    void connect();
    return () => {
      activeClient.access?.signal.removeEventListener("abort", stop);
      stop();
      setAllLive(false);
    };
  }, [client, coreKey, streaming, queryClient]);
}

/**
 * Subscribe to layout changes for one core on this computer (SIGO-196): receives the current snapshot first, then writes external or remote edits
 * into the layout cache immediately without waiting for polling. Automatically reconnects and catches up on disconnect; older Companion without
 * this route returns 404, and environments with the route but no document notifications return 501, both falling back to query polling.
 */
export function useLayoutLive(
  client: EnvironmentClient | undefined,
  coreId: string,
  /** False when computer is offline or machine target is disconnected: skip push and re-attach on recovery (SIGO-195 review A5). */
  enabled = true,
) {
  const single = useLocalProjectionStreams();
  const streaming = enabled && (client?.target.via !== "local" || single);
  useLayoutLiveBatch(client, coreId ? [coreId] : [], enabled);
  /** Received at least one pushed snapshot: pages use this to check whether push is truly connected (for tests and collapsed-state diagnostics). */
  const live = useLayoutPushAvailable(client, coreId);
  // Disabled cores do not report "push connected"; wait for the first snapshot before flipping true on re-enable.
  return streaming && live;
}
