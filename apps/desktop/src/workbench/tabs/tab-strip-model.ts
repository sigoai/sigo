import type { AgentAvailabilityVm, TabItemSliceVm } from "sigo-native";

import {
  AGENT_STATE_WORDS,
  type AgentMarkState,
  agentMarkState,
  type BrandMarkId,
  foldTailLabel,
} from "../../ui/index.ts";

export const TAB_MIN_WIDTH = 132;
export const TAB_MAX_WIDTH = 240;
export const TAB_GAP = 2;
/** Soft fading edge length in points when the horizontal tab track overflows. */
export const TAB_FADE_EDGE = 24;
/** The strip has room for the words of its buttons, `Files` and `Changes`. */
export const STRIP_WORDS_MIN_WIDTH = 700;
/** Space kept free for dragging the window even as tabs fill the strip. */
const STRIP_DRAG_RESERVE = 40;
/** Width of `+` and strip gaps without the overflow list button or Files buttons. */
const STRIP_CREATE_WIDTH = 40;
/** Extra width needed once the overflow tab-list trigger appears beside `+`. */
const STRIP_OVERFLOW_BUTTON_WIDTH = 68;
const STRIP_FILES_ICONS_WIDTH = 68;
const STRIP_FILES_WORDS_WIDTH = 166;

export type AgentPresetId = "claude" | "codex" | "openCode" | "antigravity" | "pi";

export interface AgentPreset {
  /** The id the Host knows it by. */
  readonly id: AgentPresetId;
  readonly name: string;
  /** Key of its `AgentMark`. */
  readonly mark: BrandMarkId;
  readonly availabilityKey: keyof AgentAvailabilityVm;
}

export const AGENT_PRESETS: readonly AgentPreset[] = [
  { id: "claude", name: "Claude Code", mark: "claude", availabilityKey: "claude" },
  { id: "codex", name: "Codex", mark: "codex", availabilityKey: "codex" },
  { id: "openCode", name: "OpenCode", mark: "opencode", availabilityKey: "opencode" },
  { id: "antigravity", name: "Antigravity", mark: "antigravity", availabilityKey: "antigravity" },
  { id: "pi", name: "Pi", mark: "pi", availabilityKey: "pi" },
];

export interface TabStripLayout {
  readonly overflowing: boolean;
  readonly words: boolean;
  /** Max width for the horizontal tab track so controls and window-drag room stay intact. */
  readonly trackMaxWidth: number | undefined;
  readonly tabMinWidth: number;
  readonly tabMaxWidth: number;
}

/**
 * Computes responsive tab sizing for the horizontal scroll strip:
 * - While all tabs fit at `TAB_MIN_WIDTH`, they compress smoothly from `TAB_MAX_WIDTH` down to
 *   `TAB_MIN_WIDTH` and keep window-drag space free.
 * - Once more tabs are open than fit, every tab stays readable at `TAB_MIN_WIDTH` inside a
 *   horizontally scrollable track and the right-side tab list button appears.
 */
export function layoutTabStrip(
  count: number,
  room: number,
  hasFiles: boolean = true,
): TabStripLayout {
  const words = room >= STRIP_WORDS_MIN_WIDTH;
  if (!Number.isFinite(room)) {
    return {
      overflowing: false,
      words,
      trackMaxWidth: undefined,
      tabMinWidth: 0,
      tabMaxWidth: TAB_MAX_WIDTH,
    };
  }
  const filesWidth = hasFiles ? (words ? STRIP_FILES_WORDS_WIDTH : STRIP_FILES_ICONS_WIDTH) : 0;
  const plainTrack = Math.max(
    TAB_MIN_WIDTH,
    room - (STRIP_CREATE_WIDTH + filesWidth + STRIP_DRAG_RESERVE),
  );
  const minNeeded = count > 0 ? count * TAB_MIN_WIDTH + (count - 1) * TAB_GAP : 0;
  if (count === 0 || minNeeded <= plainTrack) {
    const tabMaxWidth =
      count > 0
        ? Math.min(TAB_MAX_WIDTH, Math.floor((plainTrack - (count - 1) * TAB_GAP) / count))
        : TAB_MAX_WIDTH;
    return {
      overflowing: false,
      words,
      trackMaxWidth: plainTrack,
      tabMinWidth: 0,
      tabMaxWidth: Math.max(TAB_MIN_WIDTH, tabMaxWidth),
    };
  }
  const overflowTrack = Math.max(
    TAB_MIN_WIDTH,
    room - (STRIP_CREATE_WIDTH + STRIP_OVERFLOW_BUTTON_WIDTH + filesWidth + STRIP_DRAG_RESERVE),
  );
  return {
    overflowing: true,
    words,
    trackMaxWidth: overflowTrack,
    tabMinWidth: TAB_MIN_WIDTH,
    tabMaxWidth: TAB_MIN_WIDTH,
  };
}

/** Filters Space tabs by title, program key, or visible state word for the tab list popover. */
export function filterTabs(
  tabs: readonly TabItemSliceVm[],
  query: string,
): readonly TabItemSliceVm[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return tabs;
  return tabs.filter((tab) => {
    if (tab.title.toLowerCase().includes(needle)) return true;
    const programKey = tab.program.programKey?.toLowerCase() ?? "";
    if (programKey.includes(needle)) return true;
    const mark = tabMark(tab);
    return mark !== null && AGENT_STATE_WORDS[mark].toLowerCase().includes(needle);
  });
}

/** Summary of background tab attention states for the overflow tab-list trigger. */
export function tabListSummary(tabs: readonly TabItemSliceVm[]) {
  const marks = tabs.map(tabMark);
  const needs = marks.filter((mark) => mark === "needs").length;
  const working = marks.filter((mark) => mark === "working").length;
  const count = `${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}`;
  return {
    needs,
    working,
    label: [count, foldTailLabel(needs, working)].filter(Boolean).join(", "),
  };
}

/** The mark at the end of a tab. The front one is in view, so only its work is worth a mark. */
export function tabMark(tab: TabItemSliceVm): AgentMarkState | null {
  const state = agentMarkState(tab.program.agentState);
  if (state === "idle" || (tab.active && state !== "working")) return null;
  return state;
}

export interface TabDragPayload {
  readonly kind: "sigo-tab";
  readonly spaceId: string;
  readonly tabId: string;
}

export function isTabDragPayload(value: unknown): value is TabDragPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "sigo-tab" &&
    "spaceId" in value &&
    typeof value.spaceId === "string" &&
    "tabId" in value &&
    typeof value.tabId === "string"
  );
}

/** Where a dragged tab goes when it is let go over another, or null when that is where it is. */
export function tabDropIndex(
  tabs: readonly Pick<TabItemSliceVm, "id">[],
  draggedId: string,
  targetId: string,
  after: boolean,
): number | null {
  const from = tabs.findIndex((tab) => tab.id === draggedId);
  const target = tabs.findIndex((tab) => tab.id === targetId);
  if (from < 0 || target < 0 || from === target) return null;
  const slot = after ? target + 1 : target;
  const index = from < slot ? slot - 1 : slot;
  return index === from ? null : index;
}
