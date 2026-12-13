import { proofSchema } from "@sigo/access/contract";
import { accessSessionCookie } from "@sigo/access/server";

import {
  ownerAccess,
  type ApiCaller,
  type ApiOptions,
  type ApiRoute,
  type BotRuntimeApiOptions,
} from "./api-context.ts";
import { channelAccess } from "./device-api.ts";
import { type ApiRequest, type ApiResponse, readJson, reject } from "./http-io.ts";

export interface BotRouteAccess {
  active(): boolean;
  watch(controller: AbortController): () => void;
  readonly actorLabel: string;
  readonly actorId: string;
}

export type BotScopeAction = (
  request: ApiRequest,
  response: ApiResponse,
  options: BotRuntimeApiOptions,
  body: unknown,
  access: BotRouteAccess,
) => Promise<void>;

export interface BotScopeRoute extends ApiRoute {
  readonly action: BotScopeAction;
}

interface BotScopeRouteOptions {
  readonly maxBodyBytes?: number | undefined;
}

export async function authorizeBotRoute(
  request: ApiRequest,
  response: ApiResponse,
  options: Pick<ApiOptions, "access" | "origin" | "watchCore">,
  caller: ApiCaller,
  maxBodyBytes?: number,
): Promise<{ body: unknown; access: BotRouteAccess } | undefined> {
  if (caller.kind === "owner") {
    const body = await readJson(request, maxBodyBytes);
    return {
      body,
      access: {
        ...ownerAccess(caller, options),
        actorLabel: "This computer",
        actorId: `owner:${caller.session}`,
      },
    };
  }
  if (caller.kind === "channel") {
    if (!caller.active()) {
      reject(response, 401, "session_required");
      return undefined;
    }
    const access = channelAccess(caller, options);
    const body = await readJson(request, maxBodyBytes);
    if (!access.active()) {
      reject(response, 401, "session_required");
      return undefined;
    }
    return {
      body,
      access: {
        ...access,
        actorLabel: caller.deviceName() ?? "Another device",
        actorId: `device:${caller.deviceId}`,
      },
    };
  }
  const session = accessSessionCookie(options.origin).read(request.headers.cookie);
  if (!session || !options.access.hasSession(session)) {
    reject(response, 401, "session_required");
    return undefined;
  }
  const body = await readJson(request, maxBodyBytes);
  const proof = proofSchema.safeParse(body);
  if (!proof.success) {
    reject(response, 400, "invalid_request");
    return undefined;
  }
  if (
    !(await options.access.authorizeSession("bots", session, proof.data)) ||
    !options.access.hasSession(session)
  ) {
    reject(response, 403, "invalid_proof");
    return undefined;
  }
  const deviceLabel = options.access.sessionDeviceName(session);
  return {
    body,
    access: {
      active: () => options.access.hasSession(session),
      watch: (controller) => options.access.watchAccessSession(session, controller),
      actorLabel: deviceLabel ?? "Another device",
      actorId: `device:${deviceLabel ?? "trusted-device"}`,
    },
  };
}

/** Use the same proof and revocation checks for the in-process and isolated Bot runtime. */
export function createBotScopeRoute(
  action: BotScopeAction,
  routeOptions: BotScopeRouteOptions = {},
): BotScopeRoute {
  const { maxBodyBytes } = routeOptions;
  const run = async (
    request: ApiRequest,
    response: ApiResponse,
    options: ApiOptions,
    caller: ApiCaller,
  ) => {
    const authorized = await authorizeBotRoute(request, response, options, caller, maxBodyBytes);
    if (authorized) await action(request, response, options, authorized.body, authorized.access);
  };
  return {
    action,
    owner: ({ request, response, options, caller }) => run(request, response, options, caller),
    device: ({ request, response, options, channel }) =>
      run(request, response, options, channel ?? { kind: "device" }),
    ...(maxBodyBytes !== undefined && { maxBodyBytes }),
  };
}
