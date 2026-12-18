import { afterEach, describe, expect, test, vi } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_AGENT_WRITE_TTL_MS,
  filesAgentWriteSchema,
  formatAgentWritingStatus,
  type FilesAgentWrite,
  type FilesResponseHeader,
  type FilesWatchEvent,
} from "./contract.ts";
import {
  createFilesAgentWriteTracker,
  createFilesChannelSession,
  createFilesReader,
  isTerminalCwdInsideRoot,
  type ActiveAgentTerminal,
  type FilesWatchListener,
  type FilesWatchNotification,
  type FilesWatcher,
  type ManagedFilesRoot,
  type RemoteFilesPoller,
  type ResolvedWorktreeRoot,
  type WorktreeSource,
} from "./server.ts";

function makeManagedRoot(overrides: Partial<ResolvedWorktreeRoot> = {}): ManagedFilesRoot {
  const resolved: ResolvedWorktreeRoot = {
    rootPath: "/repo",
    name: "repo",
    kind: "git",
    branch: "main",
    isRemoteMachine: false,
    ...overrides,
  };
  return {
    info: {
      handle: resolved.isRemoteMachine ? "root-remote-1" : "root-local-1",
      name: resolved.name,
      kind: resolved.kind,
      branch: resolved.branch,
      isRemoteMachine: resolved.isRemoteMachine,
      revision: 1,
    },
    resolved,
  };
}

function createFakeWatcher(): {
  watcher: FilesWatcher;
  emit: (notification: FilesWatchNotification) => void;
} {
  const activeListeners = new Map<string, Set<FilesWatchListener>>();
  const passiveListeners = new Set<FilesWatchListener>();
  const releaseListeners = new Set<(rootPath: string) => void>();

  const watcher: FilesWatcher = {
    async watch(root, listener, signal) {
      let set = activeListeners.get(root.resolved.rootPath);
      if (!set) {
        set = new Set();
        activeListeners.set(root.resolved.rootPath, set);
      }
      set.add(listener);
      const cleanup = () => {
        set?.delete(listener);
        if (set && set.size === 0) {
          activeListeners.delete(root.resolved.rootPath);
          for (const cb of releaseListeners) cb(root.resolved.rootPath);
        }
      };
      signal.addEventListener("abort", cleanup, { once: true });
      return { unsubscribe: cleanup };
    },
    onEvent(listener) {
      passiveListeners.add(listener);
      return () => passiveListeners.delete(listener);
    },
    onRootReleased(listener) {
      releaseListeners.add(listener);
      return () => releaseListeners.delete(listener);
    },
    activeRootCount: () => activeListeners.size,
    listenerCount: (rootPath) => activeListeners.get(rootPath)?.size ?? 0,
    async closeAll() {
      activeListeners.clear();
    },
  };

  return {
    watcher,
    emit(notification) {
      const listeners = activeListeners.get(notification.rootPath);
      if (listeners) {
        for (const listener of Array.from(listeners)) listener(notification);
      }
      for (const listener of Array.from(passiveListeners)) listener(notification);
    },
  };
}

