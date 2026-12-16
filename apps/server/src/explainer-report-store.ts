import { z } from "zod";

import { reportEvidenceKey } from "./explainer-report-intake.ts";
import type { ExplainerStore } from "./explainer-store.ts";

export const reportDecisionSchema = z.enum(["dismiss", "take_down"]);
type Decision = z.infer<typeof reportDecisionSchema>;

const reportRowSchema = z.object({
  id: z.uuid(),
  ownerId: z.string(),
  explainerId: z.uuid(),
  slug: z.uuid(),
  version: z.number().int().positive(),
  reason: z.string(),
  details: z.string(),
  createdAt: z.number().int(),
  operatorId: z.string().nullable(),
  decision: reportDecisionSchema.nullable(),
  decidedAt: z.number().int().nullable(),
  completedAt: z.number().int().nullable(),
});
type ReportRow = z.infer<typeof reportRowSchema>;

const fields =
  "id, owner_id AS ownerId, explainer_id AS explainerId, slug, version, reason, details, " +
  "created_at AS createdAt, operator_id AS operatorId, decision, decided_at AS decidedAt, " +
  "completed_at AS completedAt";
const queueLimit = 100;
const TAKEDOWN_RETRY_DELAY_MS = 5 * 60 * 1000;
const INTAKE_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function listExplainerReports(db: D1Database): Promise<ReportRow[]> {
  const result = await db
    .prepare(
      `SELECT ${fields} FROM explainer_reports WHERE intake_completed_at > 0 AND completed_at IS NULL ORDER BY created_at, id LIMIT ?`,
    )
    .bind(queueLimit)
    .all();
  return z.array(reportRowSchema).parse(result.results);
}

export async function readExplainerReport(db: D1Database, id: string): Promise<ReportRow | null> {
  const report = await db
    .prepare(`SELECT ${fields} FROM explainer_reports WHERE id = ? AND intake_completed_at > 0`)
    .bind(id)
    .first();
  return report ? reportRowSchema.parse(report) : null;
}

async function finishTakedown(
  db: D1Database,
  stores: DurableObjectNamespace<ExplainerStore>,
  report: ReportRow,
): Promise<boolean> {
  const removal = await stores
    .getByName(report.ownerId)
    .takeDownPublicLink(report.explainerId, report.id, report.slug);
  if (!removal) return false;
  await db.batch([
    db
      .prepare(
        `INSERT INTO account_notifications (id, account_id, kind, payload, created_at)
       SELECT ?, ?, 'explainer_public_removed', ?, ?
       WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND deleting = 0)
       ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        removal.decisionId,
        report.ownerId,
        JSON.stringify({ explainerId: report.explainerId }),
        removal.removedAt,
        report.ownerId,
      ),
    db
      .prepare(
        `UPDATE explainer_reports SET completed_at = ? WHERE id = ? AND completed_at IS NULL`,
      )
      .bind(Date.now(), report.id),
  ]);
  return true;
}

type DecisionOutcome =
  | { status: "done"; report: ReportRow }
  | { status: "missing" | "conflict" | "pending" };

export async function decideExplainerReport(
  db: D1Database,
  stores: DurableObjectNamespace<ExplainerStore>,
  id: string,
  operatorId: string,
  decision: Decision,
): Promise<DecisionOutcome> {
  const now = Date.now();
  await db
    .prepare(
      `UPDATE explainer_reports SET decision = ?, operator_id = ?, decided_at = ?, completed_at = ?
     WHERE id = ? AND intake_completed_at > 0 AND decision IS NULL`,
    )
    .bind(decision, operatorId, now, decision === "dismiss" ? now : null, id)
    .run();
  const report = await readExplainerReport(db, id);
  if (!report) return { status: "missing" };
  if (report.decision !== decision) return { status: "conflict" };
  if (report.completedAt !== null) return { status: "done", report };
  if (!(await finishTakedown(db, stores, report))) return { status: "pending" };
  const completed = await readExplainerReport(db, id);
  return completed ? { status: "done", report: completed } : { status: "missing" };
}

async function purgeInterruptedIntakes(db: D1Database, evidence: R2Bucket): Promise<void> {
  const cutoff = Date.now() - INTAKE_RETRY_WINDOW_MS;
  const rows = await db
    .prepare(
      `SELECT id FROM explainer_reports
     WHERE intake_completed_at = 0 OR (intake_completed_at IS NULL AND created_at <= ?)
     ORDER BY created_at LIMIT ?`,
    )
    .bind(cutoff, queueLimit)
    .all();
  for (const { id } of z.array(z.object({ id: z.uuid() })).parse(rows.results)) {
    const fenced = await db
      .prepare(
        `UPDATE explainer_reports SET intake_completed_at = 0
       WHERE id = ? AND (intake_completed_at IS NULL OR intake_completed_at = 0)
       RETURNING id`,
      )
      .bind(id)
      .first();
    if (!fenced) continue;
    await evidence.delete(reportEvidenceKey(id));
    await db
      .prepare("DELETE FROM explainer_reports WHERE id = ? AND intake_completed_at = 0")
      .bind(id)
      .run();
  }
}

export async function sweepExplainerReports(
  db: D1Database,
  stores: DurableObjectNamespace<ExplainerStore>,
  evidence: R2Bucket | undefined,
): Promise<void> {
  const now = Date.now();
  const result = await db
    .prepare(
      `SELECT ${fields} FROM explainer_reports
     WHERE completed_at IS NULL AND decision = 'take_down' AND retry_after <= ? AND intake_completed_at > 0
     ORDER BY retry_after, created_at, id LIMIT ?`,
    )
    .bind(now, queueLimit)
    .all();
  let retry = false;
  for (const report of z.array(reportRowSchema).parse(result.results)) {
    const claimed = await db
      .prepare(
        `UPDATE explainer_reports SET retry_after = ?
       WHERE id = ? AND completed_at IS NULL AND retry_after <= ? RETURNING id`,
      )
      .bind(now + TAKEDOWN_RETRY_DELAY_MS, report.id, now)
      .first();
    if (!claimed) continue;
    try {
      retry = !(await finishTakedown(db, stores, report)) || retry;
    } catch {
      retry = true;
    }
  }
  await db
    .prepare("DELETE FROM explainer_report_limits WHERE expires_at <= ?")
    .bind(Date.now())
    .run();
  if (evidence) await purgeInterruptedIntakes(db, evidence);
  if (retry) throw new Error("Public Explainer removals are pending retry");
}
