import { trustedDevicesQueryOptions, useAccessMutation } from "@sigo/access/headless";
import { decideDeviceApproval, listTrustedDevices } from "@sigo/environment/client";
import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import { useConnectionNotice } from "@sigo/environment/headless";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

import {
  resolveComputerBanner,
  type ComputerConnectionBanner,
} from "../environment/connection-scope.ts";
import type { EnvironmentConnection, RpcEnvironmentConnection } from "../environment/connection.ts";
import type { MobileEnvironmentProjectionState } from "../environment/environment-projection-store.ts";
import { useEnvironmentProjection } from "../environment/environment-projection.ts";
import type { ComputerAccess } from "../environment/open-computer.ts";

export type ComputerState =
  | ComputerAccess
  | { kind: "loading" }
  | { kind: "failed" }
  | {
      kind: "update-required";
      action: NonNullable<MobileEnvironmentProjectionState["updateAction"]>;
    };

export function useComputerConnectionNotice(
  banner: ComputerConnectionBanner | undefined,
  projection: EnvironmentProjectionState | undefined,
  retryConnection: () => void,
  hidden = false,
) {
  const interrupted = banner?.scope === "transport" || banner?.scope === "local_core";
  const phase = useConnectionNotice(
    interrupted,
    projection?.localCore.lastErrorCode === "identity_changed",
  );
  const connectionBanner = !interrupted
    ? banner
    : hidden || phase === "grace"
      ? undefined
      : phase === "reconnecting"
        ? { ...banner, title: "Reconnecting…", detail: "", tone: "neutral" as const }
        : banner;
  return {
    interrupted,
    connectionBanner,
    retryNotice: phase === "warning" ? retryConnection : undefined,
  };
}

export interface ComputerAccessSnapshot {
  readonly state: ComputerState;
  readonly projection: EnvironmentProjectionState | undefined;
  readonly banner: ComputerConnectionBanner | undefined;
  readonly readAt: number;
  readonly recoveries: number;
  readonly offlineSnapshotAt?: number;
  readonly reconnecting: boolean;
  readonly retry: () => void;
}

/**
 * Open a computer (SIGO-263):
 * - Trusted devices subscribe to the Host daemon unified environment projection stream `POST /api/environment/stream` (snapshot + deltas),
 *   eliminating steady-state 5s polling of `/api/terminals`.
 * - When the Computer requires approval, its Secure channel tracks the verification code and current status.
 * - Background/foreground transitions (`enabled`) pause/resume the stream to save power, reconnecting on foreground or network recovery (`networkEpoch`).
 * - When device authorization is revoked, immediately stops the stream, clears protected directory data, and enters `refused`.
 */
export function useComputerAccess(
  connection: EnvironmentConnection,
  enabled = true,
  networkEpoch = 0,
  loadOffline = false,
): ComputerAccessSnapshot {
  useEffect(() => {
    if (enabled) connection.enableEnrollment?.();
  }, [connection, enabled]);
  const {
    state: storeState,
    retry,
    reconnectNow,
  } = useEnvironmentProjection(connection, enabled, networkEpoch, undefined, loadOffline);
  const reconnect = useEffectEvent(reconnectNow);
  useEffect(() => {
    if (enabled && connection.enableEnrollment) reconnect();
  }, [connection, enabled]);

  let state: ComputerState = { kind: "loading" };
  if (storeState.updateAction) {
    state = { kind: "update-required", action: storeState.updateAction };
  } else if (storeState.phase === "ready" && storeState.projection) {
    state = { kind: "ready", directory: storeState.projection.directory };
  } else if (storeState.phase === "waiting" && storeState.waiting) {
    state = { kind: "waiting", waiting: storeState.waiting };
  } else if (storeState.phase === "refused" && storeState.refusal) {
    state = { kind: "refused", reason: storeState.refusal };
  } else if (storeState.phase === "failed") {
    state = { kind: "failed" };
  }

  return {
    state,
    projection: storeState.projection,
    banner: resolveComputerBanner(storeState),
    readAt: storeState.updatedAt,
    recoveries: storeState.recoveries,
    ...(storeState.offlineSnapshotAt !== undefined && {
      offlineSnapshotAt: storeState.offlineSnapshotAt,
    }),
    reconnecting:
      storeState.transport === "reconnecting" || storeState.transport === "relay_disconnected",
    retry: () => {
      connection.enableEnrollment?.();
      retry();
    },
  };
}

/** Trusted phone: polls pending approval requests on this computer to approve or deny. */
export function useApprovalRequests(connection: RpcEnvironmentConnection, enabled: boolean) {
  const scope = { kind: "environment", key: connection.id } as const;
  const requests = useQuery(
    trustedDevicesQueryOptions(
      scope,
      (signal) => listTrustedDevices(connection.rpc, signal),
      enabled,
    ),
  );
  const decision = useAccessMutation(
    scope,
    ({ deviceId, choice }: { deviceId: string; choice: "approve" | "deny" }) =>
      decideDeviceApproval(connection.rpc, deviceId, choice),
  );

  const onDecide = (deviceId: string, choice: "approve" | "deny") => {
    if (!decision.isPending) decision.mutate({ deviceId, choice });
  };
  return {
    approvals: (enabled && requests.data?.approvals) || [],
    readAt: requests.dataUpdatedAt,
    pending: decision.isPending,
    failed: decision.isError,
    onDecide,
  };
}
