import {
  LARK_AUTHORIZE_PATH,
  LARK_CALLBACK_PATH,
  LARK_LOGIN_PATH,
  LARK_DECISION_PATH,
  larkProofSchema,
  larkDecisionSchema,
  larkMobileClaimSchema,
  officialWebOriginForService,
} from "@sigo/accounts/contract";
import {
  authenticateForPolicy,
  claimMobileHandoff,
  finishLark,
  decideLark,
  launchLark,
  readJsonBody,
  ANY_ACCOUNT_CREDENTIAL,
  startLarkLogin,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import { buildPageAddress } from "@sigo/commands";
import {
  invitationTokenSchema,
  larkAccessListSchema,
  larkAddressSchema,
  larkTargetSchema,
  isInviteLinkToken,
  workspaceIdSchema,
} from "@sigo/workspaces/contract";
import { workspaceLarkApps as bindings, workspaces } from "@sigo/workspaces/schema";
import {
  findWorkspace,
  larkAddressTarget,
  larkAvailable,
  larkTarget,
  resolveTargetWorkspaceId,
} from "@sigo/workspaces/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import type { ApiEnv } from "./api.ts";
import type { Database } from "./database.ts";
import {
  verificationAccess,
  memberVerificationTarget,
  reconcileMember,
} from "./lark-verification.ts";
import { joinCompany, verificationTarget } from "./workspaces-api-lark-admission.ts";
import { larkSignInTargets } from "./workspaces-api-lark-methods.ts";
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
  const access = url.pathname === "/v1/lark/access";
  const verify = url.pathname === "/v1/lark/verify";
  const browser = url.pathname === LARK_CALLBACK_PATH || url.pathname === LARK_AUTHORIZE_PATH;
  const login = url.pathname === LARK_LOGIN_PATH || url.pathname === LARK_DECISION_PATH;
  if (!browser && !login && !access && !verify) return;
  if (verify) {
    const workspace = workspaceIdSchema.safeParse(url.searchParams.get("workspaceId"));
    if (
      request.method !== "GET" ||
      env.SIGO_LARK_ENABLED !== "true" ||
      !config.webOrigin ||
      !workspace.success
    )
      return unavailable();
    if (
      !(await accounts.consumeRateLimit(request, {
        bucket: "lark-browser",
        max: 300,
        windowSeconds: 60,
      }))
    )
      return rateLimitedResponse(new WebCors(config.webOrigin), request);
    const [found] = await db
      .select({ address: workspaces.address })
      .from(workspaces)
      .where(and(eq(workspaces.id, workspace.data), isNull(workspaces.deletedAt)));
    const service = config.serviceOrigin;
    const settings = url.searchParams.get("workspaceSettings") === "lark" ? "lark" : undefined;
    const page = buildPageAddress(
      found?.address
        ? { kind: "tasks", address: found.address, workspaceSettings: settings, service }
        : { kind: "workspaces", service },
      officialWebOriginForService(service) === config.webOrigin ? service : undefined,
    );
    const target = new URL(page, config.webOrigin);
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
    // A company signs in from one address. Both browser steps need a single-use proof to do anything.
    const max = browser ? 300 : 30;
    if (!(await accounts.consumeRateLimit(request, { bucket, max, windowSeconds: 60 }))) {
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
        const attempt = larkMobileClaimSchema.safeParse(body);
        if (!attempt.success) return unavailable();
        const result = await claimMobileHandoff(db, attempt.data.attempt, proof);
        return result ? json(result) : json({ error: "expired" }, 409);
      }
      data = { ...body, browser: proof };
    }
    if (url.pathname === LARK_DECISION_PATH) {
      const input = larkDecisionSchema.safeParse(data);
      if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
      const { pending, browser, action } = input.data;
      if (mobile && action === "create") return unavailable();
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
    const input = z.looseObject({ browser: larkProofSchema.optional() }).safeParse(data);
    if (!input.success) return cors.apply(request, json({ error: "invalid_request" }, 400));
    const { browser, ...fields } = input.data;
    const target = larkTargetSchema.safeParse(fields);
    if (!target.success) {
      if (z.strictObject({ address: z.string().max(256) }).safeParse(fields).success)
        return cors.apply(request, browser ? unavailable() : json({ available: false }));
      return cors.apply(request, json({ error: "invalid_request" }, 400));
    }
    const link = target.data;
    if ("link" in link && link.link) {
      if (!browser) return cors.apply(request, json({ error: "invalid_request" }, 400));
      const account = (await accounts.authenticateRecentAppSession(request))?.accountId;
      if (!account) return cors.apply(request, json({ error: "sign_in_again" }, 403));
      const company =
        "address" in link
          ? await larkAddressTarget(db, link.address)
          : (await larkSignInTargets(db, account)).find((item) => item.id === link.workspaceId);
      const result =
        company &&
        (await launch(
          "target" in company ? company.target : company.id,
          company.connection,
          browser,
          account,
        ));
      return cors.apply(request, result ? json(result) : unavailable());
    }
    if ("workspaceId" in link || ("token" in link && link.verify)) {
      if (!browser) return cors.apply(request, json({ error: "invalid_request" }, 400));
      const account = await accounts.authenticateAppSession(request);
      if (!account) return cors.apply(request, unavailable());
      const id =
        "workspaceId" in link
          ? link.workspaceId
          : await resolveTargetWorkspaceId(db, {
              kind: isInviteLinkToken(link.token) ? "inviteLink" : "invitation",
              token: link.token,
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
          mobile ? "mobile" : "token" in link ? "verification" : "web",
        ));
      return cors.apply(request, result ? json(result) : unavailable());
    }
    if ("address" in link) {
      const target = await larkAddressTarget(db, link.address);
      // Someone signed in keeps the Account they have open. Linking still asks for a recent sign-in.
      const account = await accounts.authenticateAppSession(request);
      if (!browser)
        return cors.apply(
          request,
          json(
            larkAddressSchema.parse(
              target
                ? {
                    available: true,
                    name: target.name,
                    ...(account && {
                      workspace: {
                        id: target.target,
                        member: !!(await findWorkspace(db, account, target.target)),
                      },
                    }),
                  }
                : { available: false },
            ),
          ),
        );
      const result = target && (await launch(target.target, target.connection, browser, account));
      return cors.apply(
        request,
        result && target ? json({ ...result, name: target.name }) : unavailable(),
      );
    }
    const invite = await larkTarget(db, link.token);
    if (!browser) return cors.apply(request, json({ available: !!invite }));
    const result = invite && (await launch(invite.target, invite.connection, browser));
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
  const result = await authenticateForPolicy(accounts, request, ANY_ACCOUNT_CREDENTIAL);
  if (!result.ok || request.method !== "GET") return unavailable();
  return cors.apply(
    request,
    json(
      larkAccessListSchema.parse({
        workspaces: await verificationAccess(db, result.account.accountId),
      }),
    ),
  );
}
