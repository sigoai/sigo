import { parseLayoutView, type LayoutView } from "@sigo/layout/client";
import {
  layoutReceiptSchema,
  layoutSnapshotSchema,
  type LayoutIntent,
  type LayoutNode,
  type LayoutSnapshot,
  type MovePaneIntent,
} from "@sigo/layout/contract";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";

import {
  workbenchProof,
  type EnvironmentClient,
  type WorkbenchProof,
} from "../environment/environment-api.ts";
import {
  applyObsoleteMovePaneReceipt,
  beginMovePanePrediction,
  classifyMovePaneError,
  isMovePaneUnsupported,
  markMovePaneUnsupported,
  mergeIncomingLayoutView,
  mergeLayoutView,
  resetMovePaneUnsupportedForTests,
  rollbackMovePanePrediction,
  settleActivePrediction,
  useMovePaneUnsupported,
  type MovePaneOptions,
  type MovePaneOutcome,
  type MovePaneRollbackReason,
  type MovePaneTracker,
} from "./layout-prediction.ts";
import { useLayoutLive, useLayoutLiveBatch, useLayoutPushAvailable } from "./layout-watch.ts";

export {
  isMovePaneUnsupported,
  markMovePaneUnsupported,
  mergeLayoutView,
  parseLayoutView,
  resetMovePaneUnsupportedForTests,
  useLayoutLive,
  useLayoutLiveBatch,
  useLayoutPushAvailable,
  useMovePaneUnsupported,
  type LayoutView,
  type MovePaneOptions,
  type MovePaneOutcome,
  type MovePaneRollbackReason,
};

/** End target may have changed; must display the new layout and require user reconfirmation. */
export class EndTargetChanged extends Error {
  constructor() {
    super("Layout changed. Select the terminal again and confirm ending it.");
    this.name = "EndTargetChanged";
  }
}

/** Preview version is stale; the old draft cannot be applied to the new layout. */
export class LayoutPreviewChanged extends Error {
  constructor() {
    super("Layout changed. Start the adjustment again.");
    this.name = "LayoutPreviewChanged";
  }
}

/** Write operation sent but receipt lost: never auto-replay; callers reconcile via directory and layout. */
export class LayoutWriteOutcomeUnknown extends Error {
  readonly outcomeUnknown = true;
  constructor(
    message = "Operation outcome unknown. Checking the shared directory; do not submit again.",
  ) {
    super(message);
    this.name = "LayoutWriteOutcomeUnknown";
  }
}

/** Write operation cancelled or failed before sending: distinct from rejection and unknown outcome. */
export class LayoutWriteUnsent extends Error {
  readonly unsent = true;
  constructor(
    message = "Request was not sent. Check your connection and try again.",
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "LayoutWriteUnsent";
  }
}

const DIRECT_CREATE_ERROR_COPY = {
  split: {
    outcomeUnknown:
      "Split outcome unknown. Check the shared directory and current layout before splitting again.",
    unsent: "Split request was not sent. Check your connection and try again.",
    unsupported: "This computer's Sigo version does not support direct splitting.",
    fallback: "Could not confirm whether the split succeeded. Check the current layout.",
  },
  tab: {
    outcomeUnknown:
      "New tab outcome unknown. Check the shared directory and current layout before creating another tab.",
    unsent: "New tab request was not sent. Check your connection and try again.",
    unsupported: "This computer's Sigo version does not support direct new tabs.",
    fallback: "Could not confirm whether the tab was created. Check the current layout.",
  },
} as const;

/** User-facing error text for direct terminal creation (direct split or direct new tab). */
export function directCreateErrorMessage(
  kind: "split" | "tab",
  error: unknown,
): { message: string; outcomeUnknown: boolean } {
  const copy = DIRECT_CREATE_ERROR_COPY[kind];
  if (error instanceof LayoutWriteOutcomeUnknown) {
    return { message: copy.outcomeUnknown, outcomeUnknown: true };
  }
  if (error instanceof LayoutWriteUnsent) {
    return { message: copy.unsent, outcomeUnknown: false };
  }
  const status = error instanceof HTTPError ? error.response.status : undefined;
  if (status === 400) return { message: copy.unsupported, outcomeUnknown: false };
  if (status === 403) {
    return {
      message: "This computer does not allow this device to create terminals.",
      outcomeUnknown: false,
    };
  }
  return { message: copy.fallback, outcomeUnknown: false };
}

