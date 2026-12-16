import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { SyncWriteContext } from "@sigo/sync-store";
import { z } from "zod";

import {
  EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
  explainerFollowUpInboxItemSchema,
  followUpChoicesSchema,
  followUpResponderSchema,
  signedFollowUpSchema,
  type ExplainerFollowUpInboxItem,
} from "./follow-up-contract.ts";

const inboxRowSchema = z.object({
  followUpId: z.string(),
  explainerId: z.string(),
  explainerTitle: z.string(),
  payload: z.string(),
  delivery: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int().nullable(),
  readAt: z.number().int().nullable(),
  agent: z.string().nullable(),
});

const deliveryPreviewSchema = z.object({
  responder: followUpResponderSchema.optional(),
  answer: z.string().optional(),
  clarification: z.string().optional(),
  choices: followUpChoicesSchema.optional(),
  updatedAt: z.number().int().nonnegative().optional(),
});

function truncatePreview(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  if (normalized.length <= 280) return normalized;
  return `${normalized.slice(0, 277).trimEnd()}...`;
}

function projectInboxRow(raw: unknown): ExplainerFollowUpInboxItem | undefined {
  const row = inboxRowSchema.parse(raw);
  if (!row.delivery) return undefined;
  const delivery = deliveryPreviewSchema.parse(JSON.parse(row.delivery));
  const status = delivery.clarification ? "needs-you" : delivery.answer ? "answered" : undefined;
  const body = delivery.clarification ?? delivery.answer;
  if (!status || !body) return undefined;
  const preview = truncatePreview(body);
  if (!preview) return undefined;
  const payload = signedFollowUpSchema.parse(JSON.parse(row.payload));
  const agent = row.agent === "claude-code" || row.agent === "codex" ? row.agent : undefined;
  return explainerFollowUpInboxItemSchema.parse({
    followUpId: row.followUpId,
    explainerId: row.explainerId,
    explainerTitle: row.explainerTitle,
    status,
    responder: delivery.responder ?? "new-agent",
    ...(agent && { agent }),
    question: payload.question,
    preview,
    ...(delivery.choices?.length && { choices: delivery.choices }),
    updatedAt: row.updatedAt ?? delivery.updatedAt ?? row.createdAt,
    readAt: row.readAt,
  });
}

const inboxSelect = `
  SELECT q.id AS followUpId,
         q.explainer_id AS explainerId,
         e.title AS explainerTitle,
         q.payload AS payload,
         q.delivery AS delivery,
         q.created_at AS createdAt,
         q.updated_at AS updatedAt,
         q.read_at AS readAt,
         json_extract(v.origin, '$.conversation.agent') AS agent
  FROM follow_up_explainer_queue q
  JOIN explainer_summaries e ON e.id = q.explainer_id
  LEFT JOIN explainer_versions v
    ON v.id = q.explainer_id AND v.version = CAST(json_extract(q.payload, '$.version') AS INTEGER)
`;

export function listFollowUpInboxItems(db: SqliteExecutor): ExplainerFollowUpInboxItem[] {
  const rows = db.all(
    `${inboxSelect}
     WHERE e.deleted_at IS NULL
       AND q.status = 'waiting'
       AND q.delivery IS NOT NULL
       AND (json_extract(q.delivery, '$.answer') IS NOT NULL
            OR json_extract(q.delivery, '$.clarification') IS NOT NULL)
     ORDER BY COALESCE(q.updated_at, q.created_at) DESC, q.id DESC
     LIMIT 100`,
  );
  return rows.flatMap((row) => {
    const item = projectInboxRow(row);
    return item ? [item] : [];
  });
}

export function readFollowUpInboxItem(
  db: SqliteExecutor,
  explainerId: string,
  followUpId: string,
): ExplainerFollowUpInboxItem | undefined {
  const row = db.get(
    `${inboxSelect}
     WHERE e.deleted_at IS NULL AND q.explainer_id = ? AND q.id = ?`,
    explainerId,
    followUpId,
  );
  return row ? projectInboxRow(row) : undefined;
}

export function emitFollowUpInboxUpsert(
  system: SyncWriteContext,
  explainerId: string,
  followUpId: string,
): void {
  const item = readFollowUpInboxItem(system.tx, explainerId, followUpId);
  if (!item) return;
  system.emitChange({
    collection: EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
    op: "upsert",
    entityId: item.followUpId,
    payload: item,
  });
}

export function emitFollowUpInboxDelete(system: SyncWriteContext, followUpId: string): void {
  system.emitChange({
    collection: EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
    op: "delete",
    entityId: followUpId,
    payload: null,
  });
}

export function emitExplainerFollowUpInboxVisibility(
  system: SyncWriteContext,
  explainerId: string,
  visible: boolean,
): void {
  const rows = system.tx.all(
    `${inboxSelect}
     WHERE q.explainer_id = ?
       AND q.status = 'waiting'
       AND q.delivery IS NOT NULL
       AND (json_extract(q.delivery, '$.answer') IS NOT NULL
            OR json_extract(q.delivery, '$.clarification') IS NOT NULL)`,
    explainerId,
  );
  for (const raw of rows) {
    const item = projectInboxRow(raw);
    if (!item) continue;
    if (visible) {
      system.emitChange({
        collection: EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
        op: "upsert",
        entityId: item.followUpId,
        payload: item,
      });
    } else {
      emitFollowUpInboxDelete(system, item.followUpId);
    }
  }
}
