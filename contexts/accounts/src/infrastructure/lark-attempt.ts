import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { z } from "zod";

import {
  LARK_AUTHORIZE_PATH,
  LARK_CALLBACK_PATH,
  larkProofSchema as proof,
  larkFailureSchema,
  type LarkFailure,
} from "../contract/lark.ts";
import type { AccountService } from "./account-service.ts";
import type { AccountsDatabase, AccountServiceConfig } from "./auth.ts";
import { finishLogin } from "./lark-login.ts";
import { mobileClient, mobileReturn } from "./lark-mobile.ts";
import { random, digest } from "./lark-proof.ts";
import { authorizeLark, checkLarkApp, larkProblem, readLarkUser } from "./lark-provider.ts";
import { larkApps as apps, larkAttempts as attempts } from "./lark-schema.ts";

const lifetime = 5 * 60_000;
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function browserCookie(config: AccountServiceConfig, state: string) {
  const secure = config.serviceOrigin.startsWith("https:");
  const name = (secure ? "__Host-" : "") + "sigo-lark-" + state;
  const attributes = "; Path=/; HttpOnly; SameSite=Lax" + (secure ? "; Secure" : "");
  return { name, attributes };
}

export async function startLarkSetup(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  owner: string,
  target: string,
  client: string,
  credentials: { appId: string; secret: string; replace?: string },
): Promise<LarkFailure | { attempt: string; launch: string }> {
  const error = await checkLarkApp(credentials.appId, credentials.secret);
  if (error) return error;
  const attempt = crypto.randomUUID();
  const launch = random();
  await db.insert(attempts).values({
    id: attempt,
    owner,
    target,
    client,
    intent: "setup",
    connection: credentials.replace ?? null,
    region: "lark",
    appId: credentials.appId,
    secret: await symmetricEncrypt({ key: config.secret, data: credentials.secret }),
    expiresAt: Date.now() + lifetime,
    launch: await digest(launch),
  });
  return launchAddress(config, attempt, launch);
}

export async function startLarkLogin(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  target: string,
  connection: string,
  browser: string,
  accountId?: string,
  client: "web" | "verification" | "mobile" = "web",
): Promise<{ attempt: string; launch: string } | undefined> {
  const [app] = await db.select().from(apps).where(eq(apps.id, connection));
  if (!app || !config.webOrigin) return;
  const attempt = crypto.randomUUID();
  const launch = random();
  await db.insert(attempts).values({
    id: attempt,
    target,
    connection,
    ...(accountId && { owner: accountId }),
    client: client === "mobile" ? await mobileClient(browser) : client,
    intent: "login",
    region: app.region,
    appId: app.appId,
    secret: app.secret,
    expiresAt: Date.now() + lifetime,
    launch: await digest(launch),
    webProof: await digest(browser),
  });
  return launchAddress(config, attempt, launch);
}

function launchAddress(config: AccountServiceConfig, attempt: string, launch: string) {
  const url = new URL(LARK_AUTHORIZE_PATH, config.serviceOrigin);
  url.searchParams.set("launch", launch);
  return { attempt, launch: url.href };
}

// Restarting retires the old attempt, including an exchange already in flight.
export async function restartLarkSetup(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  owner: string,
  target: string,
  previous: string,
): Promise<LarkFailure | { attempt: string; launch: string }> {
  const attempt = crypto.randomUUID();
  const launch = random();
  const [row] = await db
    .update(attempts)
    .set({
      id: attempt,
      launch: await digest(launch),
      state: null,
      browser: null,
      verifier: null,
      failure: null,
      expiresAt: Date.now() + lifetime,
    })
    .where(
      and(
        eq(attempts.id, previous),
        eq(attempts.owner, owner),
        eq(attempts.target, target),
        eq(attempts.intent, "setup"),
        isNull(attempts.openId),
        gt(attempts.expiresAt, Date.now()),
      ),
    )
    .returning({ id: attempts.id });
  return row ? launchAddress(config, attempt, launch) : "expired";
}

function invalid() {
  return new Response(
    "This sign-in link is invalid or expired. Start again in Workspace settings.",
    { status: 400, headers },
  );
}

export async function launchLark(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  url: URL,
): Promise<Response> {
  const launch = proof.safeParse(url.searchParams.get("launch"));
  if (!launch.success || url.searchParams.getAll("launch").length !== 1) return invalid();
  const state = random();
  const browser = random();
  const verifier = random();
  const [row] = await db
    .update(attempts)
    .set({
      launch: null,
      state: await digest(state),
      browser: await digest(browser),
      verifier: await symmetricEncrypt({ key: config.secret, data: verifier }),
    })
    .where(and(eq(attempts.launch, await digest(launch.data)), gt(attempts.expiresAt, Date.now())))
    .returning({ appId: attempts.appId });
  if (!row) return invalid();
  const callback = new URL(LARK_CALLBACK_PATH, config.serviceOrigin).href;
  const cookie = browserCookie(config, state);
  return new Response(null, {
    status: 302,
    headers: {
      ...headers,
      Location: authorizeLark(row.appId, callback, state, await digest(verifier)),
      "Set-Cookie": cookie.name + "=" + browser + cookie.attributes + "; Max-Age=300",
    },
  });
}

