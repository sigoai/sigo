import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  sessionMiddleware,
} from "better-auth/api";
import { and, desc, eq, sql } from "drizzle-orm";

import {
  createPersonalAccessTokenSchema,
  INVALID_PERSONAL_ACCESS_TOKEN_CODE,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
  PERSONAL_ACCESS_TOKEN_PATH,
  revokePersonalAccessTokenSchema,
  type CreatedPersonalAccessToken,
  type PersonalAccessTokenSummary,
} from "../contract.ts";
import {
  generatePersonalAccessToken,
  hashPersonalAccessToken,
  isPersonalAccessTokenBearer,
  parsePersonalAccessToken,
} from "../personal-access-token.ts";
import type { AccountsDatabase } from "./auth.ts";
import { accounts, personalAccessTokens } from "./schema.ts";

// Personal access tokens (ADR-0048) as a better-auth plugin: create/list/revoke endpoints for interactive sessions, and a before hook
// that routes `Authorization: Bearer sigo_pat_...` to a D1 lookup by SHA-256 hash. A valid token becomes an in-memory account session
// (no session row), so `AccountService.authenticate`, Bootstrap grants, and `/api/auth/token` work unchanged. No caching: revocation
// (a row delete) takes effect on the next request.

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_PATH = "/get-session";
const ACCOUNT_JWT_PATH = "/token";
/**
 * better-auth routes a token may call; every other `/api/auth/*` route answers 403 (token management, sign-in methods,
 * email, sessions, device approval, Add-device codes, account deletion). `/v1/*` routes authenticate through get-session.
 */
const TOKEN_ROUTES: ReadonlySet<string> = new Set([SESSION_PATH, ACCOUNT_JWT_PATH]);

interface ResolvedToken {
  id: string;
  expiresAt: Date | null;
  createdAt: Date;
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    image: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
}

/** Returns the token row and its account, or undefined for malformed, bad-checksum, unknown, or expired tokens. */
async function resolveToken(
  db: AccountsDatabase,
  raw: string,
  now: number,
): Promise<ResolvedToken | undefined> {
  // Checksum before D1: typos and random strings never reach the database.
  if (!parsePersonalAccessToken(raw).ok) return undefined;
  const [row] = await db
    .select({
      id: personalAccessTokens.id,
      expiresAt: personalAccessTokens.expiresAt,
      createdAt: personalAccessTokens.createdAt,
      user: {
        id: accounts.id,
        name: accounts.name,
        email: accounts.email,
        emailVerified: accounts.emailVerified,
        image: accounts.image,
        createdAt: accounts.createdAt,
        updatedAt: accounts.updatedAt,
      },
    })
    .from(personalAccessTokens)
    .innerJoin(accounts, eq(accounts.id, personalAccessTokens.accountId))
    .where(eq(personalAccessTokens.tokenHash, await hashPersonalAccessToken(raw)))
    .limit(1);
  if (!row || (row.expiresAt && row.expiresAt.getTime() <= now)) return undefined;
  return row;
}

/** In-memory account session for a resolved token; `expiresAt` is the token expiry, or a rolling one-day horizon for No expiry. */
function tokenSession(token: ResolvedToken, now: number) {
  return {
    session: {
      id: `personal-access-token:${token.id}`,
      // Never echo the token; nothing looks this session up by token.
      token: "",
      userId: token.user.id,
      expiresAt: token.expiresAt ?? new Date(now + DAY_MS),
      createdAt: token.createdAt,
      updatedAt: token.createdAt,
      ipAddress: null,
      userAgent: null,
    },
    user: token.user,
  };
}

function readBearer(headers: Headers | undefined): string | undefined {
  const authorization = headers?.get("authorization");
  if (!authorization || authorization.slice(0, 7).toLowerCase() !== "bearer ") return undefined;
  return authorization.slice(7).trim();
}

function summary(row: typeof personalAccessTokens.$inferSelect): PersonalAccessTokenSummary {
  return {
    id: row.id,
    name: row.name,
    displayPrefix: row.displayPrefix,
    expiresAt: row.expiresAt?.getTime() ?? null,
    lastUsedAt: row.lastUsedAt?.getTime() ?? null,
    createdAt: row.createdAt.getTime(),
  };
}

