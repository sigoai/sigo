import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  openWorkspaceSyncSession,
  type WorkspaceSyncConnectWebSocket,
} from "./workspace-sync-client.ts";
import { createIndexedDbWorkspaceStorage } from "./workspace-sync-idb.ts";

const browser = new EventTarget();
let harness: ReturnType<typeof createTestHarness>;

beforeEach(async () => {
  vi.stubGlobal("addEventListener", browser.addEventListener.bind(browser));
  vi.stubGlobal("removeEventListener", browser.removeEventListener.bind(browser));
  harness = createTestHarness();
  await harness.kernel.applyRosterSnapshot(
    {
      workspaceId: "ws-loss",
      workspaceKey: "LOS",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "alice", role: "owner" }],
    },
    { init: true },
  );
});

afterEach(() => {
  harness.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Sockets that can lose their network: neither an answer nor a `close` event arrives any more. */
function openSession(firstSocketLost: boolean, opening?: Promise<void>) {
  const firstClose = vi.fn();
  const sockets: { lost: boolean; lateClose: () => void }[] = [];
  const connect = harness.connectAs("alice");
  const connectWebSocket: WorkspaceSyncConnectWebSocket = async (...args) => {
    const socket = await connect(...args);
    const first = sockets.length === 0;
    const closeListeners: ((event: Event) => void)[] = [];
    const state = {
      lost: firstSocketLost && sockets.length === 0,
      lateClose: () => {
        for (const listener of closeListeners) listener(new CloseEvent("close", { code: 1006 }));
      },
    };
    sockets.push(state);
    if (first) await opening;
    return {
      get readyState() {
        return socket.readyState;
      },
      send: socket.send.bind(socket),
      close(code?: number, reason?: string) {
        if (first) firstClose();
        socket.close(code, reason);
      },
      removeEventListener: socket.removeEventListener.bind(socket),
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        const deliver = (event: Event) => {
          if (typeof listener === "function") listener(event);
          else listener.handleEvent(event);
        };
        if (type === "close") closeListeners.push(deliver);
        socket.addEventListener(type, (event: Event) => {
          if (!state.lost) deliver(event);
        });
      },
    };
  };
  const session = openWorkspaceSyncSession({
    workspaceId: "ws-loss",
    serviceOrigin: "https://api.test",
    getToken: () => "tok-alice",
    collections: [itemsDescriptor],
    indexedDB: new IDBFactory(),
    broadcastChannel: null,
    reconnectBaseDelayMs: 25,
    connectWebSocket,
    fetch: harness.fetchAs("alice"),
  });
  return { session, sockets, firstClose };
}

describe("WorkspaceSyncClient after the network drops without a close event", () => {
  it("retries an unanswered first sync without an offline event or manual action", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { session, sockets, firstClose } = openSession(true);
    try {
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(30_100);
      expect(firstClose).toHaveBeenCalledOnce();
      expect(sockets).toHaveLength(2);
      await vi.waitFor(() => expect(session.getStatus()).toBe("synced"));
      await vi.advanceTimersByTimeAsync(30_100);
      expect(sockets).toHaveLength(2);
    } finally {
      session.close();
      vi.useRealTimers();
    }
  });

  it("replaces a pending handshake and closes its late socket", async () => {
    const opening = Promise.withResolvers<void>();
    const { session, sockets, firstClose } = openSession(false, opening.promise);
    try {
      await expect.poll(() => sockets.length).toBe(1);
      browser.dispatchEvent(new Event("offline"));
      session.reconnect();
      await expect.poll(() => session.getStatus()).toBe("synced");
      expect(sockets).toHaveLength(2);

      opening.resolve();
      await expect.poll(() => firstClose).toHaveBeenCalledOnce();
      expect(session.getStatus()).toBe("synced");
      expect(sockets).toHaveLength(2);
    } finally {
      opening.resolve();
      session.close();
    }
  });

  it("reconnects when the first sync request was still unanswered", async () => {
    const { session, sockets } = openSession(true);
    try {
      await expect.poll(() => sockets.length).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(session.getStatus()).toBe("connecting");

      browser.dispatchEvent(new Event("offline"));
      session.reconnect();
      await expect.poll(() => session.getStatus()).toBe("synced");
      expect(sockets).toHaveLength(2);

      // The dead socket reports its close much later; the live connection stays the only one.
      sockets[0]?.lateClose();
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(session.getStatus()).toBe("synced");
      expect(sockets).toHaveLength(2);
    } finally {
      session.close();
    }
  });

  it("queues and drains a burst without rereading the whole outbox for every write", async () => {
    const { session } = openSession(false);
    try {
      await session.ready;
      browser.dispatchEvent(new Event("offline"));
      let reads = 0;
      const get = IDBObjectStore.prototype.get;
      vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (
        this: IDBObjectStore,
        ...args
      ) {
        if (this.name === "outbox") reads++;
        return get.apply(this, args);
      });
      const ids = Array.from({ length: 16 }, (_, index) => "m-burst-" + index);
      const writes = ids.map((mutationId) =>
        session.mutate({
          mutationId,
          type: "items.create",
          payload: { id: mutationId, title: "Queued", closed: false },
        }),
      );
      await expect.poll(() => session.getPendingCount()).toBe(ids.length);
      session.reconnect();
      await Promise.all(writes);
      expect([...harness.sentMutationCounts.keys()]).toEqual(ids);
      expect(session.getPendingCount()).toBe(0);
      // Two passes for the burst, hydration and the live drain, with room for
      // a concurrent recount. A full read per mutation would grow quadratically.
      expect(reads).toBeLessThanOrEqual(ids.length * 6);
    } finally {
      session.close();
    }
  });

  it.each(["enqueue", "remove"])(
    "settles an accepted write after a failed count following %s",
    async (phase) => {
      const { session } = openSession(false);
      try {
        await session.ready;
        const keys = IDBObjectStore.prototype.getAllKeys;
        let fail = phase === "enqueue";
        const remove = IDBObjectStore.prototype.delete;
        vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
          this: IDBObjectStore,
          key,
        ) {
          const request = remove.call(this, key);
          if (this.name === "outbox")
            request.addEventListener("success", () => {
              fail = phase === "remove";
            });
          return request;
        });
        vi.spyOn(IDBObjectStore.prototype, "getAllKeys").mockImplementation(function (
          this: IDBObjectStore,
          ...args
        ) {
          if (this.name === "outbox" && fail) {
            fail = false;
            throw new Error("Outbox count unavailable");
          }
          return keys.apply(this, args);
        });
        const settled = vi.fn();
        void session
          .mutate({
            mutationId: "m-count",
            type: "items.create",
            payload: { id: "i-1", title: "First write", closed: false },
          })
          .then(
            () => settled("accepted"),
            (error: unknown) => settled(error),
          );
        await expect.poll(() => settled.mock.calls).toEqual([["accepted"]]);
        expect(session.getPendingCount()).toBe(0);
        expect(harness.sentMutationCounts.get("m-count")).toBe(1);
      } finally {
        session.close();
      }
    },
  );

  it("does not lose a scheduled retry when a manual reconnect cannot reset the backoff", async () => {
    const { session } = openSession(false);
    try {
      await session.ready;
      const keys = IDBObjectStore.prototype.getAllKeys;
      let reads = 0;
      vi.spyOn(IDBObjectStore.prototype, "getAllKeys").mockImplementation(function (
        this: IDBObjectStore,
        ...args
      ) {
        // The first read counts the newly saved write. The drain and then the manual
        // reconnect both hit a temporary error before the store becomes available again.
        if (this.name === "outbox" && [2, 3].includes(++reads)) {
          throw new Error("Outbox temporarily unavailable");
        }
        return keys.apply(this, args);
      });
      const settled = vi.fn();
      void session
        .mutate({
          mutationId: "m-reconnect",
          type: "items.create",
          payload: { id: "i-1", title: "First write", closed: false },
        })
        .then(settled, settled);
      await expect.poll(() => reads).toBe(2);
      session.reconnect();
      await expect.poll(() => session.getPendingCount(), { timeout: 3_000 }).toBe(0);
      expect(settled).toHaveBeenCalledTimes(1);
      expect(harness.sentMutationCounts.get("m-reconnect")).toBe(1);
    } finally {
      session.close();
    }
  });

  it("retries a rejected change when storage fails to remove it once", async () => {
    const { session } = openSession(false);
    try {
      await session.ready;
      const remove = IDBObjectStore.prototype.delete;
      let failed = false;
      vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
        this: IDBObjectStore,
        key,
      ) {
        if (this.name === "outbox" && !failed) {
          failed = true;
          throw new Error("temporary storage failure");
        }
        return remove.call(this, key);
      });
      const settled = vi.fn();
      void session
        .mutate({
          mutationId: "m-retry-rejection",
          type: "items.update",
          payload: { id: "missing", title: "Rejected", closed: false },
        })
        .catch(settled);
      await expect.poll(() => settled.mock.calls.length, { timeout: 4_000 }).toBe(1);
      expect(failed).toBe(true);
      expect(settled.mock.calls[0]?.[0]).toMatchObject({ code: "NOT_FOUND" });
      expect(session.getPendingCount()).toBe(0);
    } finally {
      session.close();
    }
  });

  it.each([
    { type: "items.create", result: "accepted" },
    { type: "items.update", result: "NOT_FOUND" },
  ])(
    "settles a $result change when the network drops during outbox removal",
    async ({ type, result }) => {
      const { session } = openSession(false);
      try {
        await session.ready;
        const remove = IDBObjectStore.prototype.delete;
        vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
          this: IDBObjectStore,
          key,
        ) {
          const request = remove.call(this, key);
          if (this.name === "outbox") {
            request.addEventListener("success", () => browser.dispatchEvent(new Event("offline")));
          }
          return request;
        });
        const settled = vi.fn();
        void session
          .mutate({
            mutationId: "m-settle",
            type,
            payload: { id: "i-1", title: "First write", closed: false },
          })
          .then(
            () => settled("accepted"),
            (error: unknown) =>
              settled(error instanceof Error && "code" in error ? error.code : error),
          );
        await expect.poll(() => session.getStatus()).toBe("disconnected");
        await expect.poll(() => settled.mock.calls).toEqual([[result]]);
        expect(session.getPendingCount()).toBe(0);
        expect(harness.sentMutationCounts.get("m-settle")).toBe(1);
      } finally {
        session.close();
      }
    },
  );

  it("sends an unanswered change again and applies it once", async () => {
    const { session, sockets } = openSession(false);
    try {
      await session.ready;
      const first = sockets[0];
      if (!first) throw new Error("Expected a sync socket.");
      first.lost = true;
      const acknowledged = session.mutate({
        mutationId: "m-lost",
        type: "items.create",
        payload: { id: "i-1", title: "Written before the drop", closed: false },
      });
      await expect.poll(() => harness.sentMutationCounts.get("m-lost")).toBe(1);

      browser.dispatchEvent(new Event("offline"));
      session.reconnect();
      await expect.poll(() => harness.sentMutationCounts.get("m-lost")).toBe(2);
      await acknowledged;
      expect(session.getPendingCount()).toBe(0);
      expect(session.getCollection(itemsDescriptor).list()).toHaveLength(1);
    } finally {
      session.close();
    }
  });
});

