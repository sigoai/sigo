import {
  EXPLAINER_SHARE_COLLECTION,
  type ExplainerCommentCommand,
} from "@sigo/explainers/contract";
import type { ExplainerShareProjection } from "@sigo/explainers/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  readProject,
  readProjects,
  type WorkspaceContentModule,
  type WorkspaceStoreKernel,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  mutateWorkspaceExplainerComments,
  readWorkspaceExplainerComments,
  workspaceExplainerCommentTables,
  type WorkspaceExplainerCommentResult,
} from "./workspace-explainer-comments.ts";

const collection = EXPLAINER_SHARE_COLLECTION;
export const WORKSPACE_EXPLAINER_MENTION_QUERY = "explainerShares.mention";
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
  discussionRevision: z.number().int().nonnegative().optional(),
});
export type WorkspaceExplainerEntry = z.infer<typeof workspaceExplainerEntrySchema>;

export function readWorkspaceExplainerEntries(
  tx: SqliteExecutor,
  entryId: string | null,
): WorkspaceExplainerEntry[] {
  const rows = tx.all(
    `SELECT payload, discussion_revision FROM wsx_explainer_entries
     WHERE payload IS NOT NULL AND (? IS NULL OR entry_id = ?)`,
    entryId,
    entryId,
  );
  return rows.map((raw) => {
    const row = z.object({ payload: z.string(), discussion_revision: z.number() }).parse(raw);
    const entry = workspaceExplainerEntrySchema.parse(JSON.parse(row.payload) as unknown);
    if (row.discussion_revision) entry.discussionRevision = row.discussion_revision;
    return entry;
  });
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
        {
          version: 2,
          name: "create_comment_threads",
          sql: `
            ALTER TABLE wsx_explainer_entries ADD COLUMN discussion_revision INTEGER NOT NULL DEFAULT 0;
            ${workspaceExplainerCommentTables}
          `,
        },
      ],
    },
    queries: {
      [WORKSPACE_EXPLAINER_MENTION_QUERY]: ({ store }, payload) => {
        const id = z.uuid().parse(payload);
        // Explicit share links keep their exact generation. Private-first references use the
        // oldest surviving projection when an original has been shared here more than once.
        const exact = readWorkspaceExplainerEntries(store, id);
        if (exact.length) return exact;
        const entries = store.all(
          `SELECT entry_id AS entryId FROM wsx_explainer_entries
           WHERE payload IS NOT NULL AND json_extract(payload, '$.id') = ?
           ORDER BY rowid`,
          id,
        );
        return entries.flatMap((raw) =>
          readWorkspaceExplainerEntries(store, z.object({ entryId: z.uuid() }).parse(raw).entryId),
        );
      },
      [WORKSPACE_EXPLAINERS_QUERY]: ({ store }, payload) =>
        readWorkspaceExplainerEntries(store, z.uuid().nullable().parse(payload)),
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
        items: readWorkspaceExplainerEntries(tx, null).map(memberEntry),
      },
    ],
    onClearProjectReferences: (context, projectId) => {
      for (const row of readWorkspaceExplainerEntries(context.tx, null)) {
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
  discussionRevision,
}: WorkspaceExplainerEntry) {
  return {
    id: entryId,
    entryId,
    authorId,
    projectId,
    title,
    version,
    updatedAt,
    ...(discussionRevision && { discussionRevision }),
  };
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
    "SELECT sequence, discussion_revision FROM wsx_explainer_entries WHERE entry_id = ?",
    entryId,
  );
  const previous = prior
    ? z.object({ sequence: z.number(), discussion_revision: z.number() }).parse(prior)
    : undefined;
  if (previous && previous.sequence >= sequence) return;
  const row: WorkspaceExplainerEntry | null = payload
    ? {
        ...payload,
        authorId,
        ...(previous?.discussion_revision && { discussionRevision: previous.discussion_revision }),
        projectId:
          payload.projectId && projectExists(context.tx, payload.projectId)
            ? payload.projectId
            : null,
      }
    : null;
  context.tx.run(
    `INSERT INTO wsx_explainer_entries (entry_id, sequence, payload) VALUES (?, ?, ?)
     ON CONFLICT(entry_id) DO UPDATE SET sequence = excluded.sequence, payload = excluded.payload`,
    entryId,
    sequence,
    row ? JSON.stringify(row) : null,
  );
  if (row) emitEntry(context, row);
  else context.emitChange({ collection, op: "delete", entityId: entryId, payload: null });
}

export function emitWorkspaceExplainerDiscussionChange(
  context: WorkspaceSystemTxContext,
  entry: WorkspaceExplainerEntry,
): void {
  const discussionRevision = (entry.discussionRevision ?? 0) + 1;
  context.tx.run(
    "UPDATE wsx_explainer_entries SET discussion_revision = ? WHERE entry_id = ?",
    discussionRevision,
    entry.entryId,
  );
  emitEntry(context, { ...entry, discussionRevision });
}

export async function projectWorkspaceExplainerShare(
  kernel: WorkspaceStoreKernel,
  authorId: string,
  projection: ExplainerShareProjection,
): Promise<void> {
  if (projection.payload && !kernel.getMemberRole(authorId)) return;
  await kernel.writeSystemContent((context) =>
    applyWorkspaceExplainerProjection(context, authorId, projection),
  );
}

export interface WorkspaceExplainerCommentAccess {
  workspaceId: string;
  entryId: string;
  accountId: string;
  rosterVersion: number;
  write?: { authorId: string; command: ExplainerCommentCommand };
}

export async function accessWorkspaceExplainerComments(
  kernel: WorkspaceStoreKernel,
  store: SqliteExecutor,
  { entryId, accountId, write }: WorkspaceExplainerCommentAccess,
) {
  if (!write) {
    const [entry] = readWorkspaceExplainerEntries(store, entryId);
    return entry && kernel.getMemberRole(accountId) && kernel.getMemberRole(entry.authorId)
      ? readWorkspaceExplainerComments(store, entryId, accountId, entry.authorId)
      : null;
  }
  const { authorId, command } = write;
  let result: WorkspaceExplainerCommentResult = "missing";
  await kernel.writeSystemContent((context) => {
    const [entry] = readWorkspaceExplainerEntries(context.tx, entryId);
    const actor = kernel.getMemberInfo(accountId);
    if (!entry || entry.authorId !== authorId || !actor || !kernel.getMemberRole(authorId)) return;
    result = mutateWorkspaceExplainerComments(context, entryId, authorId, actor, command);
    if (result === "updated") emitWorkspaceExplainerDiscussionChange(context, entry);
  });
  return result;
}