const invalidToken = () =>
  new APIError("UNAUTHORIZED", {
    code: INVALID_PERSONAL_ACCESS_TOKEN_CODE,
    message: "Invalid personal access token.",
  });

export function personalAccessToken(db: AccountsDatabase): BetterAuthPlugin {
  return {
    id: "sigo-personal-access-token",
    hooks: {
      before: [
        {
          matcher: (context) => {
            const raw = readBearer(context.request?.headers ?? context.headers);
            return raw !== undefined && isPersonalAccessTokenBearer(raw);
          },
          handler: createAuthMiddleware(async (ctx) => {
            const raw = readBearer(ctx.request?.headers ?? ctx.headers) ?? "";
            if (!TOKEN_ROUTES.has(ctx.path))
              throw new APIError("FORBIDDEN", {
                code: PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
                message: "Personal access tokens cannot call this endpoint.",
              });
            const now = Date.now();
            const token = await resolveToken(db, raw, now);
            if (!token) throw invalidToken();
            const session = tokenSession(token, now);
            if (ctx.path === SESSION_PATH) {
              ctx.setHeader("cache-control", "no-store");
              return ctx.json({
                session: {
                  id: session.session.id,
                  userId: session.session.userId,
                  expiresAt: session.session.expiresAt,
                  createdAt: session.session.createdAt,
                  updatedAt: session.session.updatedAt,
                },
                user: session.user,
                personalAccessToken: {
                  id: token.id,
                  expiresAt: token.expiresAt?.getTime() ?? null,
                },
              });
            }
            // Session-protected endpoints (account JWT) read ctx.context.session before touching cookies or the session table.
            ctx.context.session = session;
            return;
          }),
        },
      ],
    },
    endpoints: {
      createPersonalAccessToken: createAuthEndpoint(
        `${PERSONAL_ACCESS_TOKEN_PATH}/create`,
        { method: "POST", body: createPersonalAccessTokenSchema, use: [sessionMiddleware] },
        async (ctx) => {
          const token = generatePersonalAccessToken();
          const parsed = parsePersonalAccessToken(token);
          if (!parsed.ok) throw new Error("Generated an invalid personal access token.");
          const now = Date.now();
          const row = {
            id: crypto.randomUUID(),
            accountId: ctx.context.session.user.id,
            name: ctx.body.name,
            tokenHash: await hashPersonalAccessToken(token),
            displayPrefix: parsed.displayPrefix,
            expiresAt:
              ctx.body.expiresInDays === null
                ? null
                : new Date(now + ctx.body.expiresInDays * DAY_MS),
            createdAt: new Date(now),
          };
          await db.insert(personalAccessTokens).values(row);
          const body: CreatedPersonalAccessToken = {
            id: row.id,
            name: row.name,
            displayPrefix: row.displayPrefix,
            expiresAt: row.expiresAt?.getTime() ?? null,
            createdAt: now,
            token,
          };
          ctx.setHeader("cache-control", "no-store");
          return ctx.json(body);
        },
      ),
      listPersonalAccessTokens: createAuthEndpoint(
        `${PERSONAL_ACCESS_TOKEN_PATH}/list`,
        { method: "GET", use: [sessionMiddleware] },
        async (ctx) => {
          const rows = await db
            .select()
            .from(personalAccessTokens)
            .where(eq(personalAccessTokens.accountId, ctx.context.session.user.id))
            .orderBy(desc(personalAccessTokens.createdAt), desc(sql`rowid`));
          ctx.setHeader("cache-control", "no-store");
          return ctx.json({ tokens: rows.map(summary) });
        },
      ),
      revokePersonalAccessToken: createAuthEndpoint(
        `${PERSONAL_ACCESS_TOKEN_PATH}/revoke`,
        { method: "POST", body: revokePersonalAccessTokenSchema, use: [sessionMiddleware] },
        async (ctx) => {
          // Hard delete. Another account's or an unknown id answers the same, so ids cannot be probed.
          await db
            .delete(personalAccessTokens)
            .where(
              and(
                eq(personalAccessTokens.id, ctx.body.id),
                eq(personalAccessTokens.accountId, ctx.context.session.user.id),
              ),
            );
          return ctx.json({ revoked: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
