import { parseLayoutView, type LayoutView } from "@sigo/layout/client";
import {
  layoutReceiptSchema,
  layoutSnapshotSchema,
  type LayoutIntent,
  type LayoutSnapshot,
  type MovePaneIntent,
} from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";

import {
  workbenchProof,
  type EnvironmentClient,
  type WorkbenchProof,
} from "../environment/environment-api.ts";
import { isLayoutPushLive, layoutKey } from "./layout-keys.ts";
import {
  beginMovePanePrediction,
  classifyMovePaneError,
  mergeLayoutView,
  clearMovePrediction,
  reportMoveError,
  reportMoveRollback,
  useMovePaneUnsupported,
  type MovePaneOptions,
  type MovePaneOutcome,
  type MovePaneRollbackReason,
  type MovePaneTracker,
} from "./layout-prediction.ts";
import { useLayoutLive, useLayoutLiveBatch, useLayoutPushAvailable } from "./layout-watch.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";

export {
  mergeLayoutView,
  parseLayoutView,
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

/** Fallback layout poll while push is down or unsupported. */
export const LAYOUT_POLL_MS = 5000;
/** Poll while push is live: repository projections only. */
export const LAYOUT_PUSH_POLL_MS = 30_000;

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
  const key = layoutKey(client, coreId);
  return queryOptions({
    queryKey: key,
    enabled: Boolean(client && coreId && !client.access?.signal.aborted) && enabled,
    retry: false,
    // While push is live the poll only refreshes repository projections (branch, behind count), so it slows down: each poll costs
    // a proof, a Companion core lookup, and a full layout parse (SIGO-524 follow-up C6).
    refetchInterval: () =>
      enabled ? (isLayoutPushLive(key) ? LAYOUT_PUSH_POLL_MS : LAYOUT_POLL_MS) : false,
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
    // A polling response may arrive after a newer push snapshot.
    structuralSharing: (current, next) =>
      mergeLayoutView(current as LayoutView | undefined, next as LayoutView),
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
  tracker?: MovePaneTracker;
  epoch?: object;
};

/** Layout read and edit for one core on a computer; does not query when `computer` is undefined or coreId is empty. */
export function useLayout(computer: EnvironmentClient | undefined, coreId: string, enabled = true) {
  const stores = useWorkbenchStores();
  const client = useQueryClient();
  const query = layoutQuery(computer, coreId, enabled);
  const { queryKey } = query;
  const authoritative = useQuery(query);
  const key = JSON.stringify(queryKey);
  const prediction = useStore(
    stores.layoutInteractionStore,
    ({ movePredictions }) => movePredictions.get(key)?.prediction,
  );

  function publish(snapshot: LayoutSnapshot) {
    if (computer?.access?.signal.aborted) return;
    // Write receipt carries layout only; keep repository projections from the previous read until the next refresh.
    client.setQueryData<LayoutView>(queryKey, (current) => mergeLayoutView(current, snapshot));
  }

  const edit = useMutation({
    mutationKey: queryKey,
    onMutate: (variables: EditVariables) => {
      variables.epoch ??= stores.attachments.epoch;
    },
    mutationFn: async (variables: EditVariables) => {
      const { intent, version, preview } = variables;
      if (computer?.access?.signal.aborted || variables.epoch !== stores.attachments.epoch)
        throw new LayoutWriteUnsent();
      return sendLayoutEdit(computer, coreId, version, intent, async (snapshot) => {
        if (computer?.access?.signal.aborted || variables.epoch !== stores.attachments.epoch)
          throw new LayoutWriteUnsent();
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
        const { tracker } = variables;
        if (tracker) tracker.latestAuthoritative = snapshot;
      });
    },
    onSuccess: async (receipt, variables) => {
      if (computer?.access?.signal.aborted || variables.epoch !== stores.attachments.epoch) return;
      const { tracker } = variables;
      if (tracker && receipt.obsolete) {
        reportMoveRollback(stores, key, tracker, "obsolete", receipt.snapshot);
      }
      await client.cancelQueries({ queryKey });
      if (computer?.access?.signal.aborted || variables.epoch !== stores.attachments.epoch) return;
      tracker?.unsubscribe?.();
      publish(receipt.snapshot);
      if (tracker) clearMovePrediction(stores, key, tracker);
    },
    onError: (error, variables) => {
      if (computer?.access?.signal.aborted || variables.epoch !== stores.attachments.epoch) return;
      const { tracker } = variables;
      if (!tracker) return;
      const current = client.getQueryData<LayoutView>(queryKey);
      reportMoveError(stores, key, tracker, error, computer?.target.environmentId, current);
      tracker.unsubscribe?.();
      if (tracker.latestAuthoritative) publish(tracker.latestAuthoritative);
      clearMovePrediction(stores, key, tracker);
    },
    onSettled: (_data, _error, variables) => {
      if (!computer?.access?.signal.aborted && variables.epoch === stores.attachments.epoch)
        void client.invalidateQueries({ queryKey });
    },
  });

  /**
   * Applies a `move-pane` intent locally in this Workbench before the server responds,
   * then reconciles with the authoritative snapshot or rolls back on `obsolete` / rejection (ADR-0020 Addendum).
   */
  async function movePane(
    intent: MovePaneIntent,
    options?: MovePaneOptions,
  ): Promise<MovePaneOutcome> {
    const version =
      client.getQueryData<LayoutView>(queryKey)?.version ?? authoritative.data?.version;
    if (version === undefined) {
      return {
        kind: "error",
        rolledBack: false,
        error: new LayoutWriteUnsent("Layout is not loaded yet."),
      };
    }
    const tracker = beginMovePanePrediction(stores, client, queryKey, key, intent, options ?? {});
    const variables: EditVariables = { version, intent, tracker, epoch: tracker.epoch };
    try {
      const receipt = await edit.mutateAsync(variables);
      if (receipt.obsolete) {
        return {
          kind: "obsolete",
          snapshot: receipt.snapshot,
          rolledBack: tracker?.rolledBack ?? false,
        };
      }
      return { kind: "settled", snapshot: receipt.snapshot };
    } catch (error) {
      return classifyMovePaneError(error, tracker);
    }
  }

  /** Re-read immediately when layout was modified directly by the environment (e.g. pane replaced with a new terminal after rerun), without waiting for the next poll. */
  function refresh() {
    void client.invalidateQueries({ queryKey });
  }

  const layout = prediction ? { ...authoritative, data: prediction } : authoritative;
  return { layout, edit, movePane, refresh };
}
