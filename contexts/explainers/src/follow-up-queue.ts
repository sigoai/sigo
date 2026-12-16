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
import { followUpQuestion } from "./follow-up-proof.ts";
import {
  followUpColumns,
  parseFollowUpRow,
  publicFollowUp,
  readFollowUpHistory,
  readFollowUpReceipt,
  sameFollowUpAnchorScope,
  type FollowUpReceipt,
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
    this.saveReceipt(claim.followUpId, { ...scope, attempt: claim.attempt });
    return true;
  }

  outcome(
    scope: FollowUpDeliveryScope,
    outcome: FollowUpOutcome,
    now: number,
  ): { accepted: boolean; inboxUpdated?: true } {
    if (outcome.state === "revision") return { accepted: this.recordRevision(scope, outcome) };
    const row = this.currentAttempt(scope, outcome);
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
      this.saveReceipt(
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
      const responder = outcome.responder ?? prior.responder;
      this.saveReceipt(
        outcome.followUpId,
        { ...prior, answer: outcome.answer, ...(responder && { responder }), updatedAt: now },
        now,
        true,
      );
      return { accepted: true, inboxUpdated: true };
    }
    if (outcome.state === "needs-you") {
      const responder = outcome.responder ?? prior.responder;
      this.saveReceipt(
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
    this.saveReceipt(
      outcome.followUpId,
      { ...prior, failure: outcome.failure, updatedAt: now },
      now,
    );
    return { accepted: true };
  }

  private recordRevision(
    scope: FollowUpDeliveryScope,
    outcome: Extract<FollowUpOutcome, { state: "revision" }>,
  ): boolean {
    const row = this.read(outcome.id, outcome.followUpId);
    if (!row) return false;
    const intent = signedFollowUpSchema.parse(JSON.parse(row.payload));
    if (outcome.version <= intent.version) return false;
    const receipt = this.db.get(
      "SELECT version FROM explainer_versions WHERE id = ? AND version = ? AND publish_id = ?",
      outcome.id,
      outcome.version,
      outcome.attempt,
    );
    if (!receipt) return false;
    const claim = this.db.get(
      `SELECT attempt FROM follow_up_explainer_delivery_attempts
       WHERE attempt = ? AND follow_up_id = ? AND revision = ? AND environment_id = ? AND generation = ?`,
      outcome.attempt,
      outcome.followUpId,
      outcome.revision,
      scope.environmentId,
      scope.generation,
    );
    if (!claim) return false;
    this.db.run(
      "UPDATE follow_up_explainer_delivery_attempts SET published_version = ? WHERE attempt = ?",
      outcome.version,
      outcome.attempt,
    );
    return true;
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

  private saveReceipt(
    followUpId: string,
    receipt: FollowUpReceipt,
    now?: number,
    resetRead = false,
  ): void {
    if (now !== undefined && resetRead) {
      this.db.run(
        "UPDATE follow_up_explainer_queue SET delivery = ?, updated_at = ?, read_at = NULL WHERE id = ?",
        JSON.stringify(receipt),
        now,
        followUpId,
      );
    } else if (now !== undefined) {
      this.db.run(
        "UPDATE follow_up_explainer_queue SET delivery = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(receipt),
        now,
        followUpId,
      );
    } else {
      this.db.run(
        "UPDATE follow_up_explainer_queue SET delivery = ? WHERE id = ?",
        JSON.stringify(receipt),
        followUpId,
      );
    }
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
