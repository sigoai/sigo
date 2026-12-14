// Space, Tab, and first-terminal creation for one core workbench, including worktree Space entry and
// the new-tab/new-terminal shortcuts. Kept apart from pane splits so each action module stays focused.
import type { TerminalLaunch, WorktreeReceipt } from "@sigo/layout/contract";
import { layoutIds } from "@sigo/layout/contract";

import { rememberedWorktreeTab } from "./compact-worktree.ts";
import { useCreateSpaceAction } from "./create-space.ts";
import { captureFocus } from "./focus-return.ts";
import { focusedTerminalCwd } from "./focused-terminal.ts";
import { layoutQuery } from "./layout-api.ts";
import { useShortcut } from "./shortcuts.ts";
import type { LayoutEditing } from "./workbench-layout-editing.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";
import { workbenchPosition } from "./workbench-position.ts";

export function useWorkbenchSpaces(scene: WorkbenchScene, editing: LayoutEditing) {
  const { submit } = editing;
  const {
    core,
    refreshTerminals,
    environmentId,
    openWorkbench,
    client,
    stores,
    windowScene,
    cache,
    setCreating,
    creatingOpenerRef,
    submittingRef,
    space,
    spaceName,
    tab,
    layoutEditBlocked,
    disabled,
    focused,
    focusedNode,
    focusLayoutPane,
  } = scene;

  const spaceTarget = space && JSON.stringify([environmentId, core.coreId, space.id]);
  const paneTarget = tab && JSON.stringify([spaceTarget, tab.id, focused]);
  const createBlocked = space ? layoutEditBlocked : "No active Space";
  const createSpace = useCreateSpaceAction();
  /** Create the first Space, Tab, and login shell from the empty work area (`No terminals yet`). */
  function createFirstTerminal() {
    if (disabled) return;
    createSpace.create(
      { client, environmentId, coreId: core.coreId, cwd: undefined },
      { onCreated: refreshTerminals },
    );
  }
  function captureCreationOrigin() {
    const origin = workbenchPosition(stores);
    const scene = windowScene.snapshot();
    const opener = captureFocus();
    return () => {
      const active = captureFocus();
      return (
        workbenchPosition(stores) === origin &&
        windowScene.snapshot() === scene &&
        (!active || active === opener)
      );
    };
  }
  function createNewSpace() {
    if (createBlocked || submittingRef.current) return false;
    return createSpace.create(
      {
        client,
        environmentId,
        coreId: core.coreId,
        cwd: focusedTerminalCwd(stores, environmentId, core.coreId),
      },
      { label: "Space", onCreated: refreshTerminals, shouldOpen: captureCreationOrigin() },
    );
  }
  function enterWorktreeSpace({ spaceId, snapshot }: WorktreeReceipt) {
    refreshTerminals();
    const position = workbenchPosition(stores);
    if (
      position?.environmentId === environmentId &&
      position.coreId === core.coreId &&
      position.spaceId === spaceId
    ) {
      focusLayoutPane(false);
      return;
    }
    const latest = cache.getQueryData(layoutQuery(client, core.coreId).queryKey) ?? snapshot;
    const target = latest.value?.spaces.find(({ id }) => id === spaceId);
    if (!target) return;
    const remembered = rememberedWorktreeTab({ environmentId, coreId: core.coreId, spaceId });
    const targetTab = target.tabs.find(({ id }) => id === remembered) ?? target.tabs[0];
    openWorkbench(
      {
        kind: "workbench",
        environmentId,
        coreId: core.coreId,
        spaceId,
        ...(targetTab && { tabId: targetTab.id }),
      },
      undefined,
      "output",
    );
  }
  const sourceTerminal =
    focusedNode?.type === "block" ? (focusedNode.content?.terminal ?? null) : null;
  /** Create a Tab in the focused terminal's directory, falling back to the Space checkout/folder, then home. */
  function createTab(run: TerminalLaunch): void | false {
    if (createBlocked || !space || submittingRef.current || createSpace.isPending) return false;
    const shouldOpen = captureCreationOrigin();
    const id = crypto.randomUUID();
    return submit(
      {
        kind: "create-terminal",
        id,
        placement: {
          kind: "tab-current-directory",
          spaceId: space.id,
          terminal: sourceTerminal,
        },
        run,
        worktree: null,
      },
      (created) => {
        refreshTerminals();
        const ids = layoutIds({ id });
        const tabId = created?.tabId ?? ids.tabId;
        const paneId = created?.paneId ?? ids.paneId;
        if (!shouldOpen()) return;
        openWorkbench({
          kind: "workbench",
          environmentId,
          coreId: core.coreId,
          spaceId: space.id,
          tabId,
          paneId,
        });
      },
    );
  }
  function createNewTab(): void | false {
    return createTab({ kind: "shell" });
  }
  function openNewTerminal() {
    if (createBlocked || submittingRef.current) return false;
    creatingOpenerRef.current = captureFocus();
    setCreating(true);
  }
  const spaceActionTarget = {
    available: !createBlocked,
    ...(spaceTarget && { target: spaceTarget }),
    ...(spaceName && { targetLabel: spaceName }),
    ...(createBlocked && { unavailableReason: createBlocked }),
  };
  useShortcut("new-tab", createNewTab, {
    ...spaceActionTarget,
    available: !createBlocked && !createSpace.isPending,
    ...(createSpace.isPending && { unavailableReason: "Creating Space" }),
  });
  useShortcut("new-terminal", openNewTerminal, spaceActionTarget);

  return {
    spaceTarget,
    paneTarget,
    createBlocked,
    createSpace,
    createFirstTerminal,
    createNewSpace,
    captureCreationOrigin,
    enterWorktreeSpace,
    sourceTerminal,
    createTab,
    createNewTab,
    openNewTerminal,
    spaceActionTarget,
  };
}

export type WorkbenchSpaces = ReturnType<typeof useWorkbenchSpaces>;
