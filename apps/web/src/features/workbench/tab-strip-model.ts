import { nodeTerminals, type LayoutSpace } from "@sigo/layout/contract";
import { tabLabel, type InboxGroup, type TabLabelTerminal } from "@sigo/terminals/contract";

import type { AccountInboxView } from "../inbox/inbox-view.ts";

// What the tabs of a Space say, and how many of them fit (DeskShell board, rule M16). Desktop has the
// same rules in apps/desktop/src/workbench/tabs/tab-strip-model.ts.

export const TAB_MIN_WIDTH = 132;
export const TAB_MAX_WIDTH = 240;
const TAB_GAP = 2;
/** What the strip keeps free beside its tabs: the number of the others, `+` and its menu. */
const STRIP_TOOLS_WIDTH = 116;

export interface TabItem {
  readonly tabId: string;
  readonly title: string;
  /** The name that a person gave it, for the rename field. */
  readonly name: string | undefined;
  /** The agent whose mark it has, or null for a plain terminal. */
  readonly agent: string | null;
  readonly terminals: readonly string[];
  readonly front: boolean;
  /** The state at its end. The front one is in view, so only its work is worth a mark. */
  readonly mark: TabMark | undefined;
}

export type TabMark = Exclude<InboxGroup, "idle">;

/** The most urgent agent of a tab speaks for it. */
const MARKS: readonly TabMark[] = ["attention", "active", "done"];

/** What the agents of one core last reported, by terminal. A snoozed one says nothing. */
export function agentGroups(
  { groups }: Pick<AccountInboxView, "groups">,
  environmentId: string,
  coreId: string,
): ReadonlyMap<string, InboxGroup> {
  return new Map(
    groups
      .filter(({ group }) => group !== "snoozed")
      .flatMap(({ rows }) => rows.flatMap(({ entry, helpers }) => [entry, ...helpers]))
      .filter(
        ({ reference }) => reference.environmentId === environmentId && reference.coreId === coreId,
      )
      .map(({ reference, group }) => [reference.terminalId, group]),
  );
}

export function tabItems(
  space: LayoutSpace,
  terminals: readonly TabLabelTerminal[],
  frontId: string | undefined,
  agents: ReadonlyMap<string, InboxGroup> = new Map(),
): TabItem[] {
  const programs = new Map(terminals.map(({ terminalId, program }) => [terminalId, program]));
  return space.tabs.map(({ id, name, root }) => {
    const panes = nodeTerminals(root);
    const front = id === frontId;
    const mark = MARKS.find((group) => panes.some((pane) => agents.get(pane) === group));
    return {
      tabId: id,
      title: tabLabel({ name, panes }, terminals),
      name: name || undefined,
      agent: panes.map((pane) => programs.get(pane)).find((program) => program?.agent)?.key ?? null,
      terminals: panes,
      front,
      mark: front && mark !== "active" ? undefined : mark,
    };
  });
}

/** Where a dragged tab goes when it is let go over another; undefined when that is where it is. */
export function tabDropIndex(
  tabs: readonly Pick<TabItem, "tabId">[],
  draggedId: string,
  targetId: string,
  after: boolean,
): number | undefined {
  const from = tabs.findIndex(({ tabId }) => tabId === draggedId);
  const target = tabs.findIndex(({ tabId }) => tabId === targetId);
  if (from < 0 || target < 0 || from === target) return undefined;
  const slot = after ? target + 1 : target;
  const index = from < slot ? slot - 1 : slot;
  return index === from ? undefined : index;
}

/**
 * The tabs that fit at their smallest width, and the ones that wait behind the number. The front one
 * always shows: when it would not, it takes the last place.
 */
export function splitTabs(
  tabs: readonly TabItem[],
  room: number,
): { readonly shown: readonly TabItem[]; readonly hidden: readonly TabItem[] } {
  const fits = Math.max(1, Math.floor((room - STRIP_TOOLS_WIDTH) / (TAB_MIN_WIDTH + TAB_GAP)));
  if (tabs.length <= fits) return { shown: tabs, hidden: [] };
  const front = tabs.findIndex((tab) => tab.front);
  const shown =
    front < fits
      ? tabs.slice(0, fits)
      : [...tabs.slice(0, fits - 1), ...tabs.slice(front, front + 1)];
  return { shown, hidden: tabs.filter((tab) => !shown.includes(tab)) };
}
