import type { WorktreeReceipt } from "@sigo/layout/contract";
import { useQuery } from "@tanstack/react-query";
import { FolderGit2, FolderPlus, GitBranchPlus, Plus, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { AgentCreateMenu, type AgentCreateMenuTarget } from "./agent-create-menu.tsx";
import { CompactWorktreeDialog, type WorktreeDialogMode } from "./compact-worktree-dialog.tsx";
import { worktreeCatalogQuery, type CompactWorktreeSpace } from "./compact-worktree.ts";
import { ScratchEntry, useScratchEntrySlot } from "./scratch/scratch-entry.tsx";
import { runShortcut, useShortcutHint } from "./shortcuts.ts";
import { useWindowScene } from "./window-scene.ts";
import { subscribeWorkbenchPosition, workbenchPosition } from "./workbench-position.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";

export function TabCreateMenu({
  disabled,
  onNewSpace,
  worktrees,
  onWorktreeEntered,
  agents,
}: {
  disabled: boolean;
  onNewSpace: () => void;
  worktrees: CompactWorktreeSpace;
  onWorktreeEntered: (receipt: WorktreeReceipt) => void;
  agents: AgentCreateMenuTarget;
}) {
  const desktop = useDesktopBridge();
  const terminalHint = useShortcutHint("new-tab", Boolean(desktop));
  const trigger = useRef<HTMLButtonElement>(null);
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const [menuOpen, setMenuOpen] = useState(false);
  const scratch = useScratchEntrySlot(menuOpen);
  const [dialog, setDialog] = useState<{
    mode: WorktreeDialogMode;
    space: CompactWorktreeSpace;
    stillOrigin: () => boolean;
  }>();
  const gesture = useRef(dialog);
  const stores = useWorkbenchStores();
  const scene = useWindowScene();
  const catalog = useQuery(worktreeCatalogQuery(worktrees, menuOpen));
  const repositoryStatus = catalog.isFetching
    ? "Checking Git..."
    : catalog.isError
      ? "Git check failed"
      : catalog.data?.kind === "not-git"
        ? "Outside a Git repository"
        : undefined;
  const noRepository = !catalog.isFetching && !catalog.isError && catalog.data?.kind === "not-git";

  function openWorktrees(mode: WorktreeDialogMode) {
    const origin = workbenchPosition(stores);
    const state = scene.snapshot();
    const next = {
      mode,
      space: {
        ...worktrees,
        source: catalog.data?.kind === "repository" ? catalog.data.source : worktrees.source,
      },
      stillOrigin: () => workbenchPosition(stores) === origin && scene.snapshot() === state,
    };
    gesture.current = next;
    setDialog(next);
  }

  useEffect(() => {
    if (!dialog) return;
    function checkOrigin() {
      if (dialog?.stillOrigin()) return;
      gesture.current = undefined;
      setDialog(undefined);
    }
    const unsubPosition = subscribeWorkbenchPosition(stores, checkOrigin);
    const unsubScene = scene.subscribe(checkOrigin);
    return () => {
      unsubPosition();
      unsubScene();
    };
  }, [dialog, scene, stores]);

  function finishWorktree(receipt?: WorktreeReceipt) {
    if (!dialog || gesture.current !== dialog) return;
    const origin = dialog.stillOrigin;
    gesture.current = undefined;
    setDialog(undefined);
    requestAnimationFrame(() => {
      if (!origin() || gesture.current || !trigger.current?.isConnected) return;
      if (receipt) onWorktreeEntered(receipt);
      else trigger.current.focus({ preventScroll: true });
    });
  }

  function select(action: () => void) {
    const origin = workbenchPosition(stores);
    if (
      !origin ||
      origin.environmentId !== worktrees.client.target.environmentId ||
      origin.coreId !== worktrees.coreId ||
      origin.spaceId !== worktrees.spaceId
    )
      return;
    const state = scene.snapshot();
    afterClose.current ??= () => {
      if (workbenchPosition(stores) !== origin || scene.snapshot() !== state) return;
      const button = trigger.current;
      if (!button?.isConnected || button.disabled) return;
      // Release the menu's focus scope before starting an action that can move focus.
      button.focus({ preventScroll: true });
      action();
    };
  }

  return (
    <>
      <DropdownMenu onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          ref={trigger}
          data-tab-create-trigger=""
          aria-label="Create"
          title="Create"
          disabled={disabled}
          className="grid size-8 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-50"
        >
          <Plus aria-hidden="true" className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          loop
          className="w-72 max-w-(--radix-dropdown-menu-content-available-width)"
          onCloseAutoFocus={(event) => {
            const action = afterClose.current;
            afterClose.current = undefined;
            if (!action) return;
            event.preventDefault();
            action();
          }}
        >
          <DropdownMenuItem onSelect={() => select(() => runShortcut("new-tab", stores))}>
            <Terminal aria-hidden="true" />
            Terminal
            {terminalHint && (
              <DropdownMenuShortcut aria-hidden="true">{terminalHint}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          {scratch && (
            <ScratchEntry
              availability={scratch.availability}
              runningDot={scratch.runningDot}
              onToggle={() => select(scratch.onToggle)}
            />
          )}
          <DropdownMenuSeparator />
          <AgentCreateMenu target={agents} select={select} />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => select(onNewSpace)}>
            <FolderPlus aria-hidden="true" />
            New Space
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={noRepository}
            onSelect={() => select(() => openWorktrees("new"))}
          >
            <GitBranchPlus aria-hidden="true" />
            New worktree...
            {repositoryStatus && <DropdownMenuShortcut>{repositoryStatus}</DropdownMenuShortcut>}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={noRepository}
            onSelect={() => select(() => openWorktrees("open"))}
          >
            <FolderGit2 aria-hidden="true" />
            Open worktree...
            {repositoryStatus && <DropdownMenuShortcut>{repositoryStatus}</DropdownMenuShortcut>}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog && (
        <CompactWorktreeDialog
          mode={dialog.mode}
          space={dialog.space}
          onClose={() => finishWorktree()}
          onEntered={finishWorktree}
        />
      )}
    </>
  );
}
