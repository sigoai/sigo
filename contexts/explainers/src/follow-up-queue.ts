import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import type { FollowUpWriteMode } from "./follow-up-api.ts";
import {
  signedFollowUpSchema,
  type FollowUp,
  type FollowUpList,
  type FollowUpResult,
  type FollowUpTurn,
  type ReadFollowUp,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";
import {
  type FollowUpClaim,
  type FollowUpDeliveryScope,
  type FollowUpOutcome,
} from "./follow-up-delivery-contract.ts";
import { applyFollowUpOutcome, type OutcomeResult } from "./follow-up-outcome.ts";
import { followUpQuestion } from "./follow-up-proof.ts";
import {
  followUpColumns,
  parseFollowUpRow,
  publicFollowUp,
  readFollowUpHistory,
  readFollowUpReceipt,
  sameFollowUpAnchorScope,
  type FollowUpRow,
} from "./follow-up-schema.ts";

export { followUpMigrations } from "./follow-up-schema.ts";

const maxFollowUps = 250;

export class FollowUpQueue {
  private readonly db: SqliteExecutor;

  constructor(db: SqliteExecutor) {
    this.db = db;
  }

  list(id: string): FollowUpList {
    const rows = this.db.all(
      `SELECT ${followUpColumns} FROM follow_up_explainer_queue WHERE explainer_id = ? ORDER BY created_at, id`,
      id,
    );
    return { items: rows.map((row) => publicFollowUp(parseFollowUpRow(row))) };
  }

  private read(id: string, followUpId: string): FollowUpRow | undefined {
    const row = this.db.get(
      `SELECT ${followUpColumns} FROM follow_up_explainer_queue WHERE explainer_id = ? AND id = ?`,
      id,
      followUpId,
    );
    return row ? parseFollowUpRow(row) : undefined;
  }

  write(
    input: SignedFollowUp,
    mode: FollowUpWriteMode,
    digest: string,
    now: number,
    originEnvironmentId?: string,
  ): FollowUpResult<FollowUp> & { changed?: true; clearedInbox?: true } {
    const prior = this.read(input.id, input.followUpId);
    if (prior) return this.updateExisting(prior, input, mode, digest, now, originEnvironmentId);
    if (mode !== "enqueue") return { ok: false, code: "NOT_FOUND" };
    if (
      input.revision !== 1 ||
      this.db.get("SELECT id FROM follow_up_explainer_queue WHERE id = ?", input.followUpId)
    )
      return { ok: false, code: "FOLLOW_UP_CONFLICT" };
    if (
      this.db.get(
        "SELECT id FROM follow_up_explainer_queue WHERE explainer_id = ? LIMIT 1 OFFSET ?",
        input.id,
        maxFollowUps - 1,
      )
    )
      return { ok: false, code: "FOLLOW_UP_LIMIT" };
    const row: FollowUpRow = {
      payload: JSON.stringify(input),
      originalDigest: digest,
      digest,
      createdAt: now,
      updatedAt: now,
      readAt: null,
      status: "waiting",
      delivery: null,
      history: null,
      publishedVersion: null,
    };
    this.db.run(
      "INSERT INTO follow_up_explainer_queue (id, explainer_id, original_digest, digest, payload, created_at, updated_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      input.followUpId,
      input.id,
      digest,
      digest,
      row.payload,
      row.createdAt,
      row.updatedAt,
      row.status,
    );
    return { ok: true, value: publicFollowUp(row), changed: true };
  }

  private updateExisting(
    prior: FollowUpRow,
    input: SignedFollowUp,
    mode: FollowUpWriteMode,
    digest: string,
    now: number,
    originEnvironmentId?: string,
  ): FollowUpResult<FollowUp> & { changed?: true; clearedInbox?: true } {
    if (digest === (mode === "enqueue" ? prior.originalDigest : prior.digest))
      return { ok: true, value: publicFollowUp(prior) };
    const previous = signedFollowUpSchema.parse(JSON.parse(prior.payload));
    const priorReceipt = readFollowUpReceipt(prior);
    if (mode === "reply") {
      const priorAnswer = priorReceipt?.answer ?? priorReceipt?.clarification;
      const targetsNonOrigin =
        originEnvironmentId !== undefined && input.environmentId !== originEnvironmentId;
      const dropsPriorLaunch =
        previous.launch !== undefined &&
        (!originEnvironmentId || input.environmentId !== originEnvironmentId);
      if (
        prior.status !== "waiting" ||
        !priorReceipt ||
        !priorAnswer ||
        input.revision !== previous.revision + 1 ||
        ((targetsNonOrigin || dropsPriorLaunch) && input.launch === undefined) ||
        !sameFollowUpAnchorScope(input, previous)
      )
        return { ok: false, code: "FOLLOW_UP_CONFLICT" };
      const turns: FollowUpTurn[] = [
        ...readFollowUpHistory(prior),
        {
          question: previous.question,
          answer: priorAnswer,
          kind: priorReceipt.answer ? "answered" : "needs-you",
          responder: priorReceipt.responder ?? "new-agent",
          ...(priorReceipt.choices?.length && { choices: priorReceipt.choices }),
          createdAt: prior.updatedAt ?? priorReceipt.updatedAt ?? prior.createdAt,
        },
      ];
      const history = JSON.stringify(turns);
      const updated: FollowUpRow = {
        ...prior,
        payload: JSON.stringify(input),
        digest,
        delivery: null,
        history,
        updatedAt: now,
        readAt: null,
      };
      this.db.run(
        "UPDATE follow_up_explainer_queue SET payload = ?, digest = ?, delivery = NULL, history = ?, updated_at = ?, read_at = NULL WHERE id = ?",
        updated.payload,
        digest,
        history,
        now,
        input.followUpId,
      );
      return { ok: true, value: publicFollowUp(updated), changed: true, clearedInbox: true };
    }
    if (
      mode !== "retarget" ||
      prior.status !== "waiting" ||
      (prior.delivery !== null && !priorReceipt?.failure) ||
      input.revision !== previous.revision + 1 ||
      (previous.launch !== undefined && input.launch === undefined) ||
      followUpQuestion(input) !== followUpQuestion(previous)
    )
      return { ok: false, code: "FOLLOW_UP_CONFLICT" };
    const updated: FollowUpRow = {
      ...prior,
      payload: JSON.stringify(input),
      digest,
      delivery: null,
      updatedAt: now,
    };
    this.db.run(
      "UPDATE follow_up_explainer_queue SET payload = ?, digest = ?, delivery = NULL, updated_at = ? WHERE id = ?",
      updated.payload,
      digest,
      now,
      input.followUpId,
    );
    return { ok: true, value: publicFollowUp(updated), changed: true };
  }

  pending(environmentId: string): SignedFollowUp[] {
    const rows = this.db.all(
      `SELECT q.payload FROM follow_up_explainer_queue q
       JOIN explainer_summaries e ON e.id = q.explainer_id
       WHERE q.status = 'waiting' AND q.delivery IS NULL
         AND json_extract(q.payload, '$.environmentId') = ?
         AND e.deleted_at IS NULL
       ORDER BY q.created_at, q.id LIMIT 16`,
      environmentId,
    );
    return rows.map((row) =>
      signedFollowUpSchema.parse(JSON.parse(z.object({ payload: z.string() }).parse(row).payload)),
    );
  }

  claim(scope: FollowUpDeliveryScope, claim: FollowUpClaim): boolean {
    const row = this.currentAttempt(scope, claim);
    if (!row) return false;
    const prior = readFollowUpReceipt(row);
    if (prior) return prior.generation === scope.generation && prior.attempt === claim.attempt;
    if (
      this.db.get(
        "SELECT attempt FROM follow_up_explainer_delivery_attempts WHERE attempt = ?",
        claim.attempt,
      )
    )
      return false;
    this.db.run(
      `INSERT INTO follow_up_explainer_delivery_attempts
       (attempt, follow_up_id, revision, environment_id, generation) VALUES (?, ?, ?, ?, ?)`,
      claim.attempt,
      claim.followUpId,
      claim.revision,
      scope.environmentId,
      scope.generation,
    );
    this.db.run(
      "UPDATE follow_up_explainer_queue SET delivery = ? WHERE id = ?",
      JSON.stringify({ ...scope, attempt: claim.attempt }),
      claim.followUpId,
    );
    return true;
  }

  outcome(scope: FollowUpDeliveryScope, outcome: FollowUpOutcome, now: number): OutcomeResult {
    return applyFollowUpOutcome(this.db, scope, outcome, now, (deliveryScope, claim) =>
      this.currentAttempt(deliveryScope, claim),
    );
  }

  private currentAttempt(
    scope: FollowUpDeliveryScope,
    claim: FollowUpClaim,
  ): FollowUpRow | undefined {
    const row = this.read(claim.id, claim.followUpId);
    if (!row || row.status !== "waiting") return;
    const intent = signedFollowUpSchema.parse(JSON.parse(row.payload));
    if (intent.environmentId === scope.environmentId && intent.revision === claim.revision)
      return row;
  }

  withdraw(input: WithdrawFollowUp): FollowUpResult<FollowUp> {
    const row = this.read(input.id, input.followUpId);
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const item = publicFollowUp(row);
    if (item.revision !== input.revision || row.delivery !== null)
      return { ok: false, code: "FOLLOW_UP_CONFLICT" };
    if (row.status === "waiting")
      this.db.run(
        "UPDATE follow_up_explainer_queue SET status = 'withdrawn' WHERE id = ?",
        input.followUpId,
      );
    return { ok: true, value: { ...item, status: "withdrawn" } };
  }

  markRead(input: ReadFollowUp, now: number): FollowUpResult<FollowUp> & { changed?: true } {
    const row = this.read(input.id, input.followUpId);
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (row.readAt !== null) return { ok: true, value: publicFollowUp(row) };
    this.db.run(
      "UPDATE follow_up_explainer_queue SET read_at = ? WHERE id = ? AND read_at IS NULL",
      now,
      input.followUpId,
    );
    return { ok: true, value: publicFollowUp({ ...row, readAt: now }), changed: true };
  }
}
