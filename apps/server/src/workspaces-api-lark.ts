import {
  DESKTOP_WEB_SURFACE_ORIGIN,
  LARK_AUTHORIZE_PATH,
  LARK_CALLBACK_PATH,
  LARK_LOGIN_PATH,
  LARK_DECISION_PATH,
  larkProofSchema,
  larkConfirmSchema,
  larkCredentialsSchema,
} from "@sigo/accounts/contract";
import {
  authenticateForPolicy,
  cancelLarkSetup,
  confirmLarkSetup,
  finishLark,
  decideLark,
  larkApp,
  larkSetupStatus,
  launchLark,
  readJsonBody,
  replaceLarkSecret,
  restartLarkSetup,
  SESSION_OR_JWT_CREDENTIAL,
  startLarkSetup,
  startLarkLogin,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import {
  invitationTokenSchema,
  workspaceAddressSchema,
  workspaceIdSchema,
} from "@sigo/workspaces/contract";
import { workspaceLarkApps as bindings, workspaces } from "@sigo/workspaces/schema";
import {
  claimWorkspaceAddress,
  workspaceAddress,
  larkAddressTarget,
  larkTarget,
  findWorkspace,
  liveOwnedWorkspaceExists,
} from "@sigo/workspaces/server";
import { and, eq, isNull, notExists, sql } from "drizzle-orm";
import { z } from "zod";

import type { ApiEnv } from "./api.ts";
import type { Database } from "./database.ts";
import {
  enableVerification,
  verificationReview,
  verificationAccess,
  memberVerificationTarget,
  reconcileMember,
} from "./lark-verification.ts";
import { joinCompany, verificationTarget } from "./workspaces-api-lark-admission.ts";
import { larkSignInTargets } from "./workspaces-api-lark-methods.ts";
import { PREFLIGHT, rateLimitedResponse } from "./workspaces-api-shared.ts";

interface Context {
  request: Request;
  url: URL;
  env: ApiEnv;
  accounts: AccountService;
  workspaceEntitlement: import("@sigo/workspaces/server").WorkspaceEntitlement;
  config: AccountServiceConfig;
  db: Database;
}

const json = (data: object, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const unavailable = () => new Response(null, { status: 404 });

export async function handleLark(context: Context): Promise<Response | undefined> {
  const { request, url, env, accounts, config, db } = context;
  const match = /^\/v1\/workspaces\/([^/]+)\/lark(\/verification|\/address)?$/.exec(url.pathname);
  const access = url.pathname === "/v1/lark/access";
  const browser = url.pathname === LARK_CALLBACK_PATH || url.pathname === LARK_AUTHORIZE_PATH;
  const login = url.pathname === LARK_LOGIN_PATH || url.pathname === LARK_DECISION_PATH;
  if (!match && !browser && !login && !access) return;
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS" && !browser) {
    return cors.preflight(request, { ...PREFLIGHT, methods: "GET, POST, PUT, PATCH, DELETE" });
  }
  if (env.SIGO_LARK_ENABLED !== "true") {
    return browser ? unavailable() : cors.apply(request, unavailable());
  }
  if (login && (!config.webOrigin || request.headers.get("origin") !== config.webOrigin))
    return unavailable();
  if (browser || request.method !== "GET") {
    const bucket = login ? "lark-login" : browser ? "lark-browser" : "lark-settings";
    if (!(await accounts.consumeRateLimit(request, { bucket, max: 30, windowSeconds: 60 }))) {
      return rateLimitedResponse(cors, request);
    }
  }
  const connected = async (target: string, connection: string) => {
    const [row] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .innerJoin(bindings, eq(bindings.workspaceId, workspaces.id))
      .where(
        and(
          eq(workspaces.id, target),
          eq(bindings.connectionId, connection),
          isNull(workspaces.deletedAt),
        ),
      );
    return !!row;
  };
  const verified = async (target: string, accountId: string) => {
    if (await memberVerificationTarget(db, target, accountId)) {
      await reconcileMember(env, target, accountId, Date.now());
    } else {
      await joinCompany(env, db, target, accountId, context.workspaceEntitlement);
    }
  };
  if (login) {
    if (request.method !== "POST") return unavailable();
    if (url.pathname === LARK_DECISION_PATH) {
      const input = z
        .strictObject({
          pending: larkProofSchema,
          browser: larkProofSchema,
          action: z.enum(["create", "link", "switch"]),
        })
        .safeParse(await readJsonBody(request, 1024));
      if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
      const { pending, browser, action } = input.data;
      const account =
        action === "link"
          ? (await accounts.authenticateRecentAppSession(request))?.accountId
          : undefined;
      if (action === "link" && !account)
        return cors.apply(request, json({ error: "session_required" }, 401));
      const result = await decideLark(
        db,
        accounts,
        pending,
        browser,
        action,
        account,
        connected,
        verified,
      );
      return cors.apply(request, result ? json(result) : json({ error: "expired" }, 409));
    }
    const data = await readJsonBody(request, 1024);
    const linking = z
      .strictObject({
        workspaceId: workspaceIdSchema,
        browser: larkProofSchema,
        link: z.literal(true),
      })
      .safeParse(data);
    const linkAddress = z
      .strictObject({
        address: workspaceAddressSchema,
        browser: larkProofSchema,
        link: z.literal(true),
      })
      .safeParse(data);
    if (linking.success || linkAddress.success) {
      const account = (await accounts.authenticateRecentAppSession(request))?.accountId;
      if (!account) return cors.apply(request, json({ error: "sign_in_again" }, 403));
      const link = linking.success ? linking.data : linkAddress.data;
      if (!link) return cors.apply(request, unavailable());
      const target =
        "address" in link
          ? await larkAddressTarget(db, link.address)
          : (await larkSignInTargets(db, account)).find((item) => item.id === link.workspaceId);
      const result =
        target &&
        (await startLarkLogin(
          db,
          config,
          "target" in target ? target.target : target.id,
          target.connection,
          link.browser,
          account,
        ));
      return cors.apply(request, result ? json(result) : unavailable());
    }
    const verification = z
      .strictObject({ workspaceId: workspaceIdSchema, browser: larkProofSchema })
      .safeParse(data);
    if (verification.success) {
      const account = await accounts.authenticateAppSession(request);
      if (!account) return cors.apply(request, unavailable());
      const { workspaceId, browser } = verification.data;
      const connection = await verificationTarget(db, workspaceId);
      const result =
        connection && (await startLarkLogin(db, config, workspaceId, connection, browser, account));
      return cors.apply(request, result ? json(result) : unavailable());
    }
    const address = z
      .strictObject({ address: z.string().max(256), browser: larkProofSchema.optional() })
      .safeParse(data);
    if (address.success) {
      const parsed = workspaceAddressSchema.safeParse(address.data.address);
      const target = parsed.success ? await larkAddressTarget(db, parsed.data) : undefined;
      const { browser } = address.data;
      if (!browser)
        return cors.apply(
          request,
          json(target ? { available: true, name: target.name } : { available: false }),
        );
      const result =
        target && (await startLarkLogin(db, config, target.target, target.connection, browser));
      return cors.apply(
        request,
        result && target ? json({ ...result, name: target.name }) : unavailable(),
      );
    }
    const input = z
      .strictObject({ token: invitationTokenSchema, browser: larkProofSchema.optional() })
      .safeParse(data);
    if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
    const target = await larkTarget(db, input.data.token);
    if (!input.data.browser) return cors.apply(request, json({ available: !!target }));
    const result =
      target &&
      (await startLarkLogin(db, config, target.target, target.connection, input.data.browser));
    return cors.apply(request, result ? json(result) : unavailable());
  }
  const stillOwner = async (owner: string, target: string) =>
    (await findWorkspace(db, owner, target))?.role === "owner";
  if (browser) {
    if (request.method !== "GET") return unavailable();
    return url.pathname === LARK_AUTHORIZE_PATH
      ? launchLark(db, config, url)
      : finishLark(db, config, request, url, stillOwner, accounts, connected, verified);
  }
  const result = await authenticateForPolicy(accounts, request, SESSION_OR_JWT_CREDENTIAL, {
    appSessionOnly: true,
  });
  if (access && result.ok && request.method === "GET")
    return cors.apply(
      request,
      json({ workspaces: await verificationAccess(db, result.account.accountId) }),
    );
  const id = workspaceIdSchema.safeParse(match?.[1]);
  if (!result.ok || !id.success) return unavailable();
  const owner = result.account.accountId;
  if (!(await stillOwner(owner, id.data))) return cors.apply(request, unavailable());
  if (match?.[2] === "/address") {
    if (request.method !== "PUT") return unavailable();
    const input = z
      .strictObject({ address: workspaceAddressSchema })
      .safeParse(await readJsonBody(request, 1024));
    if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
    const { address } = input.data;
    const saved = await claimWorkspaceAddress(db, id.data, owner, address);
    return cors.apply(request, saved ? json({ address }) : json({ error: "address_taken" }, 409));
  }
  if (match?.[2] === "/verification") {
    if (request.method === "GET") {
      const review = await verificationReview(db, id.data);
      return cors.apply(request, review ? json(review) : unavailable());
    }
    if (request.method === "PATCH") {
      const input = z
        .strictObject({ autoJoin: z.boolean() })
        .safeParse(await readJsonBody(request, 1024));
      if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
      const saved = await env.WORKSPACE_GRANTS.getByName(id.data).verifyLark(id.data, {
        owner,
        autoJoin: input.data.autoJoin,
      });
      const review = saved && (await verificationReview(db, id.data));
      return cors.apply(request, review ? json(review) : json({ error: "review_changed" }, 409));
    }
    if (request.method !== "PUT") return unavailable();
    const input = z
      .strictObject({ pending: z.array(z.string().min(1)) })
      .safeParse(await readJsonBody(request, 65536));
    if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
    const saved = await enableVerification(env, id.data, owner, input.data.pending);
    return cors.apply(request, saved ? json(saved) : json({ error: "review_changed" }, 409));
  }
  return cors.apply(request, await settings(context, owner, id.data));
}

async function settings(
  { request, url, db, config, accounts }: Context,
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
  if (row) return json({ error: "already_connected" }, 409);
  if (request.method !== "POST" && request.method !== "PUT") return unavailable();
  const recent = await accounts.authenticateRecentAppSession(request);
  if (recent?.accountId !== owner) return json({ error: "sign_in_again" }, 403);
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
      sql`(${owned} and ${notExists(binding)} and ${recent.guard})`,
      (guard) =>
        db.insert(bindings).select(
          db
            .select({
              workspaceId: workspaces.id,
              enabledAt: sql<null>`NULL`.as("enabled_at"),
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
