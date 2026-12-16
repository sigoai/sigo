import type { NamespaceMigrationSet } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  followUpChoicesSchema,
  followUpFailureSchema,
  followUpResponderSchema,
  followUpSchema,
  followUpTerminalSchema,
  followUpTurnSchema,
  signedFollowUpSchema,
  type FollowUp,
  type FollowUpTurn,
  type SignedFollowUp,
} from "./follow-up-contract.ts";
import { followUpDeliveryScopeSchema } from "./follow-up-delivery-contract.ts";
import { explainerCommitSchema } from "./origin-contract.ts";

export const followUpMigrations: NamespaceMigrationSet = {
  namespace: "explainer-follow-ups",
  prefix: "follow_up_explainer_",
  migrations: [
    {
      version: 1,
      name: "create_follow_up_queue",
      sql: `
    CREATE TABLE follow_up_explainer_queue (
      id TEXT PRIMARY KEY,
      explainer_id TEXT NOT NULL REFERENCES explainer_summaries(id) ON DELETE CASCADE,
      original_digest TEXT NOT NULL,
      digest TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('waiting', 'withdrawn'))
    );
    CREATE INDEX follow_up_explainer_by_explainer ON follow_up_explainer_queue (explainer_id, created_at, id);
  `,
    },
    {
      version: 2,
      name: "add_environment_delivery",
      sql: `
        ALTER TABLE follow_up_explainer_queue ADD COLUMN delivery TEXT;
        CREATE TABLE follow_up_explainer_delivery_attempts (
          attempt TEXT PRIMARY KEY,
          follow_up_id TEXT NOT NULL REFERENCES follow_up_explainer_queue(id) ON DELETE CASCADE,
          revision INTEGER NOT NULL,
          environment_id TEXT NOT NULL,
          generation TEXT NOT NULL,
          published_version INTEGER,
          UNIQUE (follow_up_id, revision)
        );
        CREATE INDEX follow_up_explainer_waiting_target ON follow_up_explainer_queue (
          json_extract(payload, '$.environmentId'), created_at, id
        ) WHERE status = 'waiting' AND delivery IS NULL;
      `,
    },
    {
      version: 3,
      name: "add_follow_up_history_and_inbox_state",
      sql: `
        ALTER TABLE follow_up_explainer_queue ADD COLUMN history TEXT;
        ALTER TABLE follow_up_explainer_queue ADD COLUMN updated_at INTEGER;
        ALTER TABLE follow_up_explainer_queue ADD COLUMN read_at INTEGER;
      `,
    },
  ],
};

export interface FollowUpRow {
  payload: string;
  createdAt: number;
  updatedAt: number | null;
  readAt: number | null;
  status: "waiting" | "withdrawn";
  originalDigest: string;
  digest: string;
  delivery: string | null;
  history: string | null;
  publishedVersion: number | null;
}

const followUpRowSchema = z.object({
  payload: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int().nullable(),
  readAt: z.number().int().nullable(),
  status: z.enum(["waiting", "withdrawn"]),
  originalDigest: z.string(),
  digest: z.string(),
  delivery: z.string().nullable(),
  history: z.string().nullable(),
  publishedVersion: z.number().int().positive().nullable(),
});

export function parseFollowUpRow(raw: unknown): FollowUpRow {
  return followUpRowSchema.parse(raw);
}

export const followUpColumns: string = `payload, created_at AS createdAt, updated_at AS updatedAt, read_at AS readAt, status, original_digest AS originalDigest, digest, delivery, history,
   (SELECT MAX(a.published_version) FROM follow_up_explainer_delivery_attempts a
    WHERE a.follow_up_id = follow_up_explainer_queue.id) AS publishedVersion`;

