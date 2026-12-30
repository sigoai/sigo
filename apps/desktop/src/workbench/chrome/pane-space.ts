import type { SidebarSpacesSliceVm } from "sigo-native";

import { resolveSpacePath } from "../../sidebar/space-path.ts";
import { isGitCheckoutSpace } from "../../sidebar/spaces-model.ts";

/** The Space in front, as the title rows show it (decision 0168). */
export interface PaneSpace {
  readonly name: string;
  /** The computer it is on, or empty when that is this one. */
  readonly computer: string;
  /** It is on this computer. False while the Space is not known. */
  readonly isLocal: boolean;
  readonly computerOnline: boolean;
  /** When it last answered, or 0 when nobody knows. */
  readonly computerSeenAtMs: number;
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
  isLocal: false,
  computerOnline: true,
  computerSeenAtMs: 0,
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
    isLocal: computer.isSelf,
    computerOnline: computer.online,
    computerSeenAtMs: computer.lastSeenAtMs ?? 0,
    branch: space.branch?.trim() ?? "",
    folder: resolveSpacePath(space) ?? "",
    worktrees: worktrees.map((item) => ({
      spaceId: item.spaceId,
      label: item.branch?.trim() || item.displayName,
      current: item === space,
    })),
  };
}
