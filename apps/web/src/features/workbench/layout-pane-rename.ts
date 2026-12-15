import type { LayoutView } from "@sigo/layout/client";
import {
  applyRenamePane,
  type layoutReceiptSchema,
  type RenamePaneIntent,
  type VersionedLayout,
} from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type { output } from "zod";

import { useWorkbenchStores } from "./workbench-stores.tsx";

export interface PaneRenamePrediction {
  readonly view: LayoutView;
  readonly epoch: object;
}

export type PaneRenameFailure = { kind: "obsolete" } | { kind: "error"; error: unknown };

export function usePaneRenameEdit({
  queryKey,
  publish,
  unavailable,
  send,
}: {
  queryKey: QueryKey;
  publish: (snapshot: VersionedLayout) => void;
  unavailable: () => Error;
  send: (
    intent: RenamePaneIntent,
    version: number,
    onConflict: (snapshot: VersionedLayout) => void,
  ) => Promise<output<typeof layoutReceiptSchema>>;
}) {
  const stores = useWorkbenchStores();
  const { attachments, layoutInteractionStore } = stores;
  const cache = useQueryClient();
  const key = JSON.stringify(queryKey);
  const prediction = useStore(
    layoutInteractionStore,
    ({ paneRenamePredictions }) => paneRenamePredictions.get(key)?.view,
  );

  type Rename = {
    intent: RenamePaneIntent;
    prediction: PaneRenamePrediction;
    onFailure: (failure: PaneRenameFailure) => void;
  };
  const mutation = useMutation({
    // Serialize renames for this core so an earlier edit cannot commit after a later submission.
    scope: { id: `pane-rename:${key}` },
    mutationFn: ({ intent, prediction }: Rename) => {
      const current = cache.getQueryData<LayoutView>(queryKey);
      if (!current || prediction.epoch !== attachments.epoch) throw unavailable();
      return send(intent, current.version, (snapshot) => {
        if (prediction.epoch !== attachments.epoch) throw unavailable();
        publish(snapshot);
      });
    },
    onSettled: (receipt, error, rename) => {
      if (rename.prediction.epoch !== attachments.epoch) return;
      if (receipt) publish(receipt.snapshot);
      const current = layoutInteractionStore.getState().paneRenamePredictions;
      if (current.get(key) === rename.prediction) {
        const next = new Map(current);
        next.delete(key);
        layoutInteractionStore.setState({ paneRenamePredictions: next });
        if (receipt?.obsolete) rename.onFailure({ kind: "obsolete" });
        else if (error) rename.onFailure({ kind: "error", error });
      }
      void cache.invalidateQueries({ queryKey });
    },
  });

  function rename(intent: RenamePaneIntent, onFailure: Rename["onFailure"]) {
    const base = cache.getQueryData<LayoutView>(queryKey);
    if (!base) return false;
    const value = base.value && applyRenamePane(base.value, intent);
    const prediction = {
      view: value ? { ...base, value } : base,
      epoch: attachments.epoch,
    };
    layoutInteractionStore.setState(({ paneRenamePredictions }) => ({
      paneRenamePredictions: new Map(paneRenamePredictions).set(key, prediction),
    }));
    mutation.mutate({ intent, prediction, onFailure });
  }

  return { prediction, rename };
}
