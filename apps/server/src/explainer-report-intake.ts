import {
  publicRemovalKey,
  publicReportProjectionSchema,
  publicReportRoutingSchema,
  publicReportSchema,
  publicRoutingKey,
  type PublicReportIntake,
  type PublicReportResult,
} from "@sigo/explainers/contract";
import { WorkerEntrypoint } from "cloudflare:workers";

const REPORT_WINDOW_MS = 60 * 60 * 1000;
const REPORTS_PER_WINDOW = 3;

interface ReportIntakeEnv {
  DB: D1Database;
  EXPLAINER_CONTENT?: R2Bucket;
  EXPLAINER_PUBLIC_CONTENT?: R2Bucket;
  SIGO_PUBLIC_EXPLAINERS_ENABLED?: string;
  SIGO_PUBLIC_EXPLAINERS_ORIGIN?: string;
  SIGO_EXPLAINERS_ENABLED?: string;
  BETTER_AUTH_SECRET?: string;
}

export const reportEvidenceKey = (id: string): string => `moderation-evidence/${id}`;

async function takeSourceSlot(db: D1Database, source: string, secret: string): Promise<boolean> {
  const now = Date.now();
  const window = Math.floor(now / REPORT_WINDOW_MS);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`explainer-report:${window}:${source}`),
  );
  const fingerprint = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const result = await db
    .prepare(
      `INSERT INTO explainer_report_limits (source, expires_at, count) VALUES (?, ?, 1)
     ON CONFLICT(source) DO UPDATE SET count = count + 1 WHERE count < ?
     RETURNING count`,
    )
    .bind(fingerprint, (window + 1) * REPORT_WINDOW_MS, REPORTS_PER_WINDOW)
    .first();
  return result !== null;
}

// This named entrypoint is available only via the public Worker's service binding.
export class ExplainerReportIntake
  extends WorkerEntrypoint<ReportIntakeEnv>
  implements PublicReportIntake
{
  async submit(input: unknown, source: string): Promise<PublicReportResult> {
    const {
      DB: db,
      EXPLAINER_CONTENT: evidence,
      EXPLAINER_PUBLIC_CONTENT: published,
      BETTER_AUTH_SECRET: secret,
    } = this.env;
    if (
      !evidence ||
      !published ||
      !secret ||
      this.env.SIGO_EXPLAINERS_ENABLED === "false" ||
      this.env.SIGO_PUBLIC_EXPLAINERS_ENABLED !== "true" ||
      !this.env.SIGO_PUBLIC_EXPLAINERS_ORIGIN
    )
      return "unavailable";
    const report = publicReportSchema.safeParse(input);
    if (!report.success || !/^[a-f\d:.]{3,45}$/i.test(source)) return "invalid";
    const { slug, projection, reason, details } = report.data;

    try {
      const blob = await published.get(slug);
      const copy = publicReportProjectionSchema.safeParse(await blob?.json());
      if (
        !copy.success ||
        copy.data.projection !== projection ||
        (await published.head(publicRemovalKey(copy.data.removalKey)))
      )
        return "stale";
      const route = publicReportRoutingSchema.safeParse(
        await (await evidence.get(publicRoutingKey(slug)))?.json(),
      );
      if (!route.success) return "stale";
      if (!(await takeSourceSlot(db, source, secret))) return "limited";

      const id = crypto.randomUUID();
      const { accountId, explainerId } = route.data;
      await db
        .prepare(
          `INSERT INTO explainer_reports (id, owner_id, explainer_id, slug, version, reason, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, accountId, explainerId, slug, copy.data.version, reason, details, Date.now())
        .run();
      await evidence.put(reportEvidenceKey(id), JSON.stringify(copy.data));
      const result = await db
        .prepare(
          "UPDATE explainer_reports SET intake_completed_at = ? WHERE id = ? AND intake_completed_at IS NULL",
        )
        .bind(Date.now(), id)
        .run();
      if (result.meta.changes === 0) {
        await evidence.delete(reportEvidenceKey(id));
        return "unavailable";
      }
      return "accepted";
    } catch {
      return "unavailable";
    }
  }
}
