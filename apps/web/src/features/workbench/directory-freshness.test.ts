import type { TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { isDirectoryStale, isLocalCoreLost } from "./directory-freshness.ts";

function makeDirectory(overrides: Partial<TerminalDirectory> = {}): TerminalDirectory {
  return {
    environmentId: "env-1",
    name: "Mac",
    cores: [],
    ...overrides,
  };
}

describe("目录新鲜度与本机 core 失联判定", () => {
  test("目录待同步（stale/syncing）且本机 core 会话仍连通时，不判为全局 core 失联", () => {
    const stale = makeDirectory({
      freshness: "stale",
      coreStatus: {
        state: "connected",
        generation: 1,
        freshness: "stale",
        lastSyncedAt: 1_000,
        lastErrorStage: "rpc",
        lastErrorCode: "timeout",
      },
    });
    expect(isDirectoryStale(stale)).toBe(true);
    expect(isLocalCoreLost(true, false, stale)).toBe(false);

    const syncing = makeDirectory({
      freshness: "syncing",
      coreStatus: {
        state: "connected",
        generation: 1,
        freshness: "syncing",
        lastSyncedAt: 1_000,
      },
    });
    expect(isDirectoryStale(syncing)).toBe(true);
    expect(isLocalCoreLost(true, false, syncing)).toBe(false);
  });

  test("目录恢复 fresh 后清除待同步状态", () => {
    const fresh = makeDirectory({
      freshness: "fresh",
      coreStatus: {
        state: "connected",
        generation: 1,
        freshness: "fresh",
        lastSyncedAt: 2_000,
      },
    });
    expect(isDirectoryStale(fresh)).toBe(false);
    expect(isLocalCoreLost(true, false, fresh)).toBe(false);
    expect(isDirectoryStale(makeDirectory())).toBe(false);
    expect(isDirectoryStale(undefined)).toBe(false);
  });

  test("仅在查询失败或共享会话状态为 unreachable / reconnecting 时判为本机 core 失联", () => {
    expect(isLocalCoreLost(true, true, undefined)).toBe(true);
    expect(
      isLocalCoreLost(
        true,
        false,
        makeDirectory({
          freshness: "stale",
          coreStatus: {
            state: "unreachable",
            generation: 1,
            freshness: "stale",
            lastSyncedAt: 1_000,
          },
        }),
      ),
    ).toBe(true);
    expect(
      isLocalCoreLost(
        true,
        false,
        makeDirectory({
          freshness: "stale",
          coreStatus: {
            state: "reconnecting",
            generation: 1,
            freshness: "stale",
            lastSyncedAt: 1_000,
            attempt: 1,
            nextRetryAt: 2_000,
          },
        }),
      ),
    ).toBe(true);
    expect(isLocalCoreLost(false, true, undefined)).toBe(false);
  });
});
