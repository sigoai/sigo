import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  FILES_TOPIC_VERSION,
  FILES_MAX_ACTIVE_CHANGES,
  FILES_MAX_ACTIVE_WATCHES,
  FILES_MAX_CONCURRENT_OPS,
  FilesFrameError,
  MAX_FILES_FRAME_BYTES,
  type FilesChannelEndReason,
  type FilesRequestHeader,
  type FilesResponseHeader,
} from "../contract.ts";
import { executeRequest } from "./files-channel-request.ts";
import type {
  FilesChannelSession,
  FilesChannelSessionOptions,
  FilesChannelState,
} from "./files-channel-session-types.ts";
import { startChangesWatch, startWatch } from "./files-channel-watch.ts";
import type { FilesReplaySubscription, FilesSubscription } from "./files-replay.ts";

export type {
  FilesChannelSession,
  FilesChannelSessionOptions,
  FilesChannelTransport,
} from "./files-channel-session-types.ts";

// Transport-agnostic server session for one Files channel connection (ADR-0038, SIGO-420):
// multiplexes up to 8 concurrent requests, enforces cancellation, maps domain errors to stable
// response frames, and closes cleanly on protocol errors, revocation, or shutdown.

const MAX_BACKLOG_BYTES = 16 * 1024 * 1024;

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

  const state: FilesChannelState = {
    options,
    maxConcurrentOps,
    maxActiveWatches,
    maxActiveChanges,
    activeOps,
    activeWatches,
    activeChanges,
    resumable,
    openPaths,
    sessionClientId,
    isEnded: () => ended,
    isClientVisible: () => clientVisible,
    sendFrame,
  };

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
        if (!startResumable(header)) void startWatch(state, header);
        return;
      }

      if (header.op === "changes.watch") {
        if (!startResumable(header)) startChangesWatch(state, header);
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
      void executeRequest(state, header, controller);
    },

    end(reason: FilesChannelEndReason): void {
      finish(reason);
    },

    close(): void {
      finish(undefined);
    },
  };
}
