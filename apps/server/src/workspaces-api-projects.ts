import { WebCors, type AccountService } from "@sigo/accounts/server";
import { PINNED_PROJECTS_QUERY, pinnedProjectsSchema } from "@sigo/workspaces/contract";
import { listMemberWorkspaceRosters } from "@sigo/workspaces/server";

import { bearerAuthRequest, readBearerToken } from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import { activeStore, type GrantNamespace } from "./workspace-admission.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { WORKSPACES_RATE_LIMIT } from "./workspaces-api-shared.ts";

export async function handleProjectPinsApi(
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
  const { accounts } = deps;
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return respond({ error: "rate_limited" }, 429, { "Retry-After": "60" });
  }
  const token = readBearerToken(request);
  const accountId = token
    ? (await accounts.authenticate(bearerAuthRequest(token)))?.accountId
    : undefined;
  if (!accountId) return respond({ error: "unauthorized" }, 401);

  return respond(await pinnedProjects(deps, accountId), 200);
}

/** Only navigation metadata crosses the Workspace boundary. A failed or isolated store contributes no rows. */
async function pinnedProjects(
  { db, grants, workspaceStore }: Parameters<typeof handleProjectPinsApi>[1],
  accountId: string,
) {
  const workspaces = await listMemberWorkspaceRosters(db, accountId);
  const results = [];
  const batchSize = 6;
  for (let start = 0; start < workspaces.length; start += batchSize) {
    const batch = workspaces.slice(start, start + batchSize);
    const reads = await Promise.allSettled(
      batch.map(async ({ id, name, rosterVersion }) => {
        const store = await activeStore(workspaceStore, grants, id);
        const json = await store.queryJson({
          workspaceId: id,
          accountId,
          type: PINNED_PROJECTS_QUERY,
          payloadJson: "{}",
          expectedRosterVersion: rosterVersion,
        });
        const projects = pinnedProjectsSchema.parse(JSON.parse(json));
        return { workspaceId: id, workspaceName: name, projects };
      }),
    );
    for (const read of reads) {
      if (read.status === "fulfilled" && read.value.projects.length) results.push(read.value);
    }
  }
  if (!results.length) return [];
  // A membership can end or a Workspace can be deleted while fan-out is in progress.
  const current = new Set((await listMemberWorkspaceRosters(db, accountId)).map(({ id }) => id));
  return results.filter(({ workspaceId }) => current.has(workspaceId));
}
