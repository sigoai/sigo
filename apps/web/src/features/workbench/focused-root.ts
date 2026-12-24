import type { FilesFocusedRootTarget } from "@sigo/files/headless";
import type { LayoutNode } from "@sigo/layout/contract";

/**
 * Whose folder Files, Changes and Scratch use: the focused terminal's or file's, and the Space's
 * only where the focused pane is empty. An agent often works in another worktree than its Space.
 */
export function focusedRoot(
  place: { readonly environmentId: string; readonly coreId: string; readonly spaceId: string },
  /** The focused pane of the tab in front. */
  pane: Pick<LayoutNode, "content"> | undefined,
): FilesFocusedRootTarget {
  const { environmentId, coreId, spaceId } = place;
  const { terminal, file } = pane?.content ?? {};
  if (terminal)
    return { kind: "terminal", reference: { environmentId, coreId, terminalId: terminal } };
  if (file) return { kind: "file", environmentId, coreId, path: file.path };
  return { kind: "space", environmentId, coreId, spaceId };
}