export interface FollowUpReceipt {
  environmentId: string;
  generation: string;
  attempt: string;
  responder?: "original-conversation" | "new-agent" | undefined;
  terminal?: { coreId: string; address: string } | undefined;
  answer?: string | undefined;
  clarification?: string | undefined;
  choices?: string[] | undefined;
  failure?:
    | "untrusted-device"
    | "invalid-proof"
    | "source-unavailable"
    | "repository-unavailable"
    | "agent-unavailable"
    | "launch-unconfirmed"
    | "agent-exited"
    | undefined;
  postedCommentThreads?: Record<string, string> | undefined;
  checkedAt?: number | undefined;
  checkedCommit?: string | undefined;
  updatedAt?: number | undefined;
}

const followUpReceiptSchema = followUpDeliveryScopeSchema.extend({
  attempt: z.uuid(),
  responder: followUpResponderSchema.optional(),
  terminal: followUpTerminalSchema.optional(),
  answer: z.string().optional(),
  clarification: z.string().optional(),
  choices: followUpChoicesSchema.optional(),
  failure: followUpFailureSchema.optional(),
  postedCommentThreads: z.record(z.uuid(), z.uuid()).optional(),
  checkedAt: z.number().int().nonnegative().optional(),
  checkedCommit: explainerCommitSchema.optional(),
  updatedAt: z.number().int().nonnegative().optional(),
});

export function readFollowUpReceipt(row: FollowUpRow): FollowUpReceipt | undefined {
  return row.delivery ? followUpReceiptSchema.parse(JSON.parse(row.delivery)) : undefined;
}

export function readFollowUpHistory(row: FollowUpRow): FollowUpTurn[] {
  return row.history ? z.array(followUpTurnSchema).parse(JSON.parse(row.history)) : [];
}

export function sameFollowUpAnchorScope(a: SignedFollowUp, b: SignedFollowUp): boolean {
  return (
    a.id === b.id &&
    a.followUpId === b.followUpId &&
    a.version === b.version &&
    a.htmlDigest === b.htmlDigest &&
    a.sourceNoteDigest === b.sourceNoteDigest &&
    (a.kind ?? "question") === (b.kind ?? "question") &&
    JSON.stringify(a.commentQuotes ?? []) === JSON.stringify(b.commentQuotes ?? []) &&
    JSON.stringify(a.anchor) === JSON.stringify(b.anchor)
  );
}

export function publicFollowUp(row: FollowUpRow): FollowUp {
  const receipt = readFollowUpReceipt(row);
  const turns = readFollowUpHistory(row);
  const { launch, expectedResponder, ...payload } = signedFollowUpSchema.parse(
    JSON.parse(row.payload),
  );
  const responder =
    receipt?.responder ??
    (receipt?.terminal || receipt?.answer || receipt?.clarification ? "new-agent" : undefined);
  const answer = receipt?.answer ?? receipt?.clarification;
  const postedCommentThreadIds = receipt?.postedCommentThreads
    ? Object.keys(receipt.postedCommentThreads)
    : undefined;
  return followUpSchema.parse({
    ...payload,
    ...(launch && { requiresRetargetAuthorization: true }),
    ...(expectedResponder && { expectedResponder }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? receipt?.updatedAt ?? row.createdAt,
    readAt: row.readAt,
    status: receipt?.answer
      ? "answered"
      : receipt?.clarification
        ? "needs-you"
        : receipt?.failure
          ? "failed"
          : receipt
            ? "active"
            : row.status,
    ...(responder && { responder }),
    ...(receipt?.terminal && { terminal: receipt.terminal }),
    ...(answer && { answer }),
    ...(receipt?.choices?.length && { choices: receipt.choices }),
    ...(turns.length > 0 && { turns }),
    ...(receipt?.failure && { failure: receipt.failure }),
    ...(row.publishedVersion && { publishedVersion: row.publishedVersion }),
    ...(postedCommentThreadIds?.length && { postedCommentThreadIds }),
    ...(receipt?.checkedAt !== undefined && { checkedAt: receipt.checkedAt }),
    ...(receipt?.checkedCommit && { checkedCommit: receipt.checkedCommit }),
  });
}
