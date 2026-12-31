import type { PaneCardSliceVm, PaneOverviewSliceVm } from "sigo-native";

export const FIXTURE_NOW = 1_800_000_000_000;
const MINUTE = 60_000;

type AgentState = NonNullable<PaneCardSliceVm["program"]["agentState"]>;

export function makeCard(
  paneId: string,
  tabId: string,
  over: Partial<PaneCardSliceVm> = {},
): PaneCardSliceVm {
  return {
    paneId,
    tabId,
    coreId: "core",
    terminalId: over.filePath ? "" : `terminal-${paneId}`,
    givenName: null,
    title: paneId,
    cwd: "/Users/dev/sigo",
    branch: "main",
    filePath: null,
    resting: false,
    program: { programKey: "shell", isAgent: false, agentState: null },
    since: null,
    message: null,
    focused: false,
    ...over,
  };
}

export function makeAgent(
  paneId: string,
  tabId: string,
  title: string,
  state: AgentState,
  over: Partial<PaneCardSliceVm> & { readonly minutes?: number; readonly program?: never } = {},
): PaneCardSliceVm {
  const { minutes = 12, ...rest } = over;
  return makeCard(paneId, tabId, {
    title,
    program: { programKey: "claude", isAgent: true, agentState: state },
    since: FIXTURE_NOW - minutes * MINUTE,
    ...rest,
  });
}

/** One tab with an agent and two terminals, then one agent alone, then an agent beside a file. */
export function makeOverview(over: Partial<PaneOverviewSliceVm> = {}): PaneOverviewSliceVm {
  const relay = { branch: "fix/relay", cwd: "/Users/dev/sigo/.worktrees/relay" };
  return {
    environmentId: "local",
    spaceId: "space-1",
    spaceName: "sigo",
    online: true,
    panes: [
      makeAgent("p1", "t1", "SIGO-13 wrap-up", "Needs you", {
        ...relay,
        message: "Mark the Android items as unverified?",
        focused: true,
      }),
      makeCard("p2", "t1", { ...relay, title: "~/sigo", resting: true }),
      makeCard("p3", "t1", { ...relay, title: "pnpm dev:web" }),
      makeAgent("p4", "t2", "Audit terminal shortcuts", "Done", {
        message: "All 64 shortcuts are checked.",
        minutes: 65,
      }),
      makeAgent("p5", "t3", "Trim the desktop bundle", "Idle", {
        branch: "perf/bundle",
        message: "The app is 11 MB smaller.",
        minutes: 120,
      }),
      makeCard("p6", "t3", {
        title: "bundle-sizes.md",
        filePath: "/Users/dev/sigo/docs/research/bundle-sizes.md",
        cwd: null,
        branch: null,
      }),
    ],
    ...over,
  };
}
