import { and, eq, gt } from "drizzle-orm";

import { accountSessionIdSchema } from "../contract.ts";
import type { AccountsDatabase, AuthRuntime } from "./auth.ts";
import { readBearer, WebCors } from "./http.ts";
import { accountSessions } from "./schema.ts";

const headers = { "Cache-Control": "no-store" };

export async function handleSessionManagement(
  db: AccountsDatabase,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  rest: string,
  webOrigin: string | undefined,
): Promise<Response> {
  const cors = new WebCors(webOrigin);
  if (request.method === "OPTIONS")
    return cors.preflight(request, { methods: "GET, DELETE", headers: "Authorization" });
  const response = await dispatch(db, auth, request, rest);
  return cors.apply(request, response);
}

async function dispatch(
  db: AccountsDatabase,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  rest: string,
): Promise<Response> {
  const token = readBearer(request.headers);
  const account =
    token && (await (await auth()).authenticate(new Headers({ Authorization: `Bearer ${token}` })));
  if (!account || account.credentialClass !== "session")
    return Response.json({ code: "session_required" }, { status: 401, headers });

  const scope = and(
    eq(accountSessions.accountId, account.accountId),
    eq(accountSessions.appSession, account.appSession),
  );
  if (request.method === "GET" && !rest) {
    const rows = await db
      .select({
        id: accountSessions.id,
        createdAt: accountSessions.createdAt,
        expiresAt: accountSessions.expiresAt,
      })
      .from(accountSessions)
      .where(and(scope, gt(accountSessions.expiresAt, new Date())));
    return Response.json(
      rows.map(({ id, createdAt, expiresAt }) => ({
        id,
        createdAt: createdAt.getTime(),
        expiresAt: expiresAt.getTime(),
      })),
      { headers },
    );
  }

  const id = accountSessionIdSchema.safeParse(rest);
  if (request.method === "DELETE" && id.success && !rest.includes("/")) {
    const revoked = await db
      .delete(accountSessions)
      .where(and(scope, eq(accountSessions.id, id.data)))
      .returning({ id: accountSessions.id });
    if (revoked.length) return new Response(null, { status: 204, headers });
  }
  return Response.json({ code: "not_found" }, { status: 404, headers });
}
