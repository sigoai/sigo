import {
  layoutReceiptSchema,
  versionedLayoutSchema,
  type VersionedLayout,
} from "@sigo/layout/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { useEffect, useRef, useState } from "react";

import { workbenchProof, type EnvironmentClient } from "../environment/environment-api.ts";
import { mergeLayoutView, type LayoutView } from "./layout-api.ts";
import { layoutKey } from "./layout-keys.ts";

// Write sidebar Space order grouped by checkout back to the shared layout (SIGO-198, ADR-0022): Herdr App converges to the same order via space.move,
// while Sigo writes the full order once (reorder-spaces). Write only when document order differs from grouped order, and never retry the same version back-to-back
// to avoid ping-ponging between clients; after transient failures (offline, stale session), back off briefly and retry the same version (SIGO-198 review J2).

export interface SpaceOrderTarget {
  coreId: string;
  /** Document version when this layout was read. */
  version: number;
  /** Current Space order in the document. */
  current: readonly string[];
  /** Target order after grouping. */
  order: readonly string[];
  /** All Space locations are known: skip writing on this frame when unknown to avoid rewriting shared order from an incomplete grouping. */
  complete: boolean;
  /** Computer and Machine target are online: do not send writeback while unreachable; status/machine.state recovery retriggers it (SIGO-195 review A6). */
  reachable: boolean;
}

/** Delay before retrying the same version after failure: long enough not to hammer offline Environments, fast enough to catch reconnection. */
const RETRY_MS = 2000;
/** Max retries per version: avoid infinite 2s loops on persistent 5xx/429 responses (SIGO-195 review A6). */
const MAX_RETRIES = 5;
/** Non-retryable request failures: 401/403/404/400 are permanent version/permission errors, so mark the version abandoned. */
function permanentFailure(error: unknown): boolean {
  return (
    error instanceof HTTPError &&
    error.response.status >= 400 &&
    error.response.status < 500 &&
    error.response.status !== 408 &&
    error.response.status !== 429
  );
}

function orderKey(order: readonly string[]): string {
  return order.join("\u0000");
}

function sameOrder(current: readonly string[], order: readonly string[]): boolean {
  return current.length === order.length && current.every((id, index) => id === order[index]);
}

/**
 * Observe each core's layout: when document order differs from grouped order and this target grouped order has not been written yet, write the full order once.
 * Keying `tried` by target grouped order (without document version) prevents infinite cross-client ping-pong if another client (e.g. Herdr.app) reverts to a different order on newer versions;
 * adding/removing a Project or changing a Project's repository grouping changes `target.order`, triggering a fresh single writeback.
 * On 409 conflict, replay the same order against the latest snapshot; if another client just added/removed a Space, the server rejects as obsolete and we wait for the next read.
 * On transient failure, clear the "tried" record and back off so coming back online writes without waiting for an order change.
 */
export function useSpaceOrdering(
  client: EnvironmentClient | undefined,
  targets: readonly SpaceOrderTarget[],
) {
  const queryClient = useQueryClient();
  /** coreId -> already-attempted target grouped `order`; prevents back-to-back resends and cross-version ping-pong with other clients. */
  const tried = useRef(new Map<string, string>());
  /** coreId -> earliest timestamp for next retry (failure backoff). */
  const retryAt = useRef(new Map<string, number>());
  /** coreId -> failure count for the current target `order`; resets when target `order` changes. */
  const retries = useRef(new Map<string, { key: string; attempts: number }>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  const { mutate } = useMutation({
    mutationFn: async ({
      coreId,
      version,
      order,
    }: {
      coreId: string;
      version: number;
      order: readonly string[];
    }) => {
      if (!client) throw new Error("Missing computer.");
      let expected = version;
      for (let attempt = 0; attempt < 5; attempt++) {
        const { proof, lease } = await workbenchProof(client, "layout-edit");
        try {
          const reply = await lease.api
            .post("/api/layout/edit", {
              json: {
                ...proof,
                coreId,
                version: expected,
                intent: { kind: "reorder-spaces", order },
              },
            })
            .json();
          return { coreId, receipt: layoutReceiptSchema.parse(reply) };
        } catch (error) {
          if (!(error instanceof HTTPError) || error.response.status !== 409) throw error;
          const snapshot: VersionedLayout = versionedLayoutSchema.parse(
            await error.response.json(),
          );
          expected = snapshot.version;
        }
      }
      throw new Error("Layout kept changing.");
    },
    onSuccess: ({ coreId, receipt }) => {
      retryAt.current.delete(coreId);
      retries.current.delete(coreId);
      if (client?.access?.signal.aborted) return;
      queryClient.setQueryData<LayoutView>(layoutKey(client, coreId), (current) =>
        mergeLayoutView(current, receipt.snapshot),
      );
    },
    onError: (error, { coreId, order }) => {
      if (client?.access?.signal.aborted) return;
      const key = orderKey(order);
      // Permanent 4xx (401/403, unsupported_intent, etc.) will not change on retry: mark this target order abandoned until target order changes.
      if (permanentFailure(error)) {
        tried.current.set(coreId, key);
        retries.current.delete(coreId);
        retryAt.current.delete(coreId);
        return;
      }
      const previous = retries.current.get(coreId);
      const attempts = (previous?.key === key ? previous.attempts : 0) + 1;
      if (attempts >= MAX_RETRIES) {
        tried.current.set(coreId, key);
        retries.current.delete(coreId);
        retryAt.current.delete(coreId);
        return;
      }
      // Do not mark transient failures as settled: after backoff the same target order retries up to MAX_RETRIES times.
      retries.current.set(coreId, { key, attempts });
      tried.current.delete(coreId);
      retryAt.current.set(coreId, Date.now() + RETRY_MS);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setRetryTick((tick) => tick + 1), RETRY_MS);
    },
  });

  useEffect(() => {
    if (!client) return;
    const now = Date.now();
    for (const target of targets) {
      if (!target.reachable || !target.complete || sameOrder(target.current, target.order))
        continue;
      if (now < (retryAt.current.get(target.coreId) ?? 0)) continue;
      const key = orderKey(target.order);
      if (tried.current.get(target.coreId) === key) continue;
      tried.current.set(target.coreId, key);
      mutate({ coreId: target.coreId, version: target.version, order: target.order });
    }
  }, [client, targets, mutate, retryTick]);
}
