import type { SidebarSpacesSliceVm, SidebarTerminalSliceVm } from "sigo-native";

import { resolveSpacePath } from "../../sidebar/space-path.ts";
import { isGitCheckoutSpace } from "../../sidebar/spaces-model.ts";

/** The Space in front, as the title rows show it (decision 0168). */
export interface PaneSpace {
  readonly name: string;
  /** The computer it is on, or empty when that is this one. */
  readonly computer: string;
  readonly computerOnline: boolean;
  /** Its agents and terminals in layout order: `⌘1` to `⌘9` and the title menu. */
  readonly terminals: readonly SidebarTerminalSliceVm[];
  readonly branch: string;
  readonly folder: string;
  /** Checkouts of the same repository; empty outside a repository. */
  readonly worktrees: readonly PaneWorktree[];
}

export interface PaneWorktree {
  readonly spaceId: string;
  readonly label: string;
  readonly current: boolean;
}

export const NO_PANE_SPACE: PaneSpace = {
  name: "",
  computer: "",
  computerOnline: true,
  terminals: [],
  branch: "",
  folder: "",
  worktrees: [],
};

export function resolvePaneSpace(spaces: SidebarSpacesSliceVm | undefined): PaneSpace {
  const computer = spaces?.computers.find(
    (group) => group.environmentId === spaces.activeEnvironmentId,
  );
  const onCore = computer?.spaces.filter((item) => item.coreId === spaces?.activeCoreId) ?? [];
  const space = onCore.find((item) => item.spaceId === spaces?.activeSpaceId);
  if (!computer || !space) return NO_PANE_SPACE;
  const rootId = space.parentSpaceId ?? space.spaceId;
  const root = onCore.find((item) => item.spaceId === rootId) ?? space;
  const worktrees = isGitCheckoutSpace(space)
    ? onCore.filter((item) => item === root || item.parentSpaceId === rootId)
    : [];
  return {
    // A worktree is not a Space of its own: the branch says which one it is.
    name: root.displayName,
    computer: computer.isSelf ? "" : computer.name,
    computerOnline: computer.online,
    terminals: space.terminals,
    branch: space.branch?.trim() ?? "",
    folder: resolveSpacePath(space) ?? "",
    worktrees: worktrees.map((item) => ({
      spaceId: item.spaceId,
      label: item.branch?.trim() || item.displayName,
      current: item === space,
    })),
  };
}
