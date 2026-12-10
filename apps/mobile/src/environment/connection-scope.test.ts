import type {
  EnvironmentProjectionState,
  LocalCoreStatus,
  MachineTargetStatus,
} from "@sigo/environment/contract";
import { describe, expect, it } from "vitest";

import {
  findMachineForCore,
  resolveComputerBanner,
  resolveSpaceMachineIssue,
  resolveTerminalConnectionIssue,
} from "./connection-scope.ts";
import type { MobileEnvironmentProjectionState } from "./environment-projection.ts";

const LOCAL_CONNECTED: LocalCoreStatus = {
  state: "connected",
  generation: 1,
  freshness: "fresh",
  lastSyncedAt: 1_000,
};

const MACHINE_A_UP: MachineTargetStatus = {
  id: "machine-a",
  name: "alpha",
  sourceCoreId: "core-local",
  state: "connected",
  freshness: "fresh",
  since: null,
  why: null,
  host: "alpha.internal",
  version: "0.1.22",
};

const MACHINE_B_DOWN: MachineTargetStatus = {
  id: "machine-b",
  name: "beta",
  sourceCoreId: "core-local",
  state: "unreachable",
  freshness: "stale",
  since: 2_000,
  why: "ssh closed",
  host: "beta.internal",
  version: "0.1.22",
};

const MACHINE_C_MISMATCH: MachineTargetStatus = {
  id: "machine-c",
  name: "gamma",
  sourceCoreId: "core-local",
  state: "identity_mismatch",
  freshness: "stale",
  since: 3_000,
  why: "identity changed",
  host: "gamma.internal",
  version: "0.1.22",
  expectedId: "machine-c",
  actualId: "machine-c-new",
};

function makeProjection(
  overrides: Partial<EnvironmentProjectionState> = {},
): EnvironmentProjectionState {
  const localCore = overrides.localCore ?? LOCAL_CONNECTED;
  const machines = overrides.machines ?? [MACHINE_A_UP, MACHINE_B_DOWN, MACHINE_C_MISMATCH];
  return {
    revision: 1,
    generation: 1,
    localCore,
    machines,
    directory: {
      environmentId: "env-1",
      name: "MacBook Pro",
      freshness: localCore.freshness,
      coreStatus: localCore,
      cores: [
        {
          coreId: "core-local",
          name: "Default core",
          freshness: localCore.freshness,
          terminals: [],
        },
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
            host: "alpha.internal",
            version: "0.1.22",
          },
          terminals: [],
        },
        {
          coreId: "machine-b",
          name: "beta",
          freshness: "stale",
          machine: {
            id: "machine-b",
            name: "beta",
            state: "unreachable",
            since: 2_000,
            why: "ssh closed",
            host: "beta.internal",
            version: "0.1.22",
          },
          terminals: [],
        },
      ],
    },
    ...overrides,
  };
}

function makeStoreState(
  overrides: Partial<MobileEnvironmentProjectionState> = {},
): MobileEnvironmentProjectionState {
  return {
    phase: "ready",
    projection: makeProjection(),
    waiting: undefined,
    refusal: undefined,
    transport: "connected",
    coreUnavailable: false,
    updatedAt: 1_000,
    disconnectedAt: undefined,
    recoveries: 0,
    ...overrides,
  };
}

