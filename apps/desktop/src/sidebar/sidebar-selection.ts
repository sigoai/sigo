import { type Accessor, computed, linkedSignal, type Modifiers } from "nsh";

import { canDelete, type SidebarRow } from "./sidebar-row.ts";

/**
 * Several agents, selected as files are in Finder (decision 0184). Only what is in view is
 * selected: an agent that leaves the list, or whose group is folded, is let go of.
 */
export function createAgentSelection(
  shown: Accessor<readonly SidebarRow[]>,
  inFront: (row: SidebarRow) => boolean,
) {
  /** The last agent that was clicked, where a range starts. */
  let anchor = "";
  const selectable = computed(() =>
    shown().filter(({ target }) => target.kind === "agent" && canDelete(target.agent)),
  );
  let picked: ReadonlySet<string> = new Set();
  const keys = linkedSignal(() => {
    const left = selectable().filter((row) => picked.has(row.key));
    if (left.length < picked.size) picked = new Set(left.map((row) => row.key));
    return picked;
  });
  const rows = computed(() => selectable().filter((row) => keys().has(row.key)));
  const pick = (next: ReadonlySet<string>) => {
    picked = next;
    keys.set(next);
  };

  const clear = () => {
    if (picked.size > 0) pick(new Set());
  };

  /** True when the click selected something. A plain click opens the row instead. */
  const press = (row: SidebarRow, held?: Pick<Modifiers, "platform" | "shift">): boolean => {
    if (!held?.platform && !held?.shift) {
      clear();
      anchor = row.key;
      return false;
    }
    const all = selectable();
    const at = all.findIndex((one) => one.key === row.key);
    if (at < 0) return row.target.kind === "agent";
    if (held.shift) {
      const last = all.findIndex((one) => one.key === anchor);
      const from = last >= 0 ? last : all.findIndex(inFront);
      const range = all.slice(Math.min(from < 0 ? at : from, at), Math.max(from, at) + 1);
      pick(new Set(range.map((one) => one.key)));
      return true;
    }
    const next = new Set(keys());
    if (!next.delete(row.key)) next.add(row.key);
    pick(next);
    anchor = row.key;
    return true;
  };

  return { rows, has: (key: string) => keys().has(key), clear, press };
}

export type AgentSelection = ReturnType<typeof createAgentSelection>;
