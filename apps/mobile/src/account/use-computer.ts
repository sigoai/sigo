import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import { useMutation, useQuery } from "@tanstack/react-query";

import { decideApproval, listDevices } from "../environment-api.ts";
import {
  resolveComputerBanner,
  type ComputerConnectionBanner,
} from "../environment/connection-scope.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { useEnvironmentProjection } from "../environment/environment-projection.ts";
import type { ComputerAccess } from "../environment/open-computer.ts";

/** How often a trusted device refreshes pending approval requests (not directory polling). */
const APPROVAL_REQUESTS_REFRESH_MS = 5_000;

export type ComputerState = ComputerAccess | { kind: "loading" } | { kind: "failed" };

export interface ComputerAccessSnapshot {
  readonly state: ComputerState;
  readonly projection: EnvironmentProjectionState | undefined;
  readonly banner: ComputerConnectionBanner | undefined;
  readonly readAt: number;
  readonly recoveries: number;
  readonly reconnecting: boolean;
  readonly retry: () => void;
}

/**
 * Open a computer (SIGO-263):
 * - Trusted devices subscribe to the Companion unified environment projection stream `POST /api/environment/stream` (snapshot + deltas),
 *   eliminating steady-state 5s polling of `/api/terminals`.
 * - When the computer requires approval for new devices, stays on the pending approval view and polls `/api/approval` every 2s while waiting.
 * - Background/foreground transitions (`enabled`) pause/resume the stream to save power, reconnecting on foreground or network recovery (`networkEpoch`).
 * - When device authorization is revoked, immediately stops the stream, clears protected directory data, and enters `refused`.
 */
export function useComputerAccess(
  connection: EnvironmentConnection,
  enabled = true,
  networkEpoch = 0,
): ComputerAccessSnapshot {
  const { state: storeState, retry } = useEnvironmentProjection(connection, enabled, networkEpoch);

  let state: ComputerState = { kind: "loading" };
  if (storeState.phase === "ready" && storeState.projection) {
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
    reconnecting:
      storeState.transport === "reconnecting" || storeState.transport === "relay_disconnected",
    retry,
  };
}

/** Trusted phone: polls pending approval requests on this computer to approve or deny. */
export function useApprovalRequests(connection: EnvironmentConnection, enabled: boolean) {
  const requests = useQuery({
    queryKey: ["approval-requests", connection.id],
    queryFn: ({ signal }) => listDevices(connection, signal),
    select: ({ approvals }) => approvals,
    enabled,
    refetchInterval: enabled ? APPROVAL_REQUESTS_REFRESH_MS : false,
    // Preserve previous requests on fetch failure and retry next interval.
    retry: false,
  });
  const decision = useMutation({
    mutationFn: ({ deviceId, choice }: { deviceId: string; choice: "approve" | "deny" }) =>
      decideApproval(connection, deviceId, choice, AbortSignal.timeout(15_000)),
    // Refetch regardless of outcome: removes resolved requests or syncs with the computer's actual state on failure.
    onSettled: () => requests.refetch(),
  });

  const onDecide = (deviceId: string, choice: "approve" | "deny") => {
    if (!decision.isPending) decision.mutate({ deviceId, choice });
  };
  return {
    approvals: (enabled && requests.data) || [],
    readAt: requests.dataUpdatedAt,
    pending: decision.isPending,
    failed: decision.isError,
    onDecide,
  };
}
