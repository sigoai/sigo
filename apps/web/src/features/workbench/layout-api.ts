import { DOMAIN_CODES, EnvironmentRequestUnsent } from "@sigo/daemon-protocol";
import {
  applyLayoutEdit,
  LayoutEditRefused,
  LayoutEditUnconfirmed,
  parseLayoutView,
  readLayout,
  type LayoutReceipt,
  type LayoutView,
} from "@sigo/layout/client";
import {
  layoutReceiptSchema,
  type LayoutIntent,
  type MovePaneIntent,
  type VersionedLayout,
} from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { type EnvironmentClient } from "../environment/environment-api.ts";
import { layoutKey } from "./layout-keys.ts";
import { usePaneRenameEdit } from "./layout-pane-rename.ts";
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

export class LayoutIntentUnsupported extends Error {
  constructor() {
    super("Layout intent unsupported.");
    this.name = "LayoutIntentUnsupported";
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
  const reason = error instanceof LayoutEditRefused ? error.reason : undefined;
  if (reason === "invalid") return { message: copy.unsupported, outcomeUnknown: false };
  if (reason === "denied") {
    return {
      message: "This computer does not allow this device to create terminals.",
      outcomeUnknown: false,
    };
  }
  return { message: copy.fallback, outcomeUnknown: false };
}

/**
 * Layout query for one core on a computer; the sidebar aggregates multiple cores per computer and shares the same cache via useQueries across computers.
 * Do not query before a computer or core is selected (no placement in modal) to avoid hitting the environment with an empty coreId.
 * The live topic refreshes existing layouts and repository projections, including after reconnect.
 */
export function layoutQuery(
  client: EnvironmentClient | undefined,
  coreId: string,
  /** False when computer is offline, awaiting approval, or machine target is disconnected: pause reads and re-enable on recovery (SIGO-195 review A5). */
  enabled = true,
) {
  return queryOptions({
    queryKey: layoutKey(client, coreId),
    enabled: Boolean(client && coreId && !client.access?.signal.aborted) && enabled,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("Missing computer.");
      return readLayout(client.rpc, coreId, signal);
    },
    // A snapshot request may finish after a newer live update.
    structuralSharing: (current, next) =>
      mergeLayoutView(current as LayoutView | undefined, next as LayoutView),
  });
}

export async function sendLayoutEdit(
  computer: EnvironmentClient | undefined,
  coreId: string,
  version: number,
  intent: LayoutIntent,
  onConflict?: (snapshot: VersionedLayout) => Promise<void> | void,
): Promise<LayoutReceipt> {
  if (!computer)
    throw new LayoutWriteUnsent("Not connected to the target computer; request was not sent.");
  try {
    return await applyLayoutEdit(computer.rpc, { coreId, version, intent }, onConflict);
  } catch (error) {
    if (error instanceof EnvironmentRequestUnsent) throw new LayoutWriteUnsent(undefined, error);
    if (error instanceof LayoutEditUnconfirmed) throw new LayoutWriteOutcomeUnknown();
    if (
      (intent.kind === "rename-pane" || intent.kind === "restore-closed") &&
      error instanceof LayoutEditRefused &&
      error.code === DOMAIN_CODES.UNSUPPORTED_INTENT
    )
      throw new LayoutIntentUnsupported();
    throw error;
  }
}

/** Sends a single layout edit intent with proof and CAS version retry, returning the updated layout receipt. */
export async function editLayout(
  computer: EnvironmentClient | undefined,
  coreId: string,
  version: number,
  intent: LayoutIntent,
): Promise<VersionedLayout> {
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

  function publish(snapshot: VersionedLayout) {
    if (computer?.access?.signal.aborted) return;
    // Write receipt carries layout only; keep repository projections from the previous read until the next refresh.
    client.setQueryData<LayoutView>(queryKey, (current) => mergeLayoutView(current, snapshot));
  }

  const paneRename = usePaneRenameEdit({
    queryKey,
    publish,
    unavailable: () => new LayoutWriteUnsent(),
    send: (intent, version, onConflict) => {
      if (computer?.access?.signal.aborted) throw new LayoutWriteUnsent();
      return sendLayoutEdit(computer, coreId, version, intent, onConflict);
    },
  });

  const edit = useMutation({
    mutationKey: queryKey,
    onMutate: (variables: EditVariables) => {
      variables.epoch ??= stores.attachments.epoch;
    },
    mutationFn: async (variables: EditVariables) => {
      const { intent, version, preview } = variables;
      if (computer?.access?.signal.aborted || variables.epoch !== stores.attachments.epoch)
        throw new LayoutWriteUnsent();
      const sent = sendLayoutEdit(computer, coreId, version, intent, async (snapshot) => {
        if (computer?.access?.signal.aborted || variables.epoch !== stores.attachments.epoch)
          throw new LayoutWriteUnsent();
        if (preview) {
          await client.cancelQueries({ queryKey });
          publish(snapshot);
          throw new LayoutPreviewChanged();
        }
        if (
          (intent.kind === "close-pane" || intent.kind === "close-tab") &&
          (intent.disposition === "end" || intent.disposition === "end-if-idle")
        ) {
          await client.cancelQueries({ queryKey });
          publish(snapshot);
          throw new EndTargetChanged();
        }
        const { tracker } = variables;
        if (tracker) tracker.latestAuthoritative = snapshot;
      });
      if (intent.kind !== "close-pane" || intent.disposition !== "end-if-idle") return sent;
      return sent.catch((error: unknown) => {
        // An older Sigo rejects `end-if-idle` without changing anything, so the user confirms instead.
        const current = client.getQueryData<LayoutView>(queryKey);
        if (!current || !(error instanceof LayoutEditRefused) || error.reason !== "invalid")
          throw error;
        return layoutReceiptSchema.parse({
          snapshot: { version: current.version, value: current.value },
          obsolete: false,
          needsConfirmation: true,
        });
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

  // Any newer authoritative snapshot replaces the predicted document without rebasing it.
  const renameView = paneRename.prediction;
  const view =
    renameView && renameView.version === authoritative.data?.version ? renameView : prediction;
  const layout = view ? { ...authoritative, data: view } : authoritative;
  return { layout, edit, movePane, renamePane: paneRename.rename, refresh };
}
