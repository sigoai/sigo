import { computerSpaces } from "@sigo/layout/client";
import { remoteEnvironmentKey } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useState } from "react";
import { StyleSheet, View } from "react-native";

import type { EnvironmentConnection } from "../environment/connection.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import {
  isMobileForegroundComputer,
  mobileChannelDemand,
  relayConnectionFor,
} from "../environment/relay.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Callout, PullRefreshControl, SkeletonList } from "../ui/index.ts";
import { ApprovalRequests, WaitingForApproval } from "./approval-views.tsx";
import { DirectoryNote, DirectoryShape } from "./computer-directory-note.tsx";
import { ComputerRefused } from "./computer-refused.tsx";
import { ComputerSectionHeader } from "./computer-section-header.tsx";
import { computerStatus } from "./computer-status.ts";
import { ComputerTreeSection } from "./computer-tree-section.tsx";
import { ComputerUpdateCallout } from "./computer-update-callout.tsx";
import { NoComputerGuide } from "./no-computer-guide.tsx";
import { OfflineComputerSection } from "./offline-computer.tsx";
import { type SpacePageTarget } from "./space-target.ts";
import { shownComputer, spacesFilterStore } from "./spaces-filter.ts";
import { SpacesScrollView } from "./spaces-scroll.tsx";
import { useApprovalCancel } from "./use-approval-cancel.ts";
import { useComputerLayouts } from "./use-computer-layouts.ts";
import { useComputerRemoval } from "./use-computer-removal.ts";
import {
  useApprovalRequests,
  useComputerAccess,
  useComputerConnectionNotice,
} from "./use-computer.ts";
import { useComputers, type Computer } from "./use-computers.ts";
import { useNewSpace } from "./use-new-space.ts";

// The Spaces page (board IOSSpaces, decision 0202): every computer of the account as a heading, its Spaces as rows. The
// phone can show one computer; the iPad sidebar shows the same list as a tree that opens in place.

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
  tree = false,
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
  /** The iPad sidebar: Spaces open in place, and there is no filter. */
  readonly tree?: boolean;
  readonly inboxes: readonly ComputerInbox[];
  /** The Spaces tab is visible and app is in foreground; pauses streams and layout polling when inactive. */
  readonly active: boolean;
  readonly terminalEnvironmentId?: string | undefined;
  readonly networkEpoch?: number | undefined;
  /** Optional computer prioritized at the top (e.g. opened from Settings or QR pairing). */
  readonly focusedComputerId?: string | undefined;
  readonly onConfirmDevice: () => void;
  readonly onOpenSpace: (target: SpacePageTarget) => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onExpired: () => void;
  /** Publishes loaded Spaces per computer so the navigation bar Search field indexes Spaces too. */
  readonly onSpacesIndex?: (environmentId: string, spaces: readonly IndexedSpace[]) => void;
}) {
  const { computers, readAt: now, failed, checking, retry } = useComputers(service, onExpired);
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const demanded = useStore(mobileChannelDemand, (keys) => keys);
  const filter = useStore(spacesFilterStore, (value) => value);
  const shown = tree ? undefined : shownComputer(filter, computers?.environments ?? []);
  const newSpace = useNewSpace(service, onOpenSpace);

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
      contentContainerClassName="gap-2 px-4 pb-6"
      testID="spaces-home"
      refreshControl={<PullRefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
    >
      <DirectoryNote
        readAt={computers ? now : undefined}
        failed={failed}
        checking={checking}
        onRetry={retry}
      />
      {!computers && <DirectoryShape />}
      {computers && orderedComputers.length === 0 && (
        <NoComputerGuide name={accountName} onConfirmDevice={onConfirmDevice} />
      )}
      {orderedComputers.map((computer, index) => (
        <ComputerSection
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
          inbox={inboxes.find((item) => item.computer.id === computer.id)}
          // Another computer stays mounted, so search still knows its Spaces.
          hidden={shown !== undefined && shown.id !== computer.id}
          tree={tree ? { startOpen: index === 0 } : undefined}
          onNewSpace={() => newSpace.create(computer)}
          onOpenSpace={onOpenSpace}
          onOpenTerminal={onOpenTerminal}
          onSpacesIndex={onSpacesIndex}
        />
      ))}
    </SpacesScrollView>
  );
}

