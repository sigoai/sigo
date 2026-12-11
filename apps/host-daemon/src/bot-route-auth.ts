import type { IncomingMessage, ServerResponse } from "node:http";

import { proofSchema } from "@sigo/access/contract";

import type {
  ApiOptions,
  ApiRoute,
  DeviceContext,
  DeviceHandler,
  OwnerHandler,
} from "./api-context.ts";
import { readJson, reject } from "./http-io.ts";

export interface BotRouteAccess {
  active(): boolean;
  watch(controller: AbortController): () => void;
  /** Human-readable actor label shown in settled DecisionCard receipts and MCP approval records. */
  readonly actorLabel: string;
  /** Stable actor identifier (`owner:<session>` or `device:<label>`) for audit/preview grants. */
  readonly actorId: string;
}

export type BotScopeAction = (
  request: IncomingMessage,
  response: ServerResponse,
  options: ApiOptions,
  body: unknown,
  access: BotRouteAccess,
) => Promise<void>;

export interface BotScopeRouteOptions {
  readonly maxBodyBytes?: number | undefined;
}

/**
 * Shared Host daemon route wrapper authorizing Local owner or Trusted device callers under the `"bots"` scope.
 * Consolidates session/proof verification across `bots-api`, `bots-delivery-api`, `bot-migration-api`,
 * `skills-api`, `connectors-api`, `model-access-api`, and `routines-api`.
 */
export function createBotScopeRoute(
  action: BotScopeAction,
  routeOptions: BotScopeRouteOptions = {},
): ApiRoute {
  const { maxBodyBytes } = routeOptions;

  const owner: OwnerHandler = async ({ request, response, options, caller, access }) => {
    const body = await readJson(request, maxBodyBytes);
    return action(request, response, options, body, {
      ...access,
      actorLabel: "This computer",
      actorId: `owner:${caller.session}`,
    });
  };

  const device: DeviceHandler = async (context: DeviceContext) => {
    const { request, response, options, session } = context;
    if (!session || !options.access.hasSession(session)) {
      return reject(response, 401, "session_required");
    }
    const body = await readJson(request, maxBodyBytes);
    const proof = proofSchema.safeParse(body);
    if (!proof.success) return reject(response, 400, "invalid_request");
    if (!options.access.authorizeSession("bots", session, proof.data)) {
      return reject(response, 403, "invalid_proof");
    }
    const deviceLabel = options.access.sessionDeviceName(session);
    return action(request, response, options, body, {
      active: () => options.access.hasSession(session),
      watch(controller) {
        return options.access.watchAccessSession(session, controller);
      },
      actorLabel: deviceLabel ?? "Another device",
      actorId: `device:${deviceLabel ?? "trusted-device"}`,
    });
  };

  return {
    owner,
    device,
    ...(maxBodyBytes !== undefined && { maxBodyBytes }),
  };
}
