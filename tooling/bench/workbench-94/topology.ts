// Production-scale 94-pane desktop benchmark topology builder (SIGO-458).
// Models a realistic heavy session: 9 local Projects / 40 Tabs / 90 local panes (84 live + 6 finished; 150 total local terminals)
// plus 1 loopback Machine target Project / 4 Tabs / 4 remote panes = 44 mounted Tabs and 94 mounted panes.

export const DEFAULT_WORKBENCH_94_SCALE = {
  windowPt: { width: 1440, height: 900 },
  localSpaces: 9,
  localTabs: 40,
  localMountedPanes: 90,
  localMountedLivePanes: 84,
  localMountedFinishedPanes: 6,
  localLiveTerminals: 90,
  localFinishedTerminals: 60,
  backgroundAgentCount: 5,
  remoteMachineName: "bench-remote",
  remoteSpaces: 1,
  remoteTabs: 4,
  remoteMountedPanes: 4,
} as const;

export type LayoutBlockSeed = {
  readonly id: string;
  readonly type: "block";
  readonly content: { readonly terminal: string };
};

export type LayoutSplitSeed = {
  readonly id: string;
  readonly type: "row" | "column";
  readonly children: readonly LayoutNodeSeed[];
};

export type LayoutNodeSeed = LayoutBlockSeed | LayoutSplitSeed;

export interface LayoutTabSeed {
  readonly id: string;
  readonly name: string;
  readonly root: LayoutNodeSeed;
}

export interface LayoutSpaceSeed {
  readonly id: string;
  readonly name: string;
  readonly folder: string;
  readonly tabs: readonly LayoutTabSeed[];
}

export interface Workbench94Terminals {
  readonly echoTerminal: string;
  readonly neighborTerminal: string;
  readonly agentTerminals: readonly string[];
  readonly backgroundLiveTerminals: readonly string[];
  readonly finishedTerminals: readonly string[];
  readonly remoteMachineName?: string;
  readonly remoteTerminals: readonly string[];
}

export interface PanePlacement {
  readonly spaceId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly terminal: string;
}

export interface TopologySummary {
  readonly localSpaces: number;
  readonly localTabs: number;
  readonly localMountedPanes: number;
  readonly localMountedLivePanes: number;
  readonly localMountedFinishedPanes: number;
  readonly localLiveTerminals: number;
  readonly localFinishedTerminals: number;
  readonly localTotalTerminals: number;
  readonly remoteSpaces: number;
  readonly remoteTabs: number;
  readonly remoteMountedPanes: number;
  readonly totalSpaces: number;
  readonly totalMountedTabs: number;
  readonly totalMountedPanes: number;
  readonly backgroundAgentPanes: number;
}

export interface Workbench94Topology {
  readonly localLayout: { readonly spaces: readonly LayoutSpaceSeed[] };
  readonly remoteLayout: { readonly spaces: readonly LayoutSpaceSeed[] };
  readonly foreground: {
    readonly spaceId: string;
    readonly tabId: string;
    readonly neighborPaneId: string;
    readonly echoPaneId: string;
    readonly neighborTerminal: string;
    readonly echoTerminal: string;
  };
  readonly agentPlacements: readonly PanePlacement[];
  readonly mountedFinishedPlacements: readonly PanePlacement[];
  readonly remoteMachineName: string;
  readonly remoteSpaceId: string;
  readonly summary: TopologySummary;
}

// 4 Projects x 5 Tabs + 5 Projects x 4 Tabs = 40 local Tabs.
const LOCAL_TABS_PER_SPACE = [5, 5, 5, 5, 4, 4, 4, 4, 4] as const;

/** Strip `<machineName>/` prefix from `hc run --on <machine>` output so remote `doc.set` stores local addresses. */
export function stripMachinePrefix(address: string, machineName: string): string {
  const prefix = `${machineName}/`;
  return address.startsWith(prefix) ? address.slice(prefix.length) : address;
}

function assertUniqueNonEmpty(values: readonly string[], label: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (!value.trim()) {
      throw new Error(`${label} contains an empty terminal address.`);
    }
    if (seen.has(value)) {
      throw new Error(`${label} contains duplicate terminal address "${value}".`);
    }
    seen.add(value);
  }
}

