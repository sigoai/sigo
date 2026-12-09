import {
  accountAcceptsRegistration,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import {
  alwaysAllowSpaceEntitlement,
  denySpaceEntitlement,
  handleSpacesRequest,
  type SpaceEntitlement,
} from "@sigo/spaces/server";

import type { Database } from "./database.ts";

// Mounts the contract-first Space API (ADR-0044) under `/v1/spaces`: resolves the Account from the Bearer session,
// applies Web CORS and the per-IP rate limit, and hands the request to the oRPC handler in `@sigo/spaces/server`.

export const SPACES_RATE_LIMIT: RateLimitRule = { bucket: "spaces", max: 120, windowSeconds: 60 };

const PREFLIGHT = { methods: "GET, POST, PUT, DELETE", headers: "Authorization, Content-Type" };

/**
 * `SIGO_SPACE_ENTITLEMENT=deny` is a test-only switch that refuses every Space write with `ENTITLEMENT_REQUIRED`.
 * Any other value (or none) uses the always-allow entitlement the official Service and self-hosting ship today.
 */
export function readSpaceEntitlement(value: string | undefined): SpaceEntitlement {
  return value === "deny" ? denySpaceEntitlement : alwaysAllowSpaceEntitlement;
}

export async function handleSpacesApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    entitlement: SpaceEntitlement;
  },
): Promise<Response> {
  const { db, accounts, config, entitlement } = deps;
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS") return cors.preflight(request, PREFLIGHT);
  if (!(await accounts.consumeRateLimit(request, SPACES_RATE_LIMIT))) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  const response =
    (await handleSpacesRequest(request, {
      db,
      accountId: await accounts.authenticate(request),
      entitlement,
      now: () => Date.now(),
      accountCanWrite: (accountId) => accountAcceptsRegistration(db, accountId),
    })) ?? new Response(null, { status: 404 });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
