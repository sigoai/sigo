import type { TerminalDirectory, TerminalMachine } from "@sigo/terminals/contract";
import { describe, expect, it } from "vitest";

import { isLocalCoreLost } from "./directory-freshness.ts";
import {
  advanceMachineRecovery,
  createMachineRecoveryTrack,
  isMachineTargetDirectoryStale,
  isMachineTargetIdentityMismatch,
  isMachineTargetOffline,
  machineTargetBannerText,
  machineTargetPaneBarText,
} from "./machine-target-status.ts";

function makeMachine(overrides: Partial<TerminalMachine> = {}): TerminalMachine {
  return {
    id: "machine-a",
    name: "alpha",
    state: "connected",
    since: null,
    why: null,
    host: "10.0.0.1",
    version: "0.1.22",
    generation: 1,
    ...overrides,
  };
}

describe("机器目标单点故障隔离与恢复状态判定", () => {
  it("单台机器目标掉线时只判定该目标离线/待同步，本机 core 与其他正常机器不受影响", () => {
    const machineA = makeMachine({
      id: "machine-a",
      name: "alpha",
      state: "unreachable",
      since: 1_000,
    });
    const machineB = makeMachine({
      id: "machine-b",
      name: "beta",
      state: "connected",
    });
    const directory: TerminalDirectory = {
      environmentId: "env-1",
      name: "HostMac",
      freshness: "fresh",
      coreStatus: {
        state: "connected",
        generation: 1,
        freshness: "fresh",
        lastSyncedAt: 2_000,
      },
      cores: [
        { coreId: "local-1", name: "默认 core", freshness: "fresh", terminals: [] },
        {
          coreId: "machine-a",
          name: "alpha",
          freshness: "stale",
          machine: machineA,
          terminals: [],
        },
        { coreId: "machine-b", name: "beta", freshness: "fresh", machine: machineB, terminals: [] },
      ],
    };

    expect(isLocalCoreLost(true, false, directory)).toBe(false);
    expect(isMachineTargetOffline(directory.cores[0]?.machine)).toBe(false);
    expect(isMachineTargetOffline(machineA)).toBe(true);
    expect(isMachineTargetOffline(machineB)).toBe(false);
    expect(isMachineTargetDirectoryStale(directory.cores[0])).toBe(false);
    expect(isMachineTargetDirectoryStale(directory.cores[1])).toBe(true);
    expect(isMachineTargetDirectoryStale(directory.cores[2])).toBe(false);
    expect(machineTargetBannerText(machineA)).toContain("Remote machine alpha");
    expect(machineTargetBannerText(machineA)).toContain(
      "This computer and other targets are unaffected",
    );
    expect(machineTargetPaneBarText(machineA, 1_000)).toContain("alpha just went unreachable");
    expect(machineTargetPaneBarText(machineA, 60_000)).toContain("alpha just went unreachable");
    expect(machineTargetPaneBarText(machineA, 121_000)).toContain("alpha unreachable for 2 min");
    expect(machineTargetPaneBarText(machineA, 1_000 + 2 * 3_600_000)).toContain(
      "alpha unreachable for 2 hr",
    );
    expect(
      machineTargetPaneBarText(makeMachine({ state: "unreachable", since: null }), 1_000),
    ).toContain("alpha disconnected");
  });

  it("increments recovery only when a machine target returns to connected, never on identity mismatch", () => {
    const online = makeMachine({ state: "connected", generation: 1 });
    let track = createMachineRecoveryTrack("machine-a", online);
    expect(track.recoveries).toBe(0);

    // Disconnecting does not increment recovery count.
    track = advanceMachineRecovery(
      track,
      "machine-a",
      makeMachine({ state: "unreachable", since: 1_000, generation: 1 }),
    );
    expect(track.recoveries).toBe(0);
    expect(track.wasOffline).toBe(true);

    // Identity mismatch never increments recovery count to prevent auto-attaching to a new core.
    const mismatched = makeMachine({
      state: "identity_mismatch",
      expectedId: "machine-a",
      actualId: "machine-a-new",
      generation: 1,
    });
    expect(isMachineTargetIdentityMismatch(mismatched)).toBe(true);
    expect(machineTargetBannerText(mismatched)).toContain("permanent identity changed");
    expect(machineTargetPaneBarText(mismatched)).toContain(
      "will not bind to a new core at the same address",
    );
    track = advanceMachineRecovery(track, "machine-a", mismatched);
    expect(track.recoveries).toBe(0);
    expect(track.wasOffline).toBe(true);

    // Increments recovery count when original identity returns to connected, triggering auto-reattach to the original terminal.
    track = advanceMachineRecovery(
      track,
      "machine-a",
      makeMachine({ state: "connected", generation: 2 }),
    );
    expect(track.recoveries).toBe(1);
    expect(track.wasOffline).toBe(false);

    // Staying connected at the same generation does not increment repeatedly.
    const steady = advanceMachineRecovery(
      track,
      "machine-a",
      makeMachine({ state: "connected", generation: 2 }),
    );
    expect(steady.recoveries).toBe(1);

    // Resets independently when switching to another target.
    const other = advanceMachineRecovery(
      steady,
      "machine-b",
      makeMachine({ id: "machine-b", name: "beta", state: "connected", generation: 1 }),
    );
    expect(other.coreId).toBe("machine-b");
    expect(other.recoveries).toBe(0);
  });
});
