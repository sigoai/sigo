import {
  BOOTSTRAP_GRANT_LIFETIME_SECONDS,
  BOOTSTRAP_GRANT_TYPE,
  bootstrapGrantRequestSchema,
  deviceKeyThumbprintInput,
  type BootstrapGrantError,
  type DeviceKey,
} from "@sigo/relay/contract";
import { findEnvironmentLinkState, type RelayDatabase } from "@sigo/relay/server";

import type { AccountService } from "./account-service.ts";
import type { AccountServiceConfig } from "./auth.ts";
import { authenticateForPolicy, SESSION_OR_PAT_CREDENTIAL } from "./credential.ts";
import { readJsonBody, WebCors } from "./http.ts";

// Sigo Server issues the grant. Environment Access verifies it and decides whether to trust the device.

const MAX_BODY = 1024;
const GRANT_RATE_LIMIT = { bucket: "grant", max: 20, windowSeconds: 60 };

function reply(body: BootstrapGrantError | { grant: string }, status: number, headers: object) {
  return Response.json(body, { status, headers: { ...headers, "Cache-Control": "no-store" } });
}

async function thumbprint(key: DeviceKey) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(deviceKeyThumbprintInput(key)),
  );
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function handleBootstrapGrant(
  request: Request,
  environmentId: string,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: RelayDatabase,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS")
    return cors.preflight(request, { methods: "POST", headers: "Authorization, Content-Type" });
  if (!(await accounts.consumeRateLimit(request, GRANT_RATE_LIMIT)))
    return reply({ error: "rate_limited" }, 429, { ...headers, "Retry-After": "60" });
  if (request.method !== "POST") return new Response(null, { status: 405, headers });

  const auth = await authenticateForPolicy(accounts, request, SESSION_OR_PAT_CREDENTIAL);
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? reply({ error: "credential_forbidden" }, 403, headers)
      : reply({ error: "session_required" }, 401, headers);
  }
  const accountId = auth.account.accountId;
  const parsed = bootstrapGrantRequestSchema.safeParse(await readJsonBody(request, MAX_BODY));
  if (!parsed.success) return reply({ error: "invalid_request" }, 400, headers);
  // Only issue to the account that owns the link; return 404 for both missing and foreign environments to avoid leaking ownership.
  const link = await findEnvironmentLinkState(db, environmentId);
  if (link?.accountId !== accountId || link.unlinking)
    return reply({ error: "unknown_environment" }, 404, headers);

  const grant = await accounts.signTypedToken({
    typ: BOOTSTRAP_GRANT_TYPE,
    sub: accountId,
    aud: environmentId,
    ttlSeconds: BOOTSTRAP_GRANT_LIFETIME_SECONDS,
    claims: { cnf: { jkt: await thumbprint(parsed.data.key) }, link_generation: link.generation },
  });
  const current = await findEnvironmentLinkState(db, environmentId);
  if (
    current?.accountId !== accountId ||
    current.unlinking ||
    current.generation !== link.generation
  )
    return reply({ error: "unknown_environment" }, 404, headers);
  return reply({ grant }, 200, headers);
}
