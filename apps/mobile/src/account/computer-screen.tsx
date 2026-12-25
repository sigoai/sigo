import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import { computerSpaces } from "@sigo/layout/client";
import type { TerminalDirectory, TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState, type ReactNode } from "react";

import { cancelApproval } from "../environment-api.ts";
import {
  resolveSpaceMachineIssue,
  type ComputerConnectionBanner,
} from "../environment/connection-scope.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import type { ComputerRefusal } from "../environment/open-computer.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Callout, SkeletonList } from "../ui/index.ts";
import { ApprovalRequests, WaitingForApproval } from "./approval-views.tsx";
import { SpaceList } from "./computer-tree-section.tsx";
import { ComputersScrollView } from "./computers-scroll.tsx";
import { SpaceDetail } from "./space-detail.tsx";
import { findOpenedSpace } from "./space-views.ts";
import { useComputerLayouts } from "./use-computer-layouts.ts";
import {
  useApprovalRequests,
  useComputerAccess,
  useComputerConnectionNotice,
  type ComputerState,
} from "./use-computer.ts";

// Opens a computer: subscribes to the unified Environment projection stream via Relay (Trusted devices connect
// directly; first access gets an Account-signed grant) and lists its Terminals.
// If the computer has "new device requires approval" enabled, stops at the waiting screen first; once trusted, also displays approval requests from other devices.

export const refusalMessages: Record<ComputerRefusal, string> = {
  not_in_account: "This computer is no longer linked to your account.",
  grant_rejected:
    "This computer did not accept this device's access credentials. Go back and try again.",
  device_revoked:
    "This phone was revoked on the computer. If that was a mistake, find it there with sigo device list, run sigo device restore <device>, then reconnect.",
  approval_denied:
    "The computer denied this phone's access request. If that was a mistake, find it there with sigo device list, run sigo device restore <device>, then reconnect.",
};

export function ComputerScreen({
  service,
  environmentId,
  computerName,
  active,
  networkEpoch = 0,
  terminalShowsConnection = false,
  onOpenTerminal,
  onLeave,
}: {
  service: URL;
  environmentId: string;
  computerName: string;
  /** Spaces is currently visible and app is foregrounded; pauses directory projection stream, layouts, and approval polling when inactive. */
  active: boolean;
  /** Network recovery counter: immediately wakes the Environment projection stream to reconnect and align with the snapshot on recovery. */
  networkEpoch?: number | undefined;
  terminalShowsConnection?: boolean;
  /** `title`: Terminal name shown in the list; `place`: foreground cwd and computer name for the iPad right-pane subtitle. */
  onOpenTerminal: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
  /** Returns to "My computers" after cancelling from the waiting screen. */
  onLeave: () => void;
}) {
  const connection = relayConnectionFor(service, environmentId);
  const [cancelling, setCancelling] = useState(false);
  const { state, projection, banner, readAt, reconnecting, offlineSnapshotAt, retry } =
    useComputerAccess(connection, active, networkEpoch);
  const requests = useApprovalRequests(
    connection,
    active && state.kind === "ready" && !reconnecting,
  );

  function cancel() {
    if (cancelling || state.kind !== "waiting") return;
    setCancelling(true);
    // Leave even if cancel fails: the request expires naturally after 10 minutes and issues a new code next time.
    cancelApproval(connection, AbortSignal.timeout(10_000), state.waiting.code)
      .catch(() => undefined)
      .then(onLeave, onLeave);
  }

  const retryAction = { label: "Retry", onPress: retry };
  if (state.kind === "loading")
    return (
      <ComputersScrollView className="bg-surface-grouped" contentContainerClassName="p-4">
        <SkeletonList
          count={3}
          accessibilityLabel="Opening this computer"
          itemClassName="h-[52px] w-full rounded-card"
          className="gap-2"
        />
      </ComputersScrollView>
    );
  if (state.kind === "waiting")
    return (
      <WaitingForApproval
        computerName={computerName}
        deviceName={mobileDeviceLabel().name}
        waiting={state.waiting}
        now={readAt}
        cancelling={cancelling}
        onCancel={cancel}
      />
    );
  if (state.kind === "refused")
    return (
      <ComputersScrollView className="bg-surface-grouped" contentContainerClassName="p-4">
        <Callout tone="destructive" alert testID="computer-refused">
          {refusalMessages[state.reason]}
        </Callout>
      </ComputersScrollView>
    );
  if (state.kind === "update-required")
    return (
      <ComputersScrollView className="bg-surface-grouped" contentContainerClassName="p-4">
        <ComputerUpdateCallout action={state.action} testID="computer-update-required" />
      </ComputersScrollView>
    );
  if (state.kind === "failed")
    return (
      <ComputersScrollView className="bg-surface-grouped" contentContainerClassName="p-4">
        <Callout tone="destructive" alert action={retryAction} testID="computer-failed">
          Computer offline. Check that it is on and connected to the internet.
        </Callout>
      </ComputersScrollView>
    );

  const approvals = (
    <ApprovalRequests
      requests={requests.approvals}
      now={requests.readAt}
      pending={requests.pending}
      failed={requests.failed}
      onDecide={requests.onDecide}
    />
  );
  return (
    <ComputerSpaces
      connection={connection}
      directory={state.directory}
      projection={projection}
      banner={banner}
      approvals={
        offlineSnapshotAt === undefined ? (
          approvals
        ) : (
          <Callout tone="neutral" testID="computer-offline-snapshot">
            Showing last known state. This snapshot is not live.
          </Callout>
        )
      }
      active={active}
      terminalShowsConnection={terminalShowsConnection}
      retryConnection={retry}
      onOpenTerminal={onOpenTerminal}
    />
  );
}

