import { describe, expect, test } from "vitest";

import {
  applyEnvironmentStreamEvent,
  ENVIRONMENT_STREAM_PATH,
  environmentStreamEventSchema,
  readEnvironmentStreamEvents,
  type EnvironmentProjectionState,
  type EnvironmentStreamEvent,
} from "./contract.ts";

function makeSnapshot(
  revision: number,
  generation: number,
  terminals: {
    terminalId: string;
    name?: string | null;
    title?: string;
    state: "live" | "finished";
    exitCode?: number | null;
    finishedAt?: number | null;
  }[],
  freshness: "fresh" | "stale" | "syncing" = "fresh",
): Extract<EnvironmentStreamEvent, { kind: "snapshot" }> {
  return environmentStreamEventSchema.parse({
    kind: "snapshot",
    revision,
    generation,
    reason: "initial",
    localCore: {
      state: "connected",
      generation,
      freshness,
      lastSyncedAt: 1_000,
    },
    machines: [],
    directory: {
      environmentId: "env-1",
      name: "Mac",
      freshness,
      coreStatus: {
        state: "connected",
        generation,
        freshness,
        lastSyncedAt: 1_000,
      },
      cores: [
        {
          coreId: "core-1",
          name: "默认 core",
          freshness,
          terminals: terminals.map((t) => ({
            terminalId: t.terminalId,
            name: t.name ?? null,
            title: t.title ?? "",
            state: t.state,
            ...(t.exitCode !== undefined && { exitCode: t.exitCode }),
            ...(t.finishedAt !== undefined && { finishedAt: t.finishedAt }),
          })),
        },
      ],
    },
  }) as Extract<EnvironmentStreamEvent, { kind: "snapshot" }>;
}

