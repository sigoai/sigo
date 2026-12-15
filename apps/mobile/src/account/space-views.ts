import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import {
  isFilePane,
  isTerminalPane,
  nodeTerminals,
  paneTerminals,
  type LayoutSpace,
  type LayoutNode,
} from "@sigo/layout/contract";
import { tabLabel, type TerminalDirectory } from "@sigo/terminals/contract";

import { folderName } from "../inbox/inbox-view.ts";
import type { TerminalPlace } from "../terminal-link.ts";

// Pure view projections for mobile Spaces (SIGO-201): aligns Space/Tab/Pane from the shared layout
// with the terminal directory so the list shows only real Spaces and detail resolves tabs and panes without mutating layout or desktop focus.

export type Core = TerminalDirectory["cores"][number];
export type Terminal = Core["terminals"][number];
export type LayoutCore = { coreId: string; machine?: unknown };

/**
 * Distinguishes the local core from `hc machine` targets: a disconnected remote machine is an expected per-machine state
 * and should not keep the entire computer's Space list stuck showing "layout unavailable" or make retries fail (reviewer N2).
 */
export function layoutFailureState(
  cores: readonly LayoutCore[],
  failedCoreIds: ReadonlySet<string>,
): { failed: boolean; failedCoreIds: ReadonlySet<string> } {
  const hasLocal = cores.some(({ machine }) => machine === undefined);
  return {
    failed: cores.some(
      ({ coreId, machine }) => failedCoreIds.has(coreId) && (!hasLocal || machine === undefined),
    ),
    failedCoreIds,
  };
}

/** Pane within a tab: terminal address and its display info from the computer directory (layout may be newer than directory). */
export interface SpacePaneView {
  address: string;
  /** Pane name when set, otherwise the terminal title or address. */
  label: string;
  live: boolean;
  /** Terminal screen subtitle context: cwd folder name + computer name; undefined if missing from directory. */
  place: TerminalPlace | undefined;
}

/** Non-terminal pane preserved in the shared layout (File pane or unknown content kind, ADR-0039 / SIGO-432). */
export interface SpacePlaceholderPaneView {
  id: string;
  kind: "file" | "unknown";
  label: string;
  sub: string;
}

export interface SpaceTabView {
  id: string;
  name: string;
  panes: SpacePaneView[];
  /** Present when the tab contains File panes or unknown block nodes; rendered as non-destructive placeholders on mobile. */
  placeholders?: SpacePlaceholderPaneView[] | undefined;
}

/** Terminals still running in the directory that are not referenced by any Space pane, keeping legacy unplaced terminals accessible on mobile. */
export interface UnplacedTerminal {
  coreId: string;
  /** Machine targets prefer the machine name; local core uses the core display name. */
  coreName: string;
  terminal: Terminal;
}

/**
 * Rows for online remote machines with no Spaces yet: cores whose layout failed to load are excluded
 * so the same machine does not show both "layout unavailable" and "Online · No Spaces yet" (SIGO-195 review A8).
 */
export function emptyMachineCores(
  directory: TerminalDirectory,
  layouts: readonly (LayoutView | undefined)[],
  spaces: readonly ComputerSpace[],
  failedCoreIds: ReadonlySet<string>,
): Core[] {
  const layoutByCore = new Map(
    directory.cores.map(({ coreId }, index) => [coreId, layouts[index]]),
  );
  return directory.cores.filter(
    (core) =>
      core.machine?.state === "connected" &&
      !failedCoreIds.has(core.coreId) &&
      Boolean(layoutByCore.get(core.coreId)) &&
      !spaces.some((space) => space.coreId === core.coreId),
  );
}

/** A Space card: linked worktree Spaces indent under the primary checkout Space card. */
export interface SpaceCard {
  space: ComputerSpace;
  worktrees: ComputerSpace[];
}

export function terminalLabel(terminal: Pick<Terminal, "name" | "title" | "address">): string {
  return terminal.name?.trim() || terminal.title || terminal.address;
}

function terminalAt(
  directory: TerminalDirectory,
  coreId: string,
  address: string,
): Terminal | undefined {
  return directory.cores
    .find(({ coreId: id }) => id === coreId)
    ?.terminals.find(({ address: item }) => item === address);
}

/** Terminal screen subtitle context: foreground cwd folder name + computer name (older cores may omit cwd). */
export function terminalPlaceOf(
  terminal: { cwd?: string | null | undefined },
  computer: string,
): TerminalPlace {
  const folder = folderName(terminal.cwd ?? null);
  return { ...(folder ? { folder } : {}), ...(computer ? { computer } : {}) };
}

