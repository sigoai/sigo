import { isPersonalAccessTokenBearer } from "@sigo/accounts/contract";
import { publicLinkCommandSchema } from "@sigo/explainers/contract";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { isAllowedAccountSyncOrigin, readBearerToken } from "./account-sync-auth.ts";
import { readBoundedText } from "./cloud-api-support.ts";
import type { Database } from "./database.ts";
import type { ExplainerStore } from "./explainer-store.ts";

export const PUBLIC_LINK_PATH = /^\/v1\/explainers\/([^/]+)\/public-link$/;

export function publicExplainersOrigin(value: string | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.href === `${url.origin}/`) return url.origin;
  } catch {
    // An invalid public origin leaves public Explainers unavailable.
  }
}

function fail(status: number, code: string) {
  return Response.json({ code }, { status });
}

export async function handlePublicLink(
  request: Request,
  {
    id,
    origin,
    webOrigin,
    db,
    store,
    accountId,
    authenticateAppSession,
  }: {
    id: string;
    origin: string | undefined;
    webOrigin: string | undefined;
    db: Database;
    store: DurableObjectStub<ExplainerStore>;
    accountId: string;
    authenticateAppSession: () => Promise<string | undefined>;
  },
): Promise<Response> {
  if (!origin || !z.uuid().safeParse(id).success) return fail(404, "NOT_FOUND");
  const requestOrigin = request.headers.get("Origin");
  const bearer = readBearerToken(request);
  if (
    (bearer !== undefined && isPersonalAccessTokenBearer(bearer)) ||
    !requestOrigin ||
    requestOrigin === origin ||
    !isAllowedAccountSyncOrigin(webOrigin, requestOrigin)
  )
    return fail(403, "APPROVAL_REQUIRED");
  if (request.method === "GET") {
    const result = await store.publicLink(id);
    if (!result.ok) return fail(404, result.code);
    if (!result.value || !("latest" in result.value)) return fail(503, "STORAGE_UNAVAILABLE");
    return Response.json({ origin, ...result.value });
  }
  if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED");
  const body = await readBoundedText(request, 4096);
  if (body === undefined) return fail(413, "REQUEST_TOO_LARGE");
  let raw: unknown;
  try {
    raw = JSON.parse(body) as unknown;
  } catch {
    return fail(400, "INVALID_REQUEST");
  }
  const decline = z
    .strictObject({
      action: z.literal("decline"),
      requestId: z.uuid(),
      version: z.number().int().positive(),
    })
    .safeParse(raw);
  if (decline.success) {
    if ((await authenticateAppSession()) !== accountId) return appSessionRequired();
    const { requestId, version } = decline.data;
    const result = await store.declinePublicRequest({ id, requestId, version });
    if (!result.ok) return fail(409, result.code);
    return Response.json(null);
  }
  const parsed = publicLinkCommandSchema.safeParse(raw);
  if (!parsed.success) return fail(400, "INVALID_REQUEST");
  const command = parsed.data;
  if (
    (command.action === "review" || command.action === "approve") &&
    (await authenticateAppSession()) !== accountId
  )
    return appSessionRequired();
  const author =
    command.action === "review" && command.author
      ? await db.get<{ name: string }>(sql`SELECT name FROM accounts WHERE id = ${accountId}`)
      : undefined;
  const result = await store.publicLink(id, command, author?.name || null);
  if (!result.ok) {
    const status =
      result.code === "PUBLIC_REVIEW_BLOCKED"
        ? 422
        : result.code === "VERSION_CONFLICT" || result.code === "PUBLIC_LINK_REMOVED"
          ? 409
          : result.code === "STORAGE_UNAVAILABLE"
            ? 503
            : 404;
    return fail(status, result.code);
  }
  return Response.json(result.value);
}

function appSessionRequired(): Response {
  return fail(403, "APP_SESSION_REQUIRED");
}
