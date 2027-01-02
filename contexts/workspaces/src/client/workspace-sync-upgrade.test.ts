import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, onTestFinished } from "vitest";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import {
  createInMemorySocketPair,
  createTestHarness,
  itemsDescriptor,
} from "./testing/workspace-sync-harness.ts";
import {
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceSyncConnectWebSocket,
} from "./workspace-sync-client.ts";

const workspaceId = "ws-1";
const newerVersion = WORKSPACE_SYNC_CONTRACT_VERSION + 1;

/** Refuses the handshake as the Service does, optionally losing the frame before the close code. */
function refusingConnector(sendFrame: boolean) {
  const attempts: (readonly string[])[] = [];
  const connect: WorkspaceSyncConnectWebSocket = async (_url, protocols) => {
    attempts.push(protocols);
    const { client, server } = createInMemorySocketPair();
    setTimeout(() => {
      if (server.readyState !== 1) return;
      if (sendFrame)
        server.send(JSON.stringify({ type: "upgrade_required", requiredVersion: newerVersion }));
      setTimeout(() => server.close(4426, "sync_contract_mismatch"), 5);
    }, 0);
    return client;
  };
  return { attempts, connect };
}

async function syncedReplica() {
  const harness = createTestHarness();
  await harness.kernel.applyRosterSnapshot({
    workspaceId,
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [{ accountId: "alice", role: "owner" }],
  });
  await harness.kernel.executeMutation({
    accountId: "alice",
    mutationId: "seed",
    type: "items.create",
    payload: { id: "item-1", title: "Synced before the update" },
  });
  const options = {
    workspaceId,
    serviceOrigin: "https://api.test",
    accountId: "alice",
    getToken: () => "token",
    collections: [itemsDescriptor],
    indexedDB: new IDBFactory(),
    reconnectBaseDelayMs: 1,
    connectWebSocket: harness.connectAs("alice"),
    fetch: harness.fetchAs("alice"),
  } satisfies OpenWorkspaceSyncSessionOptions;
  const session = openWorkspaceSyncSession({ ...options, broadcastChannel: null });
  await session.ready;
  await session.waitForOutboxIdle();
  session.close();
  onTestFinished(() => harness.close());
  await new Promise((resolve) => setTimeout(resolve, 10));
  return options;
}

it.each([
  ["the upgrade_required frame", true],
  ["the close code alone", false],
])("stops on %s, keeps local rows readable, and refuses writes", async (_name, sendFrame) => {
  const options = await syncedReplica();
  const { attempts, connect } = refusingConnector(sendFrame);
  const session = openWorkspaceSyncSession({
    ...options,
    broadcastChannel: null,
    connectWebSocket: connect,
  });
  try {
    await expect(session.ready).rejects.toMatchObject({
      name: "SyncUpgradeRequiredError",
      requiredVersion: sendFrame ? newerVersion : null,
    });
    expect(session.getStatus()).toBe("upgrade-required");
    expect(attempts[0]?.[0]).toBe(
      `sigo-workspace-sync.v${String(WORKSPACE_SYNC_CONTRACT_VERSION)}`,
    );

    const items = session.getCollection(itemsDescriptor);
    const before = items.list();
    expect(before.map(({ title }) => title)).toEqual(["Synced before the update"]);
    await expect(
      session.mutate({
        mutationId: "refused",
        type: "items.update",
        payload: { id: "item-1", title: "Refused" },
        optimistic: [
          { op: "patch", collection: "items", id: "item-1", patch: { title: "Refused" } },
        ],
      }),
    ).rejects.toThrow("Update Sigo to continue.");
    expect(items.list()).toEqual(before);
    expect(session.getPendingCount()).toBe(0);

    session.reconnect();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(attempts).toHaveLength(1);
    expect(session.getStatus()).toBe("upgrade-required");
  } finally {
    session.close();
  }
});

