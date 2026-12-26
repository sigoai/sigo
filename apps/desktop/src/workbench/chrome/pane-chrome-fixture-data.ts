import { Storage } from "nsh";
import type { PaneChromeSliceVm, PaneSummarySnapshot } from "sigo-native";

export interface PaneFixtureBoot {
  readonly interactive: boolean;
  readonly theme: "dark" | "light";
  readonly status: "attention" | "active" | "idle" | "exited";
  readonly focused: boolean;
  readonly chatAvailable: boolean;
  readonly agent: "claude" | "codex" | "agy" | "shell";
}

export const DEFAULT_PANE_FIXTURE_BOOT: PaneFixtureBoot = {
  interactive: true,
  theme: "dark",
  status: "attention",
  focused: true,
  chatAvailable: true,
  agent: "claude",
};

export function makeFixturePaneSlice(overrides: Partial<PaneChromeSliceVm>): PaneChromeSliceVm {
  return {
    paneId: "p1",
    environmentId: "env-local",
    coreId: "core-1",
    terminalId: "t1",
    title: "SIGO-1118 refactor",
    cwd: "/Users/sigo/repos/sigo",
    progress: null,
    program: {
      programKey: "claude",
      programName: "Claude Code",
      isAgent: true,
      agentState: "Needs you",
      chatAvailable: true,
    },
    controlState: "Controlled",
    otherHolder: "",
    viewerPresence: "",
    viewers: [],
    attentionMessage: "Waiting for reply",
    location: { isRemoteMachine: false, machineName: null },
    filePath: null,
    cols: 100,
    rows: 28,
    visible: true,
    focused: true,
    split: {
      zoomed: false,
      solo: false,
      fitLocked: false,
    },
    exited: false,
    exitCode: null,
    ...overrides,
  };
}

export function mapBootToFixtureSlice(boot: PaneFixtureBoot): PaneChromeSliceVm {
  const agents = {
    claude: { key: "claude", name: "Claude Code", isAgent: true },
    codex: { key: "codex", name: "Codex", isAgent: true },
    agy: { key: "agy", name: "Antigravity", isAgent: true },
    shell: { key: null, name: "zsh", isAgent: false },
  } as const;
  const info = agents[boot.agent];
  const agentState =
    boot.status === "attention"
      ? "Needs you"
      : boot.status === "active"
        ? "In progress"
        : boot.status === "exited"
          ? "Error"
          : "Idle";
  return makeFixturePaneSlice({
    paneId: "p1",
    title: boot.agent === "shell" ? "zsh" : "SIGO-1118 refactor",
    program: {
      programKey: info.key,
      programName: info.name,
      isAgent: info.isAgent,
      agentState,
      chatAvailable: boot.chatAvailable,
    },
    focused: boot.focused,
    exited: boot.status === "exited",
    exitCode: boot.status === "exited" ? 1 : null,
    attentionMessage: boot.status === "attention" ? "Waiting for reply · 4 min" : null,
  });
}

export function makeFixtureLivePane(overrides: Partial<PaneSummarySnapshot>): PaneSummarySnapshot {
  return {
    paneId: "p1",
    terminalId: "t1",
    mountKey: 1,
    title: "SIGO-1118 refactor",
    cols: 100,
    rows: 28,
    visible: true,
    focused: true,
    controlState: "Controlled",
    otherHolder: "",
    viewers: [],
    viewerPresenceLabel: "",
    viewport: {
      scrollbackRowsFromBottom: 0,
      atBottom: true,
      historyBoundary: "",
    },
    search: {
      open: false,
      query: "",
      caseSensitive: false,
      matchTotal: 0,
      activeIndex: 0,
    },
    fontFamily: "JetBrains Mono",
    fontSizePx: 13,
    input: {
      passwordInput: false,
      keyboardAccess: "input",
      inputGated: false,
    },
    isRemoteMachine: false,
    kittyPlacementCount: 0,
    ...overrides,
  };
}

export async function readPaneFixtureBoot(): Promise<PaneFixtureBoot> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme = rawTheme === "light" ? "light" : "dark";
    if (!rawState) return { ...DEFAULT_PANE_FIXTURE_BOOT, theme };
    const parsed = JSON.parse(rawState) as Record<string, unknown>;
    const s = typeof parsed["status"] === "string" ? parsed["status"] : "attention";
    const status = s === "active" || s === "idle" || s === "exited" ? s : "attention";
    const a = typeof parsed["agent"] === "string" ? parsed["agent"] : "claude";
    const agent = a === "codex" || a === "agy" || a === "shell" ? a : "claude";
    return {
      interactive: false,
      theme,
      status,
      focused: parsed["focused"] !== "false" && parsed["focused"] !== false,
      chatAvailable: parsed["chatAvailable"] === "true" || parsed["chatAvailable"] === true,
      agent,
    };
  } catch {
    return DEFAULT_PANE_FIXTURE_BOOT;
  }
}