describe("browser lock election", () => {
  function start() {
    const options = {
      workspaceId: "ws-loss",
      serviceOrigin: "https://api.test",
      indexedDB: new IDBFactory(),
    };
    const session = openWorkspaceSyncSession({
      ...options,
      getToken: () => "tok-alice",
      collections: [itemsDescriptor],
      connectWebSocket: harness.connectAs("alice"),
      leaderHeartbeatMs: 25,
    });
    return { session, store: createIndexedDbWorkspaceStorage(options) };
  }

  it("restores the lease while the tab still owns the browser lock", async () => {
    vi.stubGlobal("navigator", {
      locks: {
        request: async (_name: string, _options: unknown, use: (lock: object) => Promise<void>) =>
          use({}),
      },
    });
    const { session, store } = start();
    try {
      await session.ready;
      expect(session.isLeader()).toBe(true);
      const lost = vi.fn();
      session.subscribe(() => {
        if (!session.isLeader()) lost();
      });
      await store.tryAcquireLeader("old-tab", 60_000, true);
      await expect.poll(() => lost.mock.calls.length).toBeGreaterThan(0);
      await expect.poll(() => session.isLeader(), { timeout: 500 }).toBe(true);
    } finally {
      session.close();
      store.close();
    }
  });

  it("waits for the browser lock even when a release message arrives first", async () => {
    const waiting = Promise.withResolvers<void>();
    const grant = Promise.withResolvers<void>();
    vi.stubGlobal("navigator", {
      locks: {
        async request(
          _name: string,
          options: { ifAvailable?: boolean },
          use: (lock: object | null) => Promise<void>,
        ) {
          if (options.ifAvailable) return use(null);
          waiting.resolve();
          await grant.promise;
          return use({});
        },
      },
    });
    const channel = new EventTarget();
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        addEventListener = channel.addEventListener.bind(channel);
        removeEventListener = channel.removeEventListener.bind(channel);
        postMessage = vi.fn();
        close = vi.fn();
      },
    );
    const { session, store } = start();
    try {
      await waiting.promise;
      channel.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "leader_released", senderId: "old-tab" },
        }),
      );
      // A lease acquisition is queued after the message handler's own database work.
      expect(await store.tryAcquireLeader("other-tab", 60_000)).toBe(true);
      expect(session.isLeader()).toBe(false);
      grant.resolve();
      await session.ready;
      expect(session.isLeader()).toBe(true);
    } finally {
      grant.resolve();
      session.close();
      store.close();
    }
  });

  it("uses the database lease when the browser refuses access to locks", async () => {
    vi.stubGlobal("navigator", {
      locks: { request: () => Promise.reject(new Error("Web Locks unavailable")) },
    });
    const { session, store } = start();
    try {
      await session.localReady;
      await expect.poll(() => session.isLeader(), { timeout: 500 }).toBe(true);
      await session.ready;
    } finally {
      session.close();
      store.close();
    }
  });
});
