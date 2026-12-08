import { OWNER_ACCESS_PATHS } from "@sigo/access/contract";
import {
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  accountLinkRequestSchema,
  COMPANION_STATUS_PATH,
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  CORE_SELECT_PATH,
  CORE_STATE_PATH,
  corePowerEventSchema,
  coreSelectRequestSchema,
  LOCAL_ENVIRONMENT_PATH,
} from "@sigo/environment/contract";
import { environmentName } from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";
import { HANDOFF_PATHS, handoffFocusSchema, handoffPresenceSchema } from "@sigo/terminals/contract";

import type { ApiRoute, OwnerContext, OwnerHandler } from "./api-context.ts";
import { readJson, reject, send } from "./http-io.ts";
import { handleOwnerAccess } from "./owner-access.ts";

// Local owner-only endpoints (ADR-0014): Account linking and environment identity, local runtime state (core selection,
// connection log, Companion status), handoff reporting, and `/api/access/*` device management and "Add phone".
// Trusted devices receive 403 `owner_only` for these, except handoff reporting which returns 404 (`not_found`) to match contract tests.

/** Read endpoint that ignores the request body and replies 200 directly. */
function read(reply: (context: OwnerContext) => object | Promise<object>): OwnerHandler {
  return async (context) => {
    context.request.resume();
    return send(context.response, 200, await reply(context));
  };
}

const linkAccount: OwnerHandler = async ({ request, response, options }) => {
  const parsed = accountLinkRequestSchema.safeParse(await readJson(request));
  const service = parsed.success ? readRelayOrigin(parsed.data.service) : undefined;
  if (!parsed.success || !service) return reject(response, 400, "invalid_request");
  const { bearer } = parsed.data;
  return send(
    response,
    200,
    bearer
      ? await options.accountLink.link(service, bearer)
      : await options.accountLink.start(service),
  );
};

const selectCore: OwnerHandler = async ({ request, response, options }) => {
  const parsed = coreSelectRequestSchema.safeParse(await readJson(request));
  if (!parsed.success) return reject(response, 400, "invalid_request");
  try {
    return send(response, 200, {
      outcome: await options.localRuntime.core.select(parsed.data.socket),
    });
  } catch (error: unknown) {
    // Invalid socket such as relative path: reject as invalid_request; other errors (e.g. state directory write failure) bubble up as 500.
    if (error instanceof TypeError) return reject(response, 400, "invalid_request");
    throw error;
  }
};

// Handoff (ADR-0007, ADR-0014): desktop window reports last focused Terminal and desktop main process reports lock screen / idle; timestamps come from the same computer clock.
const reportFocus: OwnerHandler = async ({ request, response, options }) => {
  const focus = handoffFocusSchema.safeParse(await readJson(request));
  if (!focus.success) return reject(response, 400, "invalid_request");
  options.handoff.focus(focus.data.terminal, focus.data.since);
  return send(response, 200, { reported: true });
};

const reportPresence: OwnerHandler = async ({ request, response, options }) => {
  const presence = handoffPresenceSchema.safeParse(await readJson(request));
  if (!presence.success) return reject(response, 400, "invalid_request");
  options.handoff.presence(presence.data.away, presence.data.at);
  return send(response, 200, { reported: true });
};

/** System sleep/wake events reported by the desktop main process (SIGO-257): sleep does not count as consecutive failure, and wake immediately re-verifies the local core session. */
const reportCorePower: OwnerHandler = async ({ request, response, options }) => {
  const parsed = corePowerEventSchema.safeParse(await readJson(request));
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const state = await options.coreSessions.notifyPower(parsed.data.event, parsed.data.at);
  return send(response, 200, { ok: true, state });
};

/** Device management and "Add phone" (`/api/access/*`): semantics live in owner-access.ts. */
const ownerAccessApi: OwnerHandler = async ({ request, response, options, path }) => {
  const reply = await handleOwnerAccess(path, await readJson(request), options);
  if (!reply) return reject(response, 404, "not_found");
  return send(response, reply.status, reply.body);
};

/** Routes for Local owner endpoints. */
export const OWNER_ROUTES: Readonly<Record<string, ApiRoute>> = {
  [LOCAL_ENVIRONMENT_PATH]: {
    owner: read(({ options }) => ({ id: options.environmentId, name: environmentName() })),
  },
  [ACCOUNT_LINK_PATH]: { owner: linkAccount },
  [ACCOUNT_LINK_STATUS_PATH]: { owner: read(({ options }) => options.accountLink.status()) },
  [CORE_STATE_PATH]: { owner: read(({ options }) => options.localRuntime.core.state()) },
  [CORE_SELECT_PATH]: { owner: selectCore },
  [CORE_LOG_PATH]: {
    owner: read(({ options }) => ({ entries: options.localRuntime.coreLog.entries() })),
  },
  [CORE_POWER_PATH]: { owner: reportCorePower },
  [COMPANION_STATUS_PATH]: { owner: read(({ options }) => options.localRuntime.companion) },
  [HANDOFF_PATHS.focus]: { owner: reportFocus, otherCaller: "unknown" },
  [HANDOFF_PATHS.presence]: { owner: reportPresence, otherCaller: "unknown" },
  ...Object.fromEntries(
    Object.values(OWNER_ACCESS_PATHS).map((path) => [path, { owner: ownerAccessApi }]),
  ),
};
