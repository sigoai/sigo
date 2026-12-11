import type { TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { resolveConnectionScopes, resolvePaneStreamScope } from "./connection-scopes.ts";

function makeDirectory(overrides: Partial<TerminalDirectory> = {}): TerminalDirectory {
  return {
    environmentId: "env-1",
    name: "Mac",
    freshness: "fresh",
    coreStatus: {
      state: "connected",
      generation: 1,
      freshness: "fresh",
      lastSyncedAt: 1_000,
    },
    cores: [],
    ...overrides,
  };
}

describe("四范围连接状态区分（SIGO-262）", () => {
  test("目录落后（stale/syncing）且会话连通时，不触发任何全局失联或窗格暂停", () => {
    const stale = makeDirectory({
      freshness: "stale",
      coreStatus: { state: "connected", generation: 1, freshness: "stale", lastSyncedAt: 1_000 },
    });
    expect(
      resolveConnectionScopes({
        local: true,
        desktop: false,
        hostDaemonServing: true,
        transportScope: "connected",
        coreUnavailable: false,
        directory: stale,
      }),
    ).toMatchObject({
      transport: "connected",
      transportLost: false,
      localCoreLost: false,
      remoteCoreLost: false,
      directoryStale: true,
      dimMain: false,
      pausesPanes: false,
    });
  });

  test("local Host daemon loss is a client transport failure and keeps native panes undimmed", () => {
    const directory = makeDirectory();
    // Desktop when Host daemon exits: native TerminalHost panes continue working without dimming the main area or pausing panes.
    expect(
      resolveConnectionScopes({
        local: true,
        desktop: true,
        hostDaemonServing: false,
        transportScope: "connected",
        coreUnavailable: false,
        directory,
      }),
    ).toMatchObject({
      transport: "host_daemon_unavailable",
      transportLost: true,
      localCoreLost: false,
      dimMain: false,
      pausesPanes: false,
    });

    // Local browser when Host daemon is unreachable: report host_daemon_unavailable without misclassifying as local core loss.
    expect(
      resolveConnectionScopes({
        local: true,
        desktop: false,
        hostDaemonServing: true,
        transportScope: "host_daemon_unavailable",
        coreUnavailable: false,
        directory,
      }),
    ).toMatchObject({
      transport: "host_daemon_unavailable",
      transportLost: true,
      localCoreLost: false,
      dimMain: false,
      pausesPanes: false,
    });
  });

  test("detects local core loss from a pushed status or a 503 core_unavailable", () => {
    const reconnecting = makeDirectory({
      freshness: "stale",
      coreStatus: {
        state: "reconnecting",
        generation: 1,
        freshness: "stale",
        lastSyncedAt: 1_000,
        attempt: 2,
        nextRetryAt: 5_000,
      },
    });
    expect(
      resolveConnectionScopes({
        local: true,
        desktop: false,
        hostDaemonServing: true,
        transportScope: "connected",
        coreUnavailable: false,
        directory: reconnecting,
      }),
    ).toMatchObject({
      transport: "connected",
      transportLost: false,
      localCoreLost: true,
      remoteCoreLost: false,
      dimMain: true,
      pausesPanes: true,
    });

    // On startup when Host daemon is reachable but explicitly returns 503 core_unavailable.
    expect(
      resolveConnectionScopes({
        local: true,
        desktop: true,
        hostDaemonServing: true,
        transportScope: "connected",
        coreUnavailable: true,
        directory: undefined,
      }),
    ).toMatchObject({
      transport: "connected",
      transportLost: false,
      localCoreLost: true,
      dimMain: true,
      pausesPanes: true,
    });
  });

  test("经中继 Web 明确区分中继传输中断（relay_disconnected）与远端电脑 core 失联（remoteCoreLost）", () => {
    const healthy = makeDirectory();
    expect(
      resolveConnectionScopes({
        local: false,
        desktop: false,
        hostDaemonServing: true,
        transportScope: "relay_disconnected",
        coreUnavailable: false,
        directory: healthy,
      }),
    ).toMatchObject({
      transport: "relay_disconnected",
      transportLost: true,
      localCoreLost: false,
      remoteCoreLost: false,
      dimMain: false,
      pausesPanes: true,
    });

    // Relay is healthy, but the remote Host daemon reports its local core is reconnecting.
    const remoteCoreDown = makeDirectory({
      freshness: "stale",
      coreStatus: {
        state: "reconnecting",
        generation: 2,
        freshness: "stale",
        lastSyncedAt: 1_000,
        attempt: 1,
        nextRetryAt: 4_000,
      },
    });
    expect(
      resolveConnectionScopes({
        local: false,
        desktop: false,
        hostDaemonServing: true,
        transportScope: "connected",
        coreUnavailable: false,
        directory: remoteCoreDown,
      }),
    ).toMatchObject({
      transport: "connected",
      transportLost: false,
      localCoreLost: false,
      remoteCoreLost: true,
      dimMain: false,
      pausesPanes: true,
    });
  });

  test("单窗格终端流范围准确区分 live / paused / disconnected / host_unavailable / finished", () => {
    expect(resolvePaneStreamScope({ status: "viewing", pausedByLoss: false, exited: false })).toBe(
      "live",
    );
    expect(resolvePaneStreamScope({ status: "viewing", pausedByLoss: true, exited: false })).toBe(
      "paused",
    );
    expect(resolvePaneStreamScope({ status: "closed", pausedByLoss: false, exited: false })).toBe(
      "disconnected",
    );
    expect(
      resolvePaneStreamScope({
        status: "error",
        pausedByLoss: false,
        exited: false,
        hostUnavailable: true,
      }),
    ).toBe("host_unavailable");
    expect(
      resolvePaneStreamScope({
        status: "viewing",
        pausedByLoss: false,
        exited: false,
        hostUnavailable: true,
      }),
    ).toBe("host_unavailable");
    expect(resolvePaneStreamScope({ status: "closed", pausedByLoss: false, exited: true })).toBe(
      "finished",
    );
  });
});
