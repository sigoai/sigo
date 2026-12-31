import { and, eq, exists, gt, inArray, sql, type SQL } from "drizzle-orm";

import {
  accountProviderSchema,
  removeMethodSchema,
  type SignInConflict,
  type SignInMethodsList,
} from "../contract.ts";
import {
  accountAcceptsRegistration,
  type AccountServiceConfig,
  type AccountsDatabase,
  type AuthRuntime,
} from "./auth.ts";
import { readBearer, readJsonBody, WebCors } from "./http.ts";
import { digest } from "./lark-proof.ts";
import { larkApps, larkIdentities } from "./lark-schema.ts";
import { launchMethod, startMethod } from "./method-launch.ts";
import { accountIdentities, accountSessions } from "./schema.ts";

export interface SignInMethods {
  active?(): SQL;
  ending?(account: string): Promise<{ name: string; removeAt: number }[]>;
  targets?(account: string): Promise<{ id: string; name: string; appId: string; region: string }[]>;
  impacts?(account: string, region: string, app: string): Promise<{ id: string; name: string }[]>;
  guard?(account: string, region: string, app: string, expected: string[]): SQL;
  suspend?(account: string, region: string, app: string): Promise<void>;
}

const headers = { "Cache-Control": "no-store" };
const error = (code: string, status = 409) => Response.json({ code }, { status, headers });
const freshAfter = () => new Date(Date.now() - 24 * 60 * 60_000);

function session(account: string | undefined, token: string) {
  return and(
    account ? eq(accountSessions.accountId, account) : undefined,
    eq(accountSessions.id, token),
    eq(accountSessions.appSession, true),
    gt(accountSessions.expiresAt, new Date()),
  );
}

export function freshSession(
  db: AccountsDatabase,
  account: string | undefined,
  token: string,
): SQL {
  return exists(
    db
      .select({ id: accountSessions.id })
      .from(accountSessions)
      .where(and(session(account, token), gt(accountSessions.createdAt, freshAfter()))),
  );
}

export function configuredProviders(
  config: AccountServiceConfig,
): (typeof accountProviderSchema.options)[number][] {
  return accountProviderSchema.options.filter((provider) =>
    provider === "apple" ? !!config.apple : !!config.providers[provider],
  );
}

/** How an account can sign in right now. */
export async function accountMethods(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  account: string,
): Promise<SignInConflict["methods"]> {
  const [social, lark] = await db.batch([
    db
      .select({ provider: accountIdentities.providerId })
      .from(accountIdentities)
      .where(eq(accountIdentities.ownerAccountId, account)),
    db
      .select({ id: larkIdentities.accountId })
      .from(larkIdentities)
      .where(eq(larkIdentities.accountId, account))
      .limit(1),
  ]);
  return [
    ...configuredProviders(config).filter((provider) =>
      social.some((item) => item.provider === provider),
    ),
    ...(config.lark && lark.length ? (["lark"] as const) : []),
  ];
}

async function list(
  db: AccountsDatabase,
  account: string,
  config: AccountServiceConfig,
  hooks: SignInMethods,
) {
  const providers = configuredProviders(config);
  const [social, lark] = await db.batch([
    db
      .select({ id: accountIdentities.id, provider: accountIdentities.providerId })
      .from(accountIdentities)
      .where(eq(accountIdentities.ownerAccountId, account)),
    db.select().from(larkIdentities).where(eq(larkIdentities.accountId, account)),
  ]);
  const methods: SignInMethodsList["methods"] = social.map((item) => ({
    id: item.id,
    provider: accountProviderSchema.parse(item.provider),
    impacts: [],
  }));
  const larkMethods = await Promise.all(
    lark.map(async (identity) => {
      const { region, appId, openId } = identity;
      const [app] = await db
        .select({ company: larkApps.company })
        .from(larkApps)
        .where(and(eq(larkApps.appId, appId), eq(larkApps.region, region), hooks.active?.()))
        .limit(1);
      if (!app) return;
      const id = await digest(JSON.stringify([region, appId, openId]));
      const impacts = (await hooks.impacts?.(account, region, appId)) ?? [];
      methods.push({ id, provider: "lark", company: app.company, impacts });
      return { id, identity };
    }),
  );
  return {
    methods,
    larkMethods: larkMethods.filter((method) => method !== undefined),
    providers,
    lark: ((await hooks.targets?.(account)) ?? [])
      .filter(
        (target) =>
          !lark.some((item) => item.appId === target.appId && item.region === target.region),
      )
      .map(({ id, name }) => ({ id, name })),
    available: providers.filter((provider) => !social.some((item) => item.provider === provider)),
  };
}

