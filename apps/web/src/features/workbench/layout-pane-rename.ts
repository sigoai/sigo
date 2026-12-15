import type { LayoutView } from "@sigo/layout/client";
import {
  applyRenamePane,
  type layoutReceiptSchema,
  type RenamePaneIntent,
  type VersionedLayout,
} from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import {
  replaceEqualDeep,
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { output } from "zod";

import { useWorkbenchStores } from "./workbench-stores.tsx";

export type PaneRenameFailure = { kind: "obsolete" } | { kind: "error"; error: unknown };

interface PendingRename {
  intent: RenamePaneIntent;
  onFailure: (failure: PaneRenameFailure) => void;
}

export interface PaneRenameQueue {
  readonly epoch: object;
  readonly previews: Set<PendingRename>;
  outstanding: number;
  version: number;
  expected?: VersionedLayout | undefined;
  view?: LayoutView | undefined;
  unsubscribe?: (() => void) | undefined;
}

function expectedRename(snapshot: VersionedLayout, intent: RenamePaneIntent) {
  const value = snapshot.value && applyRenamePane(snapshot.value, intent);
  return value && value !== snapshot.value ? { version: snapshot.version + 1, value } : undefined;
}

function projectRenames(base: LayoutView, previews: ReadonlySet<PendingRename>) {
  let value = base.value;
  for (const { intent } of previews) {
    if (value) value = applyRenamePane(value, intent) ?? value;
  }
  return value === base.value ? undefined : { ...base, value };
}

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
  const { attachments, layoutInteractionStore } = useWorkbenchStores();
  const cache = useQueryClient();
  const key = JSON.stringify(queryKey);
  const prediction = useStore(
    layoutInteractionStore,
    ({ paneRenameQueues }) => paneRenameQueues.get(key)?.view,
  );

  function update(queue: PaneRenameQueue, base: LayoutView) {
    queue.view = projectRenames(base, queue.previews);
    layoutInteractionStore.setState(({ paneRenameQueues }) => ({
      paneRenameQueues: new Map(paneRenameQueues).set(key, queue),
    }));
  }

  function startQueue(base: LayoutView): PaneRenameQueue {
    const queryCache = cache.getQueryCache();
    const query = queryCache.find({ queryKey, exact: true });
    const queue: PaneRenameQueue = {
      epoch: attachments.epoch,
      previews: new Set(),
      outstanding: 0,
      version: base.version,
    };
    queue.unsubscribe = queryCache.subscribe((event) => {
      if (event.type !== "updated" || event.query !== query || queue.epoch !== attachments.epoch)
        return;
      const snapshot = cache.getQueryData<LayoutView>(queryKey);
      if (!snapshot || snapshot.version <= queue.version) return;
      queue.version = snapshot.version;
      const expected = queue.expected;
      // Watch can report our write before its receipt. Only the full expected CAS result
      // acknowledges that write. Any other newer document supersedes existing previews.
      if (
        snapshot.version !== expected?.version ||
        replaceEqualDeep(expected.value, snapshot.value) !== expected.value
      ) {
        queue.previews.clear();
      }
      update(queue, snapshot);
    });
    return queue;
  }

  const mutation = useMutation({
    // One in-flight write per core keeps the persisted names in submission order.
    scope: { id: `pane-rename:${key}` },
    mutationFn: ({ rename, queue }: { rename: PendingRename; queue: PaneRenameQueue }) => {
      const current = cache.getQueryData<LayoutView>(queryKey);
      if (!current || queue.epoch !== attachments.epoch) throw unavailable();
      queue.expected = expectedRename(current, rename.intent);
      return send(rename.intent, current.version, (snapshot) => {
        if (queue.epoch !== attachments.epoch) throw unavailable();
        publish(snapshot);
        queue.expected = expectedRename(snapshot, rename.intent);
      });
    },
    onSettled: (receipt, error, { rename, queue }) => {
      if (queue.epoch !== attachments.epoch) return;
      if (receipt) publish(receipt.snapshot);
      queue.expected = undefined;
      queue.previews.delete(rename);
      queue.outstanding -= 1;
      const current = cache.getQueryData<LayoutView>(queryKey);
      if (queue.outstanding === 0) {
        queue.unsubscribe?.();
        const paneRenameQueues = new Map(layoutInteractionStore.getState().paneRenameQueues);
        paneRenameQueues.delete(key);
        layoutInteractionStore.setState({ paneRenameQueues });
      } else if (current) {
        update(queue, current);
      }
      if (receipt?.obsolete) rename.onFailure({ kind: "obsolete" });
      else if (error) rename.onFailure({ kind: "error", error });
      void cache.invalidateQueries({ queryKey });
    },
  });

  function rename(intent: RenamePaneIntent, onFailure: PendingRename["onFailure"]) {
    const base = cache.getQueryData<LayoutView>(queryKey);
    if (!base) return false;
    const queue = layoutInteractionStore.getState().paneRenameQueues.get(key) ?? startQueue(base);
    const pending = { intent, onFailure };
    queue.previews.add(pending);
    queue.outstanding += 1;
    update(queue, base);
    mutation.mutate({ rename: pending, queue });
  }

  return { prediction, rename };
}
