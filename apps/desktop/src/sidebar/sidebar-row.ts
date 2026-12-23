import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  RemoteMachineGroupSliceVm,
  SidebarBotItemSliceVm,
  SidebarInboxSliceVm,
  SidebarSpaceSliceVm,
  TerminalTargetVm,
} from "sigo-native";

import { type SpaceRef, spaceRefKey } from "../shell/space-ref.ts";
import type { IconName } from "../ui/index.ts";
import { listedParentKey } from "./spaces-model.ts";

/** Red dot, gray spinner, clock, or nothing (decision 0168). */
export type SidebarMark = "needs" | "work" | "snoozed" | null;

export interface SidebarAgentTarget extends TerminalTargetVm {
  readonly entry: InboxEntrySliceVm | null;
}

export type SidebarRowTarget =
  | { readonly kind: "home" }
  | { readonly kind: "newBot" }
  | { readonly kind: "bot"; readonly bot: SidebarBotItemSliceVm }
  | { readonly kind: "computer"; readonly computer: ComputerGroupSliceVm }
  | { readonly kind: "machine"; readonly machine: RemoteMachineGroupSliceVm }
  | {
      readonly kind: "space";
      readonly computer: ComputerGroupSliceVm;
      readonly space: SidebarSpaceSliceVm;
      /** The Space's active worktree, else the Space itself: where a click goes. */
      readonly openSpace: SpaceRef;
    }
  | { readonly kind: "agent"; readonly agent: SidebarAgentTarget };

export interface SidebarRow {
  readonly key: string;
  readonly target: SidebarRowTarget;
  /** 0 = Home, a Bot, a computer or a pinned agent; 1 = a Space; 2 = an agent; 3 = a helper. */
  readonly level: 0 | 1 | 2 | 3;
  readonly name: string;
  /** Icon of the row, or `null` when `program` picks the mark. */
  readonly icon: IconName | null;
  /** The agent in the row, or empty for a plain terminal. */
  readonly program: string;
  readonly selected: boolean;
  readonly unread: boolean;
  /** Cannot be reached or not running: name and icon go quiet. */
  readonly off: boolean;
  readonly mark: SidebarMark;
  readonly extra: string;
  /** `null` when the row holds nothing. */
  readonly expanded: boolean | null;
  /** Name of the `+` button; empty when the row has none. */
  readonly addLabel: string;
  /** The `+` cannot be used; its name says why. */
  readonly addOff: boolean;
  /** Name of the button that tries a computer again; empty when the row has none. */
  readonly retryLabel: string;
  /** Last row of a branch, followed by a little room. */
  readonly last: boolean;
  readonly tip: string;
}

export interface SidebarGroups {
  readonly home: SidebarRow;
  readonly pinned: readonly SidebarRow[];
  readonly bots: readonly SidebarRow[];
  readonly computers: readonly SidebarRow[];
}

/** An Inbox entry of a terminal, next to the terminal it is about. */
export type AgentEntry = SidebarAgentTarget & { readonly entry: InboxEntrySliceVm };

/** The entries that belong to a terminal. A Bot task belongs to its Bot. */
export function agentEntries(entries: readonly InboxEntrySliceVm[]): readonly AgentEntry[] {
  return entries.flatMap((entry) =>
    entry.target.kind === "terminal" ? [{ ...entry.target, entry }] : [],
  );
}

/** Row key of a computer, and row and fold key of a Space. */
export function computerKey(environmentId: string): string {
  return `computer:${environmentId}`;
}
export function spaceKey(space: SpaceRef): string {
  return `space:${spaceRefKey(space)}`;
}

export interface SpaceGroup {
  readonly space: SidebarSpaceSliceVm;
  /** The Space and its worktrees, whose agents are listed with it (decision 0168). */
  readonly members: readonly SidebarSpaceSliceVm[];
}

export function groupSpaces(spaces: readonly SidebarSpaceSliceVm[]): readonly SpaceGroup[] {
  const parentOf = (space: SidebarSpaceSliceVm) => listedParentKey(space, spaces);
  return spaces
    .filter((space) => parentOf(space) === null)
    .map((space) => ({
      space,
      members: [space, ...spaces.filter((other) => parentOf(other) === spaceRefKey(space))],
    }));
}

export function entryNeedsYou(entry: InboxEntrySliceVm): boolean {
  return (
    !entry.snoozed &&
    !entry.computerOffline &&
    (entry.state === "Needs you" || entry.state === "Error")
  );
}

/** What waits for the person: the number on Home. The native projection counts the Inbox. */
export function countNeedsYou(inbox: SidebarInboxSliceVm | undefined, deviceApprovals = 0): number {
  return (inbox?.needsYouCount ?? 0) + deviceApprovals;
}

export function markOf(entry: InboxEntrySliceVm | null, running: boolean): SidebarMark {
  if (!entry) return running ? "work" : null;
  if (entry.snoozed) return "snoozed";
  if (entryNeedsYou(entry)) return "needs";
  return entry.state === "In progress" && !entry.computerOffline ? "work" : null;
}

/** A folded row says what is inside: something needs you first, then something runs. */
export function rollUp(marks: readonly SidebarMark[]): SidebarMark {
  if (marks.includes("needs")) return "needs";
  return marks.includes("work") ? "work" : null;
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

export interface AgentItem {
  readonly target: SidebarAgentTarget;
  readonly name: string;
  readonly program: string;
  readonly place: string;
  readonly branch: string;
  readonly mark: SidebarMark;
  readonly helpers: readonly AgentEntry[];
}

export function isUnpinned(item: AgentItem): boolean {
  return !item.target.entry?.pinned;
}
