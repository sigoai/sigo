import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceEntityBodyMentionReference,
  type WorkspaceQueryContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  documentBacklinkSourceTypeSchema,
  listDocumentBacklinksInputSchema,
  type DocumentBacklinkItem,
  type DocumentBacklinkSourceType,
} from "../document-backlinks.ts";

// `document_backlinks` writeback on `BodySettled` (Documents, Tasks, Projects),
// live query with soft-delete filtering (`deleted_at IS NULL`), and purge cleanup (ADR-0069, SIGO-799).

const CANONICAL_MENTION_LINK_RE =
  /\[((?:\\[[\]\\]|[^\]\n])*)\]\(sigo:\/\/(member|task|document|project)\/([^)\s]+)\)/g;
const MAX_EXCERPT_CHARS = 160;

const tableNameRowSchema = z.object({ name: z.string() });

const documentBacklinkRowSchema = z.object({
  sourceId: z.string(),
  title: z.string(),
  shortId: z.string(),
  icon: z.string().nullable(),
  excerpt: z.string(),
  updatedAt: z.number().int(),
});

const taskBacklinkRowSchema = z.object({
  sourceId: z.string(),
  taskNumber: z.number().int().positive(),
  title: z.string(),
  statusId: z.string().nullable(),
  excerpt: z.string(),
  updatedAt: z.number().int(),
});

const taskBacklinkStatusSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string(),
  color: z.string(),
  mergedIntoId: z.string().nullable(),
  deletedAt: z.number().int().nullable(),
});
type TaskBacklinkStatus = z.infer<typeof taskBacklinkStatusSchema>;

function resolveBacklinkTaskStatus(
  statusId: string | null,
  statuses: ReadonlyMap<string, TaskBacklinkStatus>,
): TaskBacklinkStatus | undefined {
  if (statusId === null) return undefined;
  const visited = new Set<string>();
  let current = statuses.get(statusId);
  while (current && !visited.has(current.id)) {
    if (current.deletedAt === null && current.mergedIntoId === null) return current;
    if (current.mergedIntoId === null) return undefined;
    visited.add(current.id);
    current = statuses.get(current.mergedIntoId);
  }
  return undefined;
}

const projectBacklinkRowSchema = z.object({
  sourceId: z.string(),
  shortId: z.string(),
  title: z.string(),
  icon: z.string().nullable(),
  projectStatus: z.string().nullable(),
  excerpt: z.string(),
  updatedAt: z.number().int(),
});

function unescapeMentionLabel(raw: string): string {
  return raw.replace(/\\([\\[\]])/g, "$1").trim();
}

function cleanExcerpt(line: string): string {
  const plain = line
    .replace(CANONICAL_MENTION_LINK_RE, (_m, rawLabel: string) => unescapeMentionLabel(rawLabel))
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s*(?:\[![A-Z]+\]\s*)?/, "")
    .replace(/^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, "")
    .replace(/<\/?(?:details|summary)>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= MAX_EXCERPT_CHARS) return plain;
  return `${plain.slice(0, MAX_EXCERPT_CHARS - 1).trimEnd()}…`;
}

function extractDocumentMentionsFromMarkdown(
  markdown: string,
): readonly { readonly targetId: string; readonly excerpt: string }[] {
  if (!markdown.includes("sigo://document/")) return [];
  const seen = new Set<string>();
  const results: { readonly targetId: string; readonly excerpt: string }[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.includes("sigo://document/")) continue;
    let excerpt: string | undefined;
    CANONICAL_MENTION_LINK_RE.lastIndex = 0;
    let match = CANONICAL_MENTION_LINK_RE.exec(line);
    while (match !== null) {
      const kind = match[2];
      const rawId = match[3];
      if (kind === "document" && rawId) {
        let targetId: string;
        try {
          targetId = decodeURIComponent(rawId);
        } catch {
          targetId = "";
        }
        if (targetId.length > 0 && !seen.has(targetId)) {
          seen.add(targetId);
          excerpt ??= cleanExcerpt(line);
          results.push({ targetId, excerpt });
        }
      }
      match = CANONICAL_MENTION_LINK_RE.exec(line);
    }
  }
  return results;
}

export function isBacklinkSourceType(value: string): value is DocumentBacklinkSourceType {
  return documentBacklinkSourceTypeSchema.safeParse(value).success;
}

/**
 * Wholesale-replaces `document_backlinks` rows for one mentioning source (`document`, `task`, or `project`)
 * inside the `BodySettled` transaction (ADR-0069).
 */
export function replaceDocumentBacklinksForSource(
  tx: SqliteExecutor,
  input: {
    readonly sourceType: DocumentBacklinkSourceType;
    readonly sourceId: string;
    readonly markdown: string;
    readonly mentions?: readonly WorkspaceEntityBodyMentionReference[] | undefined;
    readonly now: number;
  },
): void {
  const deduped = new Map<string, string>();
  if (input.mentions !== undefined) {
    for (const mention of input.mentions) {
      if (mention.targetKind !== "document") continue;
      const targetId = mention.targetId.trim();
      if (!targetId) continue;
      if (input.sourceType === "document" && targetId === input.sourceId) continue;
      if (!deduped.has(targetId)) {
        deduped.set(targetId, mention.excerpt.trim().slice(0, MAX_EXCERPT_CHARS));
      }
    }
  } else {
    for (const mention of extractDocumentMentionsFromMarkdown(input.markdown)) {
      if (input.sourceType === "document" && mention.targetId === input.sourceId) continue;
      if (!deduped.has(mention.targetId)) {
        deduped.set(mention.targetId, mention.excerpt);
      }
    }
  }

  tx.run(
    "DELETE FROM document_backlinks WHERE source_type = ? AND source_id = ?",
    input.sourceType,
    input.sourceId,
  );

  for (const [targetDocumentId, excerpt] of deduped) {
    tx.run(
      `INSERT INTO document_backlinks (
         target_document_id, source_type, source_id, excerpt, updated_at
       ) VALUES (?, ?, ?, ?, ?)`,
      targetDocumentId,
      input.sourceType,
      input.sourceId,
      excerpt,
      input.now,
    );
  }
}

