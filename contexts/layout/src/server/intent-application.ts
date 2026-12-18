import {
  applyMovePane,
  applyRenamePane,
  findFilePane,
  layoutIds,
  paneTerminals,
  type LayoutIntent,
  type SplitDirection,
  type LayoutNode,
  type LayoutSnapshot,
  type LayoutSpace,
} from "../contract.ts";

// Pure intent application: every layout edit is computed here from the current document and the
// requested intent, returning the next document (or undefined when the target is already gone).

export function pane(id: string, terminal: string, title?: string): LayoutNode {
  return { id, type: "block", ...(title && { title }), content: { terminal } };
}

export function filePane(id: string, path: string): LayoutNode {
  return { id, type: "block", content: { file: { path } } };
}

export function findPane(
  node: LayoutNode,
  matches: (pane: LayoutNode) => boolean,
): LayoutNode | undefined {
  if (node.type === "block") return matches(node) ? node : undefined;
  if (node.type !== "row" && node.type !== "column") return undefined;
  for (const child of node.children ?? []) {
    const pane = findPane(child, matches);
    if (pane) return pane;
  }
  return undefined;
}

/** Split, open a file pane, or close a pane. */
export interface PaneEdit {
  kind: "split-pane" | "open-file-pane" | "close-pane";
  id?: string;
  paneId: string;
  direction?: SplitDirection;
  terminal?: string;
  path?: string;
  title?: string | undefined;
}

export function editPane(node: LayoutNode, intent: PaneEdit): LayoutNode | null | undefined {
  if (node.type === "block" && node.id === intent.paneId) {
    if (intent.kind === "close-pane") return null;
    if (!intent.id) return undefined;
    const { paneId, groupId } = layoutIds({ id: intent.id });
    const weight = node.size?.weight;
    let nextPane: LayoutNode;
    if (intent.kind === "open-file-pane") {
      if (!intent.path) return undefined;
      nextPane = filePane(paneId, intent.path);
    } else {
      if (!intent.terminal) return undefined;
      nextPane = pane(paneId, intent.terminal, intent.title);
    }
    const { direction = "right" } = intent;
    const added = { ...nextPane, ...(weight !== undefined && { size: { weight } }) };
    return {
      id: groupId,
      type: direction === "down" || direction === "up" ? "column" : "row",
      ...(weight !== undefined && { size: { weight } }),
      children: direction === "left" || direction === "up" ? [added, node] : [node, added],
    };
  }
  if ((node.type !== "row" && node.type !== "column") || !node.children) return undefined;
  for (const [index, child] of node.children.entries()) {
    const updated = editPane(child, intent);
    if (updated === undefined) continue;
    const children = node.children.toSpliced(index, 1, ...(updated ? [updated] : []));
    return children.length ? { ...node, children } : null;
  }
  return undefined;
}

type ResizeSplit = Extract<LayoutIntent, { kind: "resize-split" }>;

/** Update child weights under `splitId`; return undefined (stale) if missing or children mismatch. */
function resizeSplit(node: LayoutNode, intent: ResizeSplit): LayoutNode | undefined {
  if (node.type !== "row" && node.type !== "column") return undefined;
  const children = node.children ?? [];
  if (node.id === intent.splitId) {
    if (
      children.length !== intent.sizes.length ||
      children.some((child, index) => child.id !== intent.sizes[index]?.id)
    )
      return undefined;
    if (children.every((child, index) => child.size?.weight === intent.sizes[index]?.weight))
      return node;
    return {
      ...node,
      children: children.map((child, index) => ({
        ...child,
        size: { ...child.size, weight: intent.sizes[index]?.weight ?? 1 },
      })),
    };
  }
  for (const [index, child] of children.entries()) {
    const updated = resizeSplit(child, intent);
    if (updated === undefined) continue;
    return updated === child ? node : { ...node, children: children.toSpliced(index, 1, updated) };
  }
  return undefined;
}

function newTab(tabId: string, paneId: string, terminal: string, name?: string, title?: string) {
  return {
    id: tabId,
    ...(name && { name }),
    root: { id: tabId, type: "row", children: [pane(paneId, terminal, title)] },
  };
}

type CreateTerminal = Extract<LayoutIntent, { kind: "create-terminal" }>;

/** Check if the placement target exists: new Space always does; new Tab needs Space; split needs Space, Tab, and Pane. */
export function placementTarget(
  document: LayoutSnapshot,
  placement: CreateTerminal["placement"],
): { space: LayoutSpace | undefined; sourceTerminal?: string | null } | undefined {
  if (placement.kind === "space") return { space: undefined };
  const space = document.spaces.find(({ id }) => id === placement.spaceId);
  if (!space) return undefined;
  if (placement.kind === "tab") return { space };
  if (placement.kind === "tab-current-directory") {
    const sourceTerminal =
      placement.terminal !== null && paneTerminals(space).includes(placement.terminal)
        ? placement.terminal
        : null;
    return { space, sourceTerminal };
  }
  const tab = space.tabs.find(({ id }) => id === placement.tabId);
  const pane = tab && findPane(tab.root, ({ id }) => id === placement.paneId);
  if (!pane) return undefined;
  const sourceTerminal = pane.content?.terminal ?? null;
  if (placement.kind === "split-current-directory" && sourceTerminal !== placement.terminal)
    return undefined;
  return { space, sourceTerminal };
}

