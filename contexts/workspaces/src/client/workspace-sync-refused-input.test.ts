import "fake-indexeddb/auto";
import { SyncMutationNotQueuedError } from "@sigo/sync-client";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";

import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  openWorkspaceSyncSession,
  type WorkspaceMutationRejection,
} from "./workspace-sync-client.ts";

// Input that must not be lost when the Service refuses it (ADR-0112).

async function start() {
  const harness = createTestHarness();
  await harness.kernel.applyRosterSnapshot(
    {
      workspaceId: "ws",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "leen", role: "owner" }],
    },
    { init: true },
  );
  const indexedDB = new IDBFactory();
  const open = (onMutationRejected?: (rejection: WorkspaceMutationRejection) => void) =>
    openWorkspaceSyncSession({
      workspaceId: "ws",
      serviceOrigin: "https://api.test",
      accountId: "leen",
      getToken: () => "tok-leen",
      collections: [itemsDescriptor],
      indexedDB,
      broadcastChannel: null,
      autoReconnect: false,
      archiveRejectedTypes: new Set(["items.update"]),
      connectWebSocket: harness.connectAs("leen"),
      fetch: harness.fetchAs("leen"),
      onMutationRejected,
    });
  return { harness, open };
}

const kept = async (session: ReturnType<typeof openWorkspaceSyncSession>) =>
  (await session.listArchivedMutations!()).map(({ mutationId, payload }) => [mutationId, payload]);

it("keeps refused input across a restart until it is discarded, and sends what comes after it", async () => {
  const { harness, open } = await start();
  // The app stops before it can do anything with a refusal: nobody listens here.
  const first = open();
  await first.ready;
  const write = (mutationId: string, type: string, payload: Record<string, unknown>) =>
    first.mutate({ mutationId, type, payload }).catch(() => undefined);
  await Promise.all([
    write("z-first", "items.update", { id: "gone", title: "First words" }),
    write("a-second", "items.update", { id: "gone", title: "Second words" }),
    write("not-kept", "items.delete", { id: "gone" }),
    write("after", "items.create", { id: "new", title: "Sent" }),
  ]);
  expect(first.getPendingCount()).toBe(0);
  expect(first.getCollection(itemsDescriptor).get("new")?.title).toBe("Sent");
  first.close();

  const rejected = vi.fn();
  const second = open(rejected);
  await second.ready;
  expect(await kept(second)).toEqual([
    ["z-first", { id: "gone", title: "First words" }],
    ["a-second", { id: "gone", title: "Second words" }],
  ]);
  await second.waitForOutboxIdle();
  expect(harness.sentMutationCounts.get("z-first")).toBe(1);
  expect(rejected).not.toHaveBeenCalled();
  await second.discardArchivedMutation!("z-first");
  second.close();

  const third = open();
  await third.localReady;
  expect(await kept(third)).toEqual([["a-second", { id: "gone", title: "Second words" }]]);
  third.close();
});

it("does not discard a change that still waits to be sent", async () => {
  const { harness, open } = await start();
  const session = open();
  await session.ready;
  harness.setOnline(false);
  await expect.poll(() => session.getStatus()).toBe("disconnected");
  void session
    .mutate({ mutationId: "waits", type: "items.create", payload: { id: "a", title: "A" } })
    .catch(() => undefined);
  await expect.poll(() => session.getPendingCount()).toBe(1);
  await session.discardArchivedMutation!("waits");
  harness.setOnline(true);
  session.reconnect();
  await expect.poll(() => session.getCollection(itemsDescriptor).get("a")?.title).toBe("A");
  session.close();
});

it("says when a change is on this device, also when it was there before", async () => {
  const { harness, open } = await start();
  const session = open();
  await session.ready;
  harness.setOnline(false);
  await expect.poll(() => session.getStatus()).toBe("disconnected");
  const change = { mutationId: "m-1", type: "items.create", payload: { id: "a", title: "A" } };
  const onQueued = vi.fn();
  void session.mutate({ ...change, onQueued }).catch(() => undefined);
  expect(onQueued).not.toHaveBeenCalled();
  await expect.poll(() => onQueued.mock.calls.length).toBe(1);
  session.close();

  const reopened = open();
  const again = vi.fn();
  void reopened.mutate({ ...change, resume: true, onQueued: again }).catch(() => undefined);
  await expect.poll(() => again.mock.calls.length).toBe(1);
  expect(reopened.getPendingCount()).toBe(1);
  reopened.close();
});

it("says when a change never reached the outbox", async () => {
  const { open } = await start();
  const session = open();
  await session.ready;
  session.close();
  await expect(
    session.mutate({ mutationId: "late", type: "items.create", payload: {} }),
  ).rejects.toBeInstanceOf(SyncMutationNotQueuedError);
});
