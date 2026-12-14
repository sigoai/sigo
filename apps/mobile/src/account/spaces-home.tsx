import { computerSpaces } from "@sigo/layout/client";
import { remoteEnvironmentKey } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { cancelApproval } from "../environment-api.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import {
  isMobileForegroundComputer,
  mobileChannelDemand,
  relayConnectionFor,
} from "../environment/relay.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Callout, Icon, PullRefreshControl, SkeletonList, statusColor } from "../ui/index.ts";
import { ApprovalRequests, WaitingForApproval } from "./approval-views.tsx";
import { ComputerUpdateCallout, refusalMessages } from "./computer-screen.tsx";
import { computerStatus } from "./computer-status.ts";
import { NoComputerGuide } from "./no-computer-guide.tsx";
import { buildPaneStatusLookup, type PaneStatusLookup } from "./pane-geometry.ts";
import { SpaceListSectionContent, type OpenedSpaceTarget } from "./space-list.tsx";
import { SpacesScrollView } from "./spaces-scroll.tsx";
import { useComputerLayouts } from "./use-computer-layouts.ts";
import {
  useApprovalRequests,
  useComputerAccess,
  useComputerConnectionNotice,
} from "./use-computer.ts";
import { useComputers, type Computer } from "./use-computers.ts";

// Multi-computer Spaces screen (IOSSpaces): renders every computer's Spaces directly on one scrollable page
// grouped under computer headers (icon, name, status dot, connection channel), with live agent-colored mini-maps.

export interface IndexedSpace {
  readonly environmentId: string;
  readonly computerName: string;
  readonly coreId: string;
  readonly spaceId: string;
  readonly name: string;
  readonly branch?: string | undefined;
  readonly offline: boolean;
}

