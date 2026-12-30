import {
  DESKTOP_WEB_SURFACE_ORIGIN,
  LARK_CALLBACK_PATH,
  larkConfirmSchema,
  larkReplacementSchema,
  larkReplacementConfirmSchema,
  larkCredentialsSchema,
} from "@sigo/accounts/contract";
import {
  cancelLarkSetup,
  confirmLarkSetup,
  larkApp,
  larkSetupStatus,
  readJsonBody,
  replaceLarkSecret,
  restartLarkSetup,
  startLarkSetup,
} from "@sigo/accounts/server";
import { workspaceLarkApps as bindings, workspaces } from "@sigo/workspaces/schema";
import { workspaceAddress, liveOwnedWorkspaceExists } from "@sigo/workspaces/server";
import { eq, notExists, sql } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "./workspaces-api-lark.ts";
const json = (data: object, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const unavailable = () => new Response(null, { status: 404 });

export async function settings(
  { request, url, db, config, accounts, env }: Context,
  owner: string,
  target: string,
) {
  const attempt = z.uuid().safeParse(url.searchParams.get("attempt"));
  if (
    url.searchParams.has("attempt") &&
    (!attempt.success || url.searchParams.getAll("attempt").length !== 1)
  )
    return json({ error: "invalid_request" }, 400);
  if (request.method === "DELETE" && attempt.success) {
    await cancelLarkSetup(db, owner, target, attempt.data);
    return json({ cancelled: true });
  }
  if (request.method === "GET" && attempt.success)
    return json(await larkSetupStatus(db, owner, target, attempt.data));
  const binding = db
    .select({ id: bindings.connectionId })
    .from(bindings)
    .where(eq(bindings.workspaceId, target));
  const [row] = await binding;
  if (request.method === "GET") {
    const callback = new URL(LARK_CALLBACK_PATH, config.serviceOrigin).href;
    const address = await workspaceAddress(db, target);
    return json({
      callback,
      app: row ? await larkApp(db, row.id) : null,
      ...(address && { address }),
    });
  }
  const data = await readJsonBody(request, 2048);
  const owned = liveOwnedWorkspaceExists(db, target, owner);
  if (request.method === "PATCH" && row) {
    const parsed = larkCredentialsSchema.pick({ secret: true }).safeParse(data);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);
    const error = await replaceLarkSecret(db, config.secret, row.id, parsed.data.secret, owned);
    return error ? json({ error }, 400) : json({ saved: true });
  }

  if (request.method !== "POST" && request.method !== "PUT") return unavailable();
  const recent = await accounts.authenticateRecentAppSession(request);
  if (recent?.accountId !== owner) return json({ error: "sign_in_again" }, 403);
  if (request.method === "POST") {
    const previous = z.strictObject({ attempt: z.uuid() }).safeParse(data);
    if (previous.success) {
      const result = await restartLarkSetup(db, config, owner, target, previous.data.attempt);
      return typeof result === "string" ? json({ error: result }, 409) : json(result);
    }
    const parsed = row
      ? larkReplacementSchema.safeParse(data)
      : larkCredentialsSchema.safeParse(data);
    if (row && (!parsed.success || !("replace" in parsed.data) || parsed.data.replace !== row.id))
      return json({ error: "already_connected" }, 409);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);
    if (row && (await larkApp(db, row.id))?.appId === parsed.data.appId)
      return json({ error: "bad_id" }, 400);
    const client = request.headers.get("origin") === DESKTOP_WEB_SURFACE_ORIGIN ? "desktop" : "web";
    const result = await startLarkSetup(db, config, owner, target, client, parsed.data);
    return typeof result === "string" ? json({ error: result }, 400) : json(result);
  }
  if (request.method === "PUT") {
    if (row) {
      const parsed = larkReplacementConfirmSchema.safeParse(data);
      if (!parsed.success || parsed.data.replace !== row.id)
        return json({ error: "already_connected" }, 409);
      const session = recent.sessionId;
      const saved = await env.WORKSPACE_GRANTS.getByName(target).verifyLark(target, {
        owner,
        action: "replace",
        connection: row.id,
        session,
        attempt: parsed.data.attempt,
        company: parsed.data.company,
      });
      return saved ? json({ saved: true }) : json({ error: "expired" }, 409);
    }
    const parsed = larkConfirmSchema.safeParse(data);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);
    const { attempt, company } = parsed.data;
    const error = await confirmLarkSetup(
      db,
      owner,
      target,
      attempt,
      company,
      sql`(${owned} and ${notExists(binding)} and ${recent.guard})`,
      (guard) =>
        db.insert(bindings).select(
          db
            .select({
              workspaceId: workspaces.id,
              enabledAt: sql<null>`NULL`.as("enabled_at"),
              removeAt: sql<null>`NULL`.as("remove_at"),
              autoJoin: sql<number>`0`.as("auto_join"),
              connectionId: sql<string>`${attempt}`.as("connection_id"),
            })
            .from(workspaces)
            .where(sql`${workspaces.id} = ${target} and ${guard}`),
        ),
    );
    return error ? json({ error }, 409) : json({ saved: true });
  }
  return unavailable();
}