describe("统一环境投影流契约", () => {
  test("端点路径满足中继 3 段小写正则", () => {
    expect(ENVIRONMENT_STREAM_PATH).toBe("/api/environment/stream");
    expect(/^\/api\/[a-z]+(?:\/[a-z]+){0,2}$/.test(ENVIRONMENT_STREAM_PATH)).toBe(true);
  });

  test("按顺序消费 snapshot、delta、status、heartbeat，并拒绝旧代次与跳号增量", () => {
    let current: EnvironmentProjectionState | undefined;

    const snap1 = makeSnapshot(1, 1, [{ terminalId: "t1", name: "shell", state: "live" }]);
    const r1 = applyEnvironmentStreamEvent(current, snap1);
    expect(r1.resyncRequired).toBe(false);
    current = r1.state;
    expect(current?.revision).toBe(1);
    expect(current?.directory.cores[0]?.terminals).toHaveLength(1);

    // Delta upsert + update finished exit code.
    const delta2 = environmentStreamEventSchema.parse({
      kind: "delta",
      revision: 2,
      generation: 1,
      coreId: "core-1",
      upserts: [
        {
          terminalId: "t2",
          name: "build",
          title: "done",
          state: "finished",
          exitCode: 42,
          finishedAt: 2_000,
        },
      ],
    });
    const r2 = applyEnvironmentStreamEvent(current, delta2);
    expect(r2.resyncRequired).toBe(false);
    current = r2.state;
    expect(current?.revision).toBe(2);
    expect(current?.directory.cores[0]?.terminals).toContainEqual(
      expect.objectContaining({
        terminalId: "t2",
        state: "finished",
        exitCode: 42,
        finishedAt: 2_000,
      }),
    );

    // Delta remove t1.
    const delta3 = environmentStreamEventSchema.parse({
      kind: "delta",
      revision: 3,
      generation: 1,
      coreId: "core-1",
      removes: ["t1"],
    });
    const r3 = applyEnvironmentStreamEvent(current, delta3);
    expect(r3.resyncRequired).toBe(false);
    current = r3.state;
    expect(current?.directory.cores[0]?.terminals.map((t) => t.terminalId)).toEqual(["t2"]);

    // Status freshness update to syncing preserves existing terminal directory.
    const status4 = environmentStreamEventSchema.parse({
      kind: "status",
      revision: 4,
      generation: 1,
      freshness: "syncing",
      localCore: {
        state: "connected",
        generation: 1,
        freshness: "syncing",
        lastSyncedAt: 1_000,
      },
    });
    const r4 = applyEnvironmentStreamEvent(current, status4);
    expect(r4.resyncRequired).toBe(false);
    current = r4.state;
    expect(current?.directory.freshness).toBe("syncing");
    expect(current?.directory.cores[0]?.terminals).toHaveLength(1);

    // Revision gap delta (revision 6 != 4 + 1) triggers resyncRequired.
    const gap = environmentStreamEventSchema.parse({
      kind: "delta",
      revision: 6,
      generation: 1,
      coreId: "core-1",
      removes: ["t2"],
    });
    const rGap = applyEnvironmentStreamEvent(current, gap);
    expect(rGap.resyncRequired).toBe(true);
    expect(rGap.state).toBe(current);

    // Newer generation snapshot replaces state and resets revision.
    const snapGen2 = makeSnapshot(10, 2, [{ terminalId: "t9", name: "fresh", state: "live" }]);
    const rGen2 = applyEnvironmentStreamEvent(current, snapGen2);
    expect(rGen2.resyncRequired).toBe(false);
    current = rGen2.state;
    expect(current?.generation).toBe(2);
    expect(current?.directory.cores[0]?.terminals.map((t) => t.terminalId)).toEqual(["t9"]);

    // Stale generation snapshot is safely discarded.
    const staleSnap = makeSnapshot(99, 1, [{ terminalId: "old", state: "live" }]);
    const rStale = applyEnvironmentStreamEvent(current, staleSnap);
    expect(rStale.resyncRequired).toBe(false);
    expect(rStale.state).toBe(current);
  });

  test("readEnvironmentStreamEvents 逐行解析 NDJSON 并在截断时抛错", async () => {
    const snap = makeSnapshot(1, 1, [{ terminalId: "t1", state: "live" }]);
    const hb = environmentStreamEventSchema.parse({
      kind: "heartbeat",
      revision: 1,
      generation: 1,
      at: 5_000,
    });
    const wire = `${JSON.stringify(snap)}\n${JSON.stringify(hb)}\n`;
    async function* chunks() {
      yield wire.slice(0, 25);
      yield wire.slice(25);
    }
    const events: EnvironmentStreamEvent[] = [];
    for await (const event of readEnvironmentStreamEvents(chunks())) {
      events.push(event);
    }
    expect(events).toHaveLength(2);
    expect(events[0]?.kind).toBe("snapshot");
    expect(events[1]?.kind).toBe("heartbeat");

    async function* truncated() {
      yield '{"kind":"heartbeat"';
    }
    await expect(async () => {
      for await (const _ of readEnvironmentStreamEvents(truncated())) {
        // consume
      }
    }).rejects.toThrow("Incomplete environment stream event.");
  });

  test("单机器目标 status / delta 变更只影响该目标，不污染本机 core 与其他正常机器目标", () => {
    const initial = environmentStreamEventSchema.parse({
      kind: "snapshot",
      revision: 1,
      generation: 1,
      reason: "initial",
      localCore: {
        state: "connected",
        generation: 1,
        freshness: "fresh",
        lastSyncedAt: 1_000,
      },
      machines: [
        {
          id: "machine-a",
          name: "alpha",
          sourceCoreId: "core-1",
          state: "connected",
          freshness: "fresh",
          generation: 1,
        },
        {
          id: "machine-b",
          name: "beta",
          sourceCoreId: "core-1",
          state: "connected",
          freshness: "fresh",
          generation: 1,
        },
      ],
      directory: {
        environmentId: "env-1",
        name: "Mac",
        freshness: "fresh",
        cores: [
          { coreId: "core-1", name: "默认 core", freshness: "fresh", terminals: [] },
          {
            coreId: "machine-a",
            name: "alpha",
            freshness: "fresh",
            machine: {
              id: "machine-a",
              name: "alpha",
              state: "connected",
              since: null,
              why: null,
              host: "10.0.0.1",
              version: "0.1.22",
              generation: 1,
            },
            terminals: [{ terminalId: "t1", name: "alpha-shell", state: "live" }],
          },
          {
            coreId: "machine-b",
            name: "beta",
            freshness: "fresh",
            machine: {
              id: "machine-b",
              name: "beta",
              state: "connected",
              since: null,
              why: null,
              host: "10.0.0.2",
              version: "0.1.22",
              generation: 1,
            },
            terminals: [{ terminalId: "t1", name: "beta-shell", state: "live" }],
          },
        ],
      },
    });
    let state = applyEnvironmentStreamEvent(undefined, initial).state;

    // Only machine A mismatches/disconnects: local core and machine B stay fresh/connected.
    const statusUpdate = environmentStreamEventSchema.parse({
      kind: "status",
      revision: 2,
      generation: 1,
      localCore: {
        state: "connected",
        generation: 1,
        freshness: "fresh",
        lastSyncedAt: 2_000,
      },
      freshness: "fresh",
      machines: [
        {
          id: "machine-a",
          name: "alpha",
          sourceCoreId: "core-1",
          state: "identity_mismatch",
          freshness: "stale",
          since: 2_000,
          why: "身份已变化",
          expectedId: "machine-a",
          actualId: "machine-a-new",
          generation: 1,
        },
        {
          id: "machine-b",
          name: "beta",
          sourceCoreId: "core-1",
          state: "connected",
          freshness: "fresh",
          generation: 1,
        },
      ],
    });
    state = applyEnvironmentStreamEvent(state, statusUpdate).state;
    expect(state?.localCore.state).toBe("connected");
    expect(state?.localCore.freshness).toBe("fresh");
    expect(state?.directory.freshness).toBe("fresh");
    const alphaCore = state?.directory.cores.find((c) => c.coreId === "machine-a");
    const betaCore = state?.directory.cores.find((c) => c.coreId === "machine-b");
    expect(alphaCore?.freshness).toBe("stale");
    expect(alphaCore?.machine).toMatchObject({
      state: "identity_mismatch",
      expectedId: "machine-a",
      actualId: "machine-a-new",
    });
    expect(betaCore?.freshness).toBe("fresh");
    expect(betaCore?.machine?.state).toBe("connected");

    // Machine A delta with freshness: "stale" does not pollute local core freshness.
    const machineDelta = environmentStreamEventSchema.parse({
      kind: "delta",
      revision: 3,
      generation: 1,
      coreId: "machine-a",
      freshness: "stale",
    });
    state = applyEnvironmentStreamEvent(state, machineDelta).state;
    expect(state?.localCore.freshness).toBe("fresh");
    expect(state?.directory.freshness).toBe("fresh");
  });
});
