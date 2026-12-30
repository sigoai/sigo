import type { SqliteExecutor } from "@sigo/sqlite-store";

import type { WorkspaceRole } from "../contract.ts";
import type { WorkspacePullInput, WorkspacePullOutput } from "../sync-contract.ts";
import { readMeta, rosterRowSchema } from "./workspace-store-kernel-sql.ts";
import {
  WorkspaceStoreError,
  type WorkspaceStoreKernelRuntime,
} from "./workspace-store-kernel-types.ts";

export function readWorkspaceAccess(
  tx: SqliteExecutor,
  accountId: string,
): {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly role: WorkspaceRole;
  readonly actorName: string | null;
} {
  const workspaceId = readMeta(tx, "workspace_id");
  if (!workspaceId || readMeta(tx, "deleted_at") !== undefined) {
    throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
  }
  const member = tx.get(
    "SELECT account_id, role, display_name FROM ws_roster WHERE account_id = ? AND paused = 0",
    accountId,
  );
  if (!member) {
    throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
  }
  const { role, display_name } = rosterRowSchema.parse(member);
  return {
    workspaceId,
    workspaceKey: readMeta(tx, "workspace_key") ?? "",
    role,
    actorName: display_name ?? null,
  };
}

export function pullWorkspaceChanges(
  runtime: WorkspaceStoreKernelRuntime,
  input: WorkspacePullInput & { readonly accountId: string },
): Promise<WorkspacePullOutput> {
  return runtime.sync.pull({
    sinceSeq: input.sinceSeq,
    accountId: input.accountId,
    authorize: (tx) => {
      const { role, workspaceKey } = readWorkspaceAccess(tx, input.accountId);
      return { role, workspaceKey };
    },
    readSnapshot: (tx, { workspaceKey }) => [
      ...runtime.modules.flatMap(
        (mod) => mod.readSnapshot?.(tx, workspaceKey, input.accountId) ?? [],
      ),
      ...(input.withoutDeferred
        ? []
        : runtime.modules
            .flatMap((mod) => mod.readDeferredSnapshot?.(tx, workspaceKey, input.accountId) ?? [])
            .map(({ collection, items }) => ({ collection, items, deferred: true as const }))),
    ],
  });
}

/** Runs an on-demand module query (e.g. Task timeline, Document revisions, number lookup). */
export async function runWorkspaceQuery(
  runtime: WorkspaceStoreKernelRuntime,
  input: {
    readonly accountId: string;
    readonly type: string;
    readonly payload: unknown;
  },
): Promise<unknown> {
  runtime.ensureMigrated();
  const access = readWorkspaceAccess(runtime.store, input.accountId);
  const handler = runtime.queryHandlers.get(input.type);
  if (!handler) {
    throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown query type: ${input.type}`);
  }
  return (
    handler(
      {
        workspaceId: access.workspaceId,
        workspaceKey: access.workspaceKey,
        actorAccountId: input.accountId,
        actorRole: access.role,
        now: runtime.now(),
        store: runtime.store,
      },
      input.payload,
    ) ?? null
  );
}
