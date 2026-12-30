import {
  LARK_AUTHORIZE_PATH,
  LARK_CALLBACK_PATH,
  LARK_LOGIN_PATH,
  LARK_DECISION_PATH,
  larkProofSchema,
} from "@sigo/accounts/contract";
import {
  authenticateForPolicy,
  configuredProviders,
  claimMobileHandoff,
  finishLark,
  decideLark,
  launchLark,
  readJsonBody,
  ANY_ACCOUNT_CREDENTIAL,
  SESSION_OR_JWT_CREDENTIAL,
  startLarkLogin,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import {
  invitationTokenSchema,
  isInviteLinkToken,
  larkChangesSchema,
  larkChangeSchema,
  workspaceAddressSchema,
  workspaceIdSchema,
} from "@sigo/workspaces/contract";
import { workspaceLarkApps as bindings, workspaces } from "@sigo/workspaces/schema";
import {
  claimWorkspaceAddress,
  findWorkspace,
  larkAddressTarget,
  larkAvailable,
  larkTarget,
  liveOwnedWorkspaceExists,
  resolveTargetWorkspaceId,
} from "@sigo/workspaces/server";
import { and, eq, isNull, sql } from "drizzle-orm";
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
import { larkRisk, larkSignInTargets } from "./workspaces-api-lark-methods.ts";
import { settings } from "./workspaces-api-lark-settings.ts";
import { PREFLIGHT, rateLimitedResponse } from "./workspaces-api-shared.ts";

export interface Context {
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
  const match = /^\/v1\/workspaces\/([^/]+)\/lark(\/verification|\/changes|\/address)?$/.exec(
    url.pathname,
  );
  const access = url.pathname === "/v1/lark/access";
  const verify = url.pathname === "/v1/lark/verify";
  const browser = url.pathname === LARK_CALLBACK_PATH || url.pathname === LARK_AUTHORIZE_PATH;
  const login = url.pathname === LARK_LOGIN_PATH || url.pathname === LARK_DECISION_PATH;
  if (!match && !browser && !login && !access && !verify) return;
  if (verify) {
    const workspace = workspaceIdSchema.safeParse(url.searchParams.get("workspaceId"));
    if (
      request.method !== "GET" ||
      env.SIGO_LARK_ENABLED !== "true" ||
      !config.webOrigin ||
      !workspace.success
    )
      return unavailable();
    const target = new URL("/", config.webOrigin);
    target.searchParams.set("service", config.serviceOrigin);
    target.searchParams.set("workspaces", workspace.data);
    return new Response(null, {
      status: 302,
      headers: {
        Location: target.href,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS" && !browser) {
    return cors.preflight(request, { ...PREFLIGHT, methods: "GET, POST, PUT, PATCH, DELETE" });
  }
  if (env.SIGO_LARK_ENABLED !== "true") {
    return browser ? unavailable() : cors.apply(request, unavailable());
  }
  const origin = request.headers.get("origin");
  const mobile = login && !origin;
  if (login && (!config.webOrigin || (!mobile && origin !== config.webOrigin)))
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
          larkAvailable(),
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
    let data = await readJsonBody(request, 1024);
    if (mobile) {
      const preview = z.strictObject({ token: invitationTokenSchema }).safeParse(data);
      if (url.pathname === LARK_LOGIN_PATH && preview.success) {
        return json({ available: !!(await larkTarget(db, preview.data.token)) });
      }
      const input = z.looseObject({ mobile: larkProofSchema }).safeParse(data);
      if (!input.success) return unavailable();
      const { mobile: proof, ...body } = input.data;
      if (url.pathname === LARK_DECISION_PATH && "attempt" in body) {
        const attempt = z.strictObject({ attempt: z.uuid() }).safeParse(body);
        if (!attempt.success) return unavailable();
        const result = await claimMobileHandoff(db, attempt.data.attempt, proof);
        return result ? json(result) : json({ error: "expired" }, 409);
      }
      data = { ...body, browser: proof };
    }
    if (url.pathname === LARK_DECISION_PATH) {
      const input = z
        .strictObject({
          pending: larkProofSchema,
          browser: larkProofSchema,
          action: z.enum(["create", "link", "switch"]),
        })
        .safeParse(data);
      if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
      const { pending, browser, action } = input.data;
      if (mobile && action !== "link") return unavailable();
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
    const launch = (target: string, connection: string, proof: string, account?: string) =>
      startLarkLogin(db, config, target, connection, proof, account, mobile ? "mobile" : "web");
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
        (await launch(
          "target" in target ? target.target : target.id,
          target.connection,
          link.browser,
          account,
        ));
      return cors.apply(request, result ? json(result) : unavailable());
    }
    const requestAccess = z
      .strictObject({
        token: invitationTokenSchema,
        browser: larkProofSchema,
        verify: z.literal(true),
      })
      .safeParse(data);
    if (requestAccess.success) {
      const account = await accounts.authenticateAppSession(request);
      if (!account) return cors.apply(request, unavailable());
      const { token, browser } = requestAccess.data;
      const id = await resolveTargetWorkspaceId(db, {
        kind: isInviteLinkToken(token) ? "inviteLink" : "invitation",
        token,
      });
      const connection = id && (await verificationTarget(db, id));
      const result =
        id &&
        connection &&
        (await startLarkLogin(
          db,
          config,
          id,
          connection,
          browser,
          account,
          mobile ? "mobile" : "verification",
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
      const result = connection && (await launch(workspaceId, connection, browser, account));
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
      const result = target && (await launch(target.target, target.connection, browser));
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
    const result = target && (await launch(target.target, target.connection, input.data.browser));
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
  const result = await authenticateForPolicy(
    accounts,
    request,
    access ? ANY_ACCOUNT_CREDENTIAL : SESSION_OR_JWT_CREDENTIAL,
    {
      appSessionOnly: !access,
    },
  );
  if (access && result.ok && request.method === "GET")
    return cors.apply(
      request,
      json({ workspaces: await verificationAccess(db, result.account.accountId) }),
    );
  const id = workspaceIdSchema.safeParse(match?.[1]);
  if (!result.ok || !id.success) return unavailable();
  const owner = result.account.accountId;
  if (!(await stillOwner(owner, id.data))) return cors.apply(request, unavailable());
  if (match?.[2] === "/changes") {
    if (request.method === "GET") {
      const [row] = await db.select().from(bindings).where(eq(bindings.workspaceId, id.data));
      return cors.apply(
        request,
        row
          ? json(
              larkChangesSchema.parse({
                connection: row.connectionId,
                enabled: row.enabledAt !== null,
                atRisk: (await db.all(larkRisk(row.connectionId, configuredProviders(config))))
                  .length,
                removeAt: row.removeAt,
              }),
            )
          : unavailable(),
      );
    }
    if (request.method !== "POST") return unavailable();
    const input = larkChangeSchema.safeParse(await readJsonBody(request, 1024));
    if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
    const change = input.data;
    if (change.action !== "disable") {
      const now = Date.now();
      const removeAt = change.action === "remove" ? now + 7 * 86400000 : null;
      const guard =
        change.action === "remove"
          ? and(
              isNull(bindings.removeAt),
              sql`(select count(*) from (${larkRisk(change.connection, configuredProviders(config))}))=${change.atRisk}`,
            )
          : and(eq(bindings.removeAt, change.removeAt), sql`${bindings.removeAt}>${now}`);
      const [saved] = await db
        .update(bindings)
        .set({ removeAt })
        .where(
          and(
            eq(bindings.workspaceId, id.data),
            eq(bindings.connectionId, change.connection),
            liveOwnedWorkspaceExists(db, id.data, owner),
            guard,
          ),
        )
        .returning({ removeAt: bindings.removeAt });
      return cors.apply(request, saved ? json(saved) : json({ error: "review_changed" }, 409));
    }
    const saved = await env.WORKSPACE_GRANTS.getByName(id.data).verifyLark(id.data, {
      owner,
      ...change,
    });
    return cors.apply(
      request,
      saved ? json({ saved: true }) : json({ error: "review_changed" }, 409),
    );
  }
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
