import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  sessionMiddleware,
} from "better-auth/api";
import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";

import {
  createPersonalAccessTokenSchema,
  INVALID_PERSONAL_ACCESS_TOKEN_CODE,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
  PERSONAL_ACCESS_TOKEN_LIMIT,
  PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE,
  PERSONAL_ACCESS_TOKEN_PATH,
  PERSONAL_ACCESS_TOKEN_RATE_LIMITED_CODE,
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
import { readBearer } from "./http.ts";
import { consumeRateLimit, rateLimitExhausted, type RateLimitRule } from "./rate-limit.ts";
import { accounts, personalAccessTokens } from "./schema.ts";

// Personal access tokens (ADR-0050) as a better-auth plugin: create/list/revoke endpoints for interactive sessions, and a before hook
// that routes `Authorization: Bearer sigo_pat_...` to a D1 lookup by SHA-256 hash. A valid token becomes an in-memory account session
// (no session row), so `AccountService.authenticate`, Bootstrap grants, and `/api/auth/token` work unchanged. A JWT issued to a token
// records that source and stays refused wherever the token is refused (see AccountCredentialClass). No caching: revocation
// (a row delete) takes effect on the next request.

const DAY_MS = 24 * 60 * 60 * 1000;
/** lastUsedAt is coarse: a use rewrites it only once the stored value is older than this. */
const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;
/**
 * Unusable tokens (malformed, bad checksum, unknown, expired) per client IP, on every `/api/auth/*` and `/v1/*` route. Valid tokens
 * never count. Once exhausted, the IP is refused with 429 before the D1 lookup, even when it sends a valid token: answering a valid
 * token differently would turn the limit into a validity oracle for whoever is probing. Trade-off: clients sharing that IP (CI
 * runners or an office behind one NAT) are refused too until the window ends.
 */
export const INVALID_PERSONAL_ACCESS_TOKEN_RATE_LIMIT: RateLimitRule = {
  bucket: "personal-access-token-invalid",
  max: 30,
  windowSeconds: 60,
};
const SESSION_PATH = "/get-session";
const ACCOUNT_JWT_PATH = "/token";
/**
 * better-auth routes a token may call; every other `/api/auth/*` route answers 403 (token management, sign-in methods,
 * email, sessions, device approval, Add-device codes, account deletion). `/v1/*` routes authenticate through get-session.
 */
export const PERSONAL_ACCESS_TOKEN_ALLOWED_AUTH_PATHS: ReadonlySet<string> = new Set([
  SESSION_PATH,
  ACCOUNT_JWT_PATH,
]);
const TOKEN_ROUTES = PERSONAL_ACCESS_TOKEN_ALLOWED_AUTH_PATHS;

type ResolvedToken = Pick<
  typeof personalAccessTokens.$inferSelect,
  "id" | "expiresAt" | "lastUsedAt" | "createdAt"
> & {
  user: Pick<
    typeof accounts.$inferSelect,
    "id" | "name" | "email" | "emailVerified" | "image" | "createdAt" | "updatedAt"
  >;
};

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
      lastUsedAt: personalAccessTokens.lastUsedAt,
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

const TOKEN_SESSION_ID_PREFIX = "personal-access-token:";

/** True for the in-memory session of a personal access token, as opposed to a stored account session. */
export function isPersonalAccessTokenSession(session: { readonly id: string }): boolean {
  return session.id.startsWith(TOKEN_SESSION_ID_PREFIX);
}

/** In-memory account session for a resolved token; `expiresAt` is the token expiry, or a rolling one-day horizon for No expiry. */
function tokenSession(token: ResolvedToken, now: number) {
  return {
    session: {
      id: `${TOKEN_SESSION_ID_PREFIX}${token.id}`,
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

const rateLimited = () =>
  new APIError(
    "TOO_MANY_REQUESTS",
    {
      code: PERSONAL_ACCESS_TOKEN_RATE_LIMITED_CODE,
      message: "Too many invalid personal access tokens. Try again later.",
    },
    { "Retry-After": String(INVALID_PERSONAL_ACCESS_TOKEN_RATE_LIMIT.windowSeconds) },
  );

/** Records a use only when the stored time is missing or stale; the condition is repeated in SQL so concurrent uses write once. */
async function recordUse(db: AccountsDatabase, token: ResolvedToken, now: number) {
  const staleBefore = new Date(now - LAST_USED_RESOLUTION_MS);
  await db
    .update(personalAccessTokens)
    .set({ lastUsedAt: new Date(now) })
    .where(
      and(
        eq(personalAccessTokens.id, token.id),
        or(
          isNull(personalAccessTokens.lastUsedAt),
          lte(personalAccessTokens.lastUsedAt, staleBefore),
        ),
      ),
    );
}

/**
 * Inserts the row unless the account already holds the limit of unexpired tokens. One statement, so concurrent creates cannot
 * overshoot. Returns false when the limit was reached.
 */
async function insertWithinLimit(
  db: AccountsDatabase,
  row: typeof personalAccessTokens.$inferInsert & { expiresAt: Date | null; createdAt: Date },
): Promise<boolean> {
  const now = row.createdAt.getTime();
  const result = await db.run(sql`
    INSERT INTO personal_access_tokens (id, account_id, name, token_hash, display_prefix, expires_at, created_at)
    SELECT ${row.id}, ${row.accountId}, ${row.name}, ${row.tokenHash}, ${row.displayPrefix},
      ${row.expiresAt?.getTime() ?? null}, ${now}
    WHERE (
      SELECT COUNT(*) FROM personal_access_tokens
      WHERE account_id = ${row.accountId} AND (expires_at IS NULL OR expires_at > ${now})
    ) < ${PERSONAL_ACCESS_TOKEN_LIMIT}
  `);
  return result.meta.changes > 0;
}

/**
 * Thrown by `AccountService.authenticate` when the client IP is limited for invalid tokens. The composition root maps it to 429,
 * so `/v1/*` routes do not each need to handle it.
 */
export class PersonalAccessTokenRateLimited extends Error {
  readonly retryAfterSeconds: number = INVALID_PERSONAL_ACCESS_TOKEN_RATE_LIMIT.windowSeconds;
  constructor() {
    super("Too many invalid personal access tokens from this client.");
    this.name = "PersonalAccessTokenRateLimited";
  }
}

export interface PersonalAccessTokenOptions {
  /** Keeps background work (the lastUsedAt write) alive after the response; awaited inline when absent. */
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

export function personalAccessToken(
  db: AccountsDatabase,
  options: PersonalAccessTokenOptions = {},
): BetterAuthPlugin {
  const background = async (work: Promise<void>) => {
    const settled = work.catch((error: unknown) => {
      // Never log the token; the error comes from D1, not from the request.
      console.error("Recording personal access token use failed", error);
    });
    if (options.waitUntil) options.waitUntil(settled);
    else await settled;
  };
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
            const headers = ctx.request?.headers ?? ctx.headers ?? new Headers();
            const raw = readBearer(headers) ?? "";
            const now = Date.now();
            const client = { headers };
            // A limited IP is refused before the token lookup (see INVALID_PERSONAL_ACCESS_TOKEN_RATE_LIMIT).
            if (await rateLimitExhausted(db, client, INVALID_PERSONAL_ACCESS_TOKEN_RATE_LIMIT, now))
              throw rateLimited();
            // Validate before the route allowlist, so unusable tokens get the uniform 401 and count toward the limit on every
            // route; only a valid token learns that a route is forbidden.
            const token = await resolveToken(db, raw, now);
            if (!token) {
              const allowed = await consumeRateLimit(
                db,
                client,
                INVALID_PERSONAL_ACCESS_TOKEN_RATE_LIMIT,
                now,
              );
              throw allowed ? invalidToken() : rateLimited();
            }
            if (!TOKEN_ROUTES.has(ctx.path))
              throw new APIError("FORBIDDEN", {
                code: PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
                message: "Personal access tokens cannot call this endpoint.",
              });
            if (!token.lastUsedAt || token.lastUsedAt.getTime() <= now - LAST_USED_RESOLUTION_MS)
              await background(recordUse(db, token, now));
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
          if (!(await insertWithinLimit(db, row)))
            throw new APIError("CONFLICT", {
              code: PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE,
              message: `An account can hold at most ${PERSONAL_ACCESS_TOKEN_LIMIT} active personal access tokens.`,
            });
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