export function ComputerUpdateCallout({
  action,
  testID,
}: {
  action: Extract<ComputerState, { kind: "update-required" }>["action"];
  testID: string;
}) {
  return action === "update_client" ? (
    <Callout tone="warning" alert title="Update Sigo on this phone" testID={testID}>
      Install the latest Sigo app and reopen this computer.
    </Callout>
  ) : (
    <Callout tone="warning" alert title="Update this computer" testID={testID}>
      On the computer, update Sigo Desktop. For a command-line installation, run sigo update and
      restart the Computer service. If the service still runs the old version, install the latest
      signed Sigo package locally and start the service again.
    </Callout>
  );
}

/** Connected Spaces view: lists Spaces and associated Worktrees from the shared layout; opening a Space shows its Tabs and Panes. */
function ComputerSpaces({
  connection,
  directory,
  projection,
  banner,
  approvals,
  active,
  terminalShowsConnection,
  retryConnection,
  onOpenTerminal,
}: {
  connection: EnvironmentConnection;
  directory: TerminalDirectory;
  projection: EnvironmentProjectionState | undefined;
  banner: ComputerConnectionBanner | undefined;
  approvals: ReactNode;
  active: boolean;
  terminalShowsConnection: boolean;
  retryConnection: () => void;
  onOpenTerminal: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
}) {
  const [opened, setOpened] = useState<{ coreId: string; spaceId: string }>();
  const [closedNotice, setClosedNotice] = useState(false);
  // Pause layout polling and keep the cached layout when Environment transport drops or the local core disconnects; the subscription cursor catches up on resume.
  const { interrupted, connectionBanner, retryNotice } = useComputerConnectionNotice(
    banner,
    projection,
    retryConnection,
    active,
    terminalShowsConnection,
  );
  const layoutsActive = active && !interrupted;
  const layouts = useComputerLayouts(connection, directory.cores, layoutsActive);
  const rows = computerSpaces(directory.cores, layouts.views);
  const openedSpace = findOpenedSpace(rows, opened);
  const openedIndex = openedSpace
    ? directory.cores.findIndex(({ coreId }) => coreId === openedSpace.coreId)
    : -1;
  // When the opened Space is deleted from another device, it disappears from rows: clear selection and show a brief notice instead of silently jumping back (reviewer N1).
  const openedMissing = Boolean(opened) && !openedSpace && !layouts.failed && !layouts.loading;
  useEffect(() => {
    if (!openedMissing) return;
    // Wait until after this frame renders before clearing selection to avoid a synchronous setState cascade inside the effect.
    const timer = setTimeout(() => {
      setOpened(undefined);
      setClosedNotice(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [openedMissing]);
  useEffect(() => {
    if (!closedNotice) return;
    const timer = setTimeout(() => setClosedNotice(false), 5_000);
    return () => clearTimeout(timer);
  }, [closedNotice]);
  if (openedSpace)
    return (
      <SpaceDetail
        space={openedSpace}
        directory={directory}
        layout={openedIndex >= 0 ? layouts.views[openedIndex] : undefined}
        loading={layouts.loading}
        failed={layouts.failed && !interrupted}
        banner={connectionBanner}
        retryConnection={retryNotice}
        machineIssue={resolveSpaceMachineIssue(projection, openedSpace.coreId)}
        active={active}
        showInlineHeader
        onRetry={layouts.retry}
        onBack={() => setOpened(undefined)}
        onOpenTerminal={onOpenTerminal}
      />
    );
  return (
    <SpaceList
      directory={directory}
      layouts={layouts.views}
      loading={layouts.loading}
      failed={layouts.failed && !interrupted}
      failedCoreIds={layouts.failedCoreIds}
      banner={connectionBanner}
      retryConnection={retryNotice}
      notice={closedNotice ? "This Space was closed on another device." : undefined}
      onRetry={layouts.retry}
      approvals={approvals}
      onOpenSpace={({ coreId, spaceId }) => setOpened({ coreId, spaceId })}
      onOpenTerminal={onOpenTerminal}
    />
  );
}
