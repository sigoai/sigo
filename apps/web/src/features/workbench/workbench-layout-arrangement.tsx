// Tab arrangement for one core workbench: live tab names, move/resize adjustment state, move-pane
// submission, and the Tab bar element. Depends on scene, editing, and pane action hooks.
import { toast } from "sonner";

import { getCachedEnvironmentProjection } from "../environment/environment-projection.ts";
import { useEnvironmentTabLabels } from "../environment/environment-terminal-store.ts";
import { tabKey } from "./canvas-stage.ts";

import { focusedDivider } from "./layout-tree.tsx";
import { tabAgent, tabStatus } from "./tab-status.ts";
import { nodeTerminals, type MovePaneIntent, type MovePaneTarget } from "@sigo/layout/contract";
import { tabLabel } from "@sigo/terminals/contract";
import { useShortcut } from "./shortcuts.ts";
import { movePaneTransitionOptions } from "./use-pane-drag.ts";
import { useWorkbenchAdjustment } from "./workbench-adjustment.tsx";
import { WorkbenchTabBar } from "./workbench-tabs.tsx";
import type { LayoutEditing } from "./workbench-layout-editing.ts";
import type { WorkbenchNavigation } from "./workbench-layout-navigation.ts";
import type { WorkbenchSpaces } from "./workbench-layout-spaces.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";

