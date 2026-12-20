import { webKeyboardHost } from "@sigo/keymap";
import { Copy, FolderOpen, GitBranch, GitBranchPlus, Pencil } from "lucide-react";
import { useRef, type RefObject } from "react";

import {
  ContextMenuContent,
  ContextMenuFooter,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  toast,
} from "../../ui/index.ts";
import { desktopFileActionResultSchema } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { copyFileText } from "../files/file-view-shared.tsx";
import type { ComputerSpace } from "./computer-spaces.ts";

// Right-click menu of a sidebar Space or worktree row (DeskSidebarMenus board, decision 0160): folder actions, then the
// Space's worktrees (Space rows only), then a footer with what the row leaves out.

/** What the Space menu needs from its computer group. */
export interface SpaceMenuActions {
  /** Why Rename can't be used; `undefined` when it can. */
  renameNote: string | undefined;
  /** Why New worktree and Open worktree can't be used; `undefined` when they can. */
  worktreeNote: string | undefined;
  /** Name of the Space a worktree row hangs off. */
  parentName: string | undefined;
  /** Opens the worktree dialog for this Space; `startNew` goes straight to the new-worktree fields. */
  onWorktrees: (startNew: boolean) => void;
}

// shortcut: the computer does not report a repository's default branch yet, so only main and master are hidden; read the reported default once it exists.
export function defaultBranch(branch: string) {
  return branch === "main" || branch === "master";
}

export function behindText(behind: number) {
  return behind === 1 ? "1 commit behind remote" : `${behind} commits behind remote`;
}

function folderManagerLabel(): string {
  const { platform } = webKeyboardHost(navigator.userAgent);
  if (platform === "macos") return "Open in Finder";
  if (platform === "windows") return "Open in File Explorer";
  return "Open in File Manager";
}

async function openSpaceFolder(openFolder: (path: string) => Promise<unknown>, folder: string) {
  const parsed = desktopFileActionResultSchema.safeParse(await openFolder(folder));
  if (!parsed.success || !parsed.data.ok) toast.error("Could not open the folder.");
}

/** Footer facts: a worktree names its Space and full branch; a Space its branch (the row leaves the default one out) and behind count. */
function spaceFooter(space: ComputerSpace, parentName: string | undefined): string {
  const branch = space.repository?.branch;
  if (space.nested) {
    const of = `Worktree of ${parentName ?? "a Space"}`;
    return branch ? `${of} on ${branch}` : of;
  }
  const behind = space.repository?.behind;
  return [branch, behind ? behindText(behind) : ""].filter(Boolean).join(" · ");
}

export function SpaceMenu({
  space,
  local,
  row,
  actions,
  onRename,
}: {
  space: ComputerSpace;
  /** The Space's Computer is this computer, so its folder can be opened in the OS file manager. */
  local: boolean;
  /** The row that opened the menu; focus returns there when a dialog opened from the menu is cancelled. */
  row: RefObject<HTMLAnchorElement | null>;
  actions: SpaceMenuActions;
  onRename: () => void;
}) {
  const desktop = useDesktopBridge();
  const openFolder = desktop?.files?.openFolder;
  const path = space.repository?.path ?? space.folder;
  // Remote machine Spaces live on another computer even when listed under this one.
  const folder = local && !space.machine ? path : undefined;
  const footer = spaceFooter(space, actions.parentName);
  // Dialogs start once the menu has given focus back, from the row, so cancelling them returns focus there.
  const afterClose = useRef<(() => void) | undefined>(undefined);
  function openWorktrees(startNew: boolean) {
    afterClose.current = () => actions.onWorktrees(startNew);
  }
  return (
    <ContextMenuContent
      aria-label={space.name}
      onCloseAutoFocus={(event) => {
        const action = afterClose.current;
        afterClose.current = undefined;
        if (!action) return;
        event.preventDefault();
        row.current?.focus({ preventScroll: true });
        action();
      }}
    >
      <ContextMenuItem disabled={actions.renameNote !== undefined} onSelect={onRename}>
        <Pencil aria-hidden="true" />
        Rename
        {actions.renameNote && <ContextMenuShortcut>{actions.renameNote}</ContextMenuShortcut>}
      </ContextMenuItem>
      {openFolder && folder && (
        <ContextMenuItem onSelect={() => void openSpaceFolder(openFolder, folder)}>
          <FolderOpen aria-hidden="true" />
          {folderManagerLabel()}
        </ContextMenuItem>
      )}
      <ContextMenuItem
        disabled={!path}
        onSelect={() => path && void copyFileText(path, "Copied path", desktop)}
      >
        <Copy aria-hidden="true" />
        Copy path
        {!path && <ContextMenuShortcut>No folder</ContextMenuShortcut>}
      </ContextMenuItem>
      {!space.nested && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={actions.worktreeNote !== undefined}
            onSelect={() => openWorktrees(true)}
          >
            <GitBranchPlus aria-hidden="true" />
            New worktree…
            {actions.worktreeNote && (
              <ContextMenuShortcut>{actions.worktreeNote}</ContextMenuShortcut>
            )}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={actions.worktreeNote !== undefined}
            onSelect={() => openWorktrees(false)}
          >
            <GitBranch aria-hidden="true" />
            Open worktree…
            {actions.worktreeNote && (
              <ContextMenuShortcut>{actions.worktreeNote}</ContextMenuShortcut>
            )}
          </ContextMenuItem>
        </>
      )}
      {footer && (
        <>
          <ContextMenuSeparator />
          <ContextMenuFooter>{footer}</ContextMenuFooter>
        </>
      )}
    </ContextMenuContent>
  );
}
