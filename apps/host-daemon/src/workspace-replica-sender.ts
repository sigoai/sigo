import { setTimeout as delay } from "node:timers/promises";

import { ORPCError } from "@orpc/client";
import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import {
  WORKSPACE_MUTATION_RETENTION_MS,
  workspaceMutateOutputSchema,
} from "@sigo/workspaces/contract";

import type { MutationOutcome } from "./workspace-replica-outbox.ts";
import type { WorkspaceReplicaScope, WorkspaceReplicaStore } from "./workspace-replica-store.ts";

function rejection(
  error: unknown,
  type: string,
): (MutationOutcome & { status: "rejected" }) | undefined {
  if (!(error instanceof ORPCError)) return;
  if (error.code === "UNAUTHORIZED") return { status: "rejected", code: "sign_in_required" };
  if (
    [
      "BAD_REQUEST",
      "NOT_FOUND",
      "FORBIDDEN",
      "GUEST_READ_ONLY",
      "INVALID_MUTATION",
      "CONFLICT",
    ].includes(error.code)
  )
    return {
      status: "rejected",
      code: "usage",
      ...((type.startsWith("projects.") || type === "tasks.move") && {
        message: error.message.slice(0, 512),
      }),
    };
}

export function startWorkspaceOutbox(options: {
  readonly scope: WorkspaceReplicaScope & { readonly bearer: string };
  readonly store: WorkspaceReplicaStore;
  readonly signal: AbortSignal;
  readonly canSend: () => boolean;
  readonly exitWhenEmpty?: boolean;
  readonly fetch?: typeof globalThis.fetch | undefined;
}): { readonly wake: () => void; readonly done: Promise<void> } {
  const { scope, store, signal } = options;
  let notify: (() => void) | undefined;
  let retry = 250;
  function idle(): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const wake = () => {
        notify = undefined;
        signal.removeEventListener("abort", wake);
        resolve();
      };
      notify = wake;
      signal.addEventListener("abort", wake, { once: true });
    });
  }

  async function run() {
    while (!signal.aborted && options.canSend()) {
      const entry = store.nextMutation(scope);
      if (!entry) {
        if (options.exitWhenEmpty) return;
        await idle();
        continue;
      }
      // Leave margin for a request in flight and clock differences at the Service boundary.
      if (
        entry.first_attempt_at !== null &&
        Date.now() - entry.first_attempt_at >= WORKSPACE_MUTATION_RETENTION_MS - 60_000
      ) {
        store.finishMutation(scope, entry, { status: "rejected", code: "unconfirmed" });
        continue;
      }
      if (!store.beginAttempt(scope, entry)) continue;
      const client = createWorkspaceHttpClient({
        workspaceId: entry.workspace_id,
        serviceOrigin: scope.service,
        getToken: () => scope.bearer,
        ...(options.fetch !== undefined && { fetch: options.fetch }),
      });
      try {
        const ack = workspaceMutateOutputSchema.parse(
          await client.mutate(entry.mutation, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          }),
        );
        if (ack.mutationId !== entry.mutation.mutationId)
          throw new Error("Invalid mutation acknowledgement.");
        if (!signal.aborted)
          store.finishMutation(scope, entry, {
            status: "confirmed",
            seq: ack.seq,
            result: ack.result,
          });
        retry = 250;
      } catch (error) {
        if (signal.aborted) return;
        const denied = rejection(error, entry.mutation.type);
        if (denied) {
          store.finishMutation(scope, entry, denied);
          retry = 250;
          continue;
        }
        await delay(retry, undefined, { signal, ref: false }).catch(() => undefined);
        retry = Math.min(8000, retry * 2);
      }
    }
  }

  return { wake: () => notify?.(), done: run() };
}
