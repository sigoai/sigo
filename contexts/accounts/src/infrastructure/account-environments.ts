import {
  ACCOUNT_ENVIRONMENTS_PATH,
  environmentLinkRequestSchema,
  environmentRenameSchema,
  readAccountEnvironmentPath,
  readEnvironmentLinkETag,
  type AccountEnvironments,
  type EnvironmentLinkError,
  type EnvironmentStatus,
} from "@sigo/relay/contract";
import {
  beginEnvironmentUnlink,
  finishEnvironmentUnlink,
  linkEnvironment,
  listAccountEnvironments,
  renameEnvironment,
  verifyEnvironmentLinkProof,
  type RelayDatabase,
} from "@sigo/relay/server";

import type { AccountService } from "./account-service.ts";
import { accountAcceptsRegistration, type AccountServiceConfig } from "./auth.ts";
import { readJsonBody, WebCors } from "./http.ts";

export const ENVIRONMENTS_RATE_LIMIT = { bucket: "environments", max: 120, windowSeconds: 60 };

export function isAccountEnvironmentPath(pathname: string): boolean {
  return (
    pathname === ACCOUNT_ENVIRONMENTS_PATH || readAccountEnvironmentPath(pathname) !== undefined
  );
}

interface AccountEnvironmentOptions {
  statuses: (environmentIds: string[]) => Promise<EnvironmentStatus[]>;
  disconnectLink: (environmentId: string, generation: string) => Promise<void>;
  quota: number;
}

const MAX_BODY = 1024;

function failure(error: EnvironmentLinkError, status: number, headers: Record<string, string>) {
  return Response.json(error, { status, headers: { ...headers, "Cache-Control": "no-store" } });
}

export async function handleAccountEnvironments(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: RelayDatabase,
  { statuses, disconnectLink, quota }: AccountEnvironmentOptions,
): Promise<Response> {
  const id = readAccountEnvironmentPath(new URL(request.url).pathname);
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS")
    return cors.preflight(request, {
      methods: id ? "DELETE, PATCH" : "GET",
      headers: id ? "Authorization, Content-Type, If-Match" : "Authorization",
    });
  if (!(await accounts.consumeRateLimit(request, ENVIRONMENTS_RATE_LIMIT))) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...headers, "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  if (
    id
      ? request.method !== "DELETE" && request.method !== "PATCH"
      : request.method !== "GET" && request.method !== "POST"
  )
    return new Response(null, { status: 405, headers });

  const authorization = request.headers.get("Authorization");
  const accountId = id
    ? authorization &&
      /^Bearer \S+$/i.test(authorization) &&
      (await accounts.authenticate({ headers: new Headers({ Authorization: authorization }) }))
    : await accounts.authenticate(request);
  if (!accountId) return failure({ error: "session_required" }, 401, headers);

  if (id) {
    const generation = readEnvironmentLinkETag(request.headers.get("If-Match"));
    if (!generation) return failure({ error: "link_precondition_required" }, 428, headers);
    if (request.method === "PATCH") {
      const rename = environmentRenameSchema.safeParse(await readJsonBody(request, MAX_BODY));
      if (!rename.success) return failure({ error: "invalid_request" }, 400, headers);
      const changed = await renameEnvironment(db, accountId, id, generation, rename.data.name);
      if (!changed) return failure({ error: "link_changed" }, 412, headers);
      return new Response(null, {
        status: 204,
        headers: { ...headers, "Cache-Control": "no-store" },
      });
    }
    const result = await beginEnvironmentUnlink(db, accountId, id, generation);
    if (result === "replaced") return failure({ error: "link_changed" }, 412, headers);
    if (result === "disconnect") {
      try {
        await disconnectLink(id, generation);
        await finishEnvironmentUnlink(db, accountId, id, generation);
      } catch {
        // An incomplete unlink can resume against the same generation.
        return failure({ error: "unlink_pending" }, 503, headers);
      }
    }
    return new Response(null, {
      status: 204,
      headers: { ...headers, "Cache-Control": "no-store" },
    });
  }

  if (request.method === "GET") {
    const rows = await listAccountEnvironments(db, accountId);
    const activeIds = rows.filter((row) => !row.unlinking).map((row) => row.environmentId);
    const relay = activeIds.length ? await statuses(activeIds) : [];
    const statusById = new Map(
      activeIds.map((environmentId, index) => [environmentId, relay[index]]),
    );
    const body: AccountEnvironments = {
      quota,
      environments: rows.map((row) => {
        const status = statusById.get(row.environmentId);
        return {
          id: row.environmentId,
          name: row.name ?? row.environmentId.slice(0, 8),
          publicKey: row.publicKey,
          linkedAt: row.linkedAt,
          online: status?.online ?? false,
          latencyMs: status?.latencyMs ?? null,
          lastSeenAt: status?.lastSeenAt === null || !status ? null : new Date(status.lastSeenAt),
          generation: row.generation,
        };
      }),
    };
    return Response.json(body, { headers: { ...headers, "Cache-Control": "no-store" } });
  }

  const parsed = environmentLinkRequestSchema.safeParse(await readJsonBody(request, MAX_BODY));
  if (!parsed.success) return failure({ error: "invalid_request" }, 400, headers);
  const { environmentId, publicKey, name, proof } = parsed.data;
  const proven = await verifyEnvironmentLinkProof({
    serviceOrigin: config.serviceOrigin,
    accountId,
    environmentId,
    publicKey,
    proof,
  });
  if (!proven) return failure({ error: "invalid_proof" }, 400, headers);
  const result = await linkEnvironment(db, {
    accountId,
    environmentId,
    publicKey,
    name,
    quota,
    accountCanLink: accountAcceptsRegistration(db, accountId),
  });
  if (result === "account_unavailable") return failure({ error: "session_required" }, 401, headers);
  if (result === "quota_reached") return failure({ error: "quota_reached", quota }, 403, headers);
  if (result === "other_account" || result === "key_changed")
    return failure({ error: "environment_taken", reason: result }, 409, headers);
  if (result === "unlink_pending") return failure({ error: "unlink_pending" }, 409, headers);
  return Response.json({ environmentId }, { headers: { ...headers, "Cache-Control": "no-store" } });
}