async function isServerOutcomeUnknown(error: HTTPError): Promise<boolean> {
  if (error.response.status === 504 || error.response.status === 502) return true;
  const body: unknown = await error.response
    .clone()
    .json()
    .catch(() => undefined);
  if (typeof body !== "object" || body === null) return false;
  if ("outcomeUnknown" in body && body.outcomeUnknown === true) return true;
  return "error" in body && body.error === "outcome_unknown";
}

/**
 * Layout query for one core on a computer; the sidebar aggregates multiple cores per computer and shares the same cache via useQueries across computers.
 * Do not query before a computer or core is selected (no placement in modal) to avoid hitting the environment with an empty coreId.
 * External changes are written immediately by `useLayoutLive` push; polling here is only a fallback when push breaks (older environments, during reconnect),
 * and also refreshes time-varying repository projections (branch, behind count).
 */
export function layoutQuery(
  client: EnvironmentClient | undefined,
  coreId: string,
  /** False when computer is offline, awaiting approval, or machine target is disconnected: skip polling and re-enable on recovery (SIGO-195 review A5). */
  enabled = true,
) {
  return queryOptions({
    queryKey: ["layout", client?.target.environmentId ?? "", coreId],
    enabled: Boolean(client && coreId) && enabled,
    retry: false,
    refetchInterval: enabled ? 5000 : false,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("Missing computer.");
      const { proof, lease } = await workbenchProof(client, "layout-read", signal);
      const reply = await lease.api
        .post("/api/layout", {
          json: { ...proof, coreId },
          signal,
        })
        .json();
      return parseLayoutView(reply);
    },
    // Polling response may arrive after push or during an in-flight move-pane prediction: stale snapshots must not overwrite newer or predicted views.
    structuralSharing: (current, next) =>
      mergeIncomingLayoutView(current as LayoutView | undefined, next as LayoutView),
  });
}

async function sendLayoutEdit(
  computer: EnvironmentClient | undefined,
  coreId: string,
  version: number,
  intent: LayoutIntent,
  onConflict?: (snapshot: LayoutSnapshot) => Promise<void> | void,
) {
  let expected = version;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!computer) {
      throw new LayoutWriteUnsent("Not connected to the target computer; request was not sent.");
    }
    let proved: WorkbenchProof;
    try {
      proved = await workbenchProof(computer, "layout-edit");
    } catch (error) {
      if (error instanceof HTTPError) throw error;
      throw new LayoutWriteUnsent(
        "Request was not sent. Check your connection and try again.",
        error,
      );
    }
    try {
      const reply = await proved.lease.api
        .post("/api/layout/edit", {
          json: { ...proved.proof, coreId, version: expected, intent },
        })
        .json();
      return layoutReceiptSchema.parse(reply);
    } catch (error) {
      if (error instanceof HTTPError) {
        if (error.response.status === 409) {
          const snapshot = layoutSnapshotSchema.parse(await error.response.json());
          await onConflict?.(snapshot);
          expected = snapshot.version;
          continue;
        }
        if (await isServerOutcomeUnknown(error)) throw new LayoutWriteOutcomeUnknown();
        throw error;
      }
      // Request was sent but no HTTP receipt arrived (disconnect, timeout, connection reset): classify as outcome unknown, never auto-replay.
      throw new LayoutWriteOutcomeUnknown();
    }
  }
  throw new Error("Layout kept changing.");
}

/** Sends a single layout edit intent with proof and CAS version retry, returning the updated layout receipt. */
export async function editLayout(
  computer: EnvironmentClient | undefined,
  coreId: string,
  version: number,
  intent: LayoutIntent,
): Promise<LayoutSnapshot> {
  return (await sendLayoutEdit(computer, coreId, version, intent)).snapshot;
}

type EditVariables = {
  intent: LayoutIntent;
  version: number;
  preview?: true;
  onBeforePredict?: (predictedRoot: LayoutNode) => void;
  onBeforeRollback?: (reason: MovePaneRollbackReason, rollbackRoot: LayoutNode | undefined) => void;
};

const moveTrackers = new WeakMap<EditVariables, MovePaneTracker>();