function validateTerminals(input: Workbench94Terminals, remoteMachineName: string): string[] {
  if (input.agentTerminals.length !== DEFAULT_WORKBENCH_94_SCALE.backgroundAgentCount) {
    throw new Error(
      `Expected ${DEFAULT_WORKBENCH_94_SCALE.backgroundAgentCount} agentTerminals, received ${input.agentTerminals.length}.`,
    );
  }
  const expectedBgLive =
    DEFAULT_WORKBENCH_94_SCALE.localLiveTerminals -
    2 -
    DEFAULT_WORKBENCH_94_SCALE.backgroundAgentCount;
  if (input.backgroundLiveTerminals.length !== expectedBgLive) {
    throw new Error(
      `Expected ${expectedBgLive} backgroundLiveTerminals, received ${input.backgroundLiveTerminals.length}.`,
    );
  }
  if (input.finishedTerminals.length !== DEFAULT_WORKBENCH_94_SCALE.localFinishedTerminals) {
    throw new Error(
      `Expected ${DEFAULT_WORKBENCH_94_SCALE.localFinishedTerminals} finishedTerminals, received ${input.finishedTerminals.length}.`,
    );
  }
  if (input.remoteTerminals.length !== DEFAULT_WORKBENCH_94_SCALE.remoteMountedPanes) {
    throw new Error(
      `Expected ${DEFAULT_WORKBENCH_94_SCALE.remoteMountedPanes} remoteTerminals, received ${input.remoteTerminals.length}.`,
    );
  }

  const allLocal = [
    input.echoTerminal,
    input.neighborTerminal,
    ...input.agentTerminals,
    ...input.backgroundLiveTerminals,
    ...input.finishedTerminals,
  ];
  assertUniqueNonEmpty(allLocal, "Local terminal list");

  const strippedRemote = input.remoteTerminals.map((addr) =>
    stripMachinePrefix(addr, remoteMachineName),
  );
  assertUniqueNonEmpty(strippedRemote, "Remote terminal list");
  return strippedRemote;
}

function buildTabSplit(
  tabKey: string,
  panes: readonly { readonly paneId: string; readonly terminal: string }[],
): LayoutNodeSeed {
  const blocks: LayoutBlockSeed[] = panes.map(({ paneId, terminal }) => ({
    id: paneId,
    type: "block",
    content: { terminal },
  }));
  const first = blocks[0];
  if (!first) {
    throw new Error(`Tab ${tabKey} must have at least one pane.`);
  }
  if (blocks.length === 1) {
    return first;
  }
  const second = blocks[1];
  const third = blocks[2];
  if (blocks.length === 2 && second) {
    return {
      id: `${tabKey}-row`,
      type: "row",
      children: [first, second],
    };
  }
  if (blocks.length === 3 && second && third) {
    return {
      id: `${tabKey}-row`,
      type: "row",
      children: [
        first,
        {
          id: `${tabKey}-col`,
          type: "column",
          children: [second, third],
        },
      ],
    };
  }
  return {
    id: `${tabKey}-row`,
    type: "row",
    children: blocks,
  };
}

