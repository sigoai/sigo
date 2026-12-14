import { type FilesChangesWatchRequest, type FilesWatchRequest } from "../contract.ts";
import type { FilesChannelState } from "./files-channel-session-types.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Files channel watch and working-tree changes subscriptions (ADR-0038, SIGO-423, SIGO-427).

export async function startWatch(
  state: FilesChannelState,
  request: FilesWatchRequest,
): Promise<void> {
  if (
    state.activeWatches.size +
      [...state.resumable.values()].filter((entry) => entry.op === "watch").length >=
    state.maxActiveWatches
  ) {
    state.sendFrame({
      id: request.id,
      op: "error",
      code: "limit_exceeded",
      message: "Too many active Files watch subscriptions.",
    });
    return;
  }
  const managed = state.options.reader.getRoot(request.root);
  if (!managed) {
    state.sendFrame({
      id: request.id,
      op: "error",
      code: "root_not_found",
      message: "Unknown Files root handle.",
    });
    return;
  }

  if (managed.resolved.isRemoteMachine) {
    if (!state.options.remotePoller) {
      state.sendFrame({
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
    const sub = state.options.remotePoller.watch(
      state.sessionClientId,
      managed,
      (notice) => {
        if (state.isEnded() || !state.activeWatches.has(request.id)) return;
        const scopedPath = managed.scopedFilePath;
        const files =
          scopedPath !== undefined
            ? notice.files.filter((item) => item.path === scopedPath)
            : notice.files;
        const dirs = scopedPath !== undefined ? [] : notice.dirs;
        if (scopedPath !== undefined && files.length === 0 && !notice.overflow) return;
        state.sendFrame({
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
      state.isClientVisible(),
      abort.signal,
    );
    const agentSub = state.options.agentWriteTracker?.observe(
      managed,
      (agentWrites) => {
        if (state.isEnded() || !state.activeWatches.has(request.id)) return;
        state.sendFrame({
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
    state.activeWatches.set(request.id, {
      abort,
      unsubscribe: () => {
        sub.unsubscribe();
        agentSub?.unsubscribe();
      },
    });
    state.sendFrame({ id: request.id, op: "watch.ok", root: request.root });
    const initialWrites = state.options.agentWriteTracker?.getActiveWrites(managed);
    if (
      initialWrites &&
      initialWrites.length > 0 &&
      !state.isEnded() &&
      state.activeWatches.has(request.id)
    ) {
      state.sendFrame({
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

  if (!state.options.watcher) {
    state.sendFrame({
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
  state.activeWatches.set(request.id, record);

  let watchSeq = 0;
  const nextWatchSeq = (): number => {
    watchSeq += 1;
    return watchSeq;
  };
  let watchReady = false;

  try {
    const sub = await state.options.watcher.watch(
      managed,
      (notice) => {
        if (state.isEnded() || !watchReady || !state.activeWatches.has(request.id)) return;
        const scopedPath = managed.scopedFilePath;
        const files =
          scopedPath !== undefined
            ? notice.files.filter((item) => item.path === scopedPath)
            : notice.files;
        const dirs = scopedPath !== undefined ? [] : notice.dirs;
        if (scopedPath !== undefined && files.length === 0 && !notice.overflow) return;
        state.sendFrame({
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
    if (state.isEnded() || abort.signal.aborted || !state.activeWatches.has(request.id)) {
      sub.unsubscribe();
      state.activeWatches.delete(request.id);
      return;
    }
    const agentSub = state.options.agentWriteTracker?.observe(
      managed,
      (agentWrites) => {
        if (state.isEnded() || !watchReady || !state.activeWatches.has(request.id)) return;
        state.sendFrame({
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
    state.sendFrame({ id: request.id, op: "watch.ok", root: request.root });
    const initialWrites = state.options.agentWriteTracker?.getActiveWrites(managed);
    if (
      initialWrites &&
      initialWrites.length > 0 &&
      !state.isEnded() &&
      state.activeWatches.has(request.id)
    ) {
      state.sendFrame({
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
    state.activeWatches.delete(request.id);
    if (state.isEnded() || abort.signal.aborted) return;
    if (error instanceof FilesServiceError) {
      state.sendFrame({ id: request.id, op: "error", code: error.code, message: error.message });
    } else {
      state.sendFrame({
        id: request.id,
        op: "error",
        code: "internal_error",
        message: "Internal error.",
      });
    }
  }
}

export function startChangesWatch(
  state: FilesChannelState,
  request: FilesChangesWatchRequest,
): void {
  if (
    state.activeChanges.size +
      [...state.resumable.values()].filter((entry) => entry.op === "changes.watch").length >=
    state.maxActiveChanges
  ) {
    state.sendFrame({
      id: request.id,
      op: "error",
      code: "limit_exceeded",
      message: "Too many active Files change subscriptions.",
    });
    return;
  }
  const managed = state.options.reader.getRoot(request.root);
  if (!managed) {
    state.sendFrame({
      id: request.id,
      op: "error",
      code: "root_not_found",
      message: "Unknown Files root handle.",
    });
    return;
  }
  if (managed.scopedFilePath !== undefined) {
    state.sendFrame({
      id: request.id,
      op: "error",
      code: "outside_root",
      message: "Changes tracking is not allowed for a single-file root.",
    });
    return;
  }
  if (managed.resolved.isRemoteMachine) {
    if (!state.options.remotePoller) {
      state.sendFrame({
        id: request.id,
        op: "error",
        code: "remote_machine_unsupported",
        message: "Not available on remote machines",
      });
      return;
    }
    const abort = new AbortController();
    let seq = 0;
    const sub = state.options.remotePoller.observeChanges(
      state.sessionClientId,
      managed,
      (snapshot) => {
        if (state.isEnded() || !state.activeChanges.has(request.id)) return;
        seq += 1;
        state.sendFrame({
          id: request.id,
          op: "changes.event",
          root: request.root,
          seq,
          snapshot,
        });
      },
      state.isClientVisible(),
      abort.signal,
    );
    state.activeChanges.set(request.id, { abort, unsubscribe: () => sub.unsubscribe() });
    state.sendFrame({ id: request.id, op: "changes.watch.ok", root: request.root });
    return;
  }
  if (!state.options.changesTracker) {
    state.sendFrame({
      id: request.id,
      op: "error",
      code: "unavailable",
      message: "Working-tree changes are not available.",
    });
    return;
  }

  const abort = new AbortController();
  let seq = 0;
  const sub = state.options.changesTracker.observe(
    managed,
    (snapshot) => {
      if (state.isEnded() || !state.activeChanges.has(request.id)) return;
      seq += 1;
      state.sendFrame({
        id: request.id,
        op: "changes.event",
        root: request.root,
        seq,
        snapshot,
      });
    },
    abort.signal,
  );
  state.activeChanges.set(request.id, { abort, unsubscribe: () => sub.unsubscribe() });
  state.sendFrame({ id: request.id, op: "changes.watch.ok", root: request.root });
}
