// DecisionCard row parsing and namespaced table validation.
import { z } from "zod";

import type { DecisionCard } from "./types.ts";

const TABLE_PREFIX_PATTERN = /^[a-z][a-z0-9_]*_$/;

const decisionRowSchema = z.object({
  id: z.string(),
  scope_id: z.string(),
  kind: z.string(),
  intent_hash: z.string(),
  status: z.enum(["pending", "answered", "expired", "superseded"]),
  version: z.number().int().positive(),
  payload_json: z.string(),
  answer_json: z.string().nullable(),
  answered_by: z.string().nullable(),
  superseded_by: z.string().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  expires_at: z.number().int().nullable(),
  settled_at: z.number().int().nullable(),
});

export function assertPrefix(prefix: string): void {
  if (!TABLE_PREFIX_PATTERN.test(prefix) || prefix.startsWith("sqlite_")) {
    throw new Error(`Invalid decision card table prefix: "${prefix}"`);
  }
}

export function tableName(prefix: string): string {
  assertPrefix(prefix);
  return `${prefix}decision_cards`;
}

export function parseCardRow(raw: Record<string, unknown>): DecisionCard {
  const row = decisionRowSchema.parse(raw);
  const payload: unknown = JSON.parse(row.payload_json);
  const answer: unknown = row.answer_json !== null ? JSON.parse(row.answer_json) : undefined;
  return {
    id: row.id,
    scopeId: row.scope_id,
    kind: row.kind,
    intentHash: row.intent_hash,
    status: row.status,
    version: row.version,
    payload,
    ...(answer !== undefined && { answer }),
    ...(row.answered_by !== null && { answeredBy: row.answered_by }),
    ...(row.superseded_by !== null && { supersededBy: row.superseded_by }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.expires_at !== null && { expiresAt: row.expires_at }),
    ...(row.settled_at !== null && { settledAt: row.settled_at }),
  };
}
