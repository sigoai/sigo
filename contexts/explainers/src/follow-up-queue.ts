import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  followUpSchema,
  followUpFailureSchema,
  followUpTerminalSchema,
  signedFollowUpSchema,
  type FollowUp,
  type FollowUpList,
  type FollowUpResult,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";
import {
  followUpDeliveryScopeSchema,
  type FollowUpClaim,
  type FollowUpDeliveryScope,
  type FollowUpOutcome,
} from "./follow-up-delivery-contract.ts";
import { followUpQuestion } from "./follow-up-proof.ts";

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
  ],
};

const rowSchema = z.object({
  payload: z.string(),
  createdAt: z.number().int(),
  status: z.enum(["waiting", "withdrawn"]),
  originalDigest: z.string(),
  digest: z.string(),
  delivery: z.string().nullable(),
  publishedVersion: z.number().int().positive().nullable(),
});
type Row = z.infer<typeof rowSchema>;
const columns = `payload, created_at AS createdAt, status, original_digest AS originalDigest, digest, delivery,
   (SELECT MAX(a.published_version) FROM follow_up_explainer_delivery_attempts a
    WHERE a.follow_up_id = follow_up_explainer_queue.id) AS publishedVersion`;
const maxFollowUps = 250;

const receiptSchema = followUpDeliveryScopeSchema.extend({
  attempt: z.uuid(),
  terminal: followUpTerminalSchema.optional(),
  answer: z.string().optional(),
  failure: followUpFailureSchema.optional(),
});

function readReceipt(row: Row) {
  return row.delivery ? receiptSchema.parse(JSON.parse(row.delivery)) : undefined;
}

function publicFollowUp(row: Row): FollowUp {
  const receipt = readReceipt(row);
  const { launch, ...payload } = signedFollowUpSchema.parse(JSON.parse(row.payload));
  return followUpSchema.parse({
    ...payload,
    ...(launch && { requiresRetargetAuthorization: true }),
    createdAt: row.createdAt,
    status: receipt?.answer
      ? "answered"
      : receipt?.failure
        ? "failed"
        : receipt
          ? "active"
          : row.status,
    ...((receipt?.terminal || receipt?.answer) && { responder: "new-agent" }),
    ...(receipt?.terminal && { terminal: receipt.terminal }),
    ...(receipt?.answer && { answer: receipt.answer }),
    ...(receipt?.failure && { failure: receipt.failure }),
    ...(row.publishedVersion && { publishedVersion: row.publishedVersion }),
  });
}

export class FollowUpQueue {
  private readonly db: SqliteExecutor;

  constructor(db: SqliteExecutor) {
    this.db = db;
  }

  list(id: string): FollowUpList {
    const rows = this.db.all(
      `SELECT ${columns} FROM follow_up_explainer_queue WHERE explainer_id = ? ORDER BY created_at, id`,
      id,
    );
    return { items: rows.map((row) => publicFollowUp(rowSchema.parse(row))) };
  }

  private read(id: string, followUpId: string): Row | undefined {
    const row = this.db.get(
      `SELECT ${columns} FROM follow_up_explainer_queue WHERE explainer_id = ? AND id = ?`,
      id,
      followUpId,
    );
    return row ? rowSchema.parse(row) : undefined;
  }

  write(
    input: SignedFollowUp,
    retarget: boolean,
    digest: string,
    now: number,
  ): FollowUpResult<FollowUp> & { changed?: true } {
    const prior = this.read(input.id, input.followUpId);
    if (prior) {
      if (digest === (retarget ? prior.digest : prior.originalDigest))
        return { ok: true, value: publicFollowUp(prior) };
      const previous = signedFollowUpSchema.parse(JSON.parse(prior.payload));
      if (
        !retarget ||
        prior.status !== "waiting" ||
        (prior.delivery !== null && !readReceipt(prior)?.failure) ||
        input.revision !== previous.revision + 1 ||
        (previous.launch !== undefined && input.launch === undefined) ||
        followUpQuestion(input) !== followUpQuestion(previous)
      )
        return { ok: false, code: "FOLLOW_UP_CONFLICT" };
      const updated = { ...prior, payload: JSON.stringify(input), digest, delivery: null };
      this.db.run(
        "UPDATE follow_up_explainer_queue SET payload = ?, digest = ?, delivery = NULL WHERE id = ?",
        updated.payload,
        digest,
        input.followUpId,
      );
      return { ok: true, value: publicFollowUp(updated), changed: true };
    }
    if (retarget) return { ok: false, code: "NOT_FOUND" };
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
    const row = {
      payload: JSON.stringify(input),
      originalDigest: digest,
      digest,
      createdAt: now,
      status: "waiting",
      delivery: null,
      publishedVersion: null,
    } as const;
    this.db.run(
      "INSERT INTO follow_up_explainer_queue (id, explainer_id, original_digest, digest, payload, created_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
      input.followUpId,
      input.id,
      digest,
      digest,
      row.payload,
      row.createdAt,
      row.status,
    );
    return { ok: true, value: publicFollowUp(row), changed: true };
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
    const prior = readReceipt(row);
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

  outcome(scope: FollowUpDeliveryScope, outcome: FollowUpOutcome): boolean {
    if (outcome.state === "revision") return this.recordRevision(scope, outcome);
    const row = this.currentAttempt(scope, outcome);
    const prior = row && readReceipt(row);
    if (!prior || prior.generation !== scope.generation || prior.attempt !== outcome.attempt)
      return false;
    if (outcome.state === "answered" && prior.answer) return prior.answer === outcome.answer;
    if (outcome.state === "failed" && prior.failure) return prior.failure === outcome.failure;
    if (prior.answer || prior.failure) return false;
    if (outcome.state === "active") {
      if (prior.terminal)
        return (
          prior.terminal.coreId === outcome.terminal.coreId &&
          prior.terminal.address === outcome.terminal.address
        );
      this.saveReceipt(outcome.followUpId, { ...prior, terminal: outcome.terminal });
    } else if (outcome.state === "answered") {
      this.saveReceipt(outcome.followUpId, { ...prior, answer: outcome.answer });
    } else {
      this.saveReceipt(outcome.followUpId, { ...prior, failure: outcome.failure });
    }
    return true;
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

  private currentAttempt(scope: FollowUpDeliveryScope, claim: FollowUpClaim): Row | undefined {
    const row = this.read(claim.id, claim.followUpId);
    if (!row || row.status !== "waiting") return;
    const intent = signedFollowUpSchema.parse(JSON.parse(row.payload));
    if (intent.environmentId === scope.environmentId && intent.revision === claim.revision)
      return row;
  }

  private saveReceipt(followUpId: string, receipt: z.infer<typeof receiptSchema>): void {
    this.db.run(
      "UPDATE follow_up_explainer_queue SET delivery = ? WHERE id = ?",
      JSON.stringify(receipt),
      followUpId,
    );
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
}
