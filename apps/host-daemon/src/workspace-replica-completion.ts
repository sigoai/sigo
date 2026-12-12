import { TASKS_COLLECTION, formatTaskIdentifier } from "@sigo/tasks/identifier";
import { z } from "zod";

import { readCachedReplica } from "./workspace-replica-read-only.ts";
import { workspaceScopeKey, type WorkspaceReplicaScope } from "./workspace-replica-scope.ts";

const completionRows = z.array(
  z.object({
    key: z.string().min(1).max(32),
    number: z.number().int().positive(),
    title: z.string().min(1).max(512),
  }),
);

export function readTaskCompletion(
  state: string,
  scope: WorkspaceReplicaScope,
  prefix: string,
  workspace: string | undefined,
): { value: string; label: string }[] {
  try {
    const rows = readCachedReplica(state, (database) =>
      database
        .prepare(
          `SELECT key, number, title FROM (
        SELECT json_extract(workspace.data, '$.key') AS key,
          entity.number, json_extract(entity.data, '$.title') AS title
        FROM replica_workspaces AS workspace
        JOIN replica_entities AS entity ON entity.scope_id = workspace.scope_id
          AND entity.workspace_id = workspace.id AND entity.collection = ?
        WHERE workspace.scope_id = ? AND entity.number > 0
          AND json_type(entity.data, '$.deletedAt') = 'null'
          AND (? IS NULL OR lower(workspace.id) = ? OR lower(json_extract(workspace.data, '$.key')) = ?
            OR lower(json_extract(workspace.data, '$.name')) = ?)
      )
      WHERE substr(lower(key || '-' || number), 1, length(?)) = ?
        OR substr(lower(title), 1, length(?)) = ?
      ORDER BY key, number, title LIMIT 100`,
        )
        .all(
          TASKS_COLLECTION,
          workspaceScopeKey(scope),
          workspace?.toLowerCase() ?? null,
          workspace?.toLowerCase() ?? null,
          workspace?.toLowerCase() ?? null,
          workspace?.toLowerCase() ?? null,
          prefix,
          prefix,
          prefix,
          prefix,
        ),
    );
    return (completionRows.safeParse(rows).data ?? []).map(({ key, number, title }) => ({
      value: formatTaskIdentifier(key, number),
      label: title,
    }));
  } catch {
    return [];
  }
}
