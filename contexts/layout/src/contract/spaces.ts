import type { LayoutNode, LayoutSnapshot, LayoutSpace } from "./document.ts";

// Space naming and Pane-tree queries: shared by the sidebar, repository projection, and Inbox so a
// Space's name, place, and Terminal membership never come from different directories (ADR-0019).

export interface TerminalSpace {
  spaceId: string;
  /** Space display name; when unnamed in layout, falls back to first Terminal's location, then "Space N" by layout index. */
  name: string;
}

/** Sources for Space display name: git checkout root, first Terminal place, and target machine user home dir. */
export interface SpaceNameSources {
  /** Space checkout root; preferred when repository projection is present so worktree names aren't masked by subdirectories. */
  checkoutPath?: string | null | undefined;
  /** Place of the first Terminal with a cwd; used when no repo is present, matching Herdr App's place. */
  place?: string | null | undefined;
  /** Target machine user home dir; used solely to display home as `~` (matching Herdr App's `folder_name`). */
  home?: string | null | undefined;
}

/** Display name for a folder: final path segment, or `~` for the home directory (matching Herdr App's `folder_name`). */
export function folderName(
  path: string | null | undefined,
  home?: string | null,
): string | undefined {
  const full = path?.trim();
  if (!full) return undefined;
  const trimmed = full.replace(/[\\/]+$/, "");
  const homePath = home?.trim().replace(/[\\/]+$/, "");
  if (homePath && trimmed === homePath) return "~";
  if (!trimmed) return full.slice(0, 1);
  return trimmed.split(/[\\/]/).findLast(Boolean) ?? trimmed;
}

/**
 * Space display name: explicit name > checkout/first Terminal place folder > Space folder > "Space N".
 * Matches Herdr App's `space_name()`: follows the first Terminal's cwd rather than staying on the initial folder.
 */
export function spaceDisplayName(
  space: { name?: string | null | undefined; folder?: string | null | undefined },
  index: number,
  sources?: SpaceNameSources,
): string {
  const path = sources?.checkoutPath || sources?.place || space.folder;
  return space.name?.trim() || folderName(path, sources?.home) || `Space ${index + 1}`;
}

/**
 * Space place: the first Terminal with a cwd in layout order, or the Space's `folder` (first Terminal's initial dir).
 * Shared by repository projection and display naming so name and branch never come from different directories (ADR-0019).
 */
export function spacePlace(
  space: LayoutSpace,
  cwds: ReadonlyMap<string, string>,
): string | undefined {
  for (const terminal of paneTerminals(space)) {
    const cwd = cwds.get(terminal);
    if (cwd) return cwd;
  }
  const folder = space.folder;
  return typeof folder === "string" && folder.trim() ? folder.trim() : undefined;
}

/** Places of all Spaces in a layout, indexed by Space ID; Spaces with no resolvable place are omitted. */
export function spacePlaces(
  document: LayoutSnapshot | null | undefined,
  cwds: ReadonlyMap<string, string>,
): Record<string, string> {
  const places: Record<string, string> = {};
  for (const space of document?.spaces ?? []) {
    const place = spacePlace(space, cwds);
    if (place) places[space.id] = place;
  }
  return places;
}

function containsTerminal(root: LayoutNode, address: string): boolean {
  for (const { content } of terminalPaneNodes(root)) {
    if (content.terminal === address) return true;
  }
  return false;
}

/** Compute a display name from a Space and its layout index; callers pass the same `spaceName()` used by the sidebar. */
export type SpaceNameOf = (space: LayoutSpace, index: number) => string;

/**
 * Space owning a Terminal: first occurrence in layout document order.
 * Returns undefined when the Terminal is not in any Pane (or layout hasn't loaded), letting callers fall back to another subtitle.
 */
export function spaceOfTerminal(
  document: LayoutSnapshot | null | undefined,
  terminal: string,
  nameOf: SpaceNameOf = spaceDisplayName,
): TerminalSpace | undefined {
  if (!terminal) return undefined;
  const spaces = document?.spaces ?? [];
  for (const [index, space] of spaces.entries()) {
    if (space.tabs.some(({ root }) => containsTerminal(root, terminal)))
      return { spaceId: space.id, name: nameOf(space, index) };
  }
  return undefined;
}

/** Display name supplied by a client in the shared Pane node. Blank names use the automatic title. */
export function paneName(node: LayoutNode): string | undefined {
  return node.title?.trim() || undefined;
}

type TerminalPaneNode = LayoutNode & { content: { terminal: string } };

/** Terminal Pane nodes in layout order, including multiple Panes showing the same terminal. */
export function* terminalPaneNodes(node: LayoutNode): Generator<TerminalPaneNode> {
  if (node.type === "row" || node.type === "column") {
    for (const child of node.children ?? []) yield* terminalPaneNodes(child);
  } else if (hasTerminalAddress(node)) {
    yield node;
  }
}

function hasTerminalAddress(node: LayoutNode): node is TerminalPaneNode {
  return isTerminalPane(node) && Boolean(node.content?.terminal);
}

/** True when a layout node is a terminal block. */
export function isTerminalPane(node: LayoutNode): boolean {
  return node.type === "block" && typeof node.content?.terminal === "string";
}

/** True when a layout node is a File pane block (`content.file.path`). */
export function isFilePane(node: LayoutNode): boolean {
  return node.type === "block" && typeof node.content?.file?.path === "string";
}

/** Find the first File pane block hosting `path` in a Tab layout tree. */
export function findFilePane(node: LayoutNode, path: string): LayoutNode | undefined {
  if (node.type === "block") return node.content?.file?.path === path ? node : undefined;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const found = findFilePane(child, path);
    if (found) return found;
  }
  return undefined;
}

function collectFiles(node: LayoutNode, into: string[]): void {
  if (node.type === "row" || node.type === "column")
    for (const child of node.children ?? []) collectFiles(child, into);
  else if (node.type === "block" && typeof node.content?.file?.path === "string")
    into.push(node.content.file.path);
}

/** File paths in a Pane tree in layout order (depth-first). */
export function nodeFiles(node: LayoutNode): string[] {
  const files: string[] = [];
  collectFiles(node, files);
  return files;
}

/** Terminals in a Pane tree in layout order, one entry per Pane (a Terminal in two Panes appears twice). */
export function nodeTerminals(node: LayoutNode): string[] {
  return Array.from(terminalPaneNodes(node), ({ content }) => content.terminal);
}

/** Terminals across all Panes in all Tabs of a Space in layout order, one entry per Pane (a Terminal in two Panes appears twice). */
export function paneTerminals(space: LayoutSpace): string[] {
  const terminals: string[] = [];
  for (const { root } of space.tabs) {
    for (const terminal of nodeTerminals(root)) terminals.push(terminal);
  }
  return terminals;
}
