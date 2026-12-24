import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  RemoteMachineGroupSliceVm,
  SidebarBotItemSliceVm,
  SidebarSpaceSliceVm,
} from "sigo-native";

import type { AgentMarkState, IconName, SpaceIcon } from "../ui/index.ts";

/** What stands at the end of a row: the mark of an agent, or the clock of a reminder. */
export type SidebarRowState = AgentMarkState | "snoozed";

/** The disc of dots of a Bot. Without a tone it is gray. */
export interface SidebarBotMark {
  readonly seed: number;
  readonly tone: number | null;
}

/** What a folded level hides (rule M4). */
export interface SidebarTail {
  readonly needs: number;
  readonly working: number;
}

/** What is in front in the work area. */
export interface SidebarCurrent {
  /** The Space and its tabs are in view, not a page over them. */
  readonly work: boolean;
  /** Route of the page over the work area, or empty. */
  readonly route: string;
  /** Terminal in front (a Peek first, then the focused pane), or empty. */
  readonly terminalId: string;
}

/** What a person opened and folded. It wins over what is open by itself. */
export interface SidebarFolds {
  readonly unfolded: ReadonlySet<string>;
  readonly folded: ReadonlySet<string>;
}

export interface SidebarAgentTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly entry: InboxEntrySliceVm | null;
  /** A Space of the computer in front has a pane of it, which can be given a name. */
  readonly placed: boolean;
}

export type SidebarRowTarget =
  | { readonly kind: "newBot" }
  | { readonly kind: "bot"; readonly bot: SidebarBotItemSliceVm }
  | { readonly kind: "computer"; readonly computer: ComputerGroupSliceVm }
  | { readonly kind: "machine"; readonly machine: RemoteMachineGroupSliceVm }
  | {
      readonly kind: "space";
      readonly computer: ComputerGroupSliceVm;
      readonly space: SidebarSpaceSliceVm;
    }
  | { readonly kind: "newSpace"; readonly computer: ComputerGroupSliceVm }
  | { readonly kind: "agent"; readonly agent: SidebarAgentTarget };

export interface SidebarRow {
  readonly key: string;
  readonly target: SidebarRowTarget;
  /** 0 = a Bot, a computer or an agent; 1 = a Space; 2 = its worktree; 3 = a helper. */
  readonly level: 0 | 1 | 2 | 3;
  readonly name: string;
  /** The place before the title of an agent, or empty. */
  readonly lead: string;
  /** Icon of the row, or `null` when `bot`, `space` or `program` picks the mark. */
  readonly icon: IconName | null;
  /** A Bot, or an agent that works for one. */
  readonly bot: SidebarBotMark | null;
  /** The dots of a Space, and whether they move. */
  readonly space: { readonly icon: SpaceIcon; readonly working: boolean } | null;
  readonly program: string;
  readonly selected: boolean;
  readonly unread: boolean;
  /** Cannot be reached or not running: name and icon go quiet. */
  readonly off: boolean;
  /** Matters less than the rows around it. */
  readonly quiet: boolean;
  readonly state: SidebarRowState | null;
  readonly tail: SidebarTail | null;
  readonly extra: string;
  /** `null` when the row cannot be folded. */
  readonly expanded: boolean | null;
  /** Name of the `+` button; empty when the row has none. */
  readonly addLabel: string;
  /** Last row of a computer, followed by a little room. */
  readonly last: boolean;
  readonly tip: string;
}

/** What a row has when nothing else is said about it. */
export const PLAIN_ROW = {
  level: 0,
  lead: "",
  icon: null,
  bot: null,
  space: null,
  program: "",
  selected: false,
  unread: false,
  off: false,
  quiet: false,
  state: null,
  tail: null,
  extra: "",
  expanded: null,
  addLabel: "",
  last: false,
} as const satisfies Partial<SidebarRow>;

export const BOT_CORE_PREFIX = "bot:";

/** What a Bot works on goes with its Bot, and what cannot be reached cannot be deleted. */
export function canDelete({ coreId, entry }: SidebarAgentTarget): boolean {
  return !coreId.startsWith(BOT_CORE_PREFIX) && !entry?.computerOffline;
}

export function entryKey(item: Pick<InboxEntrySliceVm, "coreId" | "terminalId">): string {
  return `${item.coreId}:${item.terminalId}`;
}

export function computerKey(environmentId: string): string {
  return `computer:${environmentId}`;
}
export function spaceKey(environmentId: string, spaceId: string): string {
  return `space:${environmentId}:${spaceId}`;
}

export function entryNeedsYou(entry: InboxEntrySliceVm): boolean {
  return (
    !entry.snoozed &&
    !entry.computerOffline &&
    (entry.state === "Needs you" || entry.state === "Error")
  );
}

export function isOpen(folds: SidebarFolds, key: string, byItself: boolean): boolean {
  return (byItself || folds.unfolded.has(key)) && !folds.folded.has(key);
}

/** The tail of a folded level, or `null` when nothing in it works or waits. */
export function tailOf(agents: readonly { readonly state: SidebarRowState }[]): SidebarTail | null {
  const needs = agents.filter((agent) => agent.state === "needs").length;
  const working = agents.filter((agent) => agent.state === "working").length;
  return needs + working > 0 ? { needs, working } : null;
}

/**
 * Laptop, desktop or server.
 * shortcut: the name decides, replace when the Host reports its hardware model.
 */
export function computerIcon(computer: ComputerGroupSliceVm): IconName {
  const name = computer.name.toLowerCase();
  if (/\b(imac|mini|studio|mac pro|desktop)\b/.test(name)) return "mini";
  return computer.isSelf || /macbook|laptop/.test(name) ? "laptop" : "server";
}