export function SpacesHome({
  service,
  accountName,
  inboxes,
  active,
  terminalEnvironmentId,
  networkEpoch = 0,
  focusedComputerId,
  onConfirmDevice,
  onOpenSpace,
  onOpenTerminal,
  onExpired,
  onSpacesIndex,
}: {
  readonly service: URL;
  readonly accountName: string;
  readonly inboxes: readonly ComputerInbox[];
  /** Spaces tab is visible and app is in foreground; pauses streams and layout polling when inactive. */
  readonly active: boolean;
  readonly terminalEnvironmentId?: string | undefined;
  readonly networkEpoch?: number | undefined;
  /** Optional computer prioritized at the top (e.g. opened from Settings or QR pairing). */
  readonly focusedComputerId?: string | undefined;
  readonly onConfirmDevice: () => void;
  readonly onOpenSpace: (target: OpenedSpaceTarget) => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onExpired: () => void;
  /** Publishes loaded Spaces per computer so the navigation bar Search field indexes Spaces too. */
  readonly onSpacesIndex?: (environmentId: string, spaces: readonly IndexedSpace[]) => void;
}) {
  const { computers, readAt: now, failed, retry } = useComputers(service, onExpired);
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const statusLookup = buildPaneStatusLookup(inboxes);
  const demanded = useStore(mobileChannelDemand, (keys) => keys);

  function handleRefresh() {
    setRefreshing(true);
    retry();
    setRefreshEpoch((current) => current + 1);
    setTimeout(() => setRefreshing(false), 450);
  }

  const orderedComputers = computers
    ? [...computers.environments].sort((left, right) => {
        if (focusedComputerId) {
          if (left.id === focusedComputerId && right.id !== focusedComputerId) return -1;
          if (right.id === focusedComputerId && left.id !== focusedComputerId) return 1;
        }
        if (left.online !== right.online) return left.online ? -1 : 1;
        return 0;
      })
    : [];

  return (
    <SpacesScrollView
      className="bg-surface-grouped"
      contentContainerClassName="px-4 pb-6 pt-2 gap-5"
      testID="spaces-home"
      refreshControl={<PullRefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
    >
      {failed && (
        <Callout
          tone="destructive"
          action={{ label: "Retry", onPress: retry }}
          testID="spaces-computers-failed"
        >
          Could not reach the server. The list may be out of date.
        </Callout>
      )}
      {!computers && !failed && (
        <SkeletonList
          count={3}
          accessibilityLabel="Loading Spaces"
          itemClassName="h-[52px] w-full rounded-card"
          className="gap-2.5 pt-2"
        />
      )}
      {computers && orderedComputers.length === 0 && (
        <NoComputerGuide name={accountName} onConfirmDevice={onConfirmDevice} />
      )}
      {orderedComputers.map((computer) => (
        <OnlineComputerSection
          key={computer.id}
          service={service}
          computer={computer}
          active={
            active &&
            computer.online &&
            demanded.has(
              remoteEnvironmentKey({ origin: service.origin, environmentId: computer.id }),
            )
          }
          now={now}
          terminalShowsConnection={terminalEnvironmentId === computer.id}
          networkEpoch={networkEpoch + refreshEpoch}
          statusLookup={statusLookup}
          showEmptyState={orderedComputers.length === 1}
          onOpenSpace={onOpenSpace}
          onOpenTerminal={onOpenTerminal}
          onSpacesIndex={onSpacesIndex}
        />
      ))}
    </SpacesScrollView>
  );
}

function ComputerSectionHeader({
  name,
  via,
  tone,
  testID,
}: {
  readonly name: string;
  readonly via: string;
  readonly tone: "online" | "attention" | "offline";
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const dotColor =
    tone === "online"
      ? colors.statusDone
      : tone === "attention"
        ? colors[statusColor("attention")]
        : colors.fgSubtle;
  return (
    <View style={styles.sectionHeader} testID={testID}>
      <Icon accessible={false} name="laptop-outline" size={16} color={colors.fgMuted} />
      <Text className="text-label font-semibold text-fg-muted" numberOfLines={1}>
        {name}
      </Text>
      <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
      <Text className="min-w-0 flex-1 text-label text-fg-muted" numberOfLines={1}>
        {via}
      </Text>
    </View>
  );
}

function OfflineComputerSection({
  computer,
  now,
}: {
  readonly computer: Computer;
  readonly now: number;
}) {
  return (
    <View style={styles.section} testID={`spaces-computer-${computer.id}`}>
      <ComputerSectionHeader
        name={computer.name}
        via={computerStatus(computer, now)}
        tone="offline"
        testID={`spaces-computer-header-${computer.id}`}
      />
    </View>
  );
}

function OnlineComputerSection({
  service,
  computer,
  active,
  now,
  terminalShowsConnection,
  networkEpoch,
  statusLookup,
  showEmptyState,
  onOpenSpace,
  onOpenTerminal,
  onSpacesIndex,
}: {
  readonly service: URL;
  readonly computer: Computer;
  readonly active: boolean;
  readonly now: number;
  readonly terminalShowsConnection: boolean;
  readonly networkEpoch: number;
  readonly statusLookup: PaneStatusLookup;
  readonly showEmptyState: boolean;
  readonly onOpenSpace: (target: OpenedSpaceTarget) => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onSpacesIndex?:
    | ((environmentId: string, spaces: readonly IndexedSpace[]) => void)
    | undefined;
}) {
  const connection = relayConnectionFor(service, computer.id);
  const [cancelling, setCancelling] = useState(false);
  const { state, projection, banner, readAt, recoveries, reconnecting, offlineSnapshotAt, retry } =
    useComputerAccess(connection, active, networkEpoch, !computer.online);
  const requests = useApprovalRequests(
    connection,
    active && isMobileForegroundComputer(connection.id) && state.kind === "ready" && !reconnecting,
  );
  const directory = state.kind === "ready" ? state.directory : undefined;
  const cores = directory?.cores ?? [];
  const { interrupted, connectionBanner, retryNotice } = useComputerConnectionNotice(
    banner,
    projection,
    retry,
    terminalShowsConnection,
  );
  const showReconnect = reconnecting && (!interrupted || Boolean(connectionBanner));
  const layoutsActive = active && state.kind === "ready" && !interrupted;
  const layouts = useComputerLayouts(connection, cores, layoutsActive, recoveries + networkEpoch);

  const spaces = directory ? computerSpaces(directory.cores, layouts.views) : [];
  const spacesSignature = spaces
    .map((item) => `${item.coreId}:${item.spaceId}:${item.name}:${item.repository?.branch ?? ""}`)
    .join("|");
  const publishSpaces = useEffectEvent((clear: boolean) => {
    if (!onSpacesIndex) return;
    if (clear) {
      onSpacesIndex(computer.id, []);
      return;
    }
    onSpacesIndex(
      computer.id,
      spaces.map((item) => ({
        environmentId: computer.id,
        computerName: computer.name,
        coreId: item.coreId,
        spaceId: item.spaceId,
        name: item.name,
        branch: item.repository?.branch,
        offline: reconnecting,
      })),
    );
  });
  useEffect(() => {
    publishSpaces(false);
    return () => publishSpaces(true);
  }, [computer.id, computer.name, reconnecting, spacesSignature]);

  function cancel() {
    if (cancelling || state.kind !== "waiting") return;
    setCancelling(true);
    cancelApproval(connection, AbortSignal.timeout(10_000), state.waiting.code)
      .catch(() => undefined)
      .finally(() => {
        setCancelling(false);
      });
  }

  if (!computer.online && !directory)
    return <OfflineComputerSection computer={computer} now={now} />;

  const headerTone: "online" | "attention" | "offline" =
    state.kind === "waiting" || state.kind === "refused" || state.kind === "update-required"
      ? "attention"
      : state.kind === "failed" || showReconnect || !computer.online
        ? "offline"
        : "online";
  const headerVia = !computer.online
    ? computerStatus(computer, now)
    : state.kind === "waiting"
      ? "Needs approval"
      : state.kind === "refused"
        ? "Access refused"
        : state.kind === "update-required"
          ? "Update required"
          : state.kind === "failed"
            ? "Offline"
            : showReconnect
              ? "Reconnecting…"
              : "cross-network relay";

  return (
    <View style={styles.section} testID={`spaces-computer-${computer.id}`}>
      <ComputerSectionHeader
        name={computer.name}
        via={headerVia}
        tone={headerTone}
        testID={`spaces-computer-header-${computer.id}`}
      />
      {offlineSnapshotAt !== undefined && (
        <Callout tone="neutral" testID={`spaces-computer-offline-snapshot-${computer.id}`}>
          Showing last known state. This snapshot is not live.
        </Callout>
      )}
      {state.kind === "loading" && (
        <SkeletonList
          count={2}
          accessibilityLabel={`Loading ${computer.name}`}
          itemClassName="h-[52px] w-full rounded-card"
          className="gap-2.5"
        />
      )}
      {state.kind === "waiting" && (
        <WaitingForApproval
          computerName={computer.name}
          deviceName={mobileDeviceLabel().name}
          waiting={state.waiting}
          now={readAt}
          cancelling={cancelling}
          inline
          onCancel={cancel}
        />
      )}
      {state.kind === "refused" && (
        <Callout tone="destructive" alert testID={`computer-refused-${computer.id}`}>
          {refusalMessages[state.reason]}
        </Callout>
      )}
      {state.kind === "update-required" && (
        <ComputerUpdateCallout
          action={state.action}
          testID={`computer-update-required-${computer.id}`}
        />
      )}
      {state.kind === "failed" && (
        <Callout
          tone="destructive"
          alert
          action={{ label: "Retry", onPress: retry }}
          testID={`computer-failed-${computer.id}`}
        >
          Could not reach {computer.name}. Please try again.
        </Callout>
      )}
      {directory && (
        <SpaceListSectionContent
          directory={directory}
          layouts={layouts.views}
          loading={layouts.loading}
          failed={layouts.failed && !interrupted}
          failedCoreIds={layouts.failedCoreIds}
          banner={connectionBanner}
          retryConnection={retryNotice}
          reconnecting={reconnecting && !interrupted}
          onRetry={layouts.retry}
          statusLookup={statusLookup}
          showComputerHeading={false}
          showEmptyState={showEmptyState}
          approvals={
            <ApprovalRequests
              requests={requests.approvals}
              now={requests.readAt}
              pending={requests.pending}
              failed={requests.failed}
              onDecide={requests.onDecide}
            />
          }
          onOpenSpace={(space) =>
            onOpenSpace({
              environmentId: computer.id,
              computerName: computer.name,
              coreId: space.coreId,
              spaceId: space.spaceId,
              spaceName: space.spaceName,
              branch: space.branch,
            })
          }
          onOpenTerminal={onOpenTerminal}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 4,
    paddingTop: 6,
  },
  statusDot: { width: 7, height: 7, borderRadius: 999 },
});
