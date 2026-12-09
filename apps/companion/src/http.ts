import type { IncomingMessage, ServerResponse } from "node:http";

import { OWNER_ACCESS_PREFIX } from "@sigo/access/contract";
import { accessSessionCookie, type LocalOwnerAuth } from "@sigo/access/server";
import { z } from "zod";

import {
  ownerAccess,
  type ApiCaller,
  type ApiOptions,
  type ApiRoute,
  type OwnerCaller,
} from "./api-context.ts";
import { BOT_MIGRATION_AND_SNAPSHOT_ROUTES } from "./bot-migration-api.ts";
import { BOT_ROUTES } from "./bots-api.ts";
import { BOT_DELIVERY_ROUTES } from "./bots-delivery-api.ts";
import { CONNECTOR_ROUTES } from "./connectors-api.ts";
import { DEVICE_ROUTES, deviceAccess } from "./device-api.ts";
import { readJson, reject, send, workbenchRequest, writeResponse } from "./http-io.ts";
import { INBOX_ROUTES } from "./inbox-api.ts";
import { MODEL_ACCESS_ROUTES } from "./model-access-api.ts";
import { OWNER_ROUTES } from "./owner-api.ts";
import { ROUTINE_ROUTES } from "./routines-api.ts";
import { SKILL_ROUTES } from "./skills-api.ts";
import { handleWorkbenchApi, MAX_WORKBENCH_BODY_BYTES } from "./workbench.ts";

export type { ApiCaller, ApiOptions, LocalRuntime } from "./api-context.ts";

// Companion API entry point (ADR-0014): one route table mapping path -> caller kind -> handler. Transport (local listener,
// Relay tunnel) authenticates the caller; paths absent from the route table are workbench APIs (Terminal directory, layout,
// history, rerun, ...), sharing one implementation across caller kinds with different access rules (proof, holder, lifecycle).

/** Route table: Local owner endpoints, Trusted device onboarding and Access, Inbox and push registration. */
const API_ROUTES: Readonly<Record<string, ApiRoute>> = {
  ...OWNER_ROUTES,
  ...DEVICE_ROUTES,
  ...INBOX_ROUTES,
  ...BOT_ROUTES,
  ...BOT_DELIVERY_ROUTES,
  ...BOT_MIGRATION_AND_SNAPSHOT_ROUTES,
  ...SKILL_ROUTES,
  ...CONNECTOR_ROUTES,
  ...MODEL_ACCESS_ROUTES,
  ...ROUTINE_ROUTES,
};

/** Routes served by the Bot runtime, which a Desktop-hosted Companion builds on first use (ADR-0047 decision 8). */
const BOT_RUNTIME_PATHS: ReadonlySet<string> = new Set(
  [
    BOT_ROUTES,
    BOT_DELIVERY_ROUTES,
    BOT_MIGRATION_AND_SNAPSHOT_ROUTES,
    SKILL_ROUTES,
    CONNECTOR_ROUTES,
    MODEL_ACCESS_ROUTES,
    ROUTINE_ROUTES,
  ].flatMap((routes) => Object.keys(routes)),
);

export function needsBotRuntime(path: string): boolean {
  return BOT_RUNTIME_PATHS.has(path);
}

/**
 * Unlisted paths under `/api/access/`: Trusted devices still get 403 `owner_only` (the entire group belongs to Local owner),
 * while Local owner falls through to workbench APIs as unknown endpoints (404).
 */
const OWNER_ACCESS_UNKNOWN: ApiRoute = {
  owner: ({ request, response, options, access }) => workbench(request, response, options, access),
};

function routeOf(path: string): ApiRoute | undefined {
  if (Object.hasOwn(API_ROUTES, path)) return API_ROUTES[path];
  return path.startsWith(OWNER_ACCESS_PREFIX) ? OWNER_ACCESS_UNKNOWN : undefined;
}

async function workbench(
  request: IncomingMessage,
  response: ServerResponse,
  options: ApiOptions,
  access: Parameters<typeof handleWorkbenchApi>[2],
): Promise<void> {
  return writeResponse(
    response,
    await handleWorkbenchApi(workbenchRequest(request, response), options, access),
  );
}

export async function handleApi(
  request: IncomingMessage,
  response: ServerResponse,
  caller: ApiCaller,
  options: ApiOptions,
): Promise<void> {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return reject(response, 405, "method_not_allowed");
  }
  // Body size limit matches desktop protocol and Relay tunnel: reject with 413 before dispatching (workbench API contract test).
  const path = request.url ?? "/";
  const route = routeOf(path);
  const maxBodyBytes = route?.maxBodyBytes ?? MAX_WORKBENCH_BODY_BYTES;
  if (Number(request.headers["content-length"]) > maxBodyBytes) {
    request.resume();
    return reject(response, 413, "payload_too_large");
  }
  if (caller.kind === "owner") return handleOwner(request, response, caller, options, path, route);
  return handleDevice(request, response, options, path, route);
}

async function handleOwner(
  request: IncomingMessage,
  response: ServerResponse,
  caller: OwnerCaller,
  options: ApiOptions,
  path: string,
  route: ApiRoute | undefined,
): Promise<void> {
  const access = ownerAccess(caller, options);
  if (route?.owner) return route.owner({ request, response, options, path, caller, access });
  if (route && route.otherCaller !== "unknown") {
    request.resume();
    return reject(response, 403, "device_only");
  }
  return workbench(request, response, options, access);
}

async function handleDevice(
  request: IncomingMessage,
  response: ServerResponse,
  options: ApiOptions,
  path: string,
  route: ApiRoute | undefined,
): Promise<void> {
  const cookie = accessSessionCookie(options.origin);
  const context = {
    request,
    response,
    options,
    path,
    session: cookie.read(request.headers.cookie),
    setSession(token: string, maxAge: number) {
      response.setHeader("Set-Cookie", cookie.set(token, maxAge));
    },
  };
  if (route?.device) return route.device(context);
  if (route && route.otherCaller !== "unknown") {
    request.resume();
    return reject(response, 403, "owner_only");
  }
  return workbench(request, response, options, deviceAccess(context));
}

const localSessionSchema = z.object({ token: z.string().max(200) });

/**
 * Local auth endpoint `POST /api/local/session {token}`: exchanges a single-use token for a Local owner cookie.
 * Invalid, expired, or already-redeemed tokens always return 403 without distinguishing the cause. Host / Origin are checked by the listener.
 */
export async function handleLocalSession(
  request: IncomingMessage,
  response: ServerResponse,
  localOwner: LocalOwnerAuth,
): Promise<void> {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return reject(response, 405, "method_not_allowed");
  }
  const parsed = localSessionSchema.safeParse(await readJson(request));
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const session = localOwner.redeem(parsed.data.token);
  if (!session) return reject(response, 403, "invalid_token");
  response.setHeader("Set-Cookie", localOwner.setCookie(session));
  return send(response, 200, { owner: true });
}