/** Layout read and edit for one core on a computer; does not query when `computer` is undefined or coreId is empty. */
export function useLayout(computer: EnvironmentClient | undefined, coreId: string, enabled = true) {
  const client = useQueryClient();
  const query = layoutQuery(computer, coreId, enabled);
  const { queryKey } = query;
  const layout = useQuery(query);

  function publish(snapshot: LayoutSnapshot) {
    // Write receipt carries layout only; keep repository projections from the previous read until the next refresh.
    client.setQueryData<LayoutView>(queryKey, (current) => mergeLayoutView(current, snapshot));
  }

  const edit = useMutation({
    onMutate: (variables: EditVariables) => {
      if (variables.intent.kind !== "move-pane") return;
      const tracker = beginMovePanePrediction(client, queryKey, variables.intent, {
        ...(variables.onBeforePredict && { onBeforePredict: variables.onBeforePredict }),
        ...(variables.onBeforeRollback && { onBeforeRollback: variables.onBeforeRollback }),
      });
      moveTrackers.set(variables, tracker);
    },
    mutationFn: async (variables: EditVariables) => {
      const { intent, version, preview } = variables;
      return sendLayoutEdit(computer, coreId, version, intent, async (snapshot) => {
        if (preview) {
          await client.cancelQueries({ queryKey });
          publish(snapshot);
          throw new LayoutPreviewChanged();
        }
        if (
          (intent.kind === "close-pane" || intent.kind === "close-tab") &&
          intent.disposition === "end"
        ) {
          await client.cancelQueries({ queryKey });
          publish(snapshot);
          throw new EndTargetChanged();
        }
        const tracker = moveTrackers.get(variables);
        if (tracker) tracker.latestAuthoritative = snapshot;
      });
    },
    onSuccess: async (receipt, variables) => {
      const tracker = moveTrackers.get(variables);
      settleActivePrediction(tracker?.prediction);
      if (tracker && receipt.obsolete && variables.intent.kind === "move-pane") {
        applyObsoleteMovePaneReceipt(client, queryKey, tracker, receipt.snapshot, publish);
        return;
      }
      await client.cancelQueries({ queryKey });
      publish(receipt.snapshot);
    },
    onError: (error, variables) => {
      const tracker = moveTrackers.get(variables);
      settleActivePrediction(tracker?.prediction);
      if (!tracker || variables.intent.kind !== "move-pane") return;
      rollbackMovePanePrediction(client, queryKey, tracker, error, computer?.target.environmentId);
    },
    onSettled: (_data, _error, variables) => {
      settleActivePrediction(moveTrackers.get(variables)?.prediction);
      void client.invalidateQueries({ queryKey });
    },
  });

  /**
   * Applies a `move-pane` intent locally into the layout cache before the server responds,
   * then reconciles with the authoritative snapshot or rolls back on `obsolete` / rejection (ADR-0020 Addendum).
   */
  async function movePane(
    intent: MovePaneIntent,
    options?: MovePaneOptions,
  ): Promise<MovePaneOutcome> {
    const version = client.getQueryData<LayoutView>(queryKey)?.version ?? layout.data?.version;
    if (version === undefined) {
      return {
        kind: "error",
        rolledBack: false,
        error: new LayoutWriteUnsent("Layout is not loaded yet."),
      };
    }
    const variables: EditVariables = {
      version,
      intent,
      ...(options?.onBeforePredict && { onBeforePredict: options.onBeforePredict }),
      ...(options?.onBeforeRollback && { onBeforeRollback: options.onBeforeRollback }),
    };
    try {
      const receipt = await edit.mutateAsync(variables);
      const tracker = moveTrackers.get(variables);
      if (receipt.obsolete) {
        return {
          kind: "obsolete",
          snapshot: receipt.snapshot,
          rolledBack: tracker?.rolledBack ?? false,
        };
      }
      return { kind: "settled", snapshot: receipt.snapshot };
    } catch (error) {
      return classifyMovePaneError(error, moveTrackers.get(variables));
    }
  }

  /** Re-read immediately when layout was modified directly by the environment (e.g. pane replaced with a new terminal after rerun), without waiting for the next poll. */
  function refresh() {
    void client.invalidateQueries({ queryKey });
  }

  return { layout, edit, movePane, refresh };
}
