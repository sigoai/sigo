import { FilesService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type { FilesChangesSnapshot, FilesWatchEvent } from "../contract.ts";
import { FilesClientError, type FilesWatchOptions } from "./files-client-types.ts";
import { mapProtoChangesSnapshot, mapProtoRpcError, mapProtoWatchEvent } from "./files-codec.ts";
import type { FilesRpcHost } from "./files-rpc-streams.ts";

// `Watch` and `WatchChanges` for `createFilesClient`. A watch lasts until its caller stops it: a lost
// connection opens the stream again, and `onReconnect` says that events were missed.

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;

/** Errors that asking again does not change. */
const FINAL: ReadonlySet<string> = new Set([
  "root_not_found",
  "remote_machine_unsupported",
  "limit_exceeded",
  "invalid_request",
  "cancelled",
]);

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

interface Frame<Event> {
  /** Undefined for the frame that says that the watch started. */
  readonly event: Event | undefined;
}

async function follow<Event>(
  host: FilesRpcHost,
  options: FilesWatchOptions | undefined,
  open: (
    rpc: DaemonRpcClient,
    operationId: string,
    signal: AbortSignal,
  ) => AsyncIterable<Frame<Event>>,
  onEvent: (event: Event) => void,
  /** The stream is open; the returned function runs when it closes. */
  onOpen: () => () => void = () => () => undefined,
): Promise<() => void> {
  if (options?.signal?.aborted) throw new FilesClientError("cancelled", "Operation cancelled.");
  const stopped = new AbortController();
  const signal = AbortSignal.any(
    [stopped.signal, host.lifetimeSignal, options?.signal].filter((one) => one !== undefined),
  );

  /** Resolves when the stream closed after it had started. */
  async function run(onStarted: () => void): Promise<void> {
    const rpc = host.start();
    const operationId = host.nextOperationId();
    const closed = new AbortController();
    const active = AbortSignal.any([signal, closed.signal]);
    const unbind = host.bindExplicitCancel(operationId, active);
    let release: (() => void) | undefined;
    try {
      for await (const { event } of open(rpc, operationId, active)) {
        if (active.aborted) break;
        if (!release) {
          release = onOpen();
          onStarted();
        }
        if (event !== undefined) onEvent(event);
      }
    } catch (error) {
      host.notifyRevokedIfApplicable(error);
      throw mapProtoRpcError(error, signal);
    } finally {
      release?.();
      closed.abort();
      unbind();
    }
    if (!release) throw new FilesClientError("disconnected", "The watch closed before it started.");
  }

  let started = false;
  let missed = false;
  async function keep(onFirst: () => void): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await run(() => {
          attempt = -1;
          if (missed) options?.onReconnect?.();
          missed = false;
          if (started) return;
          started = true;
          onFirst();
        });
      } catch (error) {
        if (signal.aborted || (error instanceof FilesClientError && FINAL.has(error.code)))
          throw error;
      }
      missed = true;
      await pause(Math.min(RETRY_MIN_MS * 2 ** Math.max(attempt, 0), RETRY_MAX_MS), signal);
      if (signal.aborted) throw new FilesClientError("cancelled", "Operation cancelled.");
    }
  }

  return new Promise((resolve, reject) => {
    keep(() => resolve(() => stopped.abort())).catch((error: unknown) => {
      if (!started) reject(error);
      else if (!signal.aborted && error instanceof FilesClientError) options?.onEnd?.(error);
    });
  });
}

export function watchRoot(
  host: FilesRpcHost,
  root: string,
  onEvent: (event: FilesWatchEvent) => void,
  options?: FilesWatchOptions,
): Promise<() => void> {
  return follow(
    host,
    options,
    async function* open(rpc, operationId, signal) {
      const request = { root, operationId, sessionId: host.sessionId };
      const stream = rpc.serverStream(FilesService.method.watch, request, {
        priority: "bulk",
        signal,
      });
      for await (const { frame } of stream)
        yield { event: frame.case === "event" ? mapProtoWatchEvent(frame.value) : undefined };
    },
    onEvent,
    () => host.addWatchingRoot(root),
  );
}

export function watchChanges(
  host: FilesRpcHost,
  root: string,
  onSnapshot: (snapshot: FilesChangesSnapshot) => void,
  options?: FilesWatchOptions,
): Promise<() => void> {
  return follow(
    host,
    options,
    async function* open(rpc, operationId, signal) {
      const request = { root, operationId, sessionId: host.sessionId };
      const stream = rpc.serverStream(FilesService.method.watchChanges, request, {
        priority: "bulk",
        signal,
      });
      for await (const { frame } of stream)
        yield {
          event: frame.case === "event" ? mapProtoChangesSnapshot(frame.value.snapshot) : undefined,
        };
    },
    onSnapshot,
  );
}
