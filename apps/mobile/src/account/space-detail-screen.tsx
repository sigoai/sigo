import {
  applyLayoutEdit,
  computerSpaces,
  LayoutEditConflicted,
  LayoutEditRefused,
  LayoutEditUnconfirmed,
  type LayoutView,
} from "@sigo/layout/client";
import { nodeTerminals, type LayoutIntent, type TerminalLaunch } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { resolveSpaceMachineIssue } from "../environment/connection-scope.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { PageHeaderDeclaration } from "../page-header/page-header-slot.tsx";
import type { PageHeaderMenuAction } from "../page-header/page-header.ts";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Button, Callout, EmptyState, FormScrollView, SkeletonList } from "../ui/index.ts";
import { ComputerUpdateCallout, refusalMessages } from "./computer-screen.tsx";
import type { OpenedSpaceTarget } from "./computer-tree-section.tsx";
import { ComputersScrollContext } from "./computers-scroll.tsx";
import { nextSplitTarget } from "./pane-geometry.ts";
import { SpaceDetail, spaceDetailPageHeader } from "./space-detail.tsx";
import { findOpenedSpace } from "./space-views.ts";
import { useComputerLayouts } from "./use-computer-layouts.ts";
import { useComputerAccess, useComputerConnectionNotice } from "./use-computer.ts";
import { useTerminalPreviews } from "./use-terminal-previews.ts";

// Pushed Space detail screen (IOSSpaceDetail, decision 0061 & 0126):
// Subscribes to the target computer's projection + core layout, polls low-rate live thumbnails for the selected tab,
// declares the native bar (Space title + branch · computer subtitle + More menu), and supports `+ Terminal` / `New tab`.