async function remove(
  db: AccountsDatabase,
  account: string,
  token: string,
  body: unknown,
  current: Awaited<ReturnType<typeof list>>,
  hooks: SignInMethods,
) {
  const parsed = removeMethodSchema.safeParse(body);
  if (!parsed.success) return error("invalid_request", 400);
  const { id, impacts } = parsed.data;
  const method = current.methods.find((item) => item.id === id);
  if (!method) return error("changed");
  if (current.methods.length === 1) return error("last_method");
  if (
    impacts.length !== method.impacts.length ||
    method.impacts.some((item) => !impacts.includes(item.id))
  )
    return error("changed");

  // Count both identity tables in the DELETE itself. Two simultaneous requests cannot
  // each rely on the other method still being present.
  const social = db
    .select({ count: sql<number>`count(*)` })
    .from(accountIdentities)
    .where(
      and(
        eq(accountIdentities.ownerAccountId, account),
        inArray(accountIdentities.providerId, current.providers),
      ),
    );
  const lark = db
    .select({ count: sql<number>`count(*)` })
    .from(larkIdentities)
    .where(
      and(
        eq(larkIdentities.accountId, account),
        exists(
          db
            .select({ id: larkApps.id })
            .from(larkApps)
            .where(
              and(
                eq(larkApps.appId, larkIdentities.appId),
                eq(larkApps.region, larkIdentities.region),
                hooks.active?.(),
              ),
            ),
        ),
      ),
    );
  const allowed = and(
    accountAcceptsRegistration(db, account),
    freshSession(db, account, token),
    sql`(${social}) + (${lark}) > 1`,
  );
  const identity = current.larkMethods.find((item) => item.id === id)?.identity;
  if (identity) {
    const { region, appId, openId } = identity;
    const [deleted] = await db
      .delete(larkIdentities)
      .where(
        and(
          allowed,
          eq(larkIdentities.accountId, account),
          eq(larkIdentities.region, region),
          eq(larkIdentities.appId, appId),
          eq(larkIdentities.openId, openId),
          hooks.guard?.(account, region, appId, impacts),
        ),
      )
      .returning({ id: larkIdentities.accountId });
    if (!deleted) return error("changed");
    await hooks.suspend?.(account, region, appId);
  } else {
    const [deleted] = await db
      .delete(accountIdentities)
      .where(
        and(allowed, eq(accountIdentities.ownerAccountId, account), eq(accountIdentities.id, id)),
      )
      .returning({ id: accountIdentities.id });
    if (!deleted) return error("changed");
  }
  return new Response(null, { status: 204, headers });
}

export async function handleSignInMethods({
  db,
  config,
  auth,
  request,
  rest,
  lifecycle,
}: {
  db: AccountsDatabase;
  config: AccountServiceConfig;
  auth: () => Promise<AuthRuntime>;
  request: Request;
  rest: string;
  lifecycle: { signInMethods?: SignInMethods };
}): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS")
    return cors.preflight(request, {
      methods: "GET, POST, DELETE",
      headers: "Authorization, Content-Type",
    });
  const hooks = lifecycle.signInMethods ?? {};
  if (rest === "browser" && request.method === "GET" && config.webOrigin) {
    const target = new URL("/", config.webOrigin);
    target.searchParams.set("service", config.serviceOrigin);
    target.searchParams.set("settings", "methods");
    return new Response(null, {
      status: 302,
      headers: {
        Location: target.href,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  if (rest === "launch" && request.method === "GET")
    return launchMethod(db, config, await auth(), request);
  if (rest) return cors.apply(request, error("unavailable", 404));
  const bearer = readBearer(request.headers);
  const credential =
    bearer &&
    (await (await auth()).authenticate(new Headers({ Authorization: "Bearer " + bearer })));
  if (
    !credential ||
    credential.credentialClass !== "session" ||
    !credential.appSession ||
    !credential.sessionId
  )
    return cors.apply(request, error("session_required", 401));
  const token = credential.sessionId;
  const account = credential.accountId;
  const [row] = await db
    .select({ createdAt: accountSessions.createdAt })
    .from(accountSessions)
    .where(session(account, token));
  if (!row) return cors.apply(request, error("session_required", 401));
  const fresh = row.createdAt > freshAfter();
  if (request.method !== "GET" && !fresh) return cors.apply(request, error("sign_in_again", 403));
  const current = await list(db, account, config, hooks);
  if (request.method === "GET")
    return cors.apply(
      request,
      Response.json(
        {
          methods: current.methods,
          available: current.available,
          lark: current.lark,
          fresh,
          ending: (await hooks.ending?.(account)) ?? [],
          ...(hooks.targets && { larkAddress: true }),
        },
        { headers },
      ),
    );
  if (request.method === "DELETE")
    return cors.apply(
      request,
      await remove(db, account, token, await readJsonBody(request, 8192), current, hooks),
    );
  if (request.method === "POST")
    return cors.apply(request, await startMethod(db, config, request, token, current.available));
  return cors.apply(request, error("invalid_request", 400));
}
