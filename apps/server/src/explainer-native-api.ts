import { accountAcceptsRegistration } from "@sigo/accounts/server";
import { readAccountPlan } from "@sigo/cloud-environments/server";
import { nativeExplainerCommandSchema } from "@sigo/explainers/contract";
import type { ExplainerResult } from "@sigo/explainers/server";
import { findWorkspace } from "@sigo/workspaces/server";
import { sql } from "drizzle-orm";

import { verifySignedEnvironment } from "./cloud-api-support.ts";
import type { Database } from "./database.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import { readBoundedText } from "./request-body.ts";

const nativeExplainerPath = /^\/v1\/explainers\/native\/([a-zA-Z0-9_-]{1,256})$/;

function failure(code: string, status: number): Response {
  return Response.json({ code }, { status });
}

function reply<T>(result: ExplainerResult<T>): Response {
  if (result.ok) return Response.json(result.value);
  const { code } = result;
  return failure(
    code,
    code === "VERSION_CONFLICT" ? 409 : code === "STORAGE_UNAVAILABLE" ? 503 : 404,
  );
}

export async function handleNativeExplainerRequest(
  request: Request,
  db: Database,
  stores: DurableObjectNamespace<ExplainerStore>,
  publicEnabled: boolean,
): Promise<Response | undefined> {
  const environmentId = nativeExplainerPath.exec(new URL(request.url).pathname)?.[1];
  if (!environmentId) return undefined;
  if (request.method !== "POST") return failure("METHOD_NOT_ALLOWED", 405);
  const body = await readBoundedText(request, 4096);
  if (body === undefined) return failure("REQUEST_TOO_LARGE", 413);
  const link = await verifySignedEnvironment(request, environmentId, db, body);
  if (!link) return failure("UNAUTHORIZED", 401);
  const accountId = link.accountId;
  const check = await db.get<{ eligible: number }>(
    sql`SELECT ${accountAcceptsRegistration(db, accountId)} AS eligible`,
  );
  if (check?.eligible !== 1) return failure("UNAUTHORIZED", 401);
  let parsed;
  try {
    parsed = nativeExplainerCommandSchema.safeParse(JSON.parse(body) as unknown);
  } catch {
    return failure("INVALID_REQUEST", 400);
  }
  if (!parsed.success) return failure("INVALID_REQUEST", 400);
  const command = parsed.data;
  if ("actor" in command && command.actor.environmentId !== environmentId)
    return failure("UNAUTHORIZED", 401);

  const store = stores.getByName(accountId);
  switch (command.action) {
    case "list":
      return reply(await store.list());
    case "inspect": {
      const summary = await store.inspect(command.id);
      if (!summary) return failure("NOT_FOUND", 404);
      if (!command.workspaceId) return Response.json(summary);
      const workspace = await findWorkspace(db, accountId, command.workspaceId);
      if (!workspace || workspace.role === "guest") return failure("FORBIDDEN", 403);
      return Response.json({
        ...summary,
        workspaceName: workspace.name,
        memberCount: workspace.memberCount,
      });
    }
    case "read":
    case "view": {
      const { plan } = await readAccountPlan(db, accountId);
      const days = plan === "max" ? null : plan === "pro" ? 90 : 7;
      if (command.action === "read")
        return reply(await store.readForAgent(command.id, command.version, days, command.actor));
      const version = command.version ?? (await store.inspect(command.id))?.version;
      if (!version) return failure("NOT_FOUND", 404);
      return reply(await store.version({ id: command.id, version }, days));
    }
    case "public": {
      if (!publicEnabled) return failure("NOT_FOUND", 404);
      const { id, version, requestId, actor } = command;
      return reply(await store.requestPublicLink({ id, version, requestId, actor }));
    }
    case "delete":
      return reply(await store.delete(command.id, command.version));
    case "share": {
      const share = await store.updateShare(
        command.id,
        { workspaceId: command.workspaceId, projectId: null },
        undefined,
        command.version,
      );
      if (share === "forbidden") return failure("FORBIDDEN", 403);
      if (share === "conflict") return failure("VERSION_CONFLICT", 409);
      if (share === "pending") return failure("PROJECTION_PENDING", 503);
      return share && share !== "not_found" ? Response.json(share) : failure("NOT_FOUND", 404);
    }
  }
}
