import { WebCors, type AccountService } from "@sigo/accounts/server";
import {
  parseProjectLinkReference,
  RESOLVE_PROJECT_LINK_QUERY,
  resolvedProjectLinkSchema,
  workspaceKeySchema,
} from "@sigo/workspaces/contract";
import { findWorkspacesByKeyOrAlias } from "@sigo/workspaces/server";

import { bearerAuthRequest, readBearerToken } from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import { activeStore, type GrantNamespace } from "./workspace-admission.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { WORKSPACES_RATE_LIMIT } from "./workspaces-api-shared.ts";
// `GET /v1/workspaces/projects/resolve`: resolves a Project link reference to its owning Workspace,
// trying each Workspace that matches the key or a former alias.

export async function handleResolveProjectApi(
  request: Request,
  deps: {
    db: Database;
    grants: GrantNamespace;
    accounts: AccountService;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  },
  cors: WebCors,
): Promise<Response> {
  const respond = (body: unknown, status: number, headers?: Record<string, string>) =>
    cors.apply(
      request,
      Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } }),
    );
  if (request.method !== "GET") return respond({ error: "method_not_allowed" }, 405);
  const { db, accounts, workspaceStore, grants } = deps;
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return respond({ error: "rate_limited" }, 429, { "Retry-After": "60" });
  }
  const token = readBearerToken(request);
  const accountId = token
    ? (await accounts.authenticate(bearerAuthRequest(token)))?.accountId
    : undefined;
  if (!accountId) return respond({ error: "unauthorized" }, 401);

  const { searchParams } = new URL(request.url);
  const key = workspaceKeySchema.safeParse(searchParams.get("key")?.toUpperCase());
  const lookup = parseProjectLinkReference(searchParams.get("project") ?? "");
  if (!key.success || !lookup) return respond({ error: "not_found" }, 404);

  const candidates = await findWorkspacesByKeyOrAlias(db, accountId, key.data);
  for (const candidate of candidates) {
    try {
      const rawJson = await (
        await activeStore(workspaceStore, grants, candidate.id)
      ).queryJson({
        workspaceId: candidate.id,
        accountId,
        type: RESOLVE_PROJECT_LINK_QUERY,
        payloadJson: JSON.stringify(lookup),
        expectedRosterVersion: candidate.rosterVersion,
      });
      const reference: unknown = JSON.parse(rawJson);
      if (reference === null) continue;
      const match = resolvedProjectLinkSchema.parse({ workspaceId: candidate.id, reference });
      return respond(match, 200);
    } catch {
      return respond({ error: "unavailable" }, 503);
    }
  }
  return respond({ error: "not_found" }, 404);
}
