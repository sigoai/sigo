import type { AgentAvailabilityVm, TabItemSliceVm } from "sigo-native";

import { type AgentMarkState, agentMarkState, type BrandMarkId } from "../../ui/index.ts";

export const TAB_MIN_WIDTH = 132;
export const TAB_MAX_WIDTH = 240;
export const TAB_GAP = 2;
/** The strip has room for the words of its buttons, `Files` and `Changes`. */
export const STRIP_WORDS_MIN_WIDTH = 700;
/** What the strip keeps free beside its tabs: the number of the others, `+`, the buttons, the gaps. */
const STRIP_TOOLS_WIDTH = 182;
const STRIP_TOOLS_WORDS_WIDTH = 280;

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

/**
 * The tabs that fit at their smallest width, and the ones that wait behind the number. The front
 * one always shows: when it would not, it takes the last place.
 */
export function splitTabs(
  tabs: readonly TabItemSliceVm[],
  room: number,
): { readonly shown: readonly TabItemSliceVm[]; readonly hidden: readonly TabItemSliceVm[] } {
  const tools = room < STRIP_WORDS_MIN_WIDTH ? STRIP_TOOLS_WIDTH : STRIP_TOOLS_WORDS_WIDTH;
  const fits = Math.max(1, Math.floor((room - tools) / (TAB_MIN_WIDTH + TAB_GAP)));
  if (tabs.length <= fits) return { shown: tabs, hidden: [] };
  const front = tabs.findIndex((tab) => tab.active);
  const shown =
    front < fits
      ? tabs.slice(0, fits)
      : [...tabs.slice(0, fits - 1), ...tabs.slice(front, front + 1)];
  return { shown, hidden: tabs.filter((tab) => !shown.includes(tab)) };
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