/** Insert an already-started terminal into the layout per `placement`; return undefined if the target is gone. */
export function placeTerminal(
  document: LayoutSnapshot,
  intent: CreateTerminal,
  address: string,
  cwd: string | null,
): LayoutSnapshot | undefined {
  const { placement, name } = intent;
  const { spaceId, tabId, paneId } = layoutIds(intent);
  if (placement.kind === "space")
    return {
      ...document,
      spaces: [
        ...document.spaces,
        {
          id: spaceId,
          // Omit explicit name to preserve auto-naming; folder is a fallback only when the first terminal's location is unavailable (SIGO-197).
          // Omit when the actual launch cwd is unknown rather than faking a home directory with an empty string (SIGO-200 review L11).
          ...(placement.name?.trim() && { name: placement.name.trim() }),
          ...(cwd ? { folder: cwd } : {}),
          tabs: [newTab(tabId, paneId, address, undefined, name)],
        },
      ],
    };
  if (placement.kind === "tab" || placement.kind === "tab-current-directory") {
    const space = document.spaces.find(({ id }) => id === placement.spaceId);
    if (!space) return undefined;
    const tab = newTab(tabId, paneId, address, name, name);
    return withSpace(document, space, { ...space, tabs: [...space.tabs, tab] });
  }
  if (placement.kind === "split-current-directory" && !placementTarget(document, intent.placement))
    return undefined;
  return applyIntent(document, {
    kind: "split-pane",
    id: intent.id,
    spaceId: placement.spaceId,
    tabId: placement.tabId,
    paneId: placement.paneId,
    direction: placement.direction,
    terminal: address,
    ...(name && { title: name }),
  });
}

function withSpace(
  document: LayoutSnapshot,
  space: LayoutSpace,
  next: LayoutSpace | undefined,
): LayoutSnapshot {
  return {
    ...document,
    spaces: document.spaces.flatMap((item) => (item === space ? (next ? [next] : []) : [item])),
  };
}

export type AppliedIntent =
  // The Rust Host daemon applies `restore-closed`, because it has to ask core which terminals are live.
  | Exclude<LayoutIntent, { kind: "create-terminal" | "restore-closed" }>
  | (Extract<LayoutIntent, { kind: "split-pane" }> & { title?: string });

/**
 * Reorder Spaces by the given order (SIGO-198). Reorder only, no additions/deletions: `order` must contain
 * the exact set of existing IDs; missing, extra, or duplicate IDs are treated as stale (return undefined without writing).
 * Skip writing if already in order.
 */
function reorderSpaces(
  document: LayoutSnapshot,
  order: readonly string[],
): LayoutSnapshot | undefined {
  const current = document.spaces.map(({ id }) => id);
  if (order.length !== current.length) return undefined;
  const byId = new Map(document.spaces.map((space) => [space.id, space]));
  if (new Set(order).size !== current.length) return undefined;
  const spaces = order.flatMap((id) => {
    const space = byId.get(id);
    return space ? [space] : [];
  });
  if (spaces.length !== current.length) return undefined;
  if (spaces.every((space, index) => space.id === current[index])) return document;
  return { ...document, spaces };
}

export function applyIntent(
  document: LayoutSnapshot,
  intent: AppliedIntent,
): LayoutSnapshot | undefined {
  if (intent.kind === "rename-pane") return applyRenamePane(document, intent);
  if (intent.kind === "reorder-spaces") return reorderSpaces(document, intent.order);
  const space = document.spaces.find(({ id }) => id === intent.spaceId);
  if (!space) return undefined;
  if (intent.kind === "rename" && intent.tabId === undefined) {
    if (space.name === intent.name) return document;
    return withSpace(document, space, { ...space, name: intent.name });
  }

  const tab = space.tabs.find(({ id }) => id === intent.tabId);
  if (!tab) return undefined;
  // Match closing the last pane: remove the Space once its last tab is closed.
  if (intent.kind === "close-tab") {
    const tabs = space.tabs.filter((item) => item !== tab);
    return withSpace(document, space, tabs.length ? { ...space, tabs } : undefined);
  }
  if (intent.kind === "rename") {
    if (tab.name === intent.name) return document;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.map((item) => (item === tab ? { ...tab, name: intent.name } : item)),
    });
  }
  if (intent.kind === "move-tab") {
    const from = space.tabs.indexOf(tab);
    const to = Math.min(intent.index, space.tabs.length - 1);
    if (from === to) return document;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.toSpliced(from, 1).toSpliced(to, 0, tab),
    });
  }
  if (intent.kind === "resize-split") {
    const root = resizeSplit(tab.root, intent);
    if (!root) return undefined;
    if (root === tab.root) return document;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.map((item) => (item === tab ? { ...tab, root } : item)),
    });
  }
  if (intent.kind === "move-pane") {
    const moved = applyMovePane(tab.root, intent);
    if (moved.kind === "noop") return document;
    if (moved.kind !== "updated") return undefined;
    return withSpace(document, space, {
      ...space,
      tabs: space.tabs.map((item) => (item === tab ? { ...tab, root: moved.root } : item)),
    });
  }
  if (intent.kind === "split-pane") {
    const { paneId } = layoutIds(intent);
    if (findPane(tab.root, ({ id }) => id === paneId)) return document;
  }
  if (intent.kind === "open-file-pane") {
    if (findFilePane(tab.root, intent.path)) return document;
    const { paneId } = layoutIds(intent);
    if (findPane(tab.root, ({ id }) => id === paneId)) return document;
  }
  const root = editPane(tab.root, intent);
  if (root === undefined) return undefined;
  const tabs = space.tabs.flatMap((item) =>
    item === tab ? (root ? [{ ...tab, root }] : []) : [item],
  );
  return withSpace(document, space, tabs.length ? { ...space, tabs } : undefined);
}
