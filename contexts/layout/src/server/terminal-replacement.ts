import {
  layoutVersionSchema,
  type LayoutIntent,
  type LayoutNode,
  type LayoutSnapshot,
  type VersionedLayout,
} from "../contract.ts";
import { DOCUMENT, readLayout, type CoreDocuments } from "./layout-document.ts";

// Re-run and close bookkeeping: find which panes host a terminal, replace a re-run terminal in place,
// and list the terminals a close intent affects.

const REPLACE_ATTEMPTS = 3;

function swapTerminal(node: LayoutNode, from: string, to: string): LayoutNode {
  if (node.type === "row" || node.type === "column") {
    if (!node.children) return node;
    const children = node.children.map((child) => swapTerminal(child, from, to));
    return children.every((child, index) => child === node.children?.[index])
      ? node
      : { ...node, children };
  }
  if (node.type !== "block" || node.content?.terminal !== from) return node;
  return { ...node, content: { ...node.content, terminal: to } };
}

/** Replace all panes hosting `from` with `to` in the document; return the original document unchanged if none match. */
function replaceInDocument(document: LayoutSnapshot, from: string, to: string): LayoutSnapshot {
  let changed = false;
  const spaces = document.spaces.map((space) => {
    const tabs = space.tabs.map((tab) => {
      const root = swapTerminal(tab.root, from, to);
      if (root === tab.root) return tab;
      changed = true;
      return { ...tab, root };
    });
    return tabs.every((tab, index) => tab === space.tabs[index]) ? space : { ...space, tabs };
  });
  return changed ? { ...document, spaces } : document;
}

/** Check whether any pane in the document hosts this terminal. */
export function layoutShowsTerminal(document: LayoutSnapshot | null, address: string): boolean {
  return !!document && replaceInDocument(document, address, "") !== document;
}

/** Collect terminal addresses affected when closing a pane or tab from the current layout (deduplicated if a terminal appears twice). */
export function closingTerminals(document: LayoutSnapshot | null, intent: LayoutIntent): string[] {
  if (intent.kind !== "close-pane" && intent.kind !== "close-tab") return [];
  const space = document?.spaces.find(({ id }) => id === intent.spaceId);
  if (!space) return [];
  const tab = space.tabs.find(({ id }) => id === intent.tabId);
  if (!tab) return [];
  // close-tab only affects terminals inside that tab; do not clear labels or kill terminals in other tabs of the same Space (SIGO-197 review).
  if (intent.kind === "close-tab") return [...new Set(collectTerminalAddresses(tab.root, []))];
  const node = findLayoutNode(tab.root, intent.paneId);
  if (node?.type !== "block") return [];
  return [...new Set(collectTerminalAddresses(node, []))];
}

function findLayoutNode(node: LayoutNode, id: string): LayoutNode | undefined {
  if (node.id === id) return node;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return undefined;
}

function collectTerminalAddresses(node: LayoutNode, into: string[]): string[] {
  if (node.type === "row" || node.type === "column")
    for (const child of node.children ?? []) collectTerminalAddresses(child, into);
  else if (node.type === "block" && node.content?.terminal) into.push(node.content.terminal);
  return into;
}

/**
 * After re-running, update panes that displayed the old terminal to show the new one (preserving pane ID, size, and title).
 * Not a user-initiated intent: written by the environment after starting the new terminal, retrying on version conflicts.
 * Returns undefined if no pane hosts the old terminal (already closed or replaced concurrently), letting the caller reclaim the new terminal.
 */
export async function replaceTerminal(
  documents: CoreDocuments,
  from: string,
  to: string,
): Promise<VersionedLayout | undefined> {
  for (let attempt = 0; ; attempt++) {
    const snapshot = await readLayout(documents);
    if (!snapshot.value) return undefined;
    const value = replaceInDocument(snapshot.value, from, to);
    if (value === snapshot.value) return undefined;
    const result = await documents.write(DOCUMENT, snapshot.version, value);
    if (result.kind === "result") return { ...layoutVersionSchema.parse(result.value), value };
    if (attempt + 1 >= REPLACE_ATTEMPTS) throw new Error("Layout kept changing.");
  }
}
