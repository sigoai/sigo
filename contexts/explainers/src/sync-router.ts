import { implement, type Router } from "@orpc/server";
import { HibernationEventIterator } from "@orpc/server/hibernation";
import type { SyncEvent } from "@sigo/sync-client";
import type { SyncPullResult } from "@sigo/sync-store";

import { EXPLAINER_COLLECTION } from "./contract.ts";
import { explainerSyncContract, type ExplainerSyncContract } from "./sync-contract.ts";

export type ExplainerSyncContext = {
  subscribe(streamId: string, sinceSeq: number): void;
};

const os = implement(explainerSyncContract).$context<ExplainerSyncContext>();

export const explainerSyncRouter: Router<ExplainerSyncContract, ExplainerSyncContext> = os.router({
  // The client validates received events. Using an iterator type keeps the hibernation iterator intact.
  sync: os.sync.handler(
    ({ input, context }) =>
      new HibernationEventIterator<SyncEvent>((id) => context.subscribe(id, input.sinceSeq)),
  ),
});

const CHUNK_SIZE = 1000;
export function* explainerInitialSyncEvents(initial: SyncPullResult): Generator<SyncEvent> {
  if (initial.mode === "snapshot") {
    const totalCount = initial.collections.reduce((total, { items }) => total + items.length, 0);
    yield { type: "snapshot_start", seq: initial.seq, scopeKey: EXPLAINER_COLLECTION, totalCount };
    for (const { collection, items } of initial.collections) {
      for (let offset = 0; offset < items.length; offset += CHUNK_SIZE) {
        yield {
          type: "snapshot_chunk",
          collection,
          items: items.slice(offset, offset + CHUNK_SIZE),
        };
      }
    }
    yield { type: "snapshot_end", seq: initial.seq };
  } else {
    for (const change of initial.changes) yield { type: "delta", change };
  }
  yield { type: "caught_up", seq: initial.seq, scopeKey: EXPLAINER_COLLECTION };
}