export async function finishLark(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  request: Request,
  url: URL,
  stillOwner: (owner: string, target: string) => Promise<boolean>,
  accounts: AccountService,
  connected: (target: string, connection: string) => Promise<boolean>,
  verified: (target: string, accountId: string) => Promise<void>,
): Promise<Response> {
  const state = proof.safeParse(url.searchParams.get("state"));
  if (!state.success || url.searchParams.getAll("state").length !== 1) return invalid();
  const cookie = browserCookie(config, state.data);
  const value = request.headers
    .get("Cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(cookie.name + "="))
    ?.slice(cookie.name.length + 1);
  if (!value || !proof.safeParse(value).success) return invalid();
  const key = and(
    eq(attempts.state, await digest(state.data)),
    eq(attempts.browser, await digest(value)),
    gt(attempts.expiresAt, Date.now()),
  );
  const [row] = await db.select().from(attempts).where(key);
  if (!row?.verifier) return invalid();
  if (row.intent === "setup") {
    if (!row.owner || !(await stillOwner(row.owner, row.target))) return invalid();
  } else if (
    row.intent !== "login" ||
    !row.connection ||
    !config.webOrigin ||
    !(await connected(row.target, row.connection))
  )
    return invalid();
  // Consume before exchanging the code. Concurrent callbacks and retries cannot reuse the proof.
  const [claimed] = await db
    .update(attempts)
    .set({ state: null, browser: null, verifier: null })
    .where(key)
    .returning({ id: attempts.id });
  if (!claimed) return invalid();
  const code = z.string().min(1).max(4096).safeParse(url.searchParams.get("code"));
  const result =
    code.success && url.searchParams.getAll("code").length === 1 && !url.searchParams.has("error")
      ? await readLarkUser(
          row.appId,
          await symmetricDecrypt({ key: config.secret, data: row.secret }),
          new URL(LARK_CALLBACK_PATH, config.serviceOrigin).href,
          code.data,
          await symmetricDecrypt({ key: config.secret, data: row.verifier }),
        )
      : larkProblem({
          error: url.searchParams.get("error") ?? "",
          code: Number(url.searchParams.get("error_code")),
        });
  if (row.intent === "login" && row.connection && config.webOrigin) {
    // The app may have retired during the provider exchange.
    if (!(await connected(row.target, row.connection))) return invalid();
    const target = new URL("/", config.webOrigin);
    target.searchParams.set("service", config.serviceOrigin);
    const outcome = await finishLogin(db, accounts, row, row.connection, result, verified);
    target.hash = outcome.toString();
    const mobile = row.client.startsWith("lark-mobile:") && !outcome.has("browser");
    const location = mobile
      ? mobileReturn(row.id) + (outcome.size ? "&" + outcome : "")
      : target.href;
    return new Response(null, {
      status: 302,
      headers: {
        ...headers,
        Location: location,
        "Set-Cookie": cookie.name + "=" + cookie.attributes + "; Max-Age=0",
      },
    });
  }
  let update = typeof result === "string" ? { failure: result } : result;
  if (row.connection && typeof result !== "string") {
    const [previous] = await db.select().from(apps).where(eq(apps.id, row.connection));
    if (!previous || previous.tenantKey !== result.tenantKey) update = { failure: "wrong_company" };
    else update = { ...result, company: previous.company };
  }
  const [saved] = await db
    .update(attempts)
    .set(update)
    .where(and(eq(attempts.id, row.id), gt(attempts.expiresAt, Date.now())))
    .returning({ id: attempts.id });
  if (!saved) return invalid();
  return new Response(
    "failure" in update
      ? "Sign-in stopped. Return to Workspace settings to try again."
      : "Return to Workspace settings to confirm your company. You can close this tab.",
    {
      headers: { ...headers, "Set-Cookie": cookie.name + "=" + cookie.attributes + "; Max-Age=0" },
    },
  );
}

export async function larkSetupStatus(
  db: AccountsDatabase,
  owner: string,
  target: string,
  id: string,
): Promise<{
  status: "waiting" | "company" | "failed";
  company: string | null;
  error: LarkFailure | null;
}> {
  const [row] = await db
    .select({ company: attempts.company, failure: attempts.failure, tenantKey: attempts.tenantKey })
    .from(attempts)
    .where(
      and(
        eq(attempts.owner, owner),
        eq(attempts.target, target),
        eq(attempts.id, id),
        eq(attempts.intent, "setup"),
        gt(attempts.expiresAt, Date.now()),
      ),
    );
  if (!row) return { status: "failed", company: null, error: "expired" };
  if (row.failure)
    return { status: "failed", company: null, error: larkFailureSchema.parse(row.failure) };
  return { status: row.tenantKey ? "company" : "waiting", company: row.company, error: null };
}

export async function cancelLarkSetup(
  db: AccountsDatabase,
  owner: string,
  target: string,
  id: string,
): Promise<void> {
  await db
    .delete(attempts)
    .where(
      and(
        eq(attempts.owner, owner),
        eq(attempts.target, target),
        eq(attempts.id, id),
        eq(attempts.intent, "setup"),
      ),
    );
}

export async function pruneLarkAttempts(db: AccountsDatabase): Promise<void> {
  await db.delete(attempts).where(lt(attempts.expiresAt, Date.now()));
}
