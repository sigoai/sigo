import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  MAX_EXPLAINER_COMMENT_LENGTH,
  type ExplainerCommentAnswerAttribution,
} from "./comment-contract.ts";
import type { FollowUpCommentQuote } from "./follow-up-comment-contract.ts";
import { signedFollowUpSchema, type FollowUp, type FollowUpResult } from "./follow-up-contract.ts";
import {
  followUpColumns,
  parseFollowUpRow,
  publicFollowUp,
  readFollowUpReceipt,
  type FollowUpReceipt,
  type FollowUpRow,
} from "./follow-up-schema.ts";

export interface PreparedCommentPost {
  alreadyPosted?: FollowUp;
  quote?: FollowUpCommentQuote;
  answer?: string;
  replyId?: string;
  answeredBy?: ExplainerCommentAnswerAttribution;
  receipt?: FollowUpReceipt;
  row?: FollowUpRow;
}

export async function deterministicCommentReplyId(
  followUpId: string,
  revision: number,
  threadId: string,
): Promise<string> {
  const input = new TextEncoder().encode(
    `sigo-explainer-comment-reply:${followUpId}:${revision}:${threadId}`,
  );
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", input)).slice(0, 16);
  // Set RFC 4122 version 4 and variant bits so standard UUID validators accept it.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function boundCommentReplyText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_EXPLAINER_COMMENT_LENGTH) return trimmed;
  let cut = MAX_EXPLAINER_COMMENT_LENGTH - 1;
  const lastCode = trimmed.charCodeAt(cut - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut -= 1;
  return `${trimmed.slice(0, cut).trimEnd()}\u2026`;
}

export async function prepareCommentPost(
  db: SqliteExecutor,
  id: string,
  followUpId: string,
  threadId: string,
  originAgent?: "claude-code" | "codex",
): Promise<FollowUpResult<PreparedCommentPost>> {
  const raw = db.get(
    `SELECT ${followUpColumns} FROM follow_up_explainer_queue WHERE explainer_id = ? AND id = ?`,
    id,
    followUpId,
  );
  if (!raw) return { ok: false, code: "NOT_FOUND" };
  const row = parseFollowUpRow(raw);
  const intent = signedFollowUpSchema.parse(JSON.parse(row.payload));
  const receipt = readFollowUpReceipt(row);
  if (!receipt?.answer) return { ok: false, code: "FOLLOW_UP_CONFLICT" };
  const quote = intent.commentQuotes?.find((item) => item.threadId === threadId);
  if (!quote) return { ok: false, code: "NOT_FOUND" };
  if (receipt.postedCommentThreads?.[threadId]) {
    return { ok: true, value: { alreadyPosted: publicFollowUp(row) } };
  }
  const replyId = await deterministicCommentReplyId(followUpId, intent.revision, threadId);
  const answeredBy: ExplainerCommentAnswerAttribution = originAgent ?? "agent";
  return {
    ok: true,
    value: {
      quote,
      answer: boundCommentReplyText(receipt.answer),
      replyId,
      answeredBy,
      receipt,
      row,
    },
  };
}

export function markCommentPostRecorded(
  db: SqliteExecutor,
  id: string,
  followUpId: string,
  threadId: string,
  replyId: string,
  now: number,
): FollowUpResult<FollowUp> {
  const raw = db.get(
    `SELECT ${followUpColumns} FROM follow_up_explainer_queue WHERE explainer_id = ? AND id = ?`,
    id,
    followUpId,
  );
  if (!raw) return { ok: false, code: "NOT_FOUND" };
  const row = parseFollowUpRow(raw);
  const receipt = readFollowUpReceipt(row);
  if (!receipt?.answer) return { ok: false, code: "FOLLOW_UP_CONFLICT" };
  const nextReceipt: FollowUpReceipt = {
    ...receipt,
    postedCommentThreads: {
      ...receipt.postedCommentThreads,
      [threadId]: replyId,
    },
    updatedAt: now,
  };
  const delivery = JSON.stringify(nextReceipt);
  db.run(
    "UPDATE follow_up_explainer_queue SET delivery = ?, updated_at = ? WHERE id = ?",
    delivery,
    now,
    followUpId,
  );
  return { ok: true, value: publicFollowUp({ ...row, delivery, updatedAt: now }) };
}
