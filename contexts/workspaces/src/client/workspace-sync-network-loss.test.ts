import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  openWorkspaceSyncSession,
  type WorkspaceSyncConnectWebSocket,
} from "./workspace-sync-client.ts";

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
  vi.unstubAllGlobals();
});

/** Sockets that can lose their network: neither an answer nor a `close` event arrives any more. */
function openSession(firstSocketLost: boolean) {
  const sockets: { lost: boolean; lateClose: () => void }[] = [];
  const connect = harness.connectAs("alice");
  const connectWebSocket: WorkspaceSyncConnectWebSocket = async (...args) => {
    const socket = await connect(...args);
    const closeListeners: ((event: Event) => void)[] = [];
    const state = {
      lost: firstSocketLost && sockets.length === 0,
      lateClose: () => {
        for (const listener of closeListeners) listener(new CloseEvent("close", { code: 1006 }));
      },
    };
    sockets.push(state);
    return {
      get readyState() {
        return socket.readyState;
      },
      send: socket.send.bind(socket),
      close: socket.close.bind(socket),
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
  return { session, sockets };
}

describe("WorkspaceSyncClient after the network drops without a close event", () => {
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