function createFakeRemotePoller(): {
  poller: RemoteFilesPoller;
  emit: (notification: FilesWatchNotification) => void;
} {
  const watchListeners = new Map<string, Set<FilesWatchListener>>();
  const passiveListeners = new Set<FilesWatchListener>();

  const poller: RemoteFilesPoller = {
    watch(_clientId, root, listener, _initialVisible, signal) {
      let set = watchListeners.get(root.info.handle);
      if (!set) {
        set = new Set();
        watchListeners.set(root.info.handle, set);
      }
      set.add(listener);
      const cleanup = () => {
        set?.delete(listener);
      };
      signal.addEventListener("abort", cleanup, { once: true });
      return { unsubscribe: cleanup };
    },
    observeChanges() {
      return { unsubscribe() {} };
    },
    setClientVisibility() {},
    setClientOpenFiles() {},
    detachClient() {},
    onEvent(listener) {
      passiveListeners.add(listener);
      return () => passiveListeners.delete(listener);
    },
    activeRootCount: () => watchListeners.size,
    pollingRootCount: () => watchListeners.size,
    closeAll() {
      watchListeners.clear();
    },
  };

  return {
    poller,
    emit(notification) {
      const listeners = watchListeners.get(notification.rootHandle);
      if (listeners) {
        for (const listener of Array.from(listeners)) listener(notification);
      }
      for (const listener of Array.from(passiveListeners)) listener(notification);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("agent write contract", () => {
  test("validates watch.event frames carrying agentWrites and formats status copy", () => {
    expect(FILES_AGENT_WRITE_TTL_MS).toBe(4_000);
    expect(formatAgentWritingStatus("claude")).toBe("claude is writing this file");
    expect(formatAgentWritingStatus(null)).toBe("An agent is writing this file");
    expect(formatAgentWritingStatus(undefined)).toBe("An agent is writing this file");

    const write: FilesAgentWrite = {
      path: "apps/web/src/app.tsx",
      agentName: "claude",
      updatedAt: 1_700_000_000_000,
      expiresAt: 1_700_000_004_000,
    };
    expect(filesAgentWriteSchema.parse(write)).toEqual(write);

    const frame = encodeFilesFrame({
      id: 7,
      op: "watch.event",
      root: "root-1",
      seq: 2,
      dirs: ["apps/web/src"],
      files: [{ path: "apps/web/src/app.tsx", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
      agentWrites: [write],
    });
    const decoded = decodeFilesFrame(frame, "down");
    expect(decoded.header).toMatchObject({
      op: "watch.event",
      agentWrites: [write],
    });
  });
});

describe("isTerminalCwdInsideRoot", () => {
  test("matches exact root and nested subdirs while rejecting sibling prefix collisions", () => {
    const localRoot = makeManagedRoot({ rootPath: "/private/tmp/repo" }).resolved;
    const identity = (p: string) => p.replace(/^\/tmp\//, "/private/tmp/");

    expect(isTerminalCwdInsideRoot("/tmp/repo", localRoot, identity)).toBe(true);
    expect(isTerminalCwdInsideRoot("/tmp/repo/apps/web", localRoot, identity)).toBe(true);
    expect(isTerminalCwdInsideRoot("/tmp/repo-other", localRoot, identity)).toBe(false);
    expect(isTerminalCwdInsideRoot("/private/tmp", localRoot, identity)).toBe(false);

    const winRemote = makeManagedRoot({
      rootPath: "C:\\Work\\Sigo",
      isRemoteMachine: true,
      machineId: "m-1",
      platform: "windows",
    }).resolved;
    expect(isTerminalCwdInsideRoot("c:\\work\\sigo\\apps", winRemote)).toBe(true);
    expect(isTerminalCwdInsideRoot("C:\\Work\\SigoOther", winRemote)).toBe(false);
  });
});

describe("FilesAgentWriteTracker", () => {
  test("marks local and remote writes for 4 s, names a single agent, omits name for multiple, refreshes deadline, and ignores non-qualifying terminals", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const localRoot = makeManagedRoot({ rootPath: "/repo" });
    const remoteRoot = makeManagedRoot({
      rootPath: "/remote/repo",
      isRemoteMachine: true,
      machineId: "machine-1",
      platform: "posix",
    });
    const rootsByHandle = new Map<string, ManagedFilesRoot>([
      [localRoot.info.handle, localRoot],
      [remoteRoot.info.handle, remoteRoot],
    ]);

    const { watcher, emit: emitLocal } = createFakeWatcher();
    const { poller, emit: emitRemote } = createFakeRemotePoller();

    let activeAgents: ActiveAgentTerminal[] = [];
    const tracker = createFilesAgentWriteTracker({
      watcher,
      remotePoller: poller,
      resolveRoot: (handle) => rootsByHandle.get(handle),
      resolveActiveAgents: () => activeAgents,
      normalizeLocalPath: (p) => p,
      now: () => Date.now(),
    });

    const localSnapshots: (readonly FilesAgentWrite[])[] = [];
    const remoteSnapshots: (readonly FilesAgentWrite[])[] = [];
    const controller = new AbortController();
    tracker.observe(localRoot, (writes) => localSnapshots.push(writes), controller.signal);
    tracker.observe(remoteRoot, (writes) => remoteSnapshots.push(writes), controller.signal);

    // 1. No working agent in /repo -> file change produces NO mark.
    activeAgents = [{ id: "c1:t-other", cwd: "/elsewhere", name: "claude" }];
    emitLocal({
      rootHandle: localRoot.info.handle,
      rootPath: localRoot.resolved.rootPath,
      seq: 1,
      dirs: ["src"],
      files: [{ path: "src/a.ts", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(localSnapshots).toEqual([]);
    expect(tracker.getActiveWrites(localRoot)).toEqual([]);

    // 2. Exactly one working agent inside /repo -> marked with agentName and 4 s TTL.
    activeAgents = [{ id: "c1:t1", cwd: "/repo/apps/web", name: "claude" }];
    emitLocal({
      rootHandle: localRoot.info.handle,
      rootPath: localRoot.resolved.rootPath,
      seq: 2,
      dirs: ["src"],
      files: [{ path: "src/a.ts", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(localSnapshots).toEqual([
      [{ path: "src/a.ts", agentName: "claude", updatedAt: 10_000, expiresAt: 14_000 }],
    ]);

    // 3. Subsequent write at t+2500 with TWO qualifying agents refreshes deadline to t+6500 and omits agentName.
    await vi.advanceTimersByTimeAsync(2_500);
    activeAgents = [
      { id: "c1:t1", cwd: "/repo/apps/web", name: "claude" },
      { id: "c1:t2", cwd: "/repo", name: "codex" },
    ];
    emitLocal({
      rootHandle: localRoot.info.handle,
      rootPath: localRoot.resolved.rootPath,
      seq: 3,
      dirs: ["src"],
      files: [{ path: "src/a.ts", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(localSnapshots.at(-1)).toEqual([
      { path: "src/a.ts", agentName: null, updatedAt: 12_500, expiresAt: 16_500 },
    ]);

    // At t=14_500 (past original 14_000 deadline) mark MUST still be active!
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tracker.getActiveWrites(localRoot)).toHaveLength(1);

    // At t=16_500 (4 s after last write) mark expires and emits empty snapshot.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tracker.getActiveWrites(localRoot)).toEqual([]);
    expect(localSnapshots.at(-1)).toEqual([]);

    // 4. Remote machine poller event correlates with remote machine agent terminal.
    activeAgents = [
      { id: "machine-1:t9", cwd: "/remote/repo/pkg", name: "claude", machineId: "machine-1" },
    ];
    emitRemote({
      rootHandle: remoteRoot.info.handle,
      rootPath: remoteRoot.resolved.rootPath,
      seq: 1,
      dirs: ["pkg"],
      files: [{ path: "pkg/index.ts", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(remoteSnapshots).toEqual([
      [{ path: "pkg/index.ts", agentName: "claude", updatedAt: 16_500, expiresAt: 20_500 }],
    ]);

    // Delete clears active mark immediately.
    emitRemote({
      rootHandle: remoteRoot.info.handle,
      rootPath: remoteRoot.resolved.rootPath,
      seq: 2,
      dirs: ["pkg"],
      files: [{ path: "pkg/index.ts", kind: "delete" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(remoteSnapshots.at(-1)).toEqual([]);

    controller.abort();
    tracker.dispose();
  });

  test("delivers shared agent-write state and expiry over FilesChannelSession watch streams to multiple clients", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(50_000);

    const { watcher, emit: emitLocal } = createFakeWatcher();
    const fakeSource: WorktreeSource = {
      async resolveRoot(cwd) {
        return {
          rootPath: cwd,
          name: "repo",
          kind: "git",
          branch: "main",
          isRemoteMachine: false,
        };
      },
      async listDir() {
        return { entries: [], truncated: false };
      },
    };
    const reader = createFilesReader({
      source: fakeSource,
      resolveTerminal: async () => ({ cwd: "/repo", isRemoteMachine: false }),
    });
    const tracker = createFilesAgentWriteTracker({
      watcher,
      resolveRoot: (handle) => reader.getRoot(handle),
      resolveActiveAgents: () => [{ id: "c1:t1", cwd: "/repo", name: "claude" }],
      normalizeLocalPath: (p) => p,
      now: () => Date.now(),
    });

    function connectSession() {
      const received: FilesResponseHeader[] = [];
      const session = createFilesChannelSession({
        reader,
        watcher,
        agentWriteTracker: tracker,
        transport: {
          send(bytes) {
            received.push(decodeFilesFrame(bytes, "down").header);
            return 0;
          },
          drained: async () => {},
          close() {},
        },
      });
      session.start();
      return { session, received };
    }

    const sessionA = connectSession();
    const sessionB = connectSession();
    const ref = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
    sessionA.session.receive(encodeFilesFrame({ id: 1, op: "root.open", reference: ref }));
    sessionB.session.receive(encodeFilesFrame({ id: 1, op: "root.open", reference: ref }));
    await vi.advanceTimersByTimeAsync(0);
    const openedA = sessionA.received.find((msg) => msg.id === 1 && msg.op === "root.open.ok");
    if (!openedA || openedA.op !== "root.open.ok") throw new Error("Expected root.open.ok");
    const rootInfo = openedA.root;

    const watchEvents = (received: readonly FilesResponseHeader[]): FilesWatchEvent[] =>
      received.flatMap((msg) => (msg.op === "watch.event" ? [msg] : []));

    sessionA.session.receive(encodeFilesFrame({ id: 2, op: "watch", root: rootInfo.handle }));
    await vi.advanceTimersByTimeAsync(0);

    // Trigger write while only client A is watching.
    emitLocal({
      rootHandle: rootInfo.handle,
      rootPath: "/repo",
      seq: 1,
      dirs: [""],
      files: [{ path: "README.md", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(watchEvents(sessionA.received).at(-1)?.agentWrites).toEqual([
      { path: "README.md", agentName: "claude", updatedAt: 50_000, expiresAt: 54_000 },
    ]);

    // Client B subscribes 1 s later and immediately sees the same active mark.
    await vi.advanceTimersByTimeAsync(1_000);
    sessionB.session.receive(encodeFilesFrame({ id: 2, op: "watch", root: rootInfo.handle }));
    await vi.advanceTimersByTimeAsync(0);
    expect(watchEvents(sessionB.received).at(-1)?.agentWrites).toEqual([
      { path: "README.md", agentName: "claude", updatedAt: 50_000, expiresAt: 54_000 },
    ]);

    // After the remaining 3 s, BOTH clients receive the clear event with monotonic seq.
    await vi.advanceTimersByTimeAsync(3_000);
    const eventsA = watchEvents(sessionA.received);
    const eventsB = watchEvents(sessionB.received);
    expect(eventsA.at(-1)?.agentWrites).toEqual([]);
    expect(eventsB.at(-1)?.agentWrites).toEqual([]);
    for (const events of [eventsA, eventsB]) {
      for (let i = 1; i < events.length; i += 1) {
        const curr = events[i];
        const prev = events[i - 1];
        expect(curr && prev && curr.seq > prev.seq).toBe(true);
      }
    }

    sessionA.session.close();
    sessionB.session.close();
    tracker.dispose();
  });
});
