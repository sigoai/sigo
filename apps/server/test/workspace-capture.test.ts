import "fake-indexeddb/auto";
import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "@sigo/collab/schema";
import {
  workspaceSyncRpcBasePath,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "@sigo/workspaces/contract";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { boundedCapture } from "../src/workspace-store-capture.ts";
import { createTestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { createWorkspace } from "./workspace-members-helpers.ts";

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function setup() {
  const svc = await startService();
  service = svc;
  const d1 = await svc.d1();
  const owner = await createTestAccount(d1);
  const id = String((await createWorkspace(svc, owner)).id);
  const rpc = async (operation: string, args?: unknown) =>
    JSON.parse(await grantRpc(d1, id, operation, { subject: JSON.stringify(args) })) as unknown;
  const create = async (task: string) => {
    const result = await svc.fetch(workspaceSyncRpcBasePath(id) + "/mutate", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + owner.sessionToken,
        "Content-Type": "application/json",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        "x-sigo-recovery-generation": "1",
      },
      body: JSON.stringify({
        json: {
          recoveryGeneration: 1,
          mutationId: task,
          type: "tasks.create",
          payload: { id: task, title: task },
        },
      }),
    });
    expect(result.status).toBe(200);
  };
  return { id, svc, d1, rpc, owner, create };
}

test("a recovery slice contains receipts and an uninitialized body, never a later write", async () => {
  const { id, create, rpc, d1 } = await setup();
  await create("first");
  const point = await rpc("capture");
  expect(point).toMatchObject({
    workspaceId: id,
    bindingId: id,
    recoveryGeneration: 1,
    rosterVersion: 1,
    rooms: [{ roomId: "task-description:first", state: "uninitialized" }],
  });
  const { pointId } = z.object({ pointId: z.uuid() }).parse(point);
  await create("second");
  expect(await rpc("slice", { pointId, table: "tasks" })).toMatchObject([{ id: "first" }]);
  expect(await rpc("slice", { pointId, table: "ws_mutations" })).toMatchObject([
    { mutation_id: "first" },
  ]);
  expect(await rpc("capture")).toMatchObject({ workspaceId: id });
  await expect(rpc("slice", { pointId, table: "tasks" })).rejects.toThrow(
    "Recovery slice unavailable",
  );
  await d1.prepare("UPDATE workspaces SET version=version+1 WHERE id=?").bind(id).run();
  expect(await rpc("capture")).toBeNull();
  expect(await rpc("captureForBackup")).toEqual({
    error: "Workspace capture stopped while matching the current grants to the journal",
  });
});