it("moves every tab of an outdated client to upgrade-required", async () => {
  const options = await syncedReplica();
  const { attempts, connect } = refusingConnector(true);
  const leader = openWorkspaceSyncSession({ ...options, connectWebSocket: connect });
  await expect.poll(() => leader.getStatus()).toBe("upgrade-required");
  const follower = openWorkspaceSyncSession({ ...options, connectWebSocket: connect });
  try {
    await expect.poll(() => follower.getStatus()).toBe("upgrade-required");
    expect(follower.isLeader()).toBe(false);
    expect(attempts).toHaveLength(1);
  } finally {
    follower.close();
    leader.close();
  }
});

it("recognizes a refused RPC call", async () => {
  const options = await syncedReplica();
  const session = openWorkspaceSyncSession({
    ...options,
    broadcastChannel: null,
    connectWebSocket: () => new Promise(() => undefined),
    fetch: async () =>
      Response.json({ type: "upgrade_required", requiredVersion: newerVersion }, { status: 426 }),
  });
  try {
    await session.localReady;
    await expect(session.query({ type: "items.any", payload: null })).rejects.toMatchObject({
      requiredVersion: newerVersion,
    });
    expect(session.getStatus()).toBe("upgrade-required");
  } finally {
    session.close();
  }
});

/** A Service of the version before this client's, until it is updated. */
function olderServiceConnector(updated: WorkspaceSyncConnectWebSocket) {
  const state = { attempts: 0, isUpdated: false, sendFrame: true };
  const connect: WorkspaceSyncConnectWebSocket = async (url, protocols, headers) => {
    state.attempts += 1;
    if (state.isUpdated) return updated(url, protocols, headers);
    const { client, server } = createInMemorySocketPair();
    const requiredVersion = WORKSPACE_SYNC_CONTRACT_VERSION - 1;
    setTimeout(() => {
      // A tab may close the new socket before the simulated Service answers.
      if (server.readyState !== 1) return;
      if (state.sendFrame)
        server.send(JSON.stringify({ type: "upgrade_required", requiredVersion }));
      setTimeout(() => server.close(4426, "sync_contract_mismatch"), 1);
    }, 0);
    return client;
  };
  return { state, connect };
}

it("waits for a Service that is older than this client, and then syncs what was written", async () => {
  const options = await syncedReplica();
  const { state, connect } = olderServiceConnector(options.connectWebSocket);
  const session = openWorkspaceSyncSession({
    ...options,
    broadcastChannel: null,
    connectWebSocket: connect,
  });
  const seen = new Set<string>();
  session.subscribe(() => seen.add(session.getStatus()));
  try {
    await expect(session.ready).rejects.toMatchObject({
      requiredVersion: WORKSPACE_SYNC_CONTRACT_VERSION - 1,
    });
    await expect.poll(() => state.attempts).toBeGreaterThan(2);
    // The frame can get lost with the socket. What the Service said before still holds.
    state.sendFrame = false;
    const before = state.attempts;
    await expect.poll(() => state.attempts).toBeGreaterThan(before + 1);
    expect(session.getStatus()).toBe("service-behind");

    const written = session.mutate({
      mutationId: "while-behind",
      type: "items.update",
      payload: { id: "item-1", title: "Written while waiting" },
      optimistic: [
        {
          op: "patch",
          collection: "items",
          id: "item-1",
          patch: { title: "Written while waiting" },
        },
      ],
    });
    await expect.poll(() => session.getPendingCount()).toBe(1);

    state.isUpdated = true;
    await written;
    expect(session.getStatus()).toBe("synced");
    expect(session.getPendingCount()).toBe(0);
    expect(seen).not.toContain("upgrade-required");
  } finally {
    session.close();
  }
});

it("tells every tab that the Service is older", async () => {
  const options = await syncedReplica();
  const { connect } = olderServiceConnector(options.connectWebSocket);
  const leader = openWorkspaceSyncSession({ ...options, connectWebSocket: connect });
  await expect.poll(() => leader.getStatus()).toBe("service-behind");
  const follower = openWorkspaceSyncSession({ ...options, connectWebSocket: connect });
  try {
    await expect.poll(() => follower.getStatus()).toBe("service-behind");
    expect(follower.isLeader()).toBe(false);
  } finally {
    follower.close();
    leader.close();
  }
});