describe("connection-scope four-scope failure classification", () => {
  it("distinguishes transport loss, local core loss, and stale directory without escalating a single remote machine outage", () => {
    // Only machine B is down and machine C has an identity mismatch, while transport and local core are healthy: no global banner.
    expect(resolveComputerBanner(makeStoreState())).toBeUndefined();

    // Directory stale/syncing: neutral sync notice, not marked offline.
    const stale = resolveComputerBanner(
      makeStoreState({
        projection: makeProjection({
          localCore: { ...LOCAL_CONNECTED, freshness: "stale" },
        }),
      }),
    );
    expect(stale?.scope).toBe("directory_stale");
    expect(stale?.title).toContain("Syncing directory");

    // Local core lost.
    const coreLost = resolveComputerBanner(
      makeStoreState({
        projection: makeProjection({
          localCore: { ...LOCAL_CONNECTED, state: "reconnecting", freshness: "stale" },
        }),
      }),
    );
    expect(coreLost?.scope).toBe("local_core");
    expect(coreLost?.title).toContain("Local core lost");

    // Initial 503 core_unavailable (no projection yet): still attributed to local_core rather than transport loss.
    const initialCoreUnavailable = resolveComputerBanner(
      makeStoreState({ phase: "loading", projection: undefined, coreUnavailable: true }),
    );
    expect(initialCoreUnavailable?.scope).toBe("local_core");
    expect(initialCoreUnavailable?.title).toContain("Local core lost");

    // Environment transport lost.
    const transportLost = resolveComputerBanner(makeStoreState({ transport: "reconnecting" }));
    expect(transportLost?.scope).toBe("transport");
    expect(transportLost?.title).toContain("Connection lost");
    expect(transportLost?.detail).toContain("Showing the last loaded Projects and terminals");
  });

  it("scopes findMachineForCore and resolveSpaceMachineIssue to the affected remote machine", () => {
    const projection = makeProjection();
    expect(findMachineForCore(projection, "core-local")).toBeUndefined();
    expect(findMachineForCore(projection, "machine-a")?.state).toBe("connected");
    expect(findMachineForCore(projection, "machine-b")?.state).toBe("unreachable");
    expect(findMachineForCore(projection, "machine-c")?.state).toBe("identity_mismatch");

    expect(resolveSpaceMachineIssue(projection, "core-local")).toBeUndefined();
    expect(resolveSpaceMachineIssue(projection, "machine-a")).toBeUndefined();

    const downIssue = resolveSpaceMachineIssue(projection, "machine-b");
    expect(downIssue?.state).toBe("unreachable");
    expect(downIssue?.title).toContain("beta");

    const mismatchIssue = resolveSpaceMachineIssue(projection, "machine-c");
    expect(mismatchIssue?.state).toBe("identity_mismatch");
    expect(mismatchIssue?.detail).toContain(
      "without affecting this computer or other remote machines",
    );
  });

  it("classifies terminal failures across transport, local core, remote machine, and single pane", () => {
    // 1. Environment transport interrupted, causing the pane stream to disconnect
    expect(
      resolveTerminalConnectionIssue({
        transport: "reconnecting",
        localCore: LOCAL_CONNECTED,
        machine: undefined,
        paneStatus: "disconnected",
      }),
    ).toEqual({
      scope: "transport",
      kind: "disconnected",
      blocking: true,
    });

    // 2. Local core unreachable
    expect(
      resolveTerminalConnectionIssue({
        transport: "connected",
        localCore: { ...LOCAL_CONNECTED, state: "reconnecting", freshness: "stale" },
        machine: undefined,
        paneStatus: "observing",
      }),
    ).toEqual({
      scope: "local_core",
      kind: "disconnected",
      blocking: true,
    });

    // 3. Machine target offline: blocks only that machine's panes
    expect(
      resolveTerminalConnectionIssue({
        transport: "connected",
        localCore: LOCAL_CONNECTED,
        machine: MACHINE_B_DOWN,
        paneStatus: "observing",
      }),
    ).toEqual({
      scope: "machine_target",
      kind: "disconnected",
      blocking: true,
      targetName: "beta",
    });

    // 3b. Machine target identity mismatch: marks identityMismatch
    expect(
      resolveTerminalConnectionIssue({
        transport: "connected",
        localCore: LOCAL_CONNECTED,
        machine: MACHINE_C_MISMATCH,
        paneStatus: "observing",
      }),
    ).toEqual({
      scope: "machine_target",
      kind: "disconnected",
      blocking: true,
      targetName: "gamma",
      identityMismatch: true,
    });

    // 4. Single pane stream interrupted (environment transport, local core, and machine target are all healthy)
    expect(
      resolveTerminalConnectionIssue({
        transport: "connected",
        localCore: LOCAL_CONNECTED,
        machine: MACHINE_A_UP,
        paneStatus: "disconnected",
      }),
    ).toEqual({
      scope: "pane",
      kind: "disconnected",
      blocking: true,
    });
  });

  it("does not block observing or input when only directory is stale or projection reconnects while terminal stream stays alive", () => {
    expect(
      resolveTerminalConnectionIssue({
        transport: "connected",
        localCore: { ...LOCAL_CONNECTED, freshness: "stale" },
        machine: undefined,
        paneStatus: "observing",
      }),
    ).toBeUndefined();

    expect(
      resolveTerminalConnectionIssue({
        transport: "reconnecting",
        localCore: LOCAL_CONNECTED,
        machine: undefined,
        paneStatus: "observing",
      }),
    ).toBeUndefined();
  });

  it("always classifies terminal 404 as pane unavailable", () => {
    expect(
      resolveTerminalConnectionIssue({
        transport: "reconnecting",
        localCore: LOCAL_CONNECTED,
        machine: MACHINE_B_DOWN,
        paneStatus: "unavailable",
      }),
    ).toEqual({
      scope: "pane",
      kind: "unavailable",
      blocking: true,
    });
  });
});
