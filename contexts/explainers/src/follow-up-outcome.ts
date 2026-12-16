import type { SqliteExecutor } from "@sigo/sqlite-store";

import type { FollowUpCommentQuote } from "./follow-up-comment-contract.ts";
import { signedFollowUpSchema } from "./follow-up-contract.ts";
import type { FollowUpDeliveryScope, FollowUpOutcome } from "./follow-up-delivery-contract.ts";
import {
  followUpColumns,
  parseFollowUpRow,
  readFollowUpReceipt,
  type FollowUpReceipt,
  type FollowUpRow,
} from "./follow-up-schema.ts";

export interface OutcomeResult {
  accepted: boolean;
  inboxUpdated?: true;
  addressed?: { id: string; version: number; commentQuotes: FollowUpCommentQuote[] };
}

function readRow(db: SqliteExecutor, id: string, followUpId: string): FollowUpRow | undefined {
  const row = db.get(
    `SELECT ${followUpColumns} FROM follow_up_explainer_queue WHERE explainer_id = ? AND id = ?`,
    id,
    followUpId,
  );
  return row ? parseFollowUpRow(row) : undefined;
}

function saveReceipt(
  db: SqliteExecutor,
  followUpId: string,
  receipt: FollowUpReceipt,
  now?: number,
  resetRead = false,
): void {
  if (now !== undefined && resetRead) {
    db.run(
      "UPDATE follow_up_explainer_queue SET delivery = ?, updated_at = ?, read_at = NULL WHERE id = ?",
      JSON.stringify(receipt),
      now,
      followUpId,
    );
  } else if (now !== undefined) {
    db.run(
      "UPDATE follow_up_explainer_queue SET delivery = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(receipt),
      now,
      followUpId,
    );
  } else {
    db.run(
      "UPDATE follow_up_explainer_queue SET delivery = ? WHERE id = ?",
      JSON.stringify(receipt),
      followUpId,
    );
  }
}

function recordRevision(
  db: SqliteExecutor,
  scope: FollowUpDeliveryScope,
  outcome: Extract<FollowUpOutcome, { state: "revision" }>,
): OutcomeResult {
  const row = readRow(db, outcome.id, outcome.followUpId);
  if (!row) return { accepted: false };
  const intent = signedFollowUpSchema.parse(JSON.parse(row.payload));
  if (outcome.version <= intent.version) return { accepted: false };
  const receipt = db.get(
    "SELECT version FROM explainer_versions WHERE id = ? AND version = ? AND publish_id = ?",
    outcome.id,
    outcome.version,
    outcome.attempt,
  );
  if (!receipt) return { accepted: false };
  const claim = db.get(
    `SELECT attempt FROM follow_up_explainer_delivery_attempts
     WHERE attempt = ? AND follow_up_id = ? AND revision = ? AND environment_id = ? AND generation = ?`,
    outcome.attempt,
    outcome.followUpId,
    outcome.revision,
    scope.environmentId,
    scope.generation,
  );
  if (!claim) return { accepted: false };
  db.run(
    "UPDATE follow_up_explainer_delivery_attempts SET published_version = ? WHERE attempt = ?",
    outcome.version,
    outcome.attempt,
  );
  return {
    accepted: true,
    ...(intent.commentQuotes?.length && {
      addressed: {
        id: outcome.id,
        version: outcome.version,
        commentQuotes: intent.commentQuotes,
      },
    }),
  };
}

export function applyFollowUpOutcome(
  db: SqliteExecutor,
  scope: FollowUpDeliveryScope,
  outcome: FollowUpOutcome,
  now: number,
  currentAttempt: (
    scope: FollowUpDeliveryScope,
    outcome: FollowUpOutcome,
  ) => FollowUpRow | undefined,
): OutcomeResult {
  if (outcome.state === "revision") return recordRevision(db, scope, outcome);
  const row = currentAttempt(scope, outcome);
  const prior = row && readFollowUpReceipt(row);
  if (!prior || prior.generation !== scope.generation || prior.attempt !== outcome.attempt)
    return { accepted: false };
  if (outcome.state === "answered" && prior.answer)
    return { accepted: prior.answer === outcome.answer };
  if (outcome.state === "needs-you" && prior.clarification)
    return { accepted: prior.clarification === outcome.question };
  if (outcome.state === "failed" && prior.failure)
    return { accepted: prior.failure === outcome.failure };
  if (prior.answer || prior.clarification || prior.failure) return { accepted: false };
  if (outcome.state === "active") {
    if (prior.terminal)
      return {
        accepted:
          prior.terminal.coreId === outcome.terminal.coreId &&
          prior.terminal.address === outcome.terminal.address,
      };
    saveReceipt(
      db,
      outcome.followUpId,
      {
        ...prior,
        terminal: outcome.terminal,
        ...(outcome.responder && { responder: outcome.responder }),
        updatedAt: now,
      },
      now,
    );
    return { accepted: true };
  }
  if (outcome.state === "answered") {
    const intent = signedFollowUpSchema.parse(JSON.parse(row.payload));
    if (outcome.checked && intent.kind !== "code-check") return { accepted: false };
    const responder = outcome.responder ?? prior.responder;
    if (outcome.checked) {
      db.run(
        `UPDATE explainer_versions
         SET checked_at = ?, checked_commit = ?
         WHERE id = ? AND version = ?
           AND (checked_at IS NULL OR checked_at < ?)`,
        now,
        outcome.checkedCommit ?? null,
        intent.id,
        intent.version,
        now,
      );
    }
    saveReceipt(
      db,
      outcome.followUpId,
      {
        ...prior,
        answer: outcome.answer,
        ...(responder && { responder }),
        ...(outcome.checked && { checkedAt: now }),
        ...(outcome.checked && outcome.checkedCommit && { checkedCommit: outcome.checkedCommit }),
        updatedAt: now,
      },
      now,
      true,
    );
    return { accepted: true, inboxUpdated: true };
  }
  if (outcome.state === "needs-you") {
    const responder = outcome.responder ?? prior.responder;
    saveReceipt(
      db,
      outcome.followUpId,
      {
        ...prior,
        clarification: outcome.question,
        ...(outcome.choices?.length && { choices: outcome.choices }),
        ...(responder && { responder }),
        updatedAt: now,
      },
      now,
      true,
    );
    return { accepted: true, inboxUpdated: true };
  }
  saveReceipt(db, outcome.followUpId, { ...prior, failure: outcome.failure, updatedAt: now }, now);
  return { accepted: true };
}
