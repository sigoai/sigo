import {
  EXPLAINER_SHARE_COLLECTION,
  type ExplainerCommentCommand,
} from "@sigo/explainers/contract";
import {
  explainerSearchTerms,
  type ExplainerShareProjection,
  type ExplainerWorkspaceCopy,
} from "@sigo/explainers/server";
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
  workspaceExplainerCommentV4Migration,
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
  generation: z.number().int().nonnegative().optional(),
  copyState: z.enum(["pending", "retained"]).optional(),
  retainedAuthorName: z.string().optional(),
  thumbnail: z.number().optional(),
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

export function createWorkspaceExplainersModule(
  copyLifecycle?: Pick<WorkspaceContentModule, "hooks" | "onAlarm">,
): WorkspaceContentModule {
  return {
    name: "explainerShares",
    ...copyLifecycle,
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
        {
          version: 3,
          name: "create_workspace_copies",
          sql: `
            ALTER TABLE wsx_explainer_entries ADD COLUMN copy_fence INTEGER NOT NULL DEFAULT 0;
            CREATE TABLE wsx_explainer_copies (
              entry_id TEXT PRIMARY KEY,
              bytes INTEGER NOT NULL,
              desktop INTEGER NOT NULL,
              phone INTEGER NOT NULL,
              body TEXT NOT NULL,
              removed INTEGER NOT NULL DEFAULT 0
            );
            CREATE VIRTUAL TABLE wsx_explainer_copy_index USING fts5(
              id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2'
            );
          `,
        },
        {
          version: 4,
          name: "add_comment_addressed_version_and_answer_attribution",
          sql: workspaceExplainerCommentV4Migration,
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
        const first = store.get(
          `SELECT entry_id AS entryId FROM wsx_explainer_entries
           WHERE payload IS NOT NULL AND json_extract(payload, '$.id') = ?
           ORDER BY rowid LIMIT 1`,
          id,
        );
        return first
          ? readWorkspaceExplainerEntries(
              store,
              z.object({ entryId: z.uuid() }).parse(first).entryId,
            )
          : [];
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

function memberEntry(entry: WorkspaceExplainerEntry) {
  return {
    id: entry.entryId,
    entryId: entry.entryId,
    authorId: entry.authorId,
    projectId: entry.projectId,
    title: entry.title,
    version: entry.version,
    updatedAt: entry.updatedAt,
    ...(entry.discussionRevision && { discussionRevision: entry.discussionRevision }),
    ...(entry.copyState && { copyState: entry.copyState }),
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
    "SELECT sequence, discussion_revision, copy_fence FROM wsx_explainer_entries WHERE entry_id = ?",
    entryId,
  );
  const previous = prior
    ? z
        .object({ sequence: z.number(), discussion_revision: z.number(), copy_fence: z.number() })
        .parse(prior)
    : undefined;
  if (previous && (previous.copy_fence || previous.sequence >= sequence)) return;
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

export function stageWorkspaceExplainerCopy(
  context: WorkspaceSystemTxContext,
  authorId: string,
  copy: ExplainerWorkspaceCopy,
): boolean {
  const { entryId, id, projectId, authorName, title, version, updatedAt } = copy;
  const previous = context.tx.get(
    "SELECT payload FROM wsx_explainer_entries WHERE entry_id = ?",
    entryId,
  );
  const [entry] = readWorkspaceExplainerEntries(context.tx, entryId);
  if (previous && (!entry || entry.id !== id || entry.authorId !== authorId)) return false;
  if (entry?.copyState) return entry.copyState === "pending" && entry.version === version;
  const pending: WorkspaceExplainerEntry = {
    entryId,
    id,
    authorId,
    title,
    version,
    updatedAt,
    projectId: projectId && projectExists(context.tx, projectId) ? projectId : null,
    copyState: "pending",
    retainedAuthorName: authorName,
    ...(entry?.discussionRevision && { discussionRevision: entry.discussionRevision }),
  };
  context.tx.run(
    `INSERT INTO wsx_explainer_entries (entry_id, sequence, payload, copy_fence) VALUES (?, 0, ?, 1)
     ON CONFLICT(entry_id) DO UPDATE SET payload = excluded.payload, copy_fence = 1`,
    entryId,
    JSON.stringify(pending),
  );
  emitEntry(context, pending);
  return true;
}

export function publishWorkspaceExplainerCopy(
  context: WorkspaceSystemTxContext,
  entryId: string,
  version: number,
  data: { bytes: number; desktop: number; phone: number; body: string },
): boolean {
  const [entry] = readWorkspaceExplainerEntries(context.tx, entryId);
  if (entry?.copyState !== "pending" || entry.version !== version) return false;
  const retained: WorkspaceExplainerEntry = {
    ...entry,
    copyState: "retained",
    thumbnail: data.desktop,
  };
  context.tx.run(
    "INSERT INTO wsx_explainer_copies (entry_id, bytes, desktop, phone, body) VALUES (?, ?, ?, ?, ?)",
    entryId,
    data.bytes,
    data.desktop,
    data.phone,
    data.body,
  );
  context.tx.run(
    "INSERT INTO wsx_explainer_copy_index (id, title, body) VALUES (?, ?, ?)",
    entryId,
    explainerSearchTerms(entry.title),
    explainerSearchTerms(data.body),
  );
  context.tx.run(
    "UPDATE wsx_explainer_entries SET payload = ? WHERE entry_id = ?",
    JSON.stringify(retained),
    entryId,
  );
  emitEntry(context, retained);
  return true;
}

export function changeWorkspaceExplainerCopy(
  context: WorkspaceSystemTxContext,
  entryId: string,
  change: { projectId: string | null } | { remove: true },
): boolean {
  const [entry] = readWorkspaceExplainerEntries(context.tx, entryId);
  if (entry?.copyState !== "retained") return false;
  if ("remove" in change) {
    context.tx.run("UPDATE wsx_explainer_entries SET payload = NULL WHERE entry_id = ?", entryId);
    context.tx.run("UPDATE wsx_explainer_copies SET removed = 1 WHERE entry_id = ?", entryId);
    context.tx.run("DELETE FROM wsx_explainer_copy_index WHERE id = ?", entryId);
    context.emitChange({ collection, op: "delete", entityId: entryId, payload: null });
    return true;
  }
  if (change.projectId && !projectExists(context.tx, change.projectId)) return false;
  const updated = { ...entry, projectId: change.projectId };
  context.tx.run(
    "UPDATE wsx_explainer_entries SET payload = ? WHERE entry_id = ?",
    JSON.stringify(updated),
    entryId,
  );
  emitEntry(context, updated);
  return true;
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

function discussionOwner(store: SqliteExecutor, entry: WorkspaceExplainerEntry): string {
  if (entry.copyState !== "retained") return entry.authorId;
  const owner = store.get("SELECT account_id AS id FROM ws_roster WHERE role = 'owner' LIMIT 1");
  return z.object({ id: z.string() }).parse(owner).id;
}

export async function accessWorkspaceExplainerComments(
  kernel: WorkspaceStoreKernel,
  store: SqliteExecutor,
  { entryId, accountId, write }: WorkspaceExplainerCommentAccess,
): Promise<
  WorkspaceExplainerCommentResult | ReturnType<typeof readWorkspaceExplainerComments> | null
> {
  if (!write) {
    const [entry] = readWorkspaceExplainerEntries(store, entryId);
    return entry &&
      kernel.getMemberRole(accountId) &&
      (entry.copyState === "retained" || kernel.getMemberRole(entry.authorId))
      ? readWorkspaceExplainerComments(store, entryId, accountId, discussionOwner(store, entry))
      : null;
  }
  const { authorId, command } = write;
  let result: WorkspaceExplainerCommentResult = "missing";
  await kernel.writeSystemContent((context) => {
    const [entry] = readWorkspaceExplainerEntries(context.tx, entryId);
    const actor = kernel.getMemberInfo(accountId);
    if (
      !entry ||
      entry.authorId !== authorId ||
      !actor ||
      (entry.copyState !== "retained" && !kernel.getMemberRole(authorId)) ||
      entry.copyState === "pending" ||
      (entry.copyState === "retained" &&
        command.kind === "create" &&
        command.version !== entry.version)
    )
      return;
    result = mutateWorkspaceExplainerComments(
      context,
      entryId,
      discussionOwner(context.tx, entry),
      actor,
      command,
    );
    if (result === "updated") emitWorkspaceExplainerDiscussionChange(context, entry);
  });
  return result;
}
