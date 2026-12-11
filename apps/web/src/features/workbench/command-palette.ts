import type { InboxEntry, TerminalDirectory, TerminalReference } from "@sigo/terminals/contract";

import type { ComputerSpace } from "./computer-spaces.ts";
import type { Computer } from "./computers.ts";
import { layoutReadable } from "./layout-status.ts";
import { agentLabel } from "./pane-status.ts";
import { spaceTargetCore, type SpaceTargetFocus } from "./space-target.ts";
import { terminalSpaceKey } from "./terminal-spaces.ts";

// Command palette data (MainCards board F3, DeskPalette): flattens terminals, Spaces, and commands on currently visible computers into searchable rows.
// Terminals = Inbox entries (reported status) plus regular live terminals, deduplicated by address in favor of the Inbox entry;
// regular live terminals lack cwd, so their subtitle shows only the computer name. Results show their computer, plus Space name or cwd folder name for terminals.

type Directory = TerminalDirectory;
type Core = Directory["cores"][number];
type InboxGroup = InboxEntry["group"];

export interface PaletteTerminal {
  kind: "terminal";
  id: string;
  reference: TerminalReference;
  title: string;
  /** "Computer · Space name / folder name". */
  meta: string;
  /** Inbox group; regular live terminals have no status. */
  status: InboxGroup | null;
  /** Name used for the initial-letter tile: Space name if in a Space, otherwise terminal title. */
  tile: string;
  searchText: string;
}

export interface PaletteSpace {
  kind: "space";
  id: string;
  environmentId: string;
  coreId: string;
  spaceId: string;
  name: string;
  /** "Computer" or "Computer · core name" (core included only when Space names collide). */
  meta: string;
  searchText: string;
}

const GROUP_RANK: Record<InboxGroup, number> = { attention: 0, active: 1, done: 2, idle: 3 };

function folderName(cwd: string | null) {
  return cwd?.split("/").findLast(Boolean) ?? "";
}

function joinMeta(parts: readonly (string | undefined)[]) {
  return parts.filter((part): part is string => Boolean(part)).join(" · ");
}

function searchText(parts: readonly (string | undefined)[]) {
  return parts
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .toLowerCase();
}

/** Terminal rows: Inbox entries first (ordered by Needs you > Error > In progress > Done > Idle), followed by regular live terminals. */
export function terminalPaletteRows({
  environmentId,
  computer,
  cores,
  entries,
  spaceNames,
}: {
  environmentId: string;
  computer: string;
  cores: readonly Core[];
  entries: readonly InboxEntry[];
  spaceNames: ReadonlyMap<string, string>;
}): PaletteTerminal[] {
  const rows: PaletteTerminal[] = [];
  const seen = new Set<string>();
  const scratchKeys = new Set<string>();
  for (const { coreId, terminals } of cores) {
    for (const terminal of terminals) {
      if (terminal.scratch) scratchKeys.add(terminalSpaceKey(coreId, terminal.address));
    }
  }
  // When the same machine is discovered via multiple entries, include the machine name in the subtitle so same-named Spaces remain distinguishable (SIGO-195 review A1).
  const machines = new Map(
    cores.flatMap((core) => (core.machine ? [[core.coreId, core.machine.name] as const] : [])),
  );
  const machineOf = (coreId: string) => machines.get(coreId);
  const reported = entries
    .filter(({ reference }) => reference.environmentId === environmentId)
    .sort((left, right) => {
      const rank = GROUP_RANK[left.group] - GROUP_RANK[right.group];
      return rank || left.title.localeCompare(right.title);
    });
  for (const entry of reported) {
    const { reference } = entry;
    const key = terminalSpaceKey(reference.coreId, reference.address);
    if (scratchKeys.has(key)) continue;
    seen.add(key);
    const space = spaceNames.get(key);
    const machine = machineOf(reference.coreId);
    const meta = joinMeta([computer, machine, space ?? folderName(entry.cwd)]);
    rows.push({
      kind: "terminal",
      id: `terminal:${reference.coreId}:${reference.address}`,
      reference,
      title: entry.title,
      meta,
      status: entry.group,
      tile: space ?? entry.title,
      searchText: searchText([
        entry.title,
        meta,
        machine,
        entry.message ?? undefined,
        agentLabel(entry.agent) ?? undefined,
        entry.agent ?? undefined,
        reference.address,
      ]),
    });
  }
  for (const { coreId, terminals } of cores) {
    for (const terminal of terminals) {
      const key = terminalSpaceKey(coreId, terminal.address);
      if (terminal.state !== "live" || terminal.scratch || seen.has(key)) continue;
      seen.add(key);
      const title = terminal.name || terminal.title || terminal.address;
      const space = spaceNames.get(key);
      const machine = machineOf(coreId);
      const meta = joinMeta([computer, machine, space]);
      rows.push({
        kind: "terminal",
        id: `terminal:${coreId}:${terminal.address}`,
        reference: { environmentId, coreId, address: terminal.address },
        title,
        meta,
        status: null,
        tile: space ?? title,
        searchText: searchText([title, meta, machine, terminal.address]),
      });
    }
  }
  return rows;
}