test("paused upload prevents a mixed cut across concurrent closed rooms", async () => {
  const { id, rpc, create, owner, svc } = await setup();
  for (const key of ["alpha", "beta", "empty"]) await create(key);
  await Promise.all(
    ["alpha", "beta"].map(async (key) => {
      const response = await svc.fetch(collabRoomSyncPath(id, formatTaskDescriptionRoomId(key)), {
        method: "POST",
        headers: {
          Authorization: "Bearer " + owner.sessionToken,
          "Content-Type": "application/json",
          [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
          "x-sigo-recovery-generation": "1",
        },
        body: JSON.stringify({
          generation: 1,
          update: Buffer.from(markdownToYjsState(key)).toString("base64"),
        }),
      });
      expect(response.status).toBe(200);
    }),
  );
  expect(await rpc("captureDuringUpload")).toBeNull();
  expect(await rpc("captureAfterDrain")).toMatchObject({ workspaceId: id });
  await rpc("recovery", {
    type: "admit",
    bindingId: id,
    ticket: crypto.randomUUID(),
    roomId: formatTaskDescriptionRoomId("alpha"),
  });
  const point = await rpc("capture");
  expect(point).toMatchObject({
    rooms: [
      {
        roomId: "task-description:alpha",
        state: "closed",
        generation: 1,
        snapshotSeq: 0,
        tailSeq: 1,
      },
      {
        roomId: "task-description:beta",
        state: "closed",
        generation: 1,
        snapshotSeq: 0,
        tailSeq: 1,
      },
      { roomId: "task-description:empty", state: "uninitialized" },
    ],
  });
  const { pointId } = z.object({ pointId: z.uuid() }).parse(point);
  const roomId = "task-description:alpha";
  const [row] = z
    .tuple([z.object({ update_blob: z.string() })])
    .parse(await rpc("slice", { pointId, roomId, table: "collab_update_log" }));
  expect(yjsStateToMarkdown(Buffer.from(row.update_blob, "base64"))).toBe("alpha");
  expect(await rpc("slice", { pointId, roomId, table: "collab_snapshot" })).toEqual([]);
  await expect
    .poll(
      async () => {
        const next = await rpc("capture");
        const parsed = z
          .object({
            pointId: z.uuid(),
            rooms: z.array(z.object({ snapshotSeq: z.number().optional() })),
          })
          .safeParse(next);
        if (!parsed.success || parsed.data.rooms[0]?.snapshotSeq !== 1) return null;
        const [snapshot] = z
          .tuple([z.object({ state: z.string() })])
          .parse(
            await rpc("slice", { pointId: parsed.data.pointId, roomId, table: "collab_snapshot" }),
          );
        return yjsStateToMarkdown(Buffer.from(snapshot.state, "base64"));
      },
      { interval: 500, timeout: 10000 },
    )
    .toBe("alpha");
  await rpc("register", {
    roomId: "task-description:empty",
    entityType: "task",
    entityId: "empty",
  });
  expect(await rpc("capture")).toBeNull();
  expect(await rpc("captureForBackup")).toEqual({
    error: "Workspace capture stopped while pinning the collaboration rooms (missing source room)",
  });
});

test.runIf(process.env["SIGO_CAPTURE_BENCHMARK"] === "1")(
  "measure paired mutation acknowledgement latency",
  async () => {
    const { id, svc, owner, rpc } = await setup();
    const { IDBFactory } = await import("fake-indexeddb");
    const { openWorkspaceSyncSession } = await import("@sigo/workspaces/client");
    const { tasksCollectionDescriptor } = await import("@sigo/tasks/client");
    const { createControllableMiniflareNetwork } = await import("./workspace-sync-test-network.ts");
    const net = createControllableMiniflareNetwork(svc);
    const session = openWorkspaceSyncSession({
      workspaceId: id,
      serviceOrigin: svc.origin.origin,
      getToken: () => owner.sessionToken,
      collections: [tasksCollectionDescriptor],
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      connectWebSocket: net.connectWebSocket,
      fetch: net.fetch,
    });
    try {
      await session.ready;
      const create = (task: string) =>
        session.mutate({
          mutationId: task,
          type: "tasks.create",
          payload: { id: task, title: task },
        });
      const overhead: number[] = [];
      let misses = 0;
      for (let i = 0; i < 100; i++) {
        const before = performance.now();
        await create("base-" + String(i));
        const baseline = performance.now() - before;
        const during = performance.now();
        const pending = rpc("capture");
        await create("capture-" + String(i));
        overhead.push(Math.max(0, performance.now() - during - baseline));
        if (!(await pending)) misses++;
      }
      overhead.sort((a, b) => a - b);
      const report = {
        samples: overhead.length,
        p50: overhead[49],
        p99: overhead[98],
        max: overhead[99],
        misses,
      };
      console.info("Miniflare paired mutation latency (ms)", report);
      const output = process.env["SIGO_CAPTURE_REPORT"];
      if (output) {
        const { writeFileSync } = await import("node:fs");
        writeFileSync(output, JSON.stringify({ ...report, overhead }, null, 2));
      }
      expect(misses).toBeLessThan(100);
    } finally {
      session.close();
    }
  },
  300_000,
);

test("one second abandons a blocked periodic capture without accepting late success", async () => {
  vi.useFakeTimers();
  try {
    const first = boundedCapture(
      () => new Promise<string>((resolve) => setTimeout(() => resolve("late"), 1001)),
    );
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1);
    await expect(first).resolves.toBeNull();
    await expect(boundedCapture(async () => "fresh")).resolves.toBe("fresh");
  } finally {
    vi.useRealTimers();
  }
});
