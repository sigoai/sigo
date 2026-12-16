import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createProjectsWorkspaceModule } from "../server.ts";
import { optimisticProjectAutoStart, updateProjectOptimistically } from "./project-client.ts";
import { createTestHarness } from "./testing/workspace-sync-harness.ts";
import { projectsCollectionDescriptor } from "./workspace-content-collections.ts";
import {
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  type WorkspaceSyncCollectionDescriptor,
} from "./workspace-sync-client.ts";
import { workspaceOptimisticOpSchema } from "./workspace-sync-outbox.ts";

interface TreeNode {
  [key: string]: unknown;
  id: string;
  title: string;
  parentId: string | null;
  sortKey: string;
  deletedAt: number | null;
  updatedAt: number;
}

const treeNodeSchema: z.ZodType<TreeNode> = z.strictObject({
  id: z.string().min(1),
  title: z.string(),
  parentId: z.string().nullable(),
  sortKey: z.string(),
  deletedAt: z.number().int().nullable(),
  updatedAt: z.number().int(),
});

const treeNodesDescriptor: WorkspaceSyncCollectionDescriptor<TreeNode> = defineWorkspaceCollection({
  name: "tree_nodes",
  schema: treeNodeSchema,
  getKey: (node) => node.id,
});

describe("WorkspaceSyncClient generic patch overlay", () => {
  it("validates business-agnostic patch ops and rejects legacy project_overlay ops", () => {
    const valid = workspaceOptimisticOpSchema.safeParse({
      collection: "documents",
      op: "patch",
      id: "doc-1",
      patch: { parentId: "doc-parent", sortKey: "a0" },
      when: [
        { field: "deletedAt", op: "eq", value: null },
        { field: "status", op: "in", values: ["backlog", "planned"] },
        { field: "updatedAt", op: "lt", value: 500 },
      ],
    });
    expect(valid.success).toBe(true);

    const legacy = workspaceOptimisticOpSchema.safeParse({
      collection: "projects",
      op: "project_overlay",
      overlay: { kind: "restore", id: "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9", now: 100 },
    });
    expect(legacy.success).toBe(false);
  });

  it("composes atomic field-group patches without clobbering unrelated fields and honors conditions", async () => {
    const harness = createTestHarness();
    const session = openWorkspaceSyncSession({
      workspaceId: "ws-patch-compose",
      serviceOrigin: "https://api.test",
      getToken: () => "tok-alice",
      collections: [treeNodesDescriptor],
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
    });
    try {
      await harness.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-patch-compose",
          workspaceKey: "DOC",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "alice", role: "owner" }],
        },
        { init: true },
      );
      await session.ready;

      const collection = session.getCollection(treeNodesDescriptor);
      collection.applyOptimisticUpsert("seed", {
        id: "node-1",
        title: "Original title",
        parentId: null,
        sortKey: "a0",
        deletedAt: null,
        updatedAt: 100,
      });

      // Local title projection and an atomic `{ parentId, sortKey }` move compose without overwriting each other.
      collection.applyOptimisticPatch("local-title", "node-1", { title: "Draft title" });
      collection.applyOptimisticPatch(
        "move-position",
        "node-1",
        { parentId: "folder-2", sortKey: "b5" },
        [{ field: "deletedAt", op: "eq", value: null }],
      );
      expect(collection.get("node-1")).toEqual({
        id: "node-1",
        title: "Draft title",
        parentId: "folder-2",
        sortKey: "b5",
        deletedAt: null,
        updatedAt: 100,
      });

      // Clearing the title overlay preserves the pending atomic position patch.
      collection.clearOptimistic("local-title");
      expect(collection.get("node-1")).toEqual({
        id: "node-1",
        title: "Original title",
        parentId: "folder-2",
        sortKey: "b5",
        deletedAt: null,
        updatedAt: 100,
      });

      // Conditional `lt` monotonic timestamp only advances when `updatedAt < value`.
      collection.applyOptimisticPatch("bump-old", "node-1", { updatedAt: 50 }, [
        { field: "updatedAt", op: "lt", value: 50 },
      ]);
      expect(collection.get("node-1")?.updatedAt).toBe(100);
      collection.applyOptimisticPatch("bump-new", "node-1", { updatedAt: 250 }, [
        { field: "updatedAt", op: "lt", value: 250 },
      ]);
      expect(collection.get("node-1")?.updatedAt).toBe(250);

      // Invalid schema values in a patch are safely ignored rather than corrupting the row.
      harness.setOnline(false);
      await expect.poll(() => session.getStatus()).toBe("disconnected");
      const invalidMutation = session
        .mutate({
          mutationId: "invalid-field",
          type: "tree.noop",
          payload: {},
          optimistic: [
            {
              collection: "tree_nodes",
              op: "patch",
              id: "node-1",
              patch: { title: 123 },
            },
          ],
        })
        .catch(() => undefined);
      await expect.poll(() => session.getPendingCount()).toBe(1);
      expect(collection.get("node-1")?.title).toBe("Original title");

      // Patching a missing row is a no-op.
      collection.applyOptimisticPatch("missing-row", "does-not-exist", { title: "Ghost" });
      expect(collection.get("does-not-exist")).toBeUndefined();
      session.close();
      await invalidMutation;
    } finally {
      session.close();
      harness.close();
    }
  });

  it("handles conditional Project auto_start and status lifecycle transitions via generic patches", async () => {
    const harness = createTestHarness({ modules: [createProjectsWorkspaceModule()] });
    const workspaceId = "ws-project-autostart";
    const plannedId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f1";
    const pausedId = "770a1cdc-c11b-4c1f-98ac-ba8c680e45f2";
    await harness.kernel.applyRosterSnapshot(
      {
        workspaceId,
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "alice", role: "owner", name: "Alice" }],
      },
      { init: true },
    );
    await harness.kernel.executeMutation({
      accountId: "alice",
      mutationId: "seed-planned",
      type: "projects.create",
      payload: { id: plannedId, name: "Planned", status: "planned" },
    });
    await harness.kernel.executeMutation({
      accountId: "alice",
      mutationId: "seed-paused",
      type: "projects.create",
      payload: { id: pausedId, name: "Paused", status: "paused" },
    });

    const session = openWorkspaceSyncSession({
      workspaceId,
      serviceOrigin: "https://api.test",
      getToken: () => "tok-alice",
      collections: [projectsCollectionDescriptor],
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
    });
    try {
      await session.ready;
      harness.setOnline(false);
      await expect.poll(() => session.getStatus()).toBe("disconnected");

      const plannedOps = optimisticProjectAutoStart(session, plannedId, 5_000);
      expect(plannedOps.every((op) => op.op === "patch")).toBe(true);
      const pausedOps = optimisticProjectAutoStart(session, pausedId, 5_000);
      expect(pausedOps.every((op) => op.op === "patch")).toBe(true);

      // Simulate enqueueing auto-start patches on both Projects while offline.
      const pending: Promise<unknown>[] = [
        session
          .mutate({
            mutationId: "auto-start-planned",
            type: "tasks.noop",
            payload: {},
            optimistic: plannedOps,
          })
          .catch(() => undefined),
        session
          .mutate({
            mutationId: "auto-start-paused",
            type: "tasks.noop",
            payload: {},
            optimistic: pausedOps,
          })
          .catch(() => undefined),
      ];

      const projects = session.getCollection(projectsCollectionDescriptor);
      expect(projects.get(plannedId)).toMatchObject({
        status: "in_progress",
        startedAt: 5_000,
        closedAt: null,
      });
      // Paused Project must NOT auto-start.
      expect(projects.get(pausedId)).toMatchObject({
        status: "paused",
        startedAt: null,
      });

      // Completing an active Project sets `closedAt`, then reopening clears `closedAt` while keeping `startedAt`.
      const completed = updateProjectOptimistically(session, {
        id: plannedId,
        status: "completed",
      });
      expect(projects.get(plannedId)?.status).toBe("completed");
      expect(projects.get(plannedId)?.closedAt).not.toBeNull();
      expect(projects.get(plannedId)?.startedAt).toBe(5_000);

      const reopened = updateProjectOptimistically(session, { id: plannedId, status: "planned" });
      expect(projects.get(plannedId)?.status).toBe("planned");
      expect(projects.get(plannedId)?.closedAt).toBeNull();
      expect(projects.get(plannedId)?.startedAt).toBe(5_000);

      if (completed) pending.push(completed.confirmed.catch(() => undefined));
      if (reopened) pending.push(reopened.confirmed.catch(() => undefined));
      await expect.poll(() => session.getPendingCount()).toBe(4);
      session.close();
      await Promise.all(pending);
    } finally {
      session.close();
      harness.close();
    }
  });
});
