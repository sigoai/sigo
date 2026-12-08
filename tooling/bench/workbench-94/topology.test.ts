import { describe, expect, it } from "vitest";

import {
  buildWorkbench94Topology,
  DEFAULT_WORKBENCH_94_SCALE,
  stripMachinePrefix,
  type LayoutNodeSeed,
  type Workbench94Terminals,
} from "./topology.ts";

function makeFixtureTerminals(): Workbench94Terminals {
  return {
    echoTerminal: "t1",
    neighborTerminal: "t2",
    agentTerminals: Array.from({ length: 5 }, (_, i) => `t${3 + i}`),
    backgroundLiveTerminals: Array.from({ length: 83 }, (_, i) => `t${8 + i}`),
    finishedTerminals: Array.from({ length: 60 }, (_, i) => `t${91 + i}`),
    remoteMachineName: "bench-remote",
    remoteTerminals: ["bench-remote/t1", "bench-remote/t2", "bench-remote/t3", "bench-remote/t4"],
  };
}

function collectLeafTerminals(node: LayoutNodeSeed): { paneId: string; terminal: string }[] {
  if (node.type === "block") {
    return [{ paneId: node.id, terminal: node.content.terminal }];
  }
  return node.children.flatMap(collectLeafTerminals);
}

describe("buildWorkbench94Topology", () => {
  it("constructs 9 local Projects / 40 Tabs / 90 panes (84 live + 6 finished) + 1 remote Project / 4 Tabs / 4 panes = 44 Tabs and 94 mounted panes", () => {
    const input = makeFixtureTerminals();
    const topology = buildWorkbench94Topology(input);

    expect(DEFAULT_WORKBENCH_94_SCALE.windowPt).toEqual({ width: 1440, height: 900 });
    expect(topology.summary).toEqual({
      localSpaces: 9,
      localTabs: 40,
      localMountedPanes: 90,
      localMountedLivePanes: 84,
      localMountedFinishedPanes: 6,
      localLiveTerminals: 90,
      localFinishedTerminals: 60,
      localTotalTerminals: 150,
      remoteSpaces: 1,
      remoteTabs: 4,
      remoteMountedPanes: 4,
      totalSpaces: 10,
      totalMountedTabs: 44,
      totalMountedPanes: 94,
      backgroundAgentPanes: 5,
    });

    // Independently walk generated local and remote layout trees to verify mounted counts.
    expect(topology.localLayout.spaces).toHaveLength(9);
    const localTabs = topology.localLayout.spaces.flatMap((space) => space.tabs);
    expect(localTabs).toHaveLength(40);
    const localLeaves = localTabs.flatMap((tab) => collectLeafTerminals(tab.root));
    expect(localLeaves).toHaveLength(90);

    // Foreground Space 1, Tab 1 must be a 2-pane horizontal row split: [left neighbor, right echo].
    const firstSpace = topology.localLayout.spaces[0];
    const firstTab = firstSpace?.tabs[0];
    expect(firstSpace?.id).toBe(topology.foreground.spaceId);
    expect(firstTab?.id).toBe(topology.foreground.tabId);
    expect(firstTab?.root.type).toBe("row");
    const foregroundLeaves = firstTab ? collectLeafTerminals(firstTab.root) : [];
    expect(foregroundLeaves).toEqual([
      { paneId: topology.foreground.neighborPaneId, terminal: "t2" },
      { paneId: topology.foreground.echoPaneId, terminal: "t1" },
    ]);

    // All 5 background agent terminals must be mounted in background Tabs (never in foreground Tab 1).
    expect(topology.agentPlacements).toHaveLength(5);
    const agentTabIds = new Set(topology.agentPlacements.map((p) => `${p.spaceId}:${p.tabId}`));
    expect(agentTabIds.size).toBe(5);
    expect(agentTabIds.has(`${topology.foreground.spaceId}:${topology.foreground.tabId}`)).toBe(
      false,
    );
    for (const placement of topology.agentPlacements) {
      expect(localLeaves).toContainEqual({
        paneId: placement.paneId,
        terminal: placement.terminal,
      });
    }

    // 84 mounted local panes mount live terminals while 6 background panes in Projects 7..9 mount finished terminals (exit bars, 0 presize).
    const finishedSet = new Set(input.finishedTerminals);
    const mountedFinished = localLeaves.filter((leaf) => finishedSet.has(leaf.terminal));
    expect(mountedFinished).toHaveLength(6);
    expect(topology.mountedFinishedPlacements).toHaveLength(6);
    const finishedTabIds = new Set(
      topology.mountedFinishedPlacements.map((p) => `${p.spaceId}:${p.tabId}`),
    );
    expect(finishedTabIds.size).toBe(6);
    expect(finishedTabIds.has(`${topology.foreground.spaceId}:${topology.foreground.tabId}`)).toBe(
      false,
    );
    for (const placement of topology.mountedFinishedPlacements) {
      expect(["wb94-space-7", "wb94-space-8", "wb94-space-9"]).toContain(placement.spaceId);
      expect(localLeaves).toContainEqual({
        paneId: placement.paneId,
        terminal: placement.terminal,
      });
    }

    // Remote layout document must store unprefixed local terminal addresses for `doc.set` on the Machine target.
    expect(topology.remoteLayout.spaces).toHaveLength(1);
    const remoteTabs = topology.remoteLayout.spaces.flatMap((space) => space.tabs);
    expect(remoteTabs).toHaveLength(4);
    const remoteLeaves = remoteTabs.flatMap((tab) => collectLeafTerminals(tab.root));
    expect(remoteLeaves.map((leaf) => leaf.terminal)).toEqual(["t1", "t2", "t3", "t4"]);
  });

  it("strips machine target prefixes and rejects mismatched counts or duplicate terminal addresses", () => {
    expect(stripMachinePrefix("bench-remote/t12", "bench-remote")).toBe("t12");
    expect(stripMachinePrefix("t12", "bench-remote")).toBe("t12");

    const missingAgent = {
      ...makeFixtureTerminals(),
      agentTerminals: ["t3", "t4", "t5", "t6"],
    };
    expect(() => buildWorkbench94Topology(missingAgent)).toThrow(/agentTerminals/);

    const duplicateLocal = {
      ...makeFixtureTerminals(),
      neighborTerminal: "t1",
    };
    expect(() => buildWorkbench94Topology(duplicateLocal)).toThrow(/duplicate/i);
  });
});