/** Space rows; subtitle shows the computer, adding core name only on duplicate Space names (matching the sidebar). */
export function spacePaletteRows(
  spaces: readonly ComputerSpace[],
  computer: string,
  environmentId: string,
): PaletteSpace[] {
  return spaces.map((space) => ({
    kind: "space",
    id: `space:${space.coreId}:${space.spaceId}`,
    environmentId,
    coreId: space.coreId,
    spaceId: space.spaceId,
    name: space.name,
    meta: joinMeta([computer, space.machine?.name, space.core]),
    searchText: searchText([space.name, computer, space.machine?.name, space.core]),
  }));
}

/** Split query by whitespace and require every token in row searchText; CJK matches directly by substring. Empty query returns all rows. */
export function filterPaletteRows<T extends { searchText: string }>(
  rows: readonly T[],
  query: string,
): T[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...rows];
  return rows.filter((row) => tokens.every((token) => row.searchText.includes(token)));
}

/**
 * Target computer for Cmd+K "New Space": the filtered computer if sidebar is filtered to one, otherwise the local computer (the opened one on Web).
 * Cannot create if that computer has no directory yet or has no core. Shares `resolveSpaceCore` with in-group and sidebar group headers:
 * focused terminal core -> selected Space core -> first core (SIGO-195 review A2, SIGO-197 review).
 */
export function newSpaceTarget(
  visible: readonly Pick<Computer, "local" | "directory" | "status">[],
  filtered: boolean,
  focus?: SpaceTargetFocus,
  selected?: SpaceTargetFocus,
): { directory: Directory; coreId: string } | undefined {
  const computer = filtered ? visible[0] : visible.find(({ local }) => local);
  const directory = computer?.directory;
  const coreId = spaceTargetCore({ directory, focus, selected });
  if (
    !directory ||
    !coreId ||
    !computer ||
    !layoutReadable(
      computer.status,
      directory.cores.find((core) => core.coreId === coreId)?.machine,
    )
  )
    return undefined;
  return { directory, coreId };
}

/**
 * Matched substring to highlight with the accent color in a row title (DeskPalette board): the longest query token appearing in the title, first occurrence.
 * `hit` is empty when there is no title match (matched only in subtitle or address).
 */
export function highlightMatch(
  text: string,
  query: string,
): { pre: string; hit: string; post: string } {
  const lower = text.toLowerCase();
  // Certain characters change length when lowercased, breaking index alignment with the original string; skip highlighting then.
  if (lower.length !== text.length) return { pre: text, hit: "", post: "" };
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let best: { index: number; length: number } | undefined;
  for (const token of tokens) {
    const index = lower.indexOf(token);
    if (index < 0) continue;
    if (!best || token.length > best.length) best = { index, length: token.length };
  }
  if (!best) return { pre: text, hit: "", post: "" };
  return {
    pre: text.slice(0, best.index),
    hit: text.slice(best.index, best.index + best.length),
    post: text.slice(best.index + best.length),
  };
}
