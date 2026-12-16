import { EXPLAINER_SHARE_COLLECTION } from "@sigo/explainers/contract";
import type { ExplainerShareProjection } from "@sigo/explainers/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  readProject,
  readProjects,
  type WorkspaceContentModule,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

const collection = EXPLAINER_SHARE_COLLECTION;
export const WORKSPACE_EXPLAINERS_QUERY = "explainerShares.list";
export const EXPLAINER_PROJECTS_QUERY = "explainerShares.projects";
export const EXPLAINER_PROJECT_QUERY = "explainerShares.hasProject";

export const workspaceExplainerEntrySchema = z.object({
  entryId: z.uuid(),
  authorId: z.string(),
  id: z.uuid(),
  projectId: z.uuid().nullable(),
  title: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.number().int().nonnegative(),
});
export type WorkspaceExplainerEntry = z.infer<typeof workspaceExplainerEntrySchema>;

function entries(tx: SqliteExecutor, entryId: string | null): WorkspaceExplainerEntry[] {
  const rows = tx.all(
    `SELECT payload FROM wsx_explainer_entries
     WHERE payload IS NOT NULL AND (? IS NULL OR entry_id = ?)`,
    entryId,
    entryId,
  );
  return rows.map((row) =>
    workspaceExplainerEntrySchema.parse(
      JSON.parse(z.object({ payload: z.string() }).parse(row).payload) as unknown,
    ),
  );
}

function projectExists(tx: SqliteExecutor, id: string): boolean {
  return readProject(tx, id)?.deletedAt === null;
}

export function createWorkspaceExplainersModule(): WorkspaceContentModule {
  return {
    name: "explainerShares",
    migrations: {
      namespace: "explainer-shares",
      prefix: "wsx_explainer_",
      migrations: [
        {
          version: 1,
          name: "create_entries",
          sql: `
          CREATE TABLE wsx_explainer_entries (
            entry_id TEXT PRIMARY KEY,
            sequence INTEGER NOT NULL,
            payload TEXT
          );
        `,
        },
      ],
    },
    queries: {
      [WORKSPACE_EXPLAINERS_QUERY]: ({ store }, payload) =>
        entries(store, z.uuid().nullable().parse(payload)),
      [EXPLAINER_PROJECTS_QUERY]: ({ store }) =>
        readProjects(store)
          .filter((project) => project.deletedAt === null)
          .map(({ id, name }) => ({ id, name })),
      [EXPLAINER_PROJECT_QUERY]: ({ store }, payload) =>
        projectExists(store, z.uuid().parse(payload)),
    },
    readSnapshot: (tx) => [
      {
        collection,
        items: entries(tx, null).map(memberEntry),
      },
    ],
    onClearProjectReferences: (context, projectId) => {
      for (const row of entries(context.tx, null)) {
        if (row.projectId !== projectId) continue;
        const updated = { ...row, projectId: null };
        context.tx.run(
          "UPDATE wsx_explainer_entries SET payload = ? WHERE entry_id = ?",
          JSON.stringify(updated),
          row.entryId,
        );
        emitEntry(context, updated);
      }
    },
  };
}

function memberEntry({
  entryId,
  authorId,
  projectId,
  title,
  version,
  updatedAt,
}: WorkspaceExplainerEntry) {
  return { id: entryId, entryId, authorId, projectId, title, version, updatedAt };
}

function emitEntry(context: WorkspaceSystemTxContext, row: WorkspaceExplainerEntry): void {
  const { entryId } = row;
  context.emitChange({
    collection,
    op: "upsert",
    entityId: entryId,
    payload: memberEntry(row),
  });
}

export function applyWorkspaceExplainerProjection(
  context: WorkspaceSystemTxContext,
  authorId: string,
  { entryId, sequence, payload }: ExplainerShareProjection,
): void {
  const prior = context.tx.get(
    "SELECT sequence FROM wsx_explainer_entries WHERE entry_id = ?",
    entryId,
  );
  if (prior && z.object({ sequence: z.number() }).parse(prior).sequence >= sequence) return;
  const row: WorkspaceExplainerEntry | null = payload
    ? {
        ...payload,
        authorId,
        projectId:
          payload.projectId && projectExists(context.tx, payload.projectId)
            ? payload.projectId
            : null,
      }
    : null;
  context.tx.run(
    `INSERT INTO wsx_explainer_entries VALUES (?, ?, ?)
     ON CONFLICT(entry_id) DO UPDATE SET sequence = excluded.sequence, payload = excluded.payload`,
    entryId,
    sequence,
    row ? JSON.stringify(row) : null,
  );
  if (row) emitEntry(context, row);
  else context.emitChange({ collection, op: "delete", entityId: entryId, payload: null });
}
