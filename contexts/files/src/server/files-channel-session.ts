import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  FILES_TOPIC_VERSION,
  FILES_CHUNK_BYTES,
  FILES_MAX_ACTIVE_CHANGES,
  FILES_MAX_ACTIVE_WATCHES,
  FILES_MAX_CONCURRENT_OPS,
  FilesFrameError,
  MAX_FILES_FRAME_BYTES,
  type FilesChangesWatchRequest,
  type FilesChannelEndReason,
  type FilesRequestHeader,
  type FilesResponseHeader,
  type FilesWatchRequest,
} from "../contract.ts";
import type { FilesAgentWriteTracker } from "./files-agent-write-tracker.ts";
import type { FilesChangesTracker } from "./files-changes-tracker.ts";
import type { FilesPathIndex } from "./files-path-index.ts";
import type { FilesReader } from "./files-reader.ts";
import type {
  FilesReplayStreams,
  FilesReplaySubscription,
  FilesSubscription,
} from "./files-replay.ts";
import type { FilesWatcher } from "./local-worktree-watcher.ts";
import type { RemoteFilesPoller } from "./remote-worktree-poller.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Transport-agnostic server session for one Files channel connection (ADR-0038, SIGO-420):
// multiplexes up to 8 concurrent requests, enforces cancellation, maps domain errors to stable
// response frames, and closes cleanly on protocol errors, revocation, or shutdown.

const MAX_BACKLOG_BYTES = 16 * 1024 * 1024;
const HIGH_WATER_BYTES = 256 * 1024;

export interface FilesChannelTransport {
  /** Send an encoded binary frame and return current pending writable bytes. */
  send(bytes: Uint8Array): number;
  /** Resolves when pending bytes drain (or connection closes). */
  drained(): Promise<void>;
  /** Close the underlying transport after the final `end` frame is sent. */
  close(reason: FilesChannelEndReason): void;
}

export interface FilesChannelSessionOptions {
  readonly reader: FilesReader;
  readonly replay?:
    | { streams: FilesReplayStreams; scope: string; retainOnInterruption?: () => boolean }
    | undefined;
  readonly watcher?: FilesWatcher | undefined;
  readonly changesTracker?: FilesChangesTracker | undefined;
  readonly remotePoller?: RemoteFilesPoller | undefined;
  readonly pathIndex?: FilesPathIndex | undefined;
  readonly agentWriteTracker?: FilesAgentWriteTracker | undefined;
  readonly transport: FilesChannelTransport;
  readonly maxConcurrentOps?: number | undefined;
  readonly maxActiveWatches?: number | undefined;
  readonly maxActiveChanges?: number | undefined;
  readonly onClose?: (() => void) | undefined;
}

export interface FilesChannelSession {
  start(): void;
  receive(bytes: Uint8Array): void;
  end(reason: FilesChannelEndReason): void;
  close(): void;
}

