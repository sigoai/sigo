import type { IncomingMessage, ServerResponse } from "node:http";

import {
  checkConditionsRequestSchema,
  claimProposalWebhookUrlRequestSchema,
  createRoutineRequestSchema,
  deleteRoutineRequestSchema,
  getRoutineRequestSchema,
  ingestSealedWebhookRequestSchema,
  listRoutinesRequestSchema,
  ROUTINE_API_PATHS,
  runRoutineNowRequestSchema,
  setBotRoutineMuteRequestSchema,
  toggleRoutineRequestSchema,
  updateRoutineRequestSchema,
} from "@sigo/routines/contract";
import { RoutineServiceError } from "@sigo/routines/server";

import type { BotRuntimeApiOptions } from "./api-context.ts";
import type { BotScopeRoute } from "./bot-route-auth.ts";
import { createBotScopeRoute } from "./bot-route-auth.ts";
import { reject, send } from "./http-io.ts";

function handleRoutineError(response: ServerResponse, error: unknown): void {
  if (error instanceof RoutineServiceError) {
    if (error.code === "routine_not_found" || error.code === "proposal_not_found") {
      return reject(response, 404, error.code);
    }
    if (error.code === "version_conflict") {
      return reject(response, 409, error.code);
    }
    return reject(response, 400, error.code);
  }
  throw error;
}

function routineRoute(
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

/** Host daemon API routes for `@sigo/routines` (`Triggers and automations`, Schedule, Condition, and Webhook). */
export const ROUTINE_ROUTES: Readonly<Record<string, BotScopeRoute>> = {
  [ROUTINE_API_PATHS.list]: routineRoute(async (_req, res, options, body) => {
    const parsed = listRoutinesRequestSchema.safeParse(body ?? {});
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const routines = options.routines.listRoutines(parsed.data.botId);
    const notificationsMuted = parsed.data.botId
      ? options.routines.isBotNotificationsMuted(parsed.data.botId)
      : false;
    const nextScheduledWakeAt = options.routines.getNextScheduledWakeAt();
    return send(res, 200, { routines, notificationsMuted, nextScheduledWakeAt });
  }),

  [ROUTINE_API_PATHS.get]: routineRoute(async (_req, res, options, body) => {
    const parsed = getRoutineRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const routine = options.routines.getRoutine(parsed.data.routineId);
    if (!routine) return reject(res, 404, "routine_not_found");
    const outputs = options.routines.listRecentOutputs(routine.id, 10);
    return send(res, 200, { routine, outputs });
  }),

  [ROUTINE_API_PATHS.create]: routineRoute(async (_req, res, options, body) => {
    const parsed = createRoutineRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const created = await options.routines.createRoutine(parsed.data);
      return send(res, 200, created);
    } catch (error) {
      return handleRoutineError(res, error);
    }
  }),

  [ROUTINE_API_PATHS.update]: routineRoute(async (_req, res, options, body) => {
    const parsed = updateRoutineRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const updated = await options.routines.updateRoutine(parsed.data);
      return send(res, 200, updated);
    } catch (error) {
      return handleRoutineError(res, error);
    }
  }),

  [ROUTINE_API_PATHS.toggle]: routineRoute(async (_req, res, options, body) => {
    const parsed = toggleRoutineRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const routine = options.routines.toggleRoutine(parsed.data);
      return send(res, 200, { routine });
    } catch (error) {
      return handleRoutineError(res, error);
    }
  }),

  [ROUTINE_API_PATHS.remove]: routineRoute(async (_req, res, options, body) => {
    const parsed = deleteRoutineRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const deleted = await options.routines.deleteRoutine(parsed.data);
      return send(res, 200, deleted);
    } catch (error) {
      return handleRoutineError(res, error);
    }
  }),

  [ROUTINE_API_PATHS.runNow]: routineRoute(async (_req, res, options, body) => {
    const parsed = runRoutineNowRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      const result = await options.routines.runRoutineNow(
        parsed.data.routineId,
        parsed.data.triggerSummary,
      );
      return send(res, 200, result);
    } catch (error) {
      return handleRoutineError(res, error);
    }
  }),

  [ROUTINE_API_PATHS.checkConditions]: routineRoute(async (_req, res, options, body) => {
    const parsed = checkConditionsRequestSchema.safeParse(body ?? {});
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const checked = await options.routines.checkConditions(parsed.data);
    return send(res, 200, checked);
  }),

  [ROUTINE_API_PATHS.ingestWebhook]: routineRoute(async (_req, res, options, body) => {
    const parsed = ingestSealedWebhookRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const result = await options.routines.ingestSealedWebhook(parsed.data.delivery);
    return send(res, 200, result);
  }),

  [ROUTINE_API_PATHS.setMute]: routineRoute(async (_req, res, options, body) => {
    const parsed = setBotRoutineMuteRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const notificationsMuted = options.routines.setBotNotificationsMuted(
      parsed.data.botId,
      parsed.data.muted,
    );
    return send(res, 200, { botId: parsed.data.botId, notificationsMuted });
  }),

  [ROUTINE_API_PATHS.claimProposalUrl]: routineRoute(async (_req, res, options, body) => {
    const parsed = claimProposalWebhookUrlRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const claimed = options.routines.claimProposalWebhookUrl(parsed.data.cardId);
    return send(res, 200, claimed);
  }),
};