function randomCreationId(): string {
  const randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
  if (randomUUID) return randomUUID();
  // RFC 4122 v4 fallback for environments lacking crypto.randomUUID.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16);
    const value = char === "x" ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

function layoutEditErrorMessage(error: unknown): string {
  if (error instanceof LayoutEditUnconfirmed)
    return "The layout change was sent, but the response was lost. Check the Space before trying again.";
  if (error instanceof LayoutEditRefused) {
    if (error.reason === "denied")
      return "This device is not allowed to start terminals on this computer.";
    if (error.reason === "not-found") return "This Space or computer is no longer available.";
  }
  if (error instanceof LayoutEditConflicted)
    return "The layout kept changing on another device. Please try again.";
  return "Could not add a terminal right now. Please try again.";
}

export function SpaceDetailScreen({
  service,
  target,
  inboxes,
  active,
  networkEpoch,
  onBack,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly target: OpenedSpaceTarget;
  readonly inboxes: readonly ComputerInbox[];
  /** Screen is top of stack and app is foregrounded; pauses streams and thumbnail polling when covered or backgrounded. */
  readonly active: boolean;
  readonly networkEpoch: number;
  readonly onBack: () => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  const queryClient = useQueryClient();
  const connection = relayConnectionFor(service, target.environmentId);
  const { scrolled, scrollProps } = usePageScrolled();
  const [selectedTabId, setSelectedTabId] = useState<string | undefined>(undefined);
  const [creatingTerminal, setCreatingTerminal] = useState(false);
  const [createError, setCreateError] = useState<string | undefined>(undefined);

  const { state, projection, banner, offlineSnapshotAt, retry } = useComputerAccess(
    connection,
    active,
    networkEpoch,
  );
  const offlineSnapshot = offlineSnapshotAt !== undefined;
  const directory = state.kind === "ready" ? state.directory : undefined;
  const targetCore = directory?.cores.find(({ coreId }) => coreId === target.coreId);
  const queryCores = targetCore ? [targetCore] : [];
  const { interrupted, connectionBanner, retryNotice } = useComputerConnectionNotice(
    banner,
    projection,
    retry,
    active,
  );
  const layoutsActive = active && state.kind === "ready" && !interrupted;
  const layouts = useComputerLayouts(connection, queryCores, layoutsActive);
  const layout = layouts.views[0];
  const rows = targetCore ? computerSpaces([targetCore], [layout]) : [];
  const space = findOpenedSpace(rows, { coreId: target.coreId, spaceId: target.spaceId });
  const rawSpace = layout?.value?.spaces.find(({ id }) => id === target.spaceId);
  const currentTab = rawSpace?.tabs.find(({ id }) => id === selectedTabId) ?? rawSpace?.tabs[0];

  const liveReferences: TerminalReference[] = [];
  if (directory && currentTab && !offlineSnapshot) {
    const liveSet = new Set(
      (targetCore?.terminals ?? [])
        .filter(({ state: terminalState }) => terminalState === "live")
        .map(({ terminalId: address }) => address),
    );
    for (const address of nodeTerminals(currentTab.root)) {
      if (liveSet.has(address)) {
        liveReferences.push({
          environmentId: target.environmentId,
          coreId: target.coreId,
          terminalId: address,
        });
      }
    }
  }

  const { previews, refetch: refetchPreviews } = useTerminalPreviews(
    connection,
    liveReferences,
    active && state.kind === "ready",
  );

  async function dispatchCreateTerminal(
    placement: Extract<LayoutIntent, { kind: "create-terminal" }>["placement"],
    run: TerminalLaunch,
  ) {
    if (creatingTerminal || !layout || offlineSnapshot) return;
    setCreatingTerminal(true);
    setCreateError(undefined);
    try {
      const receipt = await applyLayoutEdit(connection.rpc, {
        coreId: target.coreId,
        version: layout.version,
        intent: {
          kind: "create-terminal",
          id: randomCreationId(),
          placement,
          run,
          worktree: layout.repositories?.[target.spaceId]?.checkout.path ?? null,
        },
      });
      const layoutQueryKey = queryKeys.environment(connection.id, "layout", target.coreId);
      queryClient.setQueryData<LayoutView>(layoutQueryKey, (existing) =>
        existing ? { ...existing, ...receipt.snapshot } : receipt.snapshot,
      );
      if (receipt.createdTabId) setSelectedTabId(receipt.createdTabId);
      layouts.retry();
      refetchPreviews();
    } catch (error: unknown) {
      setCreateError(layoutEditErrorMessage(error));
    } finally {
      setCreatingTerminal(false);
    }
  }

  function handleAddTerminalToTab(tabId: string, run: TerminalLaunch = { kind: "shell" }) {
    const tab = rawSpace?.tabs.find(({ id }) => id === tabId);
    if (!tab) return;
    const anchor = nextSplitTarget(tab.root);
    if (anchor) {
      void dispatchCreateTerminal(
        {
          kind: "split-current-directory",
          spaceId: target.spaceId,
          tabId: tab.id,
          paneId: anchor.paneId,
          direction: anchor.direction,
          terminal: anchor.terminal,
        },
        run,
      );
    } else {
      void dispatchCreateTerminal(
        {
          kind: "tab-current-directory",
          spaceId: target.spaceId,
          terminal: null,
        },
        run,
      );
    }
  }

  function handleNewTab(run: TerminalLaunch = { kind: "shell" }) {
    const firstTerminal = currentTab ? (nodeTerminals(currentTab.root)[0] ?? null) : null;
    void dispatchCreateTerminal(
      {
        kind: "tab-current-directory",
        spaceId: target.spaceId,
        terminal: firstTerminal,
      },
      run,
    );
  }

  const title = space?.name ?? target.spaceName;
  const branch = space?.repository?.branch ?? target.branch;
  const subtitle = [space?.machine?.name, branch, target.computerName].filter(Boolean).join(" · ");

  const moreActions: PageHeaderMenuAction[] = [
    ...(layout && currentTab && !offlineSnapshot
      ? [
          {
            title: "New tab",
            onPress: () => handleNewTab({ kind: "shell" }),
            disabled: creatingTerminal,
            testID: "space-more-new-tab",
          },
          {
            title: "Start Claude in tab",
            onPress: () =>
              handleAddTerminalToTab(currentTab.id, { kind: "agent-preset", preset: "claude" }),
            disabled: creatingTerminal,
            testID: "space-more-claude",
          },
          {
            title: "Start Codex in tab",
            onPress: () =>
              handleAddTerminalToTab(currentTab.id, { kind: "agent-preset", preset: "codex" }),
            disabled: creatingTerminal,
            testID: "space-more-codex",
          },
        ]
      : []),
    {
      title: "Refresh",
      onPress: () => {
        retry();
        layouts.retry();
        refetchPreviews();
      },
      testID: "space-more-refresh",
    },
  ];

  const header = spaceDetailPageHeader({
    title,
    subtitle,
    scrolled,
    right: [
      {
        kind: "menu",
        icon: "ellipsis-horizontal",
        accessibilityLabel: "More",
        menuTitle: title,
        actions: moreActions,
        testID: "space-detail-more",
      },
    ],
  });

  const closedRemotely =
    state.kind === "ready" && !layouts.loading && !layouts.failed && Boolean(layout) && !space;

  return (
    <View style={styles.screen}>
      <PageHeaderDeclaration header={header} />
      <ComputersScrollContext value={scrollProps}>
        {state.kind === "refused" ? (
          <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-3 p-4">
            <Callout tone="destructive" alert testID="space-detail-refused">
              {refusalMessages[state.reason]}
            </Callout>
          </FormScrollView>
        ) : state.kind === "update-required" ? (
          <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-3 p-4">
            <ComputerUpdateCallout action={state.action} testID="space-detail-update-required" />
          </FormScrollView>
        ) : state.kind === "failed" ? (
          <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-3 p-4">
            <Callout
              tone="destructive"
              alert
              action={{ label: "Retry", onPress: retry }}
              testID="space-detail-failed"
            >
              Could not reach {target.computerName}. Please try again.
            </Callout>
          </FormScrollView>
        ) : closedRemotely ? (
          <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-4 p-6">
            <EmptyState
              icon="browsers-outline"
              title="Space closed"
              text="This Space was closed on another device."
            />
            <Button variant="secondary" full onPress={onBack}>
              Back to Computers
            </Button>
          </FormScrollView>
        ) : !directory || !space ? (
          <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-3 p-4">
            <SkeletonList
              count={3}
              accessibilityLabel={`Loading ${title}`}
              itemClassName="h-[52px] w-full rounded-card"
              className="gap-2.5"
            />
          </FormScrollView>
        ) : (
          <SpaceDetail
            space={space}
            computerName={target.computerName}
            directory={directory}
            layout={layout}
            inboxes={inboxes}
            previews={previews}
            loading={layouts.loading}
            failed={layouts.failed && !interrupted}
            banner={connectionBanner}
            retryConnection={retryNotice}
            machineIssue={resolveSpaceMachineIssue(projection, space.coreId)}
            active={active}
            offlineSnapshot={offlineSnapshot}
            selectedTabId={selectedTabId}
            onSelectTab={setSelectedTabId}
            creatingTerminal={creatingTerminal}
            createError={createError}
            onAddTerminal={offlineSnapshot ? undefined : (tabId) => handleAddTerminalToTab(tabId)}
            onRetry={layouts.retry}
            onOpenTerminal={onOpenTerminal}
          />
        )}
      </ComputersScrollContext>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