export function createFilesChannelSession(
  options: FilesChannelSessionOptions,
): FilesChannelSession {
  const maxConcurrentOps = options.maxConcurrentOps ?? FILES_MAX_CONCURRENT_OPS;
  const maxActiveWatches = options.maxActiveWatches ?? FILES_MAX_ACTIVE_WATCHES;
  const maxActiveChanges = options.maxActiveChanges ?? FILES_MAX_ACTIVE_CHANGES;
  const activeOps = new Map<number, AbortController>();
  const activeWatches = new Map<
    number,
    { readonly abort: AbortController; unsubscribe: (() => void) | undefined }
  >();
  const activeChanges = new Map<
    number,
    { readonly abort: AbortController; readonly unsubscribe: () => void }
  >();
  const resumable = new Map<number, FilesReplaySubscription>();
  const openPaths = new Map<string, readonly string[]>();
  const sessionClientId = Symbol("files-channel-session");
  let clientVisible = true;
  let ended = false;

  function sendFrame(header: FilesResponseHeader, payload?: Uint8Array): number {
    if (ended) return 0;
    const bytes = encodeFilesFrame(header, payload);
    const pending = options.transport.send(bytes);
    if (pending > MAX_BACKLOG_BYTES) {
      finish("backlog");
    }
    return pending;
  }

  function finish(reason: FilesChannelEndReason | undefined): void {
    if (ended) return;
    ended = true;
    for (const controller of activeOps.values()) {
      controller.abort();
    }
    activeOps.clear();
    for (const watch of activeWatches.values()) {
      watch.abort.abort();
      watch.unsubscribe?.();
    }
    activeWatches.clear();
    for (const changes of activeChanges.values()) {
      changes.abort.abort();
      changes.unsubscribe();
    }
    activeChanges.clear();
    for (const stream of resumable.values())
      stream.release(
        reason === undefined ||
          reason === "backlog" ||
          (reason === "session_ended" && options.replay?.retainOnInterruption?.() === true),
      );
    resumable.clear();
    options.remotePoller?.detachClient(sessionClientId);
    options.onClose?.();
    if (reason) {
      try {
        options.transport.send(encodeFilesFrame({ id: 0, op: "end", reason }));
      } catch {
        // Transport already closed; proceed to close callback.
      }
      options.transport.close(reason);
    }
  }

  function startResumable(request: FilesSubscription): boolean {
    const replay = options.replay;
    if (!request.resume || !replay || !options.reader.getRoot(request.root)) return false;
    const watches = request.op === "watch" ? activeWatches.size : activeChanges.size;
    const max = request.op === "watch" ? maxActiveWatches : maxActiveChanges;
    // The resumable wrapper has the same per-channel resource ceiling as a conventional subscription.
    const inUse = [...resumable.values()].filter((entry) => entry.op === request.op).length;
    if (watches + inUse >= max) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "limit_exceeded",
        message: "Too many active Files subscriptions.",
      });
      return true;
    }
    const attached = replay.streams.open(
      replay.scope,
      request,
      (frame) => {
        if (frame.op === "error")
          queueMicrotask(() => {
            const stream = resumable.get(request.id);
            if (stream !== attached) return;
            resumable.delete(request.id);
            stream.release(false);
          });
        return sendFrame(frame);
      },
      (transport) =>
        createFilesChannelSession({ ...options, replay: undefined, onClose: undefined, transport }),
    );
    if (ended) attached.release(false);
    else {
      resumable.set(request.id, attached);
      attached.setControl({ id: 0, op: "visibility", visible: clientVisible });
      const paths = openPaths.get(request.root);
      if (paths) attached.setControl({ id: 0, op: "open_files", root: request.root, paths });
    }
    return true;
  }

  async function startWatch(request: FilesWatchRequest): Promise<void> {
    if (
      activeWatches.size + [...resumable.values()].filter((entry) => entry.op === "watch").length >=
      maxActiveWatches
    ) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "limit_exceeded",
        message: "Too many active Files watch subscriptions.",
      });
      return;
    }
    const managed = options.reader.getRoot(request.root);
    if (!managed) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "root_not_found",
        message: "Unknown Files root handle.",
      });
      return;
    }

    if (managed.resolved.isRemoteMachine) {
      if (!options.remotePoller) {
        sendFrame({
          id: request.id,
          op: "error",
          code: "remote_machine_unsupported",
          message: "Not available on remote machines",
        });
        return;
      }
      const abort = new AbortController();
      let watchSeq = 0;
      const nextWatchSeq = (): number => {
        watchSeq += 1;
        return watchSeq;
      };
      const sub = options.remotePoller.watch(
        sessionClientId,
        managed,
        (notice) => {
          if (ended || !activeWatches.has(request.id)) return;
          const scopedPath = managed.scopedFilePath;
          const files =
            scopedPath !== undefined
              ? notice.files.filter((item) => item.path === scopedPath)
              : notice.files;
          const dirs = scopedPath !== undefined ? [] : notice.dirs;
          if (scopedPath !== undefined && files.length === 0 && !notice.overflow) return;
          sendFrame({
            id: request.id,
            op: "watch.event",
            root: request.root,
            seq: nextWatchSeq(),
            dirs,
            files,
            gitMetaChanged: scopedPath !== undefined ? false : notice.gitMetaChanged,
            changesChanged: scopedPath !== undefined ? false : notice.changesChanged,
            ...(scopedPath === undefined && notice.branch !== undefined
              ? { branch: notice.branch }
              : {}),
            ...(notice.overflow ? { overflow: true } : {}),
          });
        },
        clientVisible,
        abort.signal,
      );
      const agentSub = options.agentWriteTracker?.observe(
        managed,
        (agentWrites) => {
          if (ended || !activeWatches.has(request.id)) return;
          sendFrame({
            id: request.id,
            op: "watch.event",
            root: request.root,
            seq: nextWatchSeq(),
            dirs: [],
            files: [],
            gitMetaChanged: false,
            changesChanged: false,
            agentWrites,
          });
        },
        abort.signal,
      );
      activeWatches.set(request.id, {
        abort,
        unsubscribe: () => {
          sub.unsubscribe();
          agentSub?.unsubscribe();
        },
      });
      sendFrame({ id: request.id, op: "watch.ok", root: request.root });
      const initialWrites = options.agentWriteTracker?.getActiveWrites(managed);
      if (initialWrites && initialWrites.length > 0 && !ended && activeWatches.has(request.id)) {
        sendFrame({
          id: request.id,
          op: "watch.event",
          root: request.root,
          seq: nextWatchSeq(),
          dirs: [],
          files: [],
          gitMetaChanged: false,
          changesChanged: false,
          agentWrites: initialWrites,
        });
      }
      return;
    }

    if (!options.watcher) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "unavailable",
        message: "File watching is not available.",
      });
      return;
    }

    const abort = new AbortController();
    const record: { readonly abort: AbortController; unsubscribe: (() => void) | undefined } = {
      abort,
      unsubscribe: undefined,
    };
    activeWatches.set(request.id, record);

    let watchSeq = 0;
    const nextWatchSeq = (): number => {
      watchSeq += 1;
      return watchSeq;
    };
    let watchReady = false;

    try {
      const sub = await options.watcher.watch(
        managed,
        (notice) => {
          if (ended || !watchReady || !activeWatches.has(request.id)) return;
          const scopedPath = managed.scopedFilePath;
          const files =
            scopedPath !== undefined
              ? notice.files.filter((item) => item.path === scopedPath)
              : notice.files;
          const dirs = scopedPath !== undefined ? [] : notice.dirs;
          if (scopedPath !== undefined && files.length === 0 && !notice.overflow) return;
          sendFrame({
            id: request.id,
            op: "watch.event",
            root: request.root,
            seq: nextWatchSeq(),
            dirs,
            files,
            gitMetaChanged: scopedPath !== undefined ? false : notice.gitMetaChanged,
            changesChanged: scopedPath !== undefined ? false : notice.changesChanged,
            ...(scopedPath === undefined && notice.branch !== undefined
              ? { branch: notice.branch }
              : {}),
            ...(notice.overflow ? { overflow: true } : {}),
          });
        },
        abort.signal,
      );
      if (ended || abort.signal.aborted || !activeWatches.has(request.id)) {
        sub.unsubscribe();
        activeWatches.delete(request.id);
        return;
      }
      const agentSub = options.agentWriteTracker?.observe(
        managed,
        (agentWrites) => {
          if (ended || !watchReady || !activeWatches.has(request.id)) return;
          sendFrame({
            id: request.id,
            op: "watch.event",
            root: request.root,
            seq: nextWatchSeq(),
            dirs: [],
            files: [],
            gitMetaChanged: false,
            changesChanged: false,
            agentWrites,
          });
        },
        abort.signal,
      );
      record.unsubscribe = () => {
        sub.unsubscribe();
        agentSub?.unsubscribe();
      };
      watchReady = true;
      sendFrame({ id: request.id, op: "watch.ok", root: request.root });
      const initialWrites = options.agentWriteTracker?.getActiveWrites(managed);
      if (initialWrites && initialWrites.length > 0 && !ended && activeWatches.has(request.id)) {
        sendFrame({
          id: request.id,
          op: "watch.event",
          root: request.root,
          seq: nextWatchSeq(),
          dirs: [],
          files: [],
          gitMetaChanged: false,
          changesChanged: false,
          agentWrites: initialWrites,
        });
      }
    } catch (error) {
      activeWatches.delete(request.id);
      if (ended || abort.signal.aborted) return;
      if (error instanceof FilesServiceError) {
        sendFrame({ id: request.id, op: "error", code: error.code, message: error.message });
      } else {
        sendFrame({
          id: request.id,
          op: "error",
          code: "internal_error",
          message: "Internal error.",
        });
      }
    }
  }

  function startChangesWatch(request: FilesChangesWatchRequest): void {
    if (
      activeChanges.size +
        [...resumable.values()].filter((entry) => entry.op === "changes.watch").length >=
      maxActiveChanges
    ) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "limit_exceeded",
        message: "Too many active Files change subscriptions.",
      });
      return;
    }
    const managed = options.reader.getRoot(request.root);
    if (!managed) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "root_not_found",
        message: "Unknown Files root handle.",
      });
      return;
    }
    if (managed.scopedFilePath !== undefined) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "outside_root",
        message: "Changes tracking is not allowed for a single-file root.",
      });
      return;
    }
    if (managed.resolved.isRemoteMachine) {
      if (!options.remotePoller) {
        sendFrame({
          id: request.id,
          op: "error",
          code: "remote_machine_unsupported",
          message: "Not available on remote machines",
        });
        return;
      }
      const abort = new AbortController();
      let seq = 0;
      const sub = options.remotePoller.observeChanges(
        sessionClientId,
        managed,
        (snapshot) => {
          if (ended || !activeChanges.has(request.id)) return;
          seq += 1;
          sendFrame({
            id: request.id,
            op: "changes.event",
            root: request.root,
            seq,
            snapshot,
          });
        },
        clientVisible,
        abort.signal,
      );
      activeChanges.set(request.id, { abort, unsubscribe: () => sub.unsubscribe() });
      sendFrame({ id: request.id, op: "changes.watch.ok", root: request.root });
      return;
    }
    if (!options.changesTracker) {
      sendFrame({
        id: request.id,
        op: "error",
        code: "unavailable",
        message: "Working-tree changes are not available.",
      });
      return;
    }

    const abort = new AbortController();
    let seq = 0;
    const sub = options.changesTracker.observe(
      managed,
      (snapshot) => {
        if (ended || !activeChanges.has(request.id)) return;
        seq += 1;
        sendFrame({
          id: request.id,
          op: "changes.event",
          root: request.root,
          seq,
          snapshot,
        });
      },
      abort.signal,
    );
    activeChanges.set(request.id, { abort, unsubscribe: () => sub.unsubscribe() });
    sendFrame({ id: request.id, op: "changes.watch.ok", root: request.root });
  }

  async function executeRequest(
    request: Exclude<
      FilesRequestHeader,
      { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
    >,
    controller: AbortController,
  ): Promise<void> {
    try {
      if (request.op === "root.open") {
        const root = await options.reader.openRoot(request.reference, controller.signal);
        if (!ended && !controller.signal.aborted) {
          sendFrame({ id: request.id, op: "root.open.ok", root });
        }
        return;
      }
      if (request.op === "root.open_file") {
        if (!options.reader.openRootForFile) {
          sendFrame({
            id: request.id,
            op: "error",
            code: "unavailable",
            message: "Opening Files root by path is not available.",
          });
          return;
        }
        const opened = await options.reader.openRootForFile(
          {
            environmentId: request.environmentId,
            coreId: request.coreId,
            path: request.path,
          },
          controller.signal,
        );
        if (!ended && !controller.signal.aborted) {
          sendFrame({
            id: request.id,
            op: "root.open.ok",
            root: opened.root,
            relativePath: opened.relativePath,
          });
        }
        return;
      }
      if (request.op === "root.open_space") {
        if (!options.reader.openRootForSpace) {
          sendFrame({
            id: request.id,
            op: "error",
            code: "unavailable",
            message: "Opening Files root by Space is not available.",
          });
          return;
        }
        const root = await options.reader.openRootForSpace(
          {
            environmentId: request.environmentId,
            coreId: request.coreId,
            spaceId: request.spaceId,
          },
          controller.signal,
        );
        if (!ended && !controller.signal.aborted) {
          sendFrame({ id: request.id, op: "root.open.ok", root });
        }
        return;
      }
      if (request.op === "terminal.resolve") {
        if (!options.reader.resolveTerminalPath) {
          sendFrame({
            id: request.id,
            op: "error",
            code: "unavailable",
            message: "Resolving terminal paths is not available.",
          });
          return;
        }
        const resolved = await options.reader.resolveTerminalPath(
          request.reference,
          request.target,
          request.mode ?? "open",
          controller.signal,
        );
        if (!ended && !controller.signal.aborted) {
          if (!resolved.found) {
            sendFrame({ id: request.id, op: "terminal.resolve.ok", found: false });
          } else {
            sendFrame({
              id: request.id,
              op: "terminal.resolve.ok",
              found: true,
              ...(resolved.root !== undefined ? { root: resolved.root } : {}),
              ...(resolved.relativePath !== undefined
                ? { relativePath: resolved.relativePath }
                : {}),
              ...(resolved.matchedLiteral ? { matchedLiteral: true } : {}),
            });
          }
        }
        return;
      }
      if (request.op === "file.read") {
        const result = await options.reader.readFile(
          request.root,
          request.path,
          { maxBytes: request.maxBytes, purpose: request.purpose },
          controller.signal,
        );
        if (ended || controller.signal.aborted) return;

        const hasBody = result.meta.kind !== "binary" && result.meta.size > 0;
        if (!hasBody) {
          // Consume empty iterator so any deadline timer cleans up deterministically.
          for await (const _chunk of result.chunks) {
            break;
          }
          if (!ended && !controller.signal.aborted) {
            sendFrame({
              id: request.id,
              op: "file.read.meta",
              meta: result.meta,
              done: true,
              partial: result.partial,
            });
          }
          return;
        }

        // Send metadata frame first so Peek can render its header/status shell immediately.
        let pendingBytes = sendFrame({
          id: request.id,
          op: "file.read.meta",
          meta: result.meta,
          done: false,
          partial: result.partial,
        });

        const iterator = result.chunks[Symbol.asyncIterator]();
        let seq = 0;
        let current = await iterator.next();
        if (current.done) {
          if (!ended && !controller.signal.aborted) {
            sendFrame({ id: request.id, op: "file.read.chunk", seq: 0, done: true });
          }
          return;
        }

        while (!current.done) {
          if (ended || controller.signal.aborted) {
            await iterator.return?.().catch(() => undefined);
            return;
          }
          const next = await iterator.next();
          if (ended || controller.signal.aborted) {
            await iterator.return?.().catch(() => undefined);
            return;
          }
          if (pendingBytes > HIGH_WATER_BYTES) {
            await options.transport.drained();
            if (ended || controller.signal.aborted) {
              await iterator.return?.().catch(() => undefined);
              return;
            }
          }
          pendingBytes = sendFrame(
            { id: request.id, op: "file.read.chunk", seq, done: Boolean(next.done) },
            current.value,
          );
          seq += 1;
          current = next;
        }
        return;
      }
      if (request.op === "file.diff") {
        const result = await options.reader.readDiff(request.root, request.path, controller.signal);
        if (ended || controller.signal.aborted) return;

        if (result.hunks.length === 0) {
          sendFrame({
            id: request.id,
            op: "file.diff.meta",
            meta: result.meta,
            done: true,
          });
          return;
        }

        let pendingBytes = sendFrame({
          id: request.id,
          op: "file.diff.meta",
          meta: result.meta,
          done: false,
        });

        const payloadBytes = new TextEncoder().encode(JSON.stringify(result.hunks));
        let seq = 0;
        for (let offset = 0; offset < payloadBytes.byteLength; offset += FILES_CHUNK_BYTES) {
          if (ended || controller.signal.aborted) return;
          if (pendingBytes > HIGH_WATER_BYTES) {
            await options.transport.drained();
            if (ended || controller.signal.aborted) return;
          }
          const end = Math.min(offset + FILES_CHUNK_BYTES, payloadBytes.byteLength);
          const done = end >= payloadBytes.byteLength;
          pendingBytes = sendFrame(
            { id: request.id, op: "file.diff.chunk", seq, done },
            payloadBytes.subarray(offset, end),
          );
          seq += 1;
        }
        return;
      }
      if (request.op === "search") {
        if (!options.pathIndex) {
          sendFrame({
            id: request.id,
            op: "error",
            code: "unavailable",
            message: "File search is not available.",
          });
          return;
        }
        const managed = options.reader.getRoot(request.root);
        if (!managed) {
          sendFrame({
            id: request.id,
            op: "error",
            code: "root_not_found",
            message: "Unknown Files root handle.",
          });
          return;
        }
        if (managed.scopedFilePath !== undefined) {
          sendFrame({
            id: request.id,
            op: "error",
            code: "outside_root",
            message: "Search is not allowed for a single-file root.",
          });
          return;
        }
        let pendingBytes = 0;
        for await (const chunk of options.pathIndex.search(
          managed,
          request.query,
          { limit: request.limit },
          controller.signal,
        )) {
          if (ended || controller.signal.aborted) return;
          if (pendingBytes > HIGH_WATER_BYTES) {
            await options.transport.drained();
            if (ended || controller.signal.aborted) return;
          }
          pendingBytes = sendFrame({
            id: request.id,
            op: "search.chunk",
            root: chunk.root,
            seq: chunk.seq,
            entries: chunk.entries,
            ancestors: chunk.ancestors,
            done: chunk.done,
            totalMatches: chunk.totalMatches,
            truncated: chunk.truncated,
            ...(chunk.indexTruncated ? { indexTruncated: true } : {}),
          });
        }
        return;
      }
      const listed = await options.reader.listDir(request.root, request.path, controller.signal);
      if (!ended && !controller.signal.aborted) {
        sendFrame({
          id: request.id,
          op: "dir.list.ok",
          root: listed.root,
          path: listed.path,
          entries: listed.entries,
          truncated: listed.truncated,
        });
      }
    } catch (error) {
      if (ended) return;
      if (error instanceof FilesServiceError) {
        sendFrame({ id: request.id, op: "error", code: error.code, message: error.message });
      } else {
        sendFrame({
          id: request.id,
          op: "error",
          code: "internal_error",
          message: "Internal error.",
        });
      }
    } finally {
      activeOps.delete(request.id);
    }
  }

  return {
    start(): void {
      if (ended) return;
      sendFrame({
        id: 0,
        op: "hello",
        version: options.replay ? FILES_TOPIC_VERSION : FILES_CHANNEL_VERSION,
        maxFrameBytes: MAX_FILES_FRAME_BYTES,
        maxConcurrentOps,
      });
    },

    receive(bytes: Uint8Array): void {
      if (ended) return;
      let header: FilesRequestHeader;
      try {
        header = decodeFilesFrame(bytes, "up").header;
      } catch (error) {
        if (error instanceof FilesFrameError) {
          finish("protocol_error");
          return;
        }
        throw error;
      }

      if (header.op === "visibility") {
        clientVisible = header.visible;
        options.remotePoller?.setClientVisibility(sessionClientId, header.visible);
        for (const stream of resumable.values()) stream.setControl(header);
        return;
      }

      if (header.op === "open_files") {
        options.remotePoller?.setClientOpenFiles(sessionClientId, header.root, header.paths);
        if (options.replay) {
          if (!header.paths.length) openPaths.delete(header.root);
          else if (openPaths.size < maxActiveWatches || openPaths.has(header.root))
            openPaths.set(header.root, header.paths);
          for (const stream of resumable.values())
            if (stream.root === header.root) stream.setControl(header);
        }
        return;
      }

      if (header.op === "cancel") {
        const stream = resumable.get(header.targetId);
        if (stream) {
          resumable.delete(header.targetId);
          stream.release(false);
        }
        const target = activeOps.get(header.targetId);
        if (target) {
          target.abort();
        }
        const watch = activeWatches.get(header.targetId);
        if (watch) {
          activeWatches.delete(header.targetId);
          watch.abort.abort();
          watch.unsubscribe?.();
        }
        const changes = activeChanges.get(header.targetId);
        if (changes) {
          activeChanges.delete(header.targetId);
          changes.abort.abort();
          changes.unsubscribe();
        }
        return;
      }

      if (
        activeOps.has(header.id) ||
        activeWatches.has(header.id) ||
        activeChanges.has(header.id) ||
        resumable.has(header.id)
      ) {
        finish("protocol_error");
        return;
      }

      if (header.op === "watch") {
        if (!startResumable(header)) void startWatch(header);
        return;
      }

      if (header.op === "changes.watch") {
        if (!startResumable(header)) startChangesWatch(header);
        return;
      }

      if (activeOps.size >= maxConcurrentOps) {
        sendFrame({
          id: header.id,
          op: "error",
          code: "limit_exceeded",
          message: "Too many concurrent Files channel operations.",
        });
        return;
      }

      const controller = new AbortController();
      activeOps.set(header.id, controller);
      void executeRequest(header, controller);
    },

    end(reason: FilesChannelEndReason): void {
      finish(reason);
    },

    close(): void {
      finish(undefined);
    },
  };
}