function paneViews(
  node: LayoutNode,
  directory: TerminalDirectory,
  coreId: string,
): SpacePaneView[] {
  if (node.type === "row" || node.type === "column") {
    return (node.children ?? []).flatMap((child) => paneViews(child, directory, coreId));
  }
  const address = node.type === "block" ? node.content?.terminal : undefined;
  if (!address) return [];
  const terminal = terminalAt(directory, coreId, address);
  return [
    {
      address,
      label: node.title?.trim() || (terminal ? terminalLabel(terminal) : address),
      live: terminal?.state === "live",
      place: terminal ? terminalPlaceOf(terminal, directory.name) : undefined,
    },
  ];
}

function fileBasename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts.at(-1) || path;
}

function collectPlaceholderPanes(node: LayoutNode, into: SpacePlaceholderPaneView[]): void {
  if (node.type === "row" || node.type === "column") {
    for (const child of node.children ?? []) collectPlaceholderPanes(child, into);
    return;
  }
  if (isFilePane(node)) {
    const filePath = node.content?.file?.path ?? "";
    into.push({
      id: node.id,
      kind: "file",
      label: fileBasename(filePath) || "File",
      sub: "File pane · View on computer",
    });
    return;
  }
  if (!isTerminalPane(node)) {
    const hasContent =
      node.type !== "block" ||
      (node.content !== null && node.content !== undefined && Object.keys(node.content).length > 0);
    if (hasContent) {
      into.push({
        id: node.id,
        kind: "unknown",
        label: node.title?.trim() || "Unsupported pane",
        sub: "Preserved in shared layout",
      });
    }
  }
}

/** Tabs and panes for a Space in the layout; empty if layout is unavailable or Space was closed remotely. */
export function spaceTabs(
  layout: LayoutView | undefined,
  spaceId: string,
  directory: TerminalDirectory,
  coreId: string,
): SpaceTabView[] {
  const space = layout?.value?.spaces.find(({ id }) => id === spaceId);
  if (!space) return [];
  // Tab name matches herdr-app: explicit name if set, otherwise follows the main pane's agent title or program name.
  const terminals = directory.cores.find(({ coreId: id }) => id === coreId)?.terminals ?? [];
  return space.tabs.map((tab) => {
    const placeholders: SpacePlaceholderPaneView[] = [];
    collectPlaceholderPanes(tab.root, placeholders);
    const view: SpaceTabView = {
      id: tab.id,
      name: tabLabel({ name: tab.name, panes: nodeTerminals(tab.root) }, terminals),
      panes: paneViews(tab.root, directory, coreId),
    };
    if (placeholders.length > 0) view.placeholders = placeholders;
    return view;
  });
}

/** Raw Space from the layout document (used by the detail view to detect remote closure). */
export function layoutSpace(
  layout: LayoutView | undefined,
  spaceId: string,
): LayoutSpace | undefined {
  return layout?.value?.spaces.find(({ id }) => id === spaceId);
}

/** Finds the currently open Space in grouped rows; returns undefined if closed remotely (reviewer N1). */
export function findOpenedSpace(
  rows: readonly ComputerSpace[],
  opened: { coreId: string; spaceId: string } | undefined,
): ComputerSpace | undefined {
  return opened
    ? rows.find(({ coreId, spaceId }) => coreId === opened.coreId && spaceId === opened.spaceId)
    : undefined;
}

/**
 * Live directory terminals not placed in any Space pane: keeps ephemeral `hc run` terminals visible on mobile (reviewer N3).
 * Skips cores whose layout has not loaded yet to avoid misreporting existing Space terminals as unplaced.
 */
export function unplacedTerminals(
  directory: TerminalDirectory,
  layouts: readonly (LayoutView | undefined)[],
): UnplacedTerminal[] {
  return directory.cores.flatMap((core, index) => {
    const layout = layouts[index];
    if (!layout?.value) return [];
    const placed = new Set(layout.value.spaces.flatMap((space) => paneTerminals(space)));
    return core.terminals
      .filter(({ address, state }) => state === "live" && !placed.has(address))
      .map((terminal) => ({
        coreId: core.coreId,
        coreName: core.machine?.name || core.name,
        terminal,
      }));
  });
}

/** Groups flat rows into cards: linked worktree rows attach to the preceding card, or form their own card if no primary checkout exists. */
export function spaceCards(spaces: readonly ComputerSpace[]): SpaceCard[] {
  const cards: SpaceCard[] = [];
  for (const space of spaces) {
    const card = cards.at(-1);
    if (space.nested && card) card.worktrees.push(space);
    else cards.push({ space, worktrees: [] });
  }
  return cards;
}

/** Tab and pane counts for a Space, used for list metadata. */
export function spaceCounts(
  layout: LayoutView | undefined,
  spaceId: string,
): { tabs: number; panes: number } {
  const space = layout?.value?.spaces.find(({ id }) => id === spaceId);
  if (!space) return { tabs: 0, panes: 0 };
  return {
    tabs: space.tabs.length,
    panes: space.tabs.reduce((total, tab) => total + nodeTerminals(tab.root).length, 0),
  };
}
