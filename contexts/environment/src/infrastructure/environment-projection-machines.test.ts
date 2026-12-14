import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { CoreSessions } from "./core-sessions.ts";
import { root, startFakeProjectionCore } from "./environment-projection-test-harness.ts";
import type { DocInvalidatedEvent, EnvironmentTerminalDelta } from "./environment-projection.ts";

describe("EnvironmentProjection 共享实时投影与寻址", () => {
  test("delta 携带机器目标与移除信号，readTerminal 复用共享会话，missed 同步通知机器目标文档失效", async () => {
    const socketPath = join(root, "core-machine-delta.sock");
    const core = await startFakeProjectionCore(socketPath);
    core.setListMachines([
      {
        id: "machine-tx",
        name: "tx",
        state: "connected",
        since_ms: null,
        why: null,
        host: "tx-host",
        version: "0.1.22",
        target: "tx-host",
        session: null,
        temporary: false,
        via: false,
        keeps_running_after_logout: null,
        logout_linger_user: null,
      },
    ]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-3",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const deltas: EnvironmentTerminalDelta[] = [];
    const docInvalidations: DocInvalidatedEvent[] = [];
    projection.subscribeDeltas((delta) => deltas.push(delta));
    projection.onDocInvalidated((event) => docInvalidations.push(event));

    try {
      await projection.ensureReady();
      await expect
        .poll(() => deltas.some((d) => d.machines?.some((m) => m.id === "machine-tx")))
        .toBe(true);

      // currentDeltas returns raw terminal facts and machine list for currently ready cores.
      const current = projection.currentDeltas();
      expect(current).toHaveLength(1);
      expect(current[0]?.coreId).toBe("core-proj-1");
      expect(current[0]?.machines?.map((m) => m.id)).toEqual(["machine-tx"]);

      // readTerminal reuses the shared control session (zero new framed connections).
      const framedBefore = core.stats().framedConnections;
      const fetched = await projection.readTerminal("core-proj-1", "t1");
      expect(fetched).toMatchObject({ address: "t1", name: "shell" });
      expect(core.stats().framedConnections).toBe(framedBefore);
      expect(core.stats().getCalls).toBe(1);

      // After missed, both local core and connected machine targets receive docInvalidated signals.
      docInvalidations.length = 0;
      core.pushMissed([{ address: "t1", name: "shell", state: "live" }]);
      await expect
        .poll(() =>
          docInvalidations
            .filter((e) => e.reason === "missed")
            .map((e) => e.coreId)
            .sort(),
        )
        .toEqual(["core-proj-1", "machine-tx"]);

      // On reset, emit a removed signal to delta subscribers.
      projection.reset();
      expect(deltas.at(-1)).toMatchObject({
        coreId: "core-proj-1",
        origin: "snapshot",
        removed: true,
      });
    } finally {
      sessions.close();
    }
  });

  test("机器目标身份失配（identity_mismatch）后不向其误发 docInvalidated，且 readTerminal 拒绝被拦截前缀", async () => {
    const socketPath = join(root, "core-machine-mismatch-doc.sock");
    const core = await startFakeProjectionCore(socketPath);
    const makeMachine = (id: string) => ({
      id,
      name: "tx",
      state: "connected",
      since_ms: null,
      why: null,
      host: "tx-host",
      version: "0.1.22",
      target: "tx-host",
      session: null,
      temporary: false,
      via: false,
      keeps_running_after_logout: null,
      logout_linger_user: null,
    });
    core.setListMachines([makeMachine("machine-tx-old")]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-4",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const docInvalidations: DocInvalidatedEvent[] = [];
    projection.onDocInvalidated((event) => docInvalidations.push(event));

    try {
      await projection.ensureReady();
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.machines.some((m) => m.id === "machine-tx-old" && m.state === "connected"),
        )
        .toBe(true);

      // Simulate same-named machine changing permanent identity followed by missed: must lock to identity_mismatch and never emit docInvalidated for the mismatched target.
      docInvalidations.length = 0;
      core.setListMachines([makeMachine("machine-tx-new")]);
      core.pushMissed([
        { address: "t1", name: "shell", state: "live" },
        { address: "tx/t9", name: "rogue", state: "live" },
      ]);

      await expect
        .poll(
          () => projection.getSnapshot()?.machines.find((m) => m.id === "machine-tx-old")?.state,
        )
        .toBe("identity_mismatch");

      expect(
        docInvalidations.some((e) => e.coreId === "core-proj-1" && e.reason === "missed"),
      ).toBe(true);
      expect(
        docInvalidations.some(
          (e) => e.coreId === "machine-tx-old" || e.coreId === "machine-tx-new",
        ),
      ).toBe(false);
      await expect(projection.readTerminal("core-proj-1", "tx/t9")).rejects.toThrow(
        /identity mismatch/i,
      );
    } finally {
      sessions.close();
    }
  });

  test("events.subscribe 首包与增量事件及 CLOSE 同 chunk 到达时不丢事件、不触发 TDZ 且自动重订阅（Spec C1）", async () => {
    const socketPath = join(root, "core-same-chunk-race.sock");
    const core = await startFakeProjectionCore(socketPath);
    // Hold supplementary read so it cannot overwrite same-chunk events, isolating the sequence of events.subscribe initial frame + same-chunk delta event + CLOSE.
    core.setHoldList(true);
    core.setCoalesceFirstSubscribe({
      event: { type: "title", terminal: "t1", data: { title: "same-chunk-title" } },
      closeAfter: true,
    });

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-c1",
      environmentName: () => "Mac",
      projection: { resubscribeBaseDelayMs: 40, resubscribeMaxDelayMs: 120 },
    });
    const projection = sessions.projection!;
    const seenTitles: string[] = [];
    projection.subscribeStream((event) => {
      if (event.kind === "delta" && event.upserts) {
        for (const terminal of event.upserts) {
          seenTitles.push(terminal.title);
        }
      }
    });

    try {
      await projection.ensureReady();
      // Same-chunk delta events must be consumed after initial frame initialization instead of being written first and wiped by terminals.clear().
      expect(seenTitles).toContain("same-chunk-title");

      // Same-chunk CLOSE must trigger same-session auto-resubscribe rather than hitting a TDZ crash or stalling permanently.
      await expect.poll(() => core.stats().subscribeCalls).toBeGreaterThanOrEqual(2);
      expect(core.stats().framedConnections).toBe(1);
    } finally {
      sessions.close();
    }
  });

  test("全量补读 #supplementDirectory 清理在结果中已消失且 seq <= startSeq 的机器旧终端，保留 seq > startSeq 的新事件终端（Spec C4）", async () => {
    const socketPath = join(root, "core-machine-cleanup.sock");
    const core = await startFakeProjectionCore(socketPath);
    const txMachine = {
      id: "machine-tx",
      name: "tx",
      state: "connected",
      since_ms: null,
      why: null,
      host: "tx-host",
      version: "0.1.22",
      target: "tx-host",
      session: null,
      temporary: false,
      via: false,
      keeps_running_after_logout: null,
      logout_linger_user: null,
    };
    core.setListMachines([txMachine]);
    core.setSnapshotTerminals([
      { address: "t1", name: "shell", title: "local", state: "live" },
      { address: "tx/t1", name: "keep", title: "keep", state: "live" },
      { address: "tx/t2", name: "gone", title: "gone", state: "live" },
    ]);
    core.setListTerminals([
      { address: "t1", name: "shell", title: "local", state: "live" },
      { address: "tx/t1", name: "keep", title: "keep", state: "live" },
      { address: "tx/t2", name: "gone", title: "gone", state: "live" },
    ]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-c4",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;

    try {
      await projection.ensureReady();
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores.find((c) => c.coreId === "machine-tx")
            ?.terminals.map((t) => t.address)
            .sort(),
        )
        .toEqual(["t1", "t2"]);

      // Simulate full supplementary read after machine recovery: tx/t2 exited and was removed remotely, leaving only tx/t1;
      // meanwhile, after the read was sent and before its reply arrived, tx/t3 was created via live events (seq > startSeq).
      core.setHoldList(true);
      core.setListTerminals([
        { address: "t1", name: "shell", title: "local", state: "live" },
        { address: "tx/t1", name: "keep", title: "keep", state: "live" },
      ]);

      void projection.syncHostTerminals(socketPath);
      await core.waitListHeld();

      core.pushEvent("created", "tx/t3", {
        address: "tx/t3",
        name: "fresh",
        title: "fresh",
        state: "live",
      });
      // Wait for live events to merge into the directory before releasing the delayed backfill.
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores.find((c) => c.coreId === "machine-tx")
            ?.terminals.map((t) => t.address),
        )
        .toContain("t3");

      core.releaseHeldLists();
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores.find((c) => c.coreId === "machine-tx")
            ?.terminals.map((t) => t.address)
            .sort(),
        )
        .toEqual(["t1", "t3"]);
    } finally {
      sessions.close();
    }
  });
});
