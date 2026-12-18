import { describe, expect, test, vi } from "vitest";

import {
  computeEnvironmentStreamRetryDelay,
  isLocalCoreDisconnected,
  pauseWithWake,
  reduceEnvironmentStreamEvent,
} from "./client.ts";
import type { EnvironmentStreamEvent } from "./contract.ts";

function makeSnapshot(
  revision: number,
  coreState: "connected" | "reconnecting" | "unreachable" = "connected",
): EnvironmentStreamEvent {
  return {
    kind: "snapshot",
    revision,
    generation: 1,
    reason: "initial",
    directory: {
      environmentId: "env-1",
      name: "Mac",
      cores: [
        {
          coreId: "core-1",
          name: "默认 core",
          terminals: [{ terminalId: "t1", name: "shell", title: "", state: "live" }],
        },
      ],
    },
    localCore: {
      state: coreState,
      generation: 1,
      freshness: "fresh",
      lastSyncedAt: 1_000,
    },
    machines: [],
  };
}

describe("@sigo/environment/client 共享环境流辅助", () => {
  test("computeEnvironmentStreamRetryDelay 按指数翻倍并封顶", () => {
    expect(computeEnvironmentStreamRetryDelay(0, { minMs: 500, maxMs: 5_000 })).toBe(500);
    expect(computeEnvironmentStreamRetryDelay(1, { minMs: 500, maxMs: 5_000 })).toBe(1_000);
    expect(computeEnvironmentStreamRetryDelay(2, { minMs: 500, maxMs: 5_000 })).toBe(2_000);
    expect(computeEnvironmentStreamRetryDelay(5, { minMs: 500, maxMs: 5_000 })).toBe(5_000);
  });

  test("pauseWithWake 在 wake 触发时提前结束等待", async () => {
    // Fake timers are never advanced: the 5s wait can only finish early via wake; if wake fails to fire, it hangs until the test timeout fails it.
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const wake = new AbortController();
      const paused = pauseWithWake(5_000, controller.signal, wake.signal);
      wake.abort();
      await paused;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("reduceEnvironmentStreamEvent 统一判定恢复跃迁、本机 core 失联态与跳号重同步", () => {
    const first = reduceEnvironmentStreamEvent(undefined, makeSnapshot(1, "reconnecting"));
    expect(first.kind).toBe("applied");
    if (first.kind !== "applied") return;
    expect(first.localCoreDisconnected).toBe(true);
    expect(first.recovered).toBe(false);
    expect(isLocalCoreDisconnected(first.state)).toBe(true);

    const recovered = reduceEnvironmentStreamEvent(first.state, makeSnapshot(2, "connected"));
    expect(recovered.kind).toBe("applied");
    if (recovered.kind !== "applied") return;
    expect(recovered.localCoreDisconnected).toBe(false);
    expect(recovered.recovered).toBe(true);

    // Out-of-order delta (expected 3, received 5) returns resync.
    const gap = reduceEnvironmentStreamEvent(recovered.state, {
      kind: "delta",
      revision: 5,
      generation: 1,
      coreId: "core-1",
      removes: ["t1"],
    });
    expect(gap.kind).toBe("resync");
  });
});
