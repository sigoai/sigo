import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  InboxTargetVm,
  OperationApprovalSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarBotItemSliceVm,
  SidebarSpaceSliceVm,
  TerminalTargetVm,
} from "sigo-native";

import { approvalKey, inboxTargetKey } from "../inbox/inbox-target.ts";
import { type SpaceRef, spaceRefKey } from "../shell/space-ref.ts";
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

/**
 * What is in front, by row. It is not part of the rows: a click changes it and none of them, so
 * only the row that was in front and the one that is now draw again.
 */
export interface SidebarFront {
  /** Row key of the agent in front, or empty. */
  readonly agent: string;
  /** Row key of the Space whose tabs are in view, or empty while a page is over them. */
  readonly space: string;
  /** Route of the page over the work area, or empty. */
  readonly route: string;
}

/** What a person opened and folded. It wins over what is open by itself. */
export interface SidebarFolds {
  readonly unfolded: ReadonlySet<string>;
  readonly folded: ReadonlySet<string>;
}

export interface SidebarAgentTarget {
  /** The terminal of the agent, or the task that a Bot works on. */
  readonly target: InboxTargetVm;
  readonly entry: InboxEntrySliceVm | null;
  /** A Space within reach has a pane of it, which can be given a name. */
  readonly placed: boolean;
  /** An operation to approve that came from outside a terminal, so it has no tab to open. */
  readonly request?: OperationApprovalSliceVm;
}

export type SidebarRowTarget =
  | { readonly kind: "bot"; readonly bot: SidebarBotItemSliceVm }
  | { readonly kind: "computer"; readonly computer: ComputerGroupSliceVm }
  | { readonly kind: "machine"; readonly machine: RemoteMachineGroupSliceVm }
  | {
      readonly kind: "space";
      readonly computer: ComputerGroupSliceVm;
      readonly space: SidebarSpaceSliceVm;
    }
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
  readonly bot: (SidebarBotMark & { readonly row?: number }) | null;
  /** The Bot that looks after a Lent terminal, before the time. */
  readonly lender: (SidebarBotMark & { readonly label: string }) | null;
  /** The dots of a Space, and whether they move. */
  readonly space: { readonly icon: SpaceIcon; readonly working: boolean } | null;
  readonly program: string;
  readonly unread: boolean;
  /** Cannot be reached or not running: name and icon go quiet. */
  readonly off: boolean;
  /** Matters less than the rows around it. */
  readonly quiet: boolean;
  readonly state: SidebarRowState | null;
  readonly tail: SidebarTail | null;
  readonly extra: string;
  /** Whether the rows that belong to it show; `null` when it has none to fold. */
  readonly expanded: boolean | null;
  /** Name of the `+` button; empty when the row has none. */
  readonly addLabel: string;
  /** The `+` cannot be used; its name says why. */
  readonly addOff: boolean;
  /** Name of the button that tries a computer again; empty when the row has none. */
  readonly retryLabel: string;
  /** Last row of a computer, followed by a little room. */
  readonly last: boolean;
}

/** What a row has when nothing else is said about it. */
export const PLAIN_ROW = {
  level: 0,
  lead: "",
  icon: null,
  bot: null,
  lender: null,
  space: null,
  program: "",
  unread: false,
  off: false,
  quiet: false,
  state: null,
  tail: null,
  extra: "",
  expanded: null,
  addLabel: "",
  addOff: false,
  retryLabel: "",
  last: false,
} as const satisfies Partial<SidebarRow>;

/** What a Bot works on goes with its Bot, and what cannot be reached cannot be deleted. */
export function canDelete({ target, entry, request }: SidebarAgentTarget): boolean {
  return target.kind === "terminal" && !request && !entry?.computerOffline;
}

/** Identity of an agent, the same as the one of its place in `Needs you`. */
export function agentIdentity({ target, request }: SidebarAgentTarget): string {
  return request ? approvalKey(request) : inboxTargetKey(target);
}

export function agentKey(agent: SidebarAgentTarget): string {
  return `agent:${agentIdentity(agent)}`;
}

/** Row key of the agent that runs in a terminal. */
export function terminalAgentKey(terminal: TerminalTargetVm): string {
  return `agent:${inboxTargetKey({ kind: "terminal", ...terminal })}`;
}

export function isInFront({ key, target }: SidebarRow, front: SidebarFront): boolean {
  switch (target.kind) {
    case "agent":
      return key === front.agent;
    case "space":
      return key === front.space;
    case "bot": {
      // The page adds which conversation is open to the route of its Bot.
      const { route } = target.bot;
      return route !== "" && (front.route === route || front.route.startsWith(`${route}&`));
    }
    default:
      return false;
  }
}

/** The Space in front has its tabs above, which say what works and waits in it (rule M4). */
export function withoutState(row: SidebarRow): SidebarRow {
  return { ...row, state: null, space: row.space && { ...row.space, working: false } };
}

/** Row and fold key of a computer. */
export function computerKey(environmentId: string): string {
  return `computer:${environmentId}`;
}

/** Row key of a Remote machine. */
export function machineKey(machine: Pick<RemoteMachineGroupSliceVm, "environmentId" | "id">) {
  return `machine:${machine.environmentId}:${machine.id}`;
}

/** Row key of a Space, and the key its icon is kept under. */
export function spaceKey(space: SpaceRef): string {
  return `space:${spaceRefKey(space)}`;
}

export function entryNeedsYou(entry: InboxEntrySliceVm): boolean {
  return (
    !entry.attention.snoozed &&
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

/** What a key does on a row that has the keyboard. */
export function rowKeyAction(key: string): "open" | "fold" | "unfold" | null {
  if (key === "Enter" || key === " ") return "open";
  if (key === "ArrowRight") return "unfold";
  return key === "ArrowLeft" ? "fold" : null;
}
