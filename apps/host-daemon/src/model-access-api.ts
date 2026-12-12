import type { IncomingMessage, ServerResponse } from "node:http";

import {
  MODEL_ACCESS_API_PATHS,
  clearQuotaRequestSchema,
  deleteModelCredentialRequestSchema,
  modelAccessOverviewRequestSchema,
  reportQuotaRequestSchema,
  startCodingPlanSignInRequestSchema,
  updateModelSlotsRequestSchema,
  upsertModelCredentialRequestSchema,
} from "@sigo/model-access/contract";
import { ModelAccessError } from "@sigo/model-access/server";

import type { BotRuntimeApiOptions } from "./api-context.ts";
import type { BotScopeRoute } from "./bot-route-auth.ts";
import { createBotScopeRoute } from "./bot-route-auth.ts";
import { SignInCoreUnavailable } from "./coding-plan-sign-in.ts";
import { reject, send } from "./http-io.ts";

function sendModelError(response: ServerResponse, error: unknown): void {
  if (error instanceof ModelAccessError) {
    const status =
      error.error.kind === "auth_failed" ? 401 : error.error.kind === "circuit_open" ? 503 : 400;
    return send(response, status, {
      error: error.error.code,
      message: error.error.message,
      normalizedError: error.error,
    });
  }
  throw error;
}

function modelRoute(
  action: (
    request: IncomingMessage,
    response: ServerResponse,
    options: BotRuntimeApiOptions,
    body: unknown,
  ) => Promise<void>,
): BotScopeRoute {
  return createBotScopeRoute((request, response, options, body) =>
    action(request, response, options, body),
  );
}

/** Host daemon API routes for `@sigo/model-access` (`/api/models/*`). */
export const MODEL_ACCESS_ROUTES: Readonly<Record<string, BotScopeRoute>> = {
  [MODEL_ACCESS_API_PATHS.overview]: modelRoute(async (_req, res, options, body) => {
    const parsed = modelAccessOverviewRequestSchema.safeParse(body ?? {});
    if (!parsed.success) return reject(res, 400, "invalid_request");
    return send(res, 200, options.modelAccess.getOverview(parsed.data.botId));
  }),

  [MODEL_ACCESS_API_PATHS.detectCli]: modelRoute(async (_req, res, options) => {
    const detected = await options.modelAccess.detectCliAgents();
    return send(res, 200, detected);
  }),

  [MODEL_ACCESS_API_PATHS.upsertCredential]: modelRoute(async (_req, res, options, body) => {
    const parsed = upsertModelCredentialRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const credential = await options.modelAccess.upsertCredential(parsed.data);
      return send(res, 200, { credential });
    } catch (error: unknown) {
      return sendModelError(res, error);
    }
  }),

  [MODEL_ACCESS_API_PATHS.deleteCredential]: modelRoute(async (_req, res, options, body) => {
    const parsed = deleteModelCredentialRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const deleted = options.modelAccess.deleteCredential(parsed.data.credentialId);
    if (!deleted) return reject(res, 404, "credential_not_found");
    return send(res, 200, { deleted: true, credentialId: parsed.data.credentialId });
  }),

  [MODEL_ACCESS_API_PATHS.updateSlots]: modelRoute(async (_req, res, options, body) => {
    const parsed = updateModelSlotsRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    if (!options.bots.getBot(parsed.data.botId)) return reject(res, 404, "bot_not_found");
    try {
      return send(res, 200, options.modelAccess.updateSlots(parsed.data));
    } catch (error: unknown) {
      return sendModelError(res, error);
    }
  }),

  [MODEL_ACCESS_API_PATHS.getQuota]: modelRoute(async (_req, res, options) => {
    return send(res, 200, options.modelAccess.getQuotaSnapshot());
  }),

  [MODEL_ACCESS_API_PATHS.reportQuota]: modelRoute(async (_req, res, options, body) => {
    const parsed = reportQuotaRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const window = options.modelAccess.reportQuotaExhausted({
      subscriptionKey: parsed.data.subscriptionKey,
      ...(parsed.data.resetsAt !== undefined && { resetsAt: parsed.data.resetsAt }),
      reason: parsed.data.reason,
      ...(parsed.data.affectedBotIds !== undefined && {
        affectedBotIds: parsed.data.affectedBotIds,
      }),
    });
    return send(res, 200, { window });
  }),

  [MODEL_ACCESS_API_PATHS.clearQuota]: modelRoute(async (_req, res, options, body) => {
    const parsed = clearQuotaRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const result = await options.modelAccess.clearQuotaWindow(parsed.data.subscriptionKey);
    return send(res, 200, result);
  }),

  // The terminal outlives the request: herdr-core owns it once started, so a dropped request does not cancel it.
  [MODEL_ACCESS_API_PATHS.signIn]: modelRoute(async (_req, res, options, body) => {
    const parsed = startCodingPlanSignInRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const started = await options.codingPlanSignIn.open(parsed.data.codingPlan);
      return send(res, 200, started);
    } catch (error: unknown) {
      if (error instanceof SignInCoreUnavailable) return reject(res, 503, "core_unavailable");
      throw error;
    }
  }),
};
