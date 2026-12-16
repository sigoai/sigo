import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import type { ExplainerVersion } from "./contract.ts";
import {
  followUpSchema,
  signedFollowUpSchema,
  type FollowUp,
  type FollowUpList,
  type FollowUpResult,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";
import { followUpHash, followUpQuestion } from "./follow-up-proof.ts";
import type { ExplainerResult } from "./server.ts";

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
  ],
};

const rowSchema = z.object({
  payload: z.string(),
  createdAt: z.number().int(),
  status: z.enum(["waiting", "withdrawn"]),
  originalDigest: z.string(),
  digest: z.string(),
});
type Row = z.infer<typeof rowSchema>;
const columns =
  "payload, created_at AS createdAt, status, original_digest AS originalDigest, digest";
const maxFollowUps = 250;

function publicFollowUp(row: Row): FollowUp {
  return followUpSchema.parse({
    ...signedFollowUpSchema.parse(JSON.parse(row.payload)),
    createdAt: row.createdAt,
    status: row.status,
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
        input.revision !== previous.revision + 1 ||
        followUpQuestion(input) !== followUpQuestion(previous)
      )
        return { ok: false, code: "FOLLOW_UP_CONFLICT" };
      const updated = { ...prior, payload: JSON.stringify(input), digest };
      this.db.run(
        "UPDATE follow_up_explainer_queue SET payload = ?, digest = ? WHERE id = ?",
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

  withdraw(input: WithdrawFollowUp): FollowUpResult<FollowUp> {
    const row = this.read(input.id, input.followUpId);
    if (!row) return { ok: false, code: "NOT_FOUND" };
    const item = publicFollowUp(row);
    if (item.revision !== input.revision) return { ok: false, code: "FOLLOW_UP_CONFLICT" };
    if (row.status === "waiting")
      this.db.run(
        "UPDATE follow_up_explainer_queue SET status = 'withdrawn' WHERE id = ?",
        input.followUpId,
      );
    return { ok: true, value: { ...item, status: "withdrawn" } };
  }
}

export async function verifyFollowUpSource(
  input: SignedFollowUp,
  version: ExplainerResult<ExplainerVersion>,
): Promise<"NOT_FOUND" | "STORAGE_UNAVAILABLE" | "INVALID_FOLLOW_UP_PROOF" | undefined> {
  if (!version.ok) return version.code === "STORAGE_UNAVAILABLE" ? version.code : "NOT_FOUND";
  const [html, note] = await Promise.all([
    followUpHash(version.value.html),
    followUpHash(version.value.sourceNote),
  ]);
  if (input.htmlDigest !== html || input.sourceNoteDigest !== note)
    return "INVALID_FOLLOW_UP_PROOF";
}
