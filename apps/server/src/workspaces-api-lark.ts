import {
  DESKTOP_WEB_SURFACE_ORIGIN,
  LARK_AUTHORIZE_PATH,
  LARK_CALLBACK_PATH,
  larkConfirmSchema,
  larkCredentialsSchema,
} from "@sigo/accounts/contract";
import {
  authenticateForPolicy,
  cancelLarkSetup,
  confirmLarkSetup,
  finishLark,
  larkApp,
  larkSetupStatus,
  launchLark,
  readJsonBody,
  replaceLarkSecret,
  restartLarkSetup,
  SESSION_OR_JWT_CREDENTIAL,
  startLarkSetup,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import { workspaceIdSchema } from "@sigo/workspaces/contract";
import { workspaceLarkApps as bindings, workspaces } from "@sigo/workspaces/schema";
import { findWorkspace, liveOwnedWorkspaceExists } from "@sigo/workspaces/server";
import { eq, notExists, sql } from "drizzle-orm";
import { z } from "zod";

import type { ApiEnv } from "./api.ts";
import type { Database } from "./database.ts";
import { PREFLIGHT, rateLimitedResponse } from "./workspaces-api-shared.ts";

interface Context {
  request: Request;
  url: URL;
  env: ApiEnv;
  accounts: AccountService;
  config: AccountServiceConfig;
  db: Database;
}

const json = (data: object, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const unavailable = () => new Response(null, { status: 404 });

export async function handleLark(context: Context): Promise<Response | undefined> {
  const { request, url, env, accounts, config, db } = context;
  const match = /^\/v1\/workspaces\/([^/]+)\/lark$/.exec(url.pathname);
  const browser = url.pathname === LARK_CALLBACK_PATH || url.pathname === LARK_AUTHORIZE_PATH;
  if (!match && !browser) return;
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS" && !browser) {
    return cors.preflight(request, { ...PREFLIGHT, methods: "GET, POST, PUT, PATCH, DELETE" });
  }
  if (env.SIGO_LARK_ENABLED !== "true") {
    return browser ? unavailable() : cors.apply(request, unavailable());
  }
  if (browser || request.method !== "GET") {
    const bucket = browser ? "lark-browser" : "lark-settings";
    if (!(await accounts.consumeRateLimit(request, { bucket, max: 30, windowSeconds: 60 }))) {
      return rateLimitedResponse(cors, request);
    }
  }
  const stillOwner = async (owner: string, target: string) =>
    (await findWorkspace(db, owner, target))?.role === "owner";
  if (browser) {
    if (request.method !== "GET") return unavailable();
    return url.pathname === LARK_AUTHORIZE_PATH
      ? launchLark(db, config, url)
      : finishLark(db, config, request, url, stillOwner);
  }
  const result = await authenticateForPolicy(accounts, request, SESSION_OR_JWT_CREDENTIAL, {
    appSessionOnly: true,
  });
  const id = workspaceIdSchema.safeParse(match?.[1]);
  if (!result.ok || !id.success) return unavailable();
  const owner = result.account.accountId;
  if (!(await stillOwner(owner, id.data))) return cors.apply(request, unavailable());
  return cors.apply(request, await settings(context, owner, id.data));
}

async function settings({ request, url, db, config }: Context, owner: string, target: string) {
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
    return json({ callback, app: row ? await larkApp(db, row.id) : null });
  }
  const data = await readJsonBody(request, 2048);
  const owned = liveOwnedWorkspaceExists(db, target, owner);
  if (request.method === "PATCH" && row) {
    const parsed = larkCredentialsSchema.pick({ secret: true }).safeParse(data);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);
    const error = await replaceLarkSecret(db, config.secret, row.id, parsed.data.secret, owned);
    return error ? json({ error }, 400) : json({ saved: true });
  }
  if (row) return json({ error: "already_connected" }, 409);
  if (request.method === "POST") {
    const previous = z.strictObject({ attempt: z.uuid() }).safeParse(data);
    if (previous.success) {
      const result = await restartLarkSetup(db, config, owner, target, previous.data.attempt);
      return typeof result === "string" ? json({ error: result }, 409) : json(result);
    }
    const parsed = larkCredentialsSchema.safeParse(data);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);
    const client = request.headers.get("origin") === DESKTOP_WEB_SURFACE_ORIGIN ? "desktop" : "web";
    const result = await startLarkSetup(db, config, owner, target, client, parsed.data);
    return typeof result === "string" ? json({ error: result }, 400) : json(result);
  }
  if (request.method === "PUT") {
    const parsed = larkConfirmSchema.safeParse(data);
    if (!parsed.success) return json({ error: "invalid_request" }, 400);
    const { attempt, company } = parsed.data;
    const error = await confirmLarkSetup(
      db,
      owner,
      target,
      attempt,
      company,
      sql`(${owned} and ${notExists(binding)})`,
      (guard) =>
        db.insert(bindings).select(
          db
            .select({
              workspaceId: workspaces.id,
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
