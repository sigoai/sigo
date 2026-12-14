import type { ServerResponse } from "node:http";

import { BOT_MODEL_NOT_READY_STATUS, type BotModelNotReadyResponse } from "@sigo/bots/contract";
import { BotModelNotReadyError, BotServiceError } from "@sigo/bots/server";
import { ModelAccessError, type ModelAccessService } from "@sigo/model-access/server";

import type { BotRuntimeApiOptions } from "./api-context.ts";
import { reject, send } from "./http-io.ts";

/** The typed `ModelAccessError` that keeps a Bot model from answering, for a 412 refusal body. */
function refusalError(modelAccess: ModelAccessService, botId: string) {
  const resolution = modelAccess.resolveBotModel({ botId, slot: "brain" });
  return resolution.ok ? undefined : resolution.error.error;
}

/** Map Bot service and model-access failures onto stable HTTP error codes. */
export function handleBotError(
  response: ServerResponse,
  options: BotRuntimeApiOptions,
  error: unknown,
): void {
  if (error instanceof BotModelNotReadyError) {
    const normalizedError = refusalError(options.modelAccess, error.botId);
    return send(response, BOT_MODEL_NOT_READY_STATUS, {
      error: "model_not_ready",
      message: error.message,
      modelReadiness: error.modelReadiness,
      ...(normalizedError !== undefined && { normalizedError }),
    } satisfies BotModelNotReadyResponse);
  }
  if (error instanceof BotServiceError) {
    if (error.code === "bot_not_found" || error.code === "task_not_found") {
      return reject(response, 404, error.code);
    }
    if (error.code === "bot_recovery_unavailable") return reject(response, 503, error.code);
    if (error.code === "bot_paused" || error.code === "bot_stop_pending") {
      return reject(response, 409, error.code);
    }
    return reject(response, 400, error.code);
  }
  if (error instanceof ModelAccessError) {
    const status =
      error.error.kind === "auth_failed"
        ? 401
        : error.error.kind === "quota_exhausted" || error.error.kind === "rate_limited"
          ? 429
          : error.error.kind === "circuit_open" ||
              error.error.kind === "cli_unavailable" ||
              error.error.kind === "transient"
            ? 503
            : 400;
    return send(response, status, {
      error: error.error.code,
      message: error.error.message,
      normalizedError: error.error,
    });
  }
  throw error;
}