/** Build deterministic local and Machine target layout documents for the 94-pane benchmark. */
export function buildWorkbench94Topology(input: Workbench94Terminals): Workbench94Topology {
  const remoteMachineName = input.remoteMachineName ?? DEFAULT_WORKBENCH_94_SCALE.remoteMachineName;
  const remoteAddresses = validateTerminals(input, remoteMachineName);

  const mountedFinishedQueue = input.finishedTerminals.slice(
    0,
    DEFAULT_WORKBENCH_94_SCALE.localMountedFinishedPanes,
  );
  const mountedBgLiveQueue = input.backgroundLiveTerminals.slice(
    0,
    DEFAULT_WORKBENCH_94_SCALE.localMountedLivePanes -
      2 -
      DEFAULT_WORKBENCH_94_SCALE.backgroundAgentCount,
  );

  // Assign the 5 background agents to the first Tab of Projects 2..6 (global tab indices 5, 10, 15, 20, 24).
  const agentByGlobalTab = new Map<number, string>();
  const agentTargetGlobalTabs = [5, 10, 15, 20, 24] as const;
  for (let i = 0; i < agentTargetGlobalTabs.length; i += 1) {
    const tabIdx = agentTargetGlobalTabs[i];
    const terminal = input.agentTerminals[i];
    if (tabIdx !== undefined && terminal !== undefined) {
      agentByGlobalTab.set(tabIdx, terminal);
    }
  }

  // Assign the 6 mounted finished terminals across distinct background Tabs in Projects 7..9 (global tab indices 28..33).
  const finishedByGlobalTab = new Map<number, string>();
  for (let i = 0; i < mountedFinishedQueue.length; i += 1) {
    const terminal = mountedFinishedQueue[i];
    if (terminal !== undefined) {
      finishedByGlobalTab.set(28 + i, terminal);
    }
  }

  let bgLiveCursor = 0;
  const takeBgLive = (): string => {
    const next = mountedBgLiveQueue[bgLiveCursor];
    if (next === undefined) {
      throw new Error("Exhausted mounted background live terminals while building 94-pane layout.");
    }
    bgLiveCursor += 1;
    return next;
  };

  const agentPlacements: PanePlacement[] = [];
  const mountedFinishedPlacements: PanePlacement[] = [];
  const localSpaces: LayoutSpaceSeed[] = [];

  const foregroundSpaceId = "wb94-space-1";
  const foregroundTabId = "wb94-space-1-tab-1";
  const neighborPaneId = "wb94-pane-fg-neighbor";
  const echoPaneId = "wb94-pane-fg-echo";

  let globalTabIndex = 0;
  for (let s = 0; s < LOCAL_TABS_PER_SPACE.length; s += 1) {
    const tabCount = LOCAL_TABS_PER_SPACE[s] ?? 0;
    const spaceId = `wb94-space-${s + 1}`;
    const tabs: LayoutTabSeed[] = [];

    for (let t = 0; t < tabCount; t += 1) {
      const tabId = `${spaceId}-tab-${t + 1}`;
      if (globalTabIndex === 0) {
        tabs.push({
          id: tabId,
          name: "",
          root: buildTabSplit(tabId, [
            { paneId: neighborPaneId, terminal: input.neighborTerminal },
            { paneId: echoPaneId, terminal: input.echoTerminal },
          ]),
        });
      } else {
        // Tabs 1..10 get 3 panes (10 * 3 = 30); Tabs 11..39 get 2 panes (29 * 2 = 58); plus Tab 0 (2) = 90 local panes.
        const paneCount = globalTabIndex <= 10 ? 3 : 2;
        const panes: { paneId: string; terminal: string }[] = [];

        const agentTerminal = agentByGlobalTab.get(globalTabIndex);
        const finishedTerminal = finishedByGlobalTab.get(globalTabIndex);

        for (let p = 0; p < paneCount; p += 1) {
          const paneId = `${tabId}-pane-${p + 1}`;
          if (p === 0 && agentTerminal !== undefined) {
            panes.push({ paneId, terminal: agentTerminal });
            agentPlacements.push({ spaceId, tabId, paneId, terminal: agentTerminal });
          } else if (p === paneCount - 1 && finishedTerminal !== undefined) {
            panes.push({ paneId, terminal: finishedTerminal });
            mountedFinishedPlacements.push({ spaceId, tabId, paneId, terminal: finishedTerminal });
          } else {
            panes.push({ paneId, terminal: takeBgLive() });
          }
        }

        tabs.push({
          id: tabId,
          name: "",
          root: buildTabSplit(tabId, panes),
        });
      }
      globalTabIndex += 1;
    }

    localSpaces.push({
      id: spaceId,
      name: `Project ${s + 1}`,
      folder: "",
      tabs,
    });
  }

  const remoteSpaceId = "wb94-remote-space-1";
  const remoteTabs: LayoutTabSeed[] = remoteAddresses.map((terminal, index) => {
    const tabId = `${remoteSpaceId}-tab-${index + 1}`;
    return {
      id: tabId,
      name: "",
      root: buildTabSplit(tabId, [{ paneId: `${tabId}-pane-1`, terminal }]),
    };
  });

  const remoteSpaces: LayoutSpaceSeed[] = [
    {
      id: remoteSpaceId,
      name: "Remote Service",
      folder: "",
      tabs: remoteTabs,
    },
  ];

  const localMountedLivePanes =
    DEFAULT_WORKBENCH_94_SCALE.localMountedPanes - mountedFinishedPlacements.length;

  return {
    localLayout: { spaces: localSpaces },
    remoteLayout: { spaces: remoteSpaces },
    foreground: {
      spaceId: foregroundSpaceId,
      tabId: foregroundTabId,
      neighborPaneId,
      echoPaneId,
      neighborTerminal: input.neighborTerminal,
      echoTerminal: input.echoTerminal,
    },
    agentPlacements,
    mountedFinishedPlacements,
    remoteMachineName,
    remoteSpaceId,
    summary: {
      localSpaces: localSpaces.length,
      localTabs: globalTabIndex,
      localMountedPanes: DEFAULT_WORKBENCH_94_SCALE.localMountedPanes,
      localMountedLivePanes,
      localMountedFinishedPanes: mountedFinishedPlacements.length,
      localLiveTerminals: DEFAULT_WORKBENCH_94_SCALE.localLiveTerminals,
      localFinishedTerminals: input.finishedTerminals.length,
      localTotalTerminals:
        DEFAULT_WORKBENCH_94_SCALE.localLiveTerminals + input.finishedTerminals.length,
      remoteSpaces: remoteSpaces.length,
      remoteTabs: remoteTabs.length,
      remoteMountedPanes: remoteAddresses.length,
      totalSpaces: localSpaces.length + remoteSpaces.length,
      totalMountedTabs: globalTabIndex + remoteTabs.length,
      totalMountedPanes: DEFAULT_WORKBENCH_94_SCALE.localMountedPanes + remoteAddresses.length,
      backgroundAgentPanes: agentPlacements.length,
    },
  };
}
