import { computerSpaces } from "@sigo/layout/client";
import { nodeTerminals, type TerminalLaunch } from "@sigo/layout/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { resolveSpaceMachineIssue } from "../environment/connection-scope.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { PageHeaderDeclaration } from "../page-header/page-header-slot.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Button, Callout, EmptyState, FormScrollView, SkeletonList } from "../ui/index.ts";
import { refusalMessages } from "./computer-screen.tsx";
import { ComputerUpdateCallout } from "./computer-update-callout.tsx";
import { editLayout, layoutEditErrorMessage, randomCreationId } from "./layout-edit.ts";
import { SpaceDetail, spaceDetailPageHeader } from "./space-detail.tsx";
import type { OpenedSpaceTarget } from "./space-target.ts";
import { findOpenedSpace } from "./space-views.ts";
import { SpacesScrollContext } from "./spaces-scroll.tsx";
import { useComputerLayouts } from "./use-computer-layouts.ts";
import { useComputerAccess, useComputerConnectionNotice } from "./use-computer.ts";

// Pushed page of a Space (IOSSpaceDetail, decisions 0126 and 0202): follows the layout of its core, declares the native
// bar (name, branch and computer, More), and starts terminals and agents in a tab of their own.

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
  /** Screen is top of stack and app is foregrounded; pauses streams when covered or backgrounded. */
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
  async function startTerminal(run: TerminalLaunch) {
    if (creatingTerminal || !layout || offlineSnapshot) return;
    const tabs = layout.value?.spaces.find(({ id }) => id === target.spaceId)?.tabs ?? [];
    const neighbor = tabs.map(({ root }) => nodeTerminals(root)[0]).find(Boolean) ?? null;
    setCreatingTerminal(true);
    setCreateError(undefined);
    try {
      await editLayout(connection, queryClient, {
        coreId: target.coreId,
        version: layout.version,
        intent: {
          kind: "create-terminal",
          id: randomCreationId(),
          placement: {
            kind: "tab-current-directory",
            spaceId: target.spaceId,
            terminal: neighbor,
          },
          run,
          worktree: layout.repositories?.[target.spaceId]?.checkout.path ?? null,
        },
      });
      layouts.retry();
    } catch (error: unknown) {
      setCreateError(layoutEditErrorMessage(error, "terminal"));
    } finally {
      setCreatingTerminal(false);
    }
  }

  const title = space?.name ?? target.spaceName;
  const branch = space?.repository?.branch ?? target.branch;
  const subtitle = [space?.machine?.name, branch, target.computerName].filter(Boolean).join(" · ");

  const starts: readonly { title: string; run: TerminalLaunch; testID: string }[] = [
    { title: "New terminal", run: { kind: "shell" }, testID: "space-more-terminal" },
    {
      title: "Start Claude",
      run: { kind: "agent-preset", preset: "claude" },
      testID: "space-more-claude",
    },
    {
      title: "Start Codex",
      run: { kind: "agent-preset", preset: "codex" },
      testID: "space-more-codex",
    },
  ];
  const canStart = layout !== undefined && space !== undefined && !offlineSnapshot;

  const header = spaceDetailPageHeader({
    title,
    subtitle,
    scrolled,
    right: canStart
      ? [
          {
            kind: "menu",
            icon: "ellipsis-horizontal",
            accessibilityLabel: `More for ${title}`,
            menuTitle: title,
            actions: starts.map(({ title: label, run, testID }) => ({
              title: label,
              onPress: () => void startTerminal(run),
              disabled: creatingTerminal,
              testID,
            })),
            testID: "space-detail-more",
          },
        ]
      : [],
  });

  const closedRemotely =
    state.kind === "ready" && !layouts.loading && !layouts.failed && Boolean(layout) && !space;

  return (
    <View style={styles.screen}>
      <PageHeaderDeclaration header={header} />
      <SpacesScrollContext value={scrollProps}>
        {state.kind === "refused" ? (
          <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-3 p-4">
            <Callout tone="destructive" alert testID="space-detail-refused">
              {refusalMessages[state.reason]}
            </Callout>
          </FormScrollView>
        ) : state.kind === "update-required" ? (
          <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-3 p-4">
            <ComputerUpdateCallout
              environment={connection}
              update={state.update}
              testID="space-detail-update-required"
            />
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
              Back to Spaces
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
            loading={layouts.loading}
            failed={layouts.failed && !interrupted}
            banner={connectionBanner}
            retryConnection={retryNotice}
            machineIssue={resolveSpaceMachineIssue(projection, space.coreId)}
            active={active}
            offlineSnapshot={offlineSnapshot}
            creatingTerminal={creatingTerminal}
            createError={createError}
            onAddTerminal={canStart ? () => void startTerminal({ kind: "shell" }) : undefined}
            onRetry={layouts.retry}
            onOpenTerminal={onOpenTerminal}
          />
        )}
      </SpacesScrollContext>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
