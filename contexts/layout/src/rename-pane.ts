import type { LayoutNode, LayoutSnapshot } from "./contract/document.ts";
import type { RenamePaneIntent } from "./contract/intents.ts";
import { isFilePane, isTerminalPane } from "./contract/spaces.ts";

// Rebuild only the ancestors of the renamed Pane to preserve other branches and unknown fields.
function renameNode(node: LayoutNode, intent: RenamePaneIntent): LayoutNode | undefined {
  if (node.id === intent.paneId) {
    if (!isTerminalPane(node) || isFilePane(node)) return undefined;
    if (intent.name) return node.title === intent.name ? node : { ...node, title: intent.name };
    if (!Object.hasOwn(node, "title")) return node;
    const next = { ...node };
    delete next.title;
    return next;
  }
  if ((node.type !== "row" && node.type !== "column") || !node.children) return undefined;
  for (const [index, child] of node.children.entries()) {
    const renamed = renameNode(child, intent);
    if (renamed)
      return renamed === child
        ? node
        : { ...node, children: node.children.toSpliced(index, 1, renamed) };
  }
  return undefined;
}

/** Rename a terminal Pane in the shared document. Undefined means the target is obsolete. */
export function applyRenamePane(
  document: LayoutSnapshot,
  intent: RenamePaneIntent,
): LayoutSnapshot | undefined {
  const spaceIndex = document.spaces.findIndex(({ id }) => id === intent.spaceId);
  const space = document.spaces[spaceIndex];
  if (!space) return undefined;
  const tabIndex = space.tabs.findIndex(({ id }) => id === intent.tabId);
  const tab = space.tabs[tabIndex];
  if (!tab) return undefined;
  const root = renameNode(tab.root, intent);
  if (!root) return undefined;
  if (root === tab.root) return document;
  const tabs = space.tabs.toSpliced(tabIndex, 1, { ...tab, root });
  return { ...document, spaces: document.spaces.toSpliced(spaceIndex, 1, { ...space, tabs }) };
}
