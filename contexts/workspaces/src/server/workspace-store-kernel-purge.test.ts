import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { WorkspaceStoreKernel, type WorkspaceContentModule } from "./workspace-store-kernel.ts";

// Post-commit entity purge retries: a failed cleanup keeps the retry alarm and the next kernel run reruns it.

it("retries post-commit entity purge hooks after a failed cleanup and a kernel restart", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    let now = 1000;
    let alarmTime: number | null = null;
    let cleanupAvailable = false;
    const cleaned: string[] = [];
    const modules: WorkspaceContentModule[] = [
      {
        name: "content",
        mutations: {
          "content.purge": (ctx) => {
            ctx.emitLifecycleEvent({
              kind: "entity_purged",
              workspaceId: ctx.workspaceId,
              entityType: "example",
              entityId: "part:with:separators",
              actorAccountId: null,
              now: ctx.now,
            });
            return { purged: true };
          },
        },
        hooks: {
          onEntityPurged: (_ctx, event) => {
            if (!cleanupAvailable) throw new Error("Room temporarily unavailable");
            cleaned.push(event.entityId);
          },
        },
      },
    ];
    const createKernel = () =>
      new WorkspaceStoreKernel({
        store,
        modules,
        now: () => now,
        alarmScheduler: {
          setAlarm: async (time) => {
            alarmTime = time;
          },
          deleteAlarm: async () => {
            alarmTime = null;
          },
          getAlarm: async () => alarmTime,
        },
      });
    const kernel = createKernel();
    await kernel.applyRosterSnapshot({
      workspaceId: "ws-purge",
      workspaceKey: "PUR",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "owner", role: "owner", name: "Ada" }],
    });
    await expect(
      kernel.executeMutation({
        accountId: "owner",
        mutationId: "purge",
        type: "content.purge",
        payload: {},
      }),
    ).resolves.toMatchObject({ result: { purged: true } });
    expect(cleaned).toEqual([]);
    if (alarmTime === null) throw new Error("Expected a scheduled purge retry.");
    expect(alarmTime).toBeGreaterThan(now);

    cleanupAvailable = true;
    now = alarmTime;
    const restarted = createKernel();
    await restarted.onAlarm();
    expect(cleaned).toEqual(["part:with:separators"]);
    await restarted.onAlarm();
    expect(cleaned).toEqual(["part:with:separators"]);
  } finally {
    store.close();
  }
});