/** Removes all `document_backlinks` rows referencing a permanently purged Document, Task, or Project. */
export function purgeDocumentBacklinksForEntity(
  tx: SqliteExecutor,
  entityType: string,
  entityId: string,
): void {
  if (entityType === "document") {
    tx.run(
      "DELETE FROM document_backlinks WHERE target_document_id = ? OR (source_type = 'document' AND source_id = ?)",
      entityId,
      entityId,
    );
    return;
  }
  if (entityType === "task" || entityType === "project") {
    tx.run(
      "DELETE FROM document_backlinks WHERE source_type = ? AND source_id = ?",
      entityType,
      entityId,
    );
  }
}

function existingOptionalTables(store: SqliteStore): Set<string> {
  return new Set(
    store
      .all(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name IN ('tasks', 'task_statuses', 'projects')`,
      )
      .map((raw) => tableNameRowSchema.parse(raw).name),
  );
}

/**
 * Lists all live (non-deleted) Documents, Tasks, and Projects mentioning `targetDocumentId`.
 * Filters `deleted_at IS NULL` live so soft-deleting hides immediately and restoring reappears immediately.
 */
export function handleListDocumentBacklinksQuery(
  ctx: WorkspaceQueryContext,
  payload: unknown,
): DocumentBacklinkItem[] {
  const parsed = listDocumentBacklinksInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Document ID.");
  }
  const targetDocumentId = parsed.data;
  const items: DocumentBacklinkItem[] = [];

  const docRows = ctx.store.all(
    `SELECT
       d.id AS sourceId,
       d.title AS title,
       d.short_id AS shortId,
       d.icon AS icon,
       b.excerpt AS excerpt,
       b.updated_at AS updatedAt
     FROM document_backlinks b
     INNER JOIN documents d ON d.id = b.source_id
     WHERE b.target_document_id = ?
       AND b.source_type = 'document'
       AND d.deleted_at IS NULL`,
    targetDocumentId,
  );
  for (const raw of docRows) {
    const row = documentBacklinkRowSchema.parse(raw);
    items.push({
      sourceType: "document",
      sourceId: row.sourceId,
      title: row.title,
      shortId: row.shortId,
      icon: row.icon,
      excerpt: row.excerpt,
      updatedAt: row.updatedAt,
    });
  }

  const optionalTables = existingOptionalTables(ctx.store);

  if (optionalTables.has("tasks")) {
    const statusById = new Map<string, TaskBacklinkStatus>();
    if (optionalTables.has("task_statuses")) {
      for (const raw of ctx.store.all(
        `SELECT id, name, category, color,
                merged_into_id AS mergedIntoId, deleted_at AS deletedAt
         FROM task_statuses`,
      )) {
        const status = taskBacklinkStatusSchema.parse(raw);
        statusById.set(status.id, status);
      }
    }
    const taskRows = ctx.store.all(
      `SELECT
         t.id AS sourceId,
         t.number AS taskNumber,
         t.title AS title,
         t.status_id AS statusId,
         b.excerpt AS excerpt,
         b.updated_at AS updatedAt
       FROM document_backlinks b
       INNER JOIN tasks t ON t.id = b.source_id
       WHERE b.target_document_id = ?
         AND b.source_type = 'task'
         AND t.deleted_at IS NULL`,
      targetDocumentId,
    );
    for (const raw of taskRows) {
      const row = taskBacklinkRowSchema.parse(raw);
      const status = resolveBacklinkTaskStatus(row.statusId, statusById);
      items.push({
        sourceType: "task",
        sourceId: row.sourceId,
        title: row.title,
        taskKey: `${ctx.workspaceKey}-${String(row.taskNumber)}`,
        taskNumber: row.taskNumber,
        statusName: status?.name ?? null,
        statusCategory: status?.category ?? null,
        statusColor: status?.color ?? null,
        excerpt: row.excerpt,
        updatedAt: row.updatedAt,
      });
    }
  }

  if (optionalTables.has("projects")) {
    const projectRows = ctx.store.all(
      `SELECT
         p.id AS sourceId,
         p.short_id AS shortId,
         p.name AS title,
         p.icon AS icon,
         p.status AS projectStatus,
         b.excerpt AS excerpt,
         b.updated_at AS updatedAt
       FROM document_backlinks b
       INNER JOIN projects p ON p.id = b.source_id
       WHERE b.target_document_id = ?
         AND b.source_type = 'project'
         AND p.deleted_at IS NULL`,
      targetDocumentId,
    );
    for (const raw of projectRows) {
      const row = projectBacklinkRowSchema.parse(raw);
      items.push({
        sourceType: "project",
        sourceId: row.sourceId,
        title: row.title,
        shortId: row.shortId,
        icon: row.icon,
        projectStatus: row.projectStatus,
        excerpt: row.excerpt,
        updatedAt: row.updatedAt,
      });
    }
  }

  items.sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      a.sourceType.localeCompare(b.sourceType) ||
      a.sourceId.localeCompare(b.sourceId),
  );
  return items;
}