function ComputerSection({
  service,
  computer,
  active,
  now,
  terminalShowsConnection,
  networkEpoch,
  inbox,
  hidden,
  tree,
  onNewSpace,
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
  readonly inbox: ComputerInbox | undefined;
  readonly hidden: boolean;
  readonly tree: { readonly startOpen: boolean } | undefined;
  readonly onNewSpace: () => void;
  readonly onOpenSpace: (target: SpacePageTarget) => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onSpacesIndex?:
    | ((environmentId: string, spaces: readonly IndexedSpace[]) => void)
    | undefined;
}) {
  // A refused connection stays closed. A checked reconnect returns the one that replaces it.
  const [reopened, setReopened] = useState<EnvironmentConnection>();
  const connection = reopened ?? relayConnectionFor(service, computer.id);
  const removal = useComputerRemoval(service, computer);
  const { state, projection, banner, readAt, reconnecting, retry } = useComputerAccess(
    connection,
    active,
    networkEpoch,
    !computer.online,
  );
  const [requested, setRequested] = useState(false);
  const waiting = state.kind === "waiting";
  if (waiting !== requested && (waiting || state.kind === "ready" || state.kind === "refused"))
    setRequested(waiting);
  const approval = useApprovalCancel(
    connection,
    state.kind === "waiting" ? state.waiting.code : undefined,
    state.kind === "ready" || state.kind === "refused" || state.kind === "update-required",
    retry,
  );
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
    active,
    terminalShowsConnection,
  );
  const showReconnect = reconnecting && (!interrupted || Boolean(connectionBanner));
  const layoutsActive = active && state.kind === "ready" && !interrupted;
  const layouts = useComputerLayouts(connection, cores, layoutsActive);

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

  if (!computer.online && !directory)
    return (
      <View style={hidden && styles.hidden}>
        <OfflineComputerSection
          computer={computer}
          removal={removal}
          now={now}
          requestInterrupted={requested && approval.outcome === undefined}
        />
      </View>
    );

  const off = !computer.online || state.kind === "failed";
  const note = !computer.online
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
              : "";

  return (
    <View
      style={[styles.section, hidden && styles.hidden]}
      testID={`computer-section-${computer.id}`}
    >
      <ComputerSectionHeader
        name={computer.name}
        note={note}
        {...(!computer.online && {
          foot: "Its agents keep running. What they do shows up here when it is back.",
        })}
        removal={removal}
        testID={`computer-header-${computer.id}`}
      />
      {state.kind === "loading" && approval.outcome === undefined && (
        <SkeletonList
          count={2}
          accessibilityLabel={`Loading ${computer.name}`}
          itemClassName="h-[52px] w-full rounded-grouped"
          className="gap-2.5"
        />
      )}
      {approval.outcome !== undefined && (
        <Callout
          tone="neutral"
          alert
          action={{ label: "Ask again", onPress: approval.askAgain }}
          testID={`computer-approval-cancelled-${computer.id}`}
        >
          {approval.outcome === "cancelled"
            ? `Request cancelled. This phone still needs approval to open ${computer.name}.`
            : `Stopped asking, but ${computer.name} could not be told. Its request expires on its own.`}
        </Callout>
      )}
      {state.kind === "waiting" && approval.outcome === undefined && (
        <WaitingForApproval
          computerName={computer.name}
          deviceName={mobileDeviceLabel().name}
          waiting={state.waiting}
          now={readAt}
          cancelling={approval.cancelling}
          inline
          onCancel={() => void approval.cancel()}
        />
      )}
      {state.kind === "refused" && (
        <ComputerRefused
          service={service}
          environmentId={computer.id}
          computerName={computer.name}
          reason={state.reason}
          onReconnected={setReopened}
        />
      )}
      {state.kind === "update-required" && (
        <ComputerUpdateCallout
          environment={connection}
          update={state.update}
          testID={`computer-update-required-${computer.id}`}
        />
      )}
      {state.kind === "failed" && approval.outcome === undefined && (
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
        <ComputerTreeSection
          directory={directory}
          layouts={layouts.views}
          loading={layouts.loading}
          failed={layouts.failed && !interrupted}
          failedCoreIds={layouts.failedCoreIds}
          banner={connectionBanner}
          retryConnection={retryNotice}
          onRetry={layouts.retry}
          entries={inbox?.inbox?.entries}
          off={off}
          tree={tree}
          onNewSpace={onNewSpace}
          onOpenOutside={() =>
            onOpenSpace({
              environmentId: computer.id,
              computerName: computer.name,
              outside: true,
            })
          }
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
  hidden: { display: "none" },
});