export function useWorkbenchArrangement(
  scene: WorkbenchScene,
  editing: LayoutEditing,
  navigation: WorkbenchNavigation,
  spaces: WorkbenchSpaces,
) {
  const { submit } = editing;
  const { selectTab, closeTab } = navigation;
  const { createNewSpace, createTab, enterWorktreeSpace, spaceTarget, paneTarget, createSpace } =
    spaces;
  const {
    directory,
    core,
    sidebarCollapsed,
    environmentId,
    client,
    layout,
    submitMovePane,
    movePaneUnsupported,
    inbox,
    creating,
    ending,
    submittingRef,
    space,
    spaceName,
    tab,
    disabled,
    expanded,
    focused,
    repository,
    zoomBlocked,
    stage,
  } = scene;

  // Tab names match herdr-app: use explicit name if set, otherwise follow the primary Pane's agent title or program name (tabLabel).
  const zoomedTabId = expanded ? tab?.id : undefined;
  const spaceTabDescriptors = (space?.tabs ?? []).map(({ id, name, root }) => ({
    id,
    name,
    panes: nodeTerminals(root),
  }));
  const liveTabLabels = useEnvironmentTabLabels(
    client,
    core.coreId,
    spaceTabDescriptors,
    zoomedTabId,
  );
  const hasLiveProjection = getCachedEnvironmentProjection(client) !== undefined;
  const namedTabs = (space?.tabs ?? []).map(({ id, name, root }, index) => ({
    id,
    name: hasLiveProjection
      ? (liveTabLabels[index] ??
        tabLabel({ name, panes: nodeTerminals(root) }, core.terminals, id === zoomedTabId))
      : tabLabel({ name, panes: nodeTerminals(root) }, core.terminals, id === zoomedTabId),
    storedName: name ?? "",
    status: tabStatus(root, { environmentId, coreId: core.coreId }, inbox?.entries ?? []),
    agent: tabAgent(root, { environmentId, coreId: core.coreId }, inbox?.entries ?? []),
  }));
  const adjustmentBlocked = disabled || zoomBlocked || creating || !!ending;
  const adjustment = useWorkbenchAdjustment({
    spaceId: space?.id,
    tab,
    focused,
    version: layout.data?.version,
    blocked: adjustmentBlocked,
    measure: (target) =>
      stage && space && tab
        ? stage.measureDivider(tabKey(space.id, tab.id), target.splitId, target.index)
        : undefined,
    submit: (intent, version) =>
      (intent.kind === "move-tab"
        ? moveTab(intent.tabId, intent.index, version)
        : submit(intent, undefined, version)) !== false,
  });
  function moveTab(tabId: string, index: number, previewVersion?: number) {
    if (!space || !tab) return false;
    // The shown Tab is already pinned at render, so reordering keeps it selected.
    return (
      submit({ kind: "move-tab", spaceId: space.id, tabId, index }, undefined, previewVersion) !==
      false
    );
  }
  function movePane(spaceId: string, tabId: string, paneId: string, target: MovePaneTarget) {
    if (!layout.data || disabled || movePaneUnsupported || submittingRef.current) return;
    submittingRef.current = true;
    const intent: MovePaneIntent = {
      kind: "move-pane",
      id: crypto.randomUUID(),
      spaceId,
      tabId,
      paneId,
      target,
    };
    const key = tabKey(spaceId, tabId);
    void submitMovePane(intent, movePaneTransitionOptions(stage, key))
      .then((outcome) => {
        if (outcome.kind === "obsolete") {
          toast.info("Layout was changed on another device");
        } else if (outcome.kind === "unsupported") {
          if (outcome.firstNotice) {
            toast.info("Update Sigo on this computer to rearrange panes");
          }
        } else if (outcome.kind === "error") {
          toast.error("Could not move pane");
        }
      })
      .finally(() => {
        submittingRef.current = false;
      });
  }
  const moveBlocked = adjustmentBlocked || !tab || namedTabs.length < 2;
  const divider = tab && focused && !expanded ? focusedDivider(tab.root, focused) : undefined;
  useShortcut("move-tab", () => (tab && adjustment.move(tab.id, namedTabs) ? undefined : false), {
    available: !moveBlocked,
    target: JSON.stringify([spaceTarget, tab?.id, layout.data?.version]),
    ...(moveBlocked && { unavailableReason: "No movable tab in current layout" }),
  });
  useShortcut("resize-split", () => (divider && adjustment.resize(divider) ? undefined : false), {
    available: !adjustmentBlocked && !!divider,
    target: JSON.stringify([paneTarget, divider, layout.data?.version]),
    ...((adjustmentBlocked || !divider) && {
      unavailableReason: "No resizable divider for current pane",
    }),
  });
  const tabBar = space && spaceName && spaceTarget && (
    <WorkbenchTabBar
      key={spaceTarget}
      space={{
        name: spaceName,
        target: { environmentId, coreId: core.coreId, spaceId: space.id },
      }}
      showSpace={sidebarCollapsed}
      tabs={namedTabs}
      selectedTabId={tab?.id}
      disabled={disabled}
      movePreview={adjustment.movePreview}
      moveDisabled={adjustmentBlocked || namedTabs.length < 2}
      onSelect={selectTab}
      onRename={({ tabId }, name) =>
        submit(
          { kind: "rename", spaceId: space.id, ...(tabId && { tabId }), name },
          undefined,
          tabId ? layout.data?.version : undefined,
        )
      }
      layoutVersion={layout.data?.version}
      onClose={closeTab}
      onMove={moveTab}
      onStartMove={(tabId) => adjustment.move(tabId, namedTabs)}
      onNewSpace={createNewSpace}
      worktrees={{
        client,
        coreId: core.coreId,
        spaceId: space.id,
        spaceName,
        computer: core.machine?.name ?? (directory.name || "this computer"),
        source: repository && {
          commonDir: repository.commonDir,
          checkout: repository.checkout.path,
        },
      }}
      onWorktreeEntered={enterWorktreeSpace}
      agents={{
        client,
        coreId: core.coreId,
        launch: (preset) => createTab({ kind: "agent-preset", preset }),
      }}
      createPending={createSpace.isPending}
    />
  );

  return {
    namedTabs,
    tabBar,
    adjustment,
    adjustmentBlocked,
    moveTab,
    movePane,
    moveBlocked,
    divider,
    zoomedTabId,
  };
}

export type WorkbenchArrangement = ReturnType<typeof useWorkbenchArrangement>;
