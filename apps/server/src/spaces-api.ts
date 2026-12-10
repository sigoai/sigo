import {
  accountAcceptsRegistration,
  readAccountProfiles,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import { handleSpacesRequest, type SpaceEntitlement } from "@sigo/spaces/server";

import type { Database } from "./database.ts";

// Mounts the contract-first Space API (ADR-0044) under `/v1/spaces`: resolves the Account from the Bearer session,
// applies Web CORS and the per-IP rate limit, and hands the request to the oRPC handler in `@sigo/spaces/server`.

export const SPACES_RATE_LIMIT: RateLimitRule = { bucket: "spaces", max: 120, windowSeconds: 60 };

const PREFLIGHT = { methods: "GET, POST, PUT, DELETE", headers: "Authorization, Content-Type" };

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
      memberProfiles: (accountIds) => readAccountProfiles(db, accountIds),
      now: () => Date.now(),
      // Accounts exposes "exists and is not being deleted" under its registration name.
      accountNotDeleting: (accountId) => accountAcceptsRegistration(db, accountId),
    })) ?? new Response(null, { status: 404 });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
