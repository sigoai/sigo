import type { ExplainerHistoryDays } from "@sigo/explainers/contract";
import { followUpClaimSchema, followUpOutcomeSchema } from "@sigo/explainers/server";
import { findEnvironmentLinkState } from "@sigo/relay/server";
import { z } from "zod";

import { jsonResponse, verifySignedEnvironment } from "./cloud-api-support.ts";
import type { Database } from "./database.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import { readBoundedText } from "./request-body.ts";

export const EXPLAINER_DELIVERY_PATH =
  /^\/v1\/explainers\/delivery\/([a-zA-Z0-9_-]{1,128})\/(pull|claim|outcome)$/;

interface Dependencies {
  db: Database;
  stores: DurableObjectNamespace<ExplainerStore>;
  accountIsActive(accountId: string): Promise<boolean>;
  historyDays(accountId: string): Promise<ExplainerHistoryDays>;
}

export async function handleExplainerDelivery(
  request: Request,
  match: RegExpExecArray,
  deps: Dependencies,
): Promise<Response> {
  const [, environmentId, operation] = match;
  if (request.method !== "POST" || !environmentId) return jsonResponse({ code: "NOT_FOUND" }, 404);
  const body = await readBoundedText(request, 52 * 1024);
  if (body === undefined) return jsonResponse({ code: "PAYLOAD_TOO_LARGE" }, 413);
  const link = await verifySignedEnvironment(request, environmentId, deps.db, body);
  if (!link || !(await deps.accountIsActive(link.accountId)))
    return jsonResponse({ code: "UNAUTHORIZED" }, 401);

  let decoded: unknown;
  try {
    decoded = JSON.parse(body);
  } catch {
    return jsonResponse({ code: "INVALID_INPUT" }, 400);
  }

  const { accountId, generation } = link;
  const stillLinked = async () => {
    const current = await findEnvironmentLinkState(deps.db, environmentId);
    return (
      current?.generation === generation && current.accountId === accountId && !current.unlinking
    );
  };
  if (!(await stillLinked())) return jsonResponse({ code: "UNAUTHORIZED" }, 401);
  const store = deps.stores.getByName(accountId);
  if (operation === "pull") {
    if (!z.strictObject({}).safeParse(decoded).success)
      return jsonResponse({ code: "INVALID_INPUT" }, 400);
    const job = await store.pullFollowUp(environmentId, await deps.historyDays(accountId));
    if (!(await stillLinked())) return jsonResponse({ code: "UNAUTHORIZED" }, 401);
    return jsonResponse({ job });
  }
  const scope = { environmentId, generation };
  if (operation === "claim") {
    const parsed = followUpClaimSchema.safeParse(decoded);
    if (!parsed.success) return jsonResponse({ code: "INVALID_INPUT" }, 400);
    const accepted = await store.claimFollowUp(scope, parsed.data);
    if (!(await stillLinked())) return jsonResponse({ code: "UNAUTHORIZED" }, 401);
    return accepted
      ? jsonResponse({ accepted })
      : jsonResponse({ code: "FOLLOW_UP_CONFLICT" }, 409);
  }
  const parsed = followUpOutcomeSchema.safeParse(decoded);
  if (!parsed.success) return jsonResponse({ code: "INVALID_INPUT" }, 400);
  const accepted = await store.recordFollowUpOutcome(scope, parsed.data);
  return accepted ? jsonResponse({ accepted }) : jsonResponse({ code: "FOLLOW_UP_CONFLICT" }, 409);
}
