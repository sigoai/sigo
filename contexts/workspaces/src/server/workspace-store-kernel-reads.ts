import type {
  WorkspaceChangeRecord,
  WorkspacePullOutput,
  WorkspaceSnapshotCollection,
} from "../sync-contract.ts";
import {
  changeRowSchema,
  minSeqRowSchema,
  readIntMeta,
  readMeta,
  rosterRowSchema,
  sortSnapshotCollections,
} from "./workspace-store-kernel-sql.ts";
import {
  WorkspaceStoreError,
  type WorkspaceQueryContext,
  type WorkspaceStoreKernelRuntime,
} from "./workspace-store-kernel-types.ts";

// Read paths: `pull` for deltas or a full snapshot, and on-demand module queries.

/**
 * Returns deltas since `sinceSeq`, or a full snapshot when `sinceSeq === 0` or older than the retained window.
 */
export function pullWorkspaceChanges(
  runtime: WorkspaceStoreKernelRuntime,
  input: {
    readonly accountId: string;
    readonly sinceSeq: number;
  },
): Promise<WorkspacePullOutput> {
  runtime.ensureMigrated();
  const output = runtime.store.transaction<WorkspacePullOutput>((tx) => {
    const workspaceId = readMeta(tx, "workspace_id");
    const deletedAt = readMeta(tx, "deleted_at");
    if (!workspaceId || deletedAt !== undefined) {
      throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
    }
    const memberRaw = tx.get(
      "SELECT account_id, role FROM ws_roster WHERE account_id = ?",
      input.accountId,
    );
    if (!memberRaw) {
      throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
    }
    const role = rosterRowSchema.parse(memberRaw).role;
    const workspaceKey = readMeta(tx, "workspace_key") ?? "";
    const currentSeq = readIntMeta(tx, "seq", 0);
    const retentionCutoff = runtime.now() - runtime.changeLogRetentionMs;

    const minSeqRow = tx.get(
      "SELECT MIN(seq) AS min_seq FROM ws_changes WHERE created_at > ?",
      retentionCutoff,
    );
    const minRetainedSeq = minSeqRow ? minSeqRowSchema.parse(minSeqRow).min_seq : null;

    const canServeDelta =
      input.sinceSeq > 0 &&
      input.sinceSeq <= currentSeq &&
      (input.sinceSeq === currentSeq ||
        (minRetainedSeq !== null && input.sinceSeq >= minRetainedSeq - 1));

    if (canServeDelta) {
      const rows = tx.all(
        `SELECT seq, collection, op, entity_id, payload, actor_account_id, created_at
         FROM ws_changes
         WHERE seq > ? AND created_at > ?
         ORDER BY seq ASC`,
        input.sinceSeq,
        retentionCutoff,
      );
      const changes: WorkspaceChangeRecord[] = rows.map((raw) => {
        const parsed = changeRowSchema.parse(raw);
        return {
          seq: parsed.seq,
          collection: parsed.collection,
          op: parsed.op,
          entityId: parsed.entity_id,
          payload: parsed.payload !== null ? (JSON.parse(parsed.payload) as unknown) : null,
          actorAccountId: parsed.actor_account_id,
          createdAt: parsed.created_at,
        };
      });
      return {
        mode: "delta",
        seq: currentSeq,
        workspaceKey,
        role,
        changes,
      };
    }

    const collections: WorkspaceSnapshotCollection[] = [];
    for (const mod of runtime.modules) {
      if (!mod.readSnapshot) continue;
      for (const chunk of mod.readSnapshot(tx, workspaceKey)) {
        collections.push(chunk);
      }
    }
    return {
      mode: "snapshot",
      seq: currentSeq,
      workspaceKey,
      role,
      collections: sortSnapshotCollections(collections),
    };
  });
  return Promise.resolve(output);
}

/** Runs an on-demand module query (e.g. Task timeline, description revisions, number lookup). */
export function runWorkspaceQuery(
  runtime: WorkspaceStoreKernelRuntime,
  input: {
    readonly accountId: string;
    readonly type: string;
    readonly payload: unknown;
  },
): Promise<unknown> {
  runtime.ensureMigrated();
  const workspaceId = readMeta(runtime.store, "workspace_id");
  const deletedAt = readMeta(runtime.store, "deleted_at");
  if (!workspaceId || deletedAt !== undefined) {
    return Promise.reject(new WorkspaceStoreError("NOT_FOUND", "Workspace not found."));
  }
  const memberRaw = runtime.store.get(
    "SELECT account_id, role FROM ws_roster WHERE account_id = ?",
    input.accountId,
  );
  if (!memberRaw) {
    return Promise.reject(new WorkspaceStoreError("NOT_FOUND", "Workspace not found."));
  }
  const actorRole = rosterRowSchema.parse(memberRaw).role;
  const handler = runtime.queryHandlers.get(input.type);
  if (!handler) {
    return Promise.reject(
      new WorkspaceStoreError("INVALID_MUTATION", `Unknown query type: ${input.type}`),
    );
  }
  const workspaceKey = readMeta(runtime.store, "workspace_key") ?? "";
  try {
    const ctx: WorkspaceQueryContext = {
      workspaceId,
      workspaceKey,
      actorAccountId: input.accountId,
      actorRole,
      now: runtime.now(),
      store: runtime.store,
    };
    const result = handler(ctx, input.payload);
    return Promise.resolve(result ?? null);
  } catch (error) {
    return Promise.reject(error);
  }
}
