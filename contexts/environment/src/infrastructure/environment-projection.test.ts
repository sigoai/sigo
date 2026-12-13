import { join } from "node:path";

import { describe, expect, test } from "vitest";

import type { EnvironmentStreamEvent } from "../contract.ts";
import { CoreInputUnavailable, CoreSessions } from "./core-sessions.ts";
import { root, startFakeProjectionCore } from "./environment-projection-test-harness.ts";
import type { DocInvalidatedEvent, EnvironmentTerminalDelta } from "./environment-projection.ts";

describe("EnvironmentProjection 共享实时投影与寻址", () => {
  test("单连接唯一逻辑事件订阅：增量推送、doc 失效回调、已结束终端补读与防竞态覆盖/复活", async () => {
    const socketPath = join(root, "core.sock");
    const core = await startFakeProjectionCore(socketPath);
    // Hold the post-initial terminal.list { all: true } supplementary read to create concurrent update and delete races.
    core.setHoldList(true);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-1",
      environmentName: () => "Mac",
      projection: { resubscribeBaseDelayMs: 40, resubscribeMaxDelayMs: 120 },
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const deltas: EnvironmentTerminalDelta[] = [];
    const docInvalidations: DocInvalidatedEvent[] = [];
    projection.subscribeStream((event) => streamEvents.push(event));
    projection.subscribeDeltas((delta) => deltas.push(delta));
    projection.onDocInvalidated((event) => docInvalidations.push(event));

    try {
      const initial = await projection.ensureReady();
      expect(initial.revision).toBe(1);
      expect(core.stats().framedConnections).toBe(1);
      expect(core.stats().subscribeCalls).toBe(1);

      // Wait until the supplementary read request is sent and held in flight (listTerminals still has old title, t2, and finished t3).
      await core.waitListHeld();

      // Before the supplementary read returns, push concurrent update (t1 title), removal (t2 removed), and doc change over the event stream.
      core.pushEvent("title", "t1", { title: "concurrent-new-title" });
      core.pushEvent("removed", "t2", null);
      core.pushEvent("doc", "", { name: "herdr-app", version: 5 });

      // Wait for the event stream to consume all three events (ordered on the same channel, so receiving the final doc means the first two arrived).
      await expect.poll(() => docInvalidations.length).toBeGreaterThan(0);

      // Release the delayed terminal.list { all: true } response (containing stale t1 title "initial", deleted t2, and finished t3).
      core.releaseHeldLists();
      // Wait for the backfill merge to complete (finished t3 can only come from backfill).
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores[0]?.terminals.some((t) => t.address === "t3" && t.exitCode === 137),
        )
        .toBe(true);

      const after = projection.getSnapshot()!;
      const terminals = after.directory.cores[0]?.terminals ?? [];

      // 1) t1 preserves the concurrent updated title instead of being overwritten by the stale terminal.list!
      expect(terminals.find((t) => t.address === "t1")?.title).toBe("concurrent-new-title");
      // 2) t2 stays deleted instead of being resurrected by the stale terminal.list!
      expect(terminals.find((t) => t.address === "t2")).toBeUndefined();
      // 3) Finished terminal t3 not covered by the event snapshot gets its exitCode and finishedAt via supplementary read!
      expect(terminals.find((t) => t.address === "t3")).toMatchObject({
        address: "t3",
        state: "finished",
        exitCode: 137,
        finishedAt: 9_000,
      });
      // 4) doc invalidation callback receives version: 5, and deltas distinguish snapshot vs event origin.
      expect(docInvalidations).toContainEqual({
        coreId: "core-proj-1",
        docName: "herdr-app",
        version: 5,
        reason: "event",
      });
      expect(deltas.some((d) => d.origin === "snapshot")).toBe(true);
      expect(deltas.some((d) => d.origin === "event" && d.changedAddress === "t1")).toBe(true);

      // 5) Steady-state list() and find() read from the shared projection without extra terminal.list calls; actual ops verify state in core.
      const listsBefore = core.stats().listCalls;
      const found = await sessions.find("core-proj-1", AbortSignal.timeout(2_000));
      expect(found?.coreId).toBe("core-proj-1");
      await sessions.list(AbortSignal.timeout(2_000), { finished: true });
      expect(core.stats().listCalls).toBe(listsBefore);

      // Real input goes to core: sending input to finished t3 is rejected by core with CoreInputUnavailable.
      await expect(
        found!.input("t3", { text: "hello" }, AbortSignal.timeout(2_000)),
      ).rejects.toBeInstanceOf(CoreInputUnavailable);
      // Sending input to non-existent t999 is also rejected by core.
      await expect(
        found!.input("t999", { text: "hello" }, AbortSignal.timeout(2_000)),
      ).rejects.toBeInstanceOf(CoreInputUnavailable);
    } finally {
      sessions.close();
    }
  });

  test("forwards core size events as terminal grid changes and ignores malformed ones", async () => {
    const socketPath = join(root, "core-size.sock");
    const core = await startFakeProjectionCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-size",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const sizes: unknown[] = [];
    const stop = projection.onTerminalSize((event) => sizes.push(event));
    try {
      await projection.ensureReady();
      core.pushEvent("size", "t1", { cols: 0, rows: 30 });
      core.pushEvent("size", "t1", { cols: 70, rows: 20 });
      await expect
        .poll(() => sizes)
        .toEqual([{ coreId: "core-proj-1", address: "t1", cols: 70, rows: 20 }]);
      stop();
      core.pushEvent("size", "t1", { cols: 90, rows: 28 });
      core.pushEvent("doc", "", { name: "herdr-app", version: 6 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sizes).toHaveLength(1);
    } finally {
      sessions.close();
    }
  });

  test("事件流单独中断保留上次目录、不判失联、同会话自动退避重订阅，missed 快照校正目录并触发 doc 失效", async () => {
    const socketPath = join(root, "core-ev-drop.sock");
    const core = await startFakeProjectionCore(socketPath);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-2",
      environmentName: () => "Mac",
      projection: { resubscribeBaseDelayMs: 40, resubscribeMaxDelayMs: 120 },
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const docInvalidations: DocInvalidatedEvent[] = [];
    const deltas: EnvironmentTerminalDelta[] = [];
    // The "syncing" state while the event channel is closed lasts only until backoff resubscribe completes: capture the snapshot right when the status event fires instead of timing a sleep.
    let duringSync: ReturnType<typeof projection.getSnapshot> | undefined;
    projection.subscribeStream((event) => {
      streamEvents.push(event);
      if (event.kind === "status" && event.freshness === "syncing")
        duringSync ??= projection.getSnapshot();
    });
    projection.onDocInvalidated((event) => docInvalidations.push(event));
    projection.subscribeDeltas((delta) => deltas.push(delta));

    try {
      await projection.ensureReady();
      await expect.poll(() => core.stats().subscribeCalls).toBe(1);
      expect(core.stats().framedConnections).toBe(1);

      // Server closes only the event channel (keeping channel 0 open): retain last directory, stay connected, and mark syncing.
      core.setSnapshotTerminals([
        { address: "t1", name: "shell", title: "after-resub", state: "live" },
      ]);
      core.setListTerminals([
        { address: "t1", name: "shell", title: "after-resub", state: "live" },
      ]);
      core.closeEventChannelOnly();

      await expect.poll(() => duringSync !== undefined).toBe(true);
      expect(duringSync?.localCore.state).toBe("connected");
      expect(duringSync?.localCore.freshness).toBe("syncing");
      expect(duringSync?.directory.cores[0]?.terminals.length).toBeGreaterThanOrEqual(2);

      // Wait for backoff auto-resubscribe to finish: reuses the same framed connection and freshness returns to fresh.
      // Wait for the resubscribe call itself before waiting for fresh (checking fresh alone could match the pre-resubscribe state).
      await expect.poll(() => core.stats().subscribeCalls).toBe(2);
      await expect.poll(() => projection.getSnapshot()?.localCore.freshness).toBe("fresh");
      expect(core.stats().framedConnections).toBe(1);
      const recovered = projection.getSnapshot()!;
      expect(recovered.localCore.state).toBe("connected");
      expect(recovered.localCore.freshness).toBe("fresh");
      expect(recovered.directory.cores[0]?.terminals.find((t) => t.address === "t1")?.title).toBe(
        "after-resub",
      );

      // Push missed snapshot: reconcile directory, mark origin === "missed", and emit layout invalidation signal.
      core.setListTerminals([
        { address: "t5", name: "missed-live", state: "live" },
        { address: "t6", name: "missed-fin", state: "finished", exit_code: 1, finished_ms: 5_000 },
      ]);
      core.pushMissed([{ address: "t5", name: "missed-live", state: "live" }]);

      await expect
        .poll(() => projection.getSnapshot()?.directory.cores[0]?.terminals.map((t) => t.address))
        .toContain("t6");
      const afterMissed = projection.getSnapshot()!;
      const addrs = afterMissed.directory.cores[0]?.terminals.map((t) => t.address) ?? [];
      expect(addrs).toContain("t5");
      expect(addrs).toContain("t6");
      expect(addrs).not.toContain("t1");
      expect(
        afterMissed.directory.cores[0]?.terminals.find((t) => t.address === "t6"),
      ).toMatchObject({ state: "finished", exitCode: 1, finishedAt: 5_000 });
      expect(deltas.some((d) => d.origin === "missed")).toBe(true);
      expect(docInvalidations.some((d) => d.reason === "missed")).toBe(true);
      expect(streamEvents.some((e) => e.kind === "snapshot" && e.reason === "missed")).toBe(true);
    } finally {
      sessions.close();
    }
  });
});
