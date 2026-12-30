import { isPersonalAccessTokenBearer } from "@sigo/accounts/contract";
import {
  authenticateForPolicy,
  SESSION_ONLY_CREDENTIAL,
  type AccountService,
} from "@sigo/accounts/server";
import { publicReportProjectionSchema } from "@sigo/explainers/contract";
import { z } from "zod";

import { bearerAuthRequest, readBearerToken } from "./account-sync-auth.ts";
import { jsonResponse, timingSafeSecretMatch } from "./cloud-api-support.ts";
import { reportEvidenceKey } from "./explainer-report-intake.ts";
import {
  decideExplainerReport,
  listExplainerReports,
  readExplainerReport,
  reportDecisionSchema,
} from "./explainer-report-store.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import { readBoundedText } from "./request-body.ts";

const operatorPath = /^\/v1\/operator\/explainer-reports(?:\/([a-f\d-]+)(\/evidence)?)?$/i;
export const isExplainerModerationPath = (path: string): boolean => operatorPath.test(path);

const credentialSchema = z.strictObject({
  operatorId: z.string().min(1),
  secret: z.string().min(32).max(256),
  expiresAt: z.number().int().positive(),
});
const decisionSchema = z.strictObject({ action: reportDecisionSchema });

export interface ExplainerModerationBindings {
  DB: D1Database;
  EXPLAINER_STORE: DurableObjectNamespace<ExplainerStore>;
  EXPLAINER_CONTENT?: R2Bucket;
  SIGO_EXPLAINER_MODERATION_CREDENTIAL?: string;
}

function parseJson(value: string | undefined): unknown {
  try {
    return value === undefined ? undefined : JSON.parse(value);
  } catch {
    return undefined;
  }
}

export async function handleExplainerModeration(
  request: Request,
  accounts: AccountService,
  env: ExplainerModerationBindings,
): Promise<Response> {
  const bearer = readBearerToken(request);
  if (!bearer || isPersonalAccessTokenBearer(bearer))
    return jsonResponse({ error: "session_required" }, 401);
  const auth = await authenticateForPolicy(
    accounts,
    bearerAuthRequest(bearer),
    SESSION_ONLY_CREDENTIAL,
  );
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? jsonResponse({ error: "credential_forbidden" }, 403)
      : jsonResponse({ error: "session_required" }, 401);
  }
  const operatorId = auth.account.accountId;

  const active = credentialSchema.safeParse(parseJson(env.SIGO_EXPLAINER_MODERATION_CREDENTIAL));
  const provided = request.headers.get("X-Sigo-Moderation-Credential");
  if (
    !active.success ||
    active.data.expiresAt <= Date.now() ||
    active.data.operatorId !== operatorId ||
    !provided ||
    provided.length > 256 ||
    !(await timingSafeSecretMatch(provided, active.data.secret))
  )
    return jsonResponse({ error: "operator_required" }, 403);

  const [, id, evidencePath] = operatorPath.exec(new URL(request.url).pathname) ?? [];
  if (id && !z.uuid().safeParse(id).success) return jsonResponse({ error: "not_found" }, 404);
  const { DB: db, EXPLAINER_STORE: stores, EXPLAINER_CONTENT: evidence } = env;
  try {
    if (request.method === "GET") {
      if (!id) return jsonResponse(await listExplainerReports(db));
      const report = await readExplainerReport(db, id);
      if (!report) return jsonResponse({ error: "not_found" }, 404);
      if (!evidencePath) return jsonResponse(report);
      const copy = publicReportProjectionSchema.safeParse(
        await (await evidence?.get(reportEvidenceKey(id)))?.json(),
      );
      if (!copy.success || copy.data.version !== report.version)
        return jsonResponse({ error: "evidence_unavailable" }, 503);
      if (request.headers.get("Accept") === "application/json") {
        const { title, version, byline, publishedAt, html } = copy.data;
        return jsonResponse({ title, version, byline, publishedAt, html });
      }
      return new Response(copy.data.html, {
        headers: {
          "Cache-Control": "no-store",
          "Content-Disposition": 'attachment; filename="reported-explainer.html"',
          "Content-Type": "application/octet-stream",
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    if (request.method !== "POST" || !id || evidencePath)
      return jsonResponse({ error: "method_not_allowed" }, 405);
    const decision = decisionSchema.safeParse(parseJson(await readBoundedText(request, 512)));
    if (!decision.success) return jsonResponse({ error: "invalid_request" }, 400);
    const result = await decideExplainerReport(db, stores, id, operatorId, decision.data.action);
    switch (result.status) {
      case "done":
        return jsonResponse(result.report);
      case "missing":
        return jsonResponse({ error: "not_found" }, 404);
      case "conflict":
        return jsonResponse({ error: "already_decided" }, 409);
      case "pending":
        return jsonResponse({ error: "removal_pending" }, 503);
    }
  } catch {
    return jsonResponse({ error: "moderation_unavailable" }, 503);
  }
}
