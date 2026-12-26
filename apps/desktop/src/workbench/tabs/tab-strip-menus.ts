import type { AgentAvailabilityVm, ScratchSnapshot, TabItemSliceVm } from "sigo-native";

import {
  AGENT_STATE_WORDS,
  agentMenuIcon,
  type DesktopMenuEntry,
  foldTailLabel,
  getBrandAsset,
  type IconName,
  menuLabel,
} from "../../ui/index.ts";
import { scratchDisabledHint } from "../scratch/scratch-sheet-model.ts";
import { AGENT_PRESETS, type AgentPresetId, tabMark } from "./tab-strip-model.ts";

export interface CreateMenuActions {
  readonly start: (what: AgentPresetId | "terminal") => void;
  readonly newTerminal: () => void;
  readonly toggleScratch: () => void;
  readonly pickWorktree: (mode: "new" | "open") => void;
}

function agentRows(
  availability: AgentAvailabilityVm | null,
  start: CreateMenuActions["start"],
): readonly DesktopMenuEntry[] {
  if (!availability) {
    return [{ id: "agents-checking", label: "Checking installed agents…", disabled: true }];
  }
  // One whose presence is unknown is offered too: its terminal says more.
  const found = AGENT_PRESETS.filter((agent) => availability[agent.availabilityKey] !== "missing");
  const missing = AGENT_PRESETS.filter((agent) => !found.includes(agent));
  return [
    ...found.map((agent, i) => ({
      id: `create-agent-${agent.id}`,
      label: agent.name,
      icon: agentMenuIcon(agent.mark),
      shortcut: String(i + 1),
      onSelect: () => start(agent.id),
    })),
    ...missing.map((agent) => ({
      id: `create-agent-${agent.id}`,
      label: menuLabel(agent.name, "Not installed"),
      // The SVG, so it is as gray as its name.
      icon: getBrandAsset(agent.mark),
      disabled: true,
    })),
  ];
}

function scratchRow(scratch: ScratchSnapshot | undefined, toggle: () => void): DesktopMenuEntry {
  const off = scratch !== undefined && !scratch.open && scratch.disabledReason.length > 0;
  const running = scratch !== undefined && !scratch.open && scratch.availability.foregroundBusy;
  return {
    id: "create-scratch",
    label: scratch?.open
      ? "Hide scratch terminal"
      : menuLabel(
          "New scratch terminal",
          off ? scratchDisabledHint(scratch.disabledReason) : running ? "Running" : null,
        ),
    icon: running ? "terminal-active" : "terminal",
    ...(off ? { disabled: true } : { shortcut: "mod+j", onSelect: toggle }),
  };
}

/** The `+` of the strip, in the order of herdr-app: a terminal, the agents, then the rest. */
export function createMenu(
  availability: AgentAvailabilityVm | null,
  scratch: ScratchSnapshot | undefined,
  actions: CreateMenuActions,
): readonly DesktopMenuEntry[] {
  return [
    {
      id: "create-terminal",
      label: "Terminal",
      icon: "terminal",
      shortcut: "mod+t",
      onSelect: () => actions.start("terminal"),
    },
    { id: "agents-title", label: "Start an agent", disabled: true },
    ...agentRows(availability, actions.start),
    { type: "separator" },
    {
      id: "open-new-terminal-dialog",
      label: "New terminal…",
      icon: "square",
      onSelect: actions.newTerminal,
    },
    scratchRow(scratch, actions.toggleScratch),
    { type: "separator" },
    {
      id: "create-new-worktree",
      label: "New worktree…",
      icon: "plus",
      onSelect: () => actions.pickWorktree("new"),
    },
    {
      id: "create-open-worktree",
      label: "Open worktree…",
      icon: "git-branch",
      onSelect: () => actions.pickWorktree("open"),
    },
  ];
}

/** Agents among the tabs out of view, for the tail before their number. */
export function hiddenStates(hidden: readonly TabItemSliceVm[]) {
  const marks = hidden.map(tabMark);
  const needs = marks.filter((mark) => mark === "needs").length;
  const working = marks.filter((mark) => mark === "working").length;
  const more = `${hidden.length} more ${hidden.length === 1 ? "tab" : "tabs"}`;
  return {
    needs,
    working,
    label: [more, foldTailLabel(needs, working)].filter(Boolean).join(", "),
  };
}

/** The tabs out of view, behind their number. */
export function moreTabsMenu(
  hidden: readonly TabItemSliceVm[],
  select: (tabId: string) => void,
): readonly DesktopMenuEntry[] {
  return hidden.map((tab) => {
    const mark = tabMark(tab);
    return {
      id: `tab-${tab.id}`,
      label: menuLabel(tab.title, mark ? AGENT_STATE_WORDS[mark] : null),
      icon: agentMenuIcon(tab.program.programKey, tab.program.isAgent ? "agent" : "shell"),
      onSelect: () => select(tab.id),
    };
  });
}

/**
 * The menu of a tab. `index` is its place among all tabs of the Space, also the ones out of view.
 * `agent` has the rows of the agent in it, as in the sidebar (decision 0181); `null` without one.
 */
export function tabMenu(
  index: number,
  count: number,
  agent: readonly DesktopMenuEntry[] | null,
  actions: {
    readonly rename: () => void;
    readonly move: (index: number) => void;
    readonly close: () => void;
  },
): readonly DesktopMenuEntry[] {
  const last = count - 1;
  const move = (id: string, label: string, icon: IconName, to: number, can: boolean) => ({
    id: `tab-move-${id}`,
    label,
    icon,
    ...(can ? { onSelect: () => actions.move(to) } : { disabled: true }),
  });
  return [
    { id: "tab-rename", label: "Rename", icon: "pencil", onSelect: actions.rename },
    {
      id: "tab-move",
      label: "Move",
      icon: "arrow-left-right",
      disabled: count < 2,
      submenu: [
        move("left", "Left", "arrow-left", index - 1, index > 0),
        move("right", "Right", "arrow-right", index + 1, index < last),
        { type: "separator" },
        move("start", "To the start", "arrow-left-to-line", 0, index > 0),
        move("end", "To the end", "arrow-right-to-line", last, index < last),
      ],
    },
    ...(agent && agent.length > 0
      ? ([{ type: "separator" }, ...agent] satisfies DesktopMenuEntry[])
      : []),
    { type: "separator" },
    { id: "tab-close", label: "Close", icon: "x", onSelect: actions.close },
  ];
}
