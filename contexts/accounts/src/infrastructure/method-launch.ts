import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";

import {
  accountProviderSchema,
  isAllowedWebOrigin,
  SIGN_IN_METHODS_PATH,
  MOBILE_SCHEME,
  type AccountProvider,
} from "../contract.ts";
import type { AccountsDatabase, AccountServiceConfig, AuthRuntime } from "./auth.ts";
import { parseJson, readJsonBody } from "./http.ts";
import { digest, random } from "./lark-proof.ts";
import { accountSessions, authVerifications } from "./schema.ts";
import { freshSession } from "./sign-in-methods.ts";

const purpose = "sign-in-method";
const phone = MOBILE_SCHEME + "://lark-method";
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const launchData = z.strictObject({
  provider: accountProviderSchema,
  session: z.string(),
  origin: z.string(),
});
const expired = () =>
  new Response("Return to Settings and add the method again.", { status: 409, headers });

export async function startMethod(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  request: Request,
  session: string,
  available: AccountProvider[],
): Promise<Response> {
  const input = z
    .strictObject({ provider: accountProviderSchema, mobile: z.literal(true).optional() })
    .safeParse(await readJsonBody(request, 1024));
  const origin = request.headers.get("origin") ?? (input.data?.mobile ? phone : null);
  if (
    !origin ||
    (origin !== phone && !isAllowedWebOrigin(config.webOrigin, origin)) ||
    !input.success ||
    !available.includes(input.data.provider)
  )
    return Response.json({ code: "invalid_request" }, { status: 400, headers });
  const proof = random();
  const now = new Date();
  await db.insert(authVerifications).values({
    id: await digest(proof),
    identifier: purpose,
    value: JSON.stringify({ provider: input.data.provider, session, origin }),
    expiresAt: new Date(now.getTime() + 60_000),
    createdAt: now,
    updatedAt: now,
  });
  const launch = new URL(SIGN_IN_METHODS_PATH + "/launch", config.serviceOrigin);
  launch.searchParams.set("proof", proof);
  return Response.json({ launch: launch.href }, { headers });
}

export async function launchMethod(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  auth: AuthRuntime,
  request: Request,
): Promise<Response> {
  const proof = new URL(request.url).searchParams.get("proof");
  if (!proof || proof.length !== 43) return expired();
  const [claim] = await db
    .delete(authVerifications)
    .where(
      and(
        eq(authVerifications.id, await digest(proof)),
        eq(authVerifications.identifier, purpose),
        gt(authVerifications.expiresAt, new Date()),
      ),
    )
    .returning({ value: authVerifications.value });
  const data = launchData.safeParse(parseJson(claim?.value ?? ""));
  if (
    !data.success ||
    (data.data.origin !== phone && !isAllowedWebOrigin(config.webOrigin, data.data.origin))
  )
    return expired();
  const { provider, origin, session } = data.data;
  const [row] = await db
    .select({ token: accountSessions.token })
    .from(accountSessions)
    .where(and(eq(accountSessions.id, session), freshSession(db, undefined, session)));
  if (!row) return expired();
  const target = origin === phone ? new URL(phone) : new URL("/", origin);
  if (origin !== phone) {
    target.searchParams.set("service", config.serviceOrigin);
    target.searchParams.set("settings", "methods");
    target.searchParams.set("methodProvider", provider);
  }
  target.searchParams.set("methodResult", "added");
  const response = await auth.linkMethod(session, row.token, provider, target.href);
  if (!response.ok) return expired();
  const result = z.object({ url: z.url() }).safeParse(await response.json());
  if (!result.success) return expired();
  const redirect = new Headers({ ...headers, Location: result.data.url });
  for (const cookie of response.headers.getSetCookie()) redirect.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers: redirect });
}
