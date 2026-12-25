import { isAccountToken } from "@sigo/relay/contract";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { verifyJWT, type JwtOptions } from "better-auth/plugins/jwt";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import {
  ACCOUNT_JWT_FORBIDDEN_CODE,
  INVALID_ACCOUNT_TOKEN_CODE,
  PERSONAL_ACCESS_TOKEN_PATH,
} from "../contract.ts";
import type { AccountsDatabase } from "./auth.ts";
import type { AccountJwtCredential } from "./credential.ts";
import { readBearer } from "./http.ts";
import { isPersonalAccessTokenSession } from "./personal-access-token.ts";
import { accounts } from "./schema.ts";

// Hardened Account JWT verification and better-auth before-hook (ADR-0087 §5).
// Account JWTs (15m) authenticate read/write account routes for embedded Desktop Web surfaces,
// while `/api/auth/*` enforces a strict default-deny allowlist so a short-lived JWT can never
// self-renew (`/token`, `set-auth-jwt`) or mint longer-lived / trust-changing credentials.

const SESSION_PATH = "/get-session";

/**
 * `/api/auth/*` endpoints an Account JWT may call; every other `/api/auth/*` route answers 403.
 * `/token` is explicitly excluded to prevent 15m JWT self-renewal; `/personal-access-token/create`,
 * `/add-device-login/*`, `/device/*`, and `/delete-user` stay session-only.
 */
export const ACCOUNT_JWT_ALLOWED_AUTH_PATHS: ReadonlySet<string> = new Set([
  SESSION_PATH,
  `${PERSONAL_ACCESS_TOKEN_PATH}/list`,
  `${PERSONAL_ACCESS_TOKEN_PATH}/revoke`,
]);

/** Routes for a JWT minted from a personal access token: it cannot manage tokens, just as the token itself cannot. */
const PERSONAL_ACCESS_TOKEN_JWT_ALLOWED_AUTH_PATHS: ReadonlySet<string> = new Set([SESSION_PATH]);

/** Private claim naming the credential that minted an Account JWT. Relay ignores it. */
const CREDENTIAL_SOURCE_CLAIM = "credential_source";
/**
 * `session` is an account session without proven app sign-in, such as one from `sigo login`. The JWT carries this difference
 * because routes that need a signed-in app must refuse it in either form (ADR-0075).
 */
type CredentialSource = "app_session" | "session" | "personal_access_token";

/** Claims added to every Account JWT; `sub` and the other standard claims come from the jwt plugin. */
export function accountJwtClaims(session: {
  readonly id: string;
  readonly appSession?: unknown;
}): Record<string, string> {
  let source: CredentialSource = "session";
  if (isPersonalAccessTokenSession(session)) source = "personal_access_token";
  else if (session.appSession === true) source = "app_session";
  return { [CREDENTIAL_SOURCE_CLAIM]: source };
}

const protectedHeaderSchema = z.looseObject({
  kid: z.string().min(1),
  typ: z.string().optional(),
});

const verifiedPayloadSchema = z.looseObject({
  sub: z.string().min(1),
  exp: z.number().finite(),
  iat: z.number().finite().optional(),
  [CREDENTIAL_SOURCE_CLAIM]: z.unknown().optional(),
});

export interface VerifiedAccountJwt {
  readonly account: AccountJwtCredential;
  readonly expiresAt: Date;
  readonly issuedAt: Date | undefined;
}

function decodeBase64UrlUtf8(segment: string): string | undefined {
  const normalized = segment.replaceAll("-", "+").replaceAll("_", "/");
  const remainder = normalized.length % 4;
  if (remainder === 1) return undefined;
  const padded = remainder === 0 ? normalized : normalized + "=".repeat(4 - remainder);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

function readValidProtectedHeader(
  token: string,
): z.infer<typeof protectedHeaderSchema> | undefined {
  const firstDot = token.indexOf(".");
  if (firstDot <= 0) return undefined;
  const decoded = decodeBase64UrlUtf8(token.slice(0, firstDot));
  if (!decoded) return undefined;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(decoded);
  } catch {
    return undefined;
  }
  const parsed = protectedHeaderSchema.safeParse(parsedJson);
  if (!parsed.success) return undefined;
  // Better Auth issues Account JWTs without typ. Reject tokens typed for another purpose (e.g. sigo-grant+jwt).
  if (parsed.data.typ !== undefined && parsed.data.typ.toLowerCase() !== "jwt") {
    return undefined;
  }
  return parsed.data;
}

/** Fail closed: a JWT issued before the claim existed, or with an unknown source, may come from a personal access token. */
function accountFromClaims(accountId: string, source: unknown): AccountJwtCredential {
  if (source === "app_session" || source === "session")
    return { accountId, credentialClass: "account_jwt", appSession: source === "app_session" };
  return { accountId, credentialClass: "personal_access_token_jwt", appSession: false };
}

/**
 * Verifies an Account JWT using strict header checks (`isAccountToken`, `kid`, absent or `jwt` `typ`),
 * the provided JWKS signature/iss/aud verifier, and required `sub` + future `exp` claims.
 */
export async function verifyAccountJwt(
  verifyRaw: (token: string) => Promise<unknown>,
  token: string,
  nowMs: number = Date.now(),
): Promise<VerifiedAccountJwt | undefined> {
  if (!isAccountToken(token)) return undefined;
  if (!readValidProtectedHeader(token)) return undefined;
  let payload: unknown;
  try {
    payload = await verifyRaw(token);
  } catch {
    return undefined;
  }
  const parsed = verifiedPayloadSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  const expiresAtMs = parsed.data.exp * 1000;
  if (expiresAtMs <= nowMs) return undefined;
  return {
    account: accountFromClaims(parsed.data.sub, parsed.data[CREDENTIAL_SOURCE_CLAIM]),
    expiresAt: new Date(expiresAtMs),
    issuedAt: parsed.data.iat !== undefined ? new Date(parsed.data.iat * 1000) : undefined,
  };
}

const invalidAccountToken = () =>
  new APIError("UNAUTHORIZED", {
    code: INVALID_ACCOUNT_TOKEN_CODE,
    message: "Invalid account token.",
  });

const forbiddenAccountToken = () =>
  new APIError("FORBIDDEN", {
    code: ACCOUNT_JWT_FORBIDDEN_CODE,
    message: "Account JWTs cannot call this endpoint.",
  });

/**
 * better-auth plugin that runs before `bearer()` and handles `Authorization: Bearer <account-jwt>`.
 * Invalid/expired JWTs always answer 401 before checking the route allowlist; valid JWTs outside
 * their class's allowlist answer 403; `/get-session` replies directly without setting
 * `ctx.context.session` so the `jwt` plugin after-hook never emits a renewed `set-auth-jwt` header.
 */
export function accountJwt(db: AccountsDatabase, options: JwtOptions): BetterAuthPlugin {
  return {
    id: "sigo-account-jwt",
    hooks: {
      before: [
        {
          matcher: (context) => {
            const raw = readBearer(context.request?.headers ?? context.headers);
            return raw !== undefined && isAccountToken(raw);
          },
          handler: createAuthMiddleware(async (ctx) => {
            const headers = ctx.request?.headers ?? ctx.headers ?? new Headers();
            const raw = readBearer(headers) ?? "";
            const verified = await verifyAccountJwt((token) => verifyJWT(token, options), raw);
            if (!verified) throw invalidAccountToken();
            const allowedPaths =
              verified.account.credentialClass === "account_jwt"
                ? ACCOUNT_JWT_ALLOWED_AUTH_PATHS
                : PERSONAL_ACCESS_TOKEN_JWT_ALLOWED_AUTH_PATHS;
            if (!allowedPaths.has(ctx.path)) throw forbiddenAccountToken();

            const [account] = await db
              .select({
                id: accounts.id,
                name: accounts.name,
                email: accounts.email,
                emailVerified: accounts.emailVerified,
                image: accounts.image,
                createdAt: accounts.createdAt,
                updatedAt: accounts.updatedAt,
              })
              .from(accounts)
              .where(and(eq(accounts.id, verified.account.accountId), eq(accounts.deleting, false)))
              .limit(1);
            if (!account) throw invalidAccountToken();

            const createdAt = verified.issuedAt ?? account.createdAt;
            const session = {
              session: {
                id: `account-jwt:${account.id}`,
                token: "",
                userId: account.id,
                expiresAt: verified.expiresAt,
                createdAt,
                updatedAt: createdAt,
                ipAddress: null,
                userAgent: null,
              },
              user: account,
            };

            if (ctx.path === SESSION_PATH) {
              // Return directly without setting ctx.context.session so the jwt plugin after-hook
              // never mints a fresh set-auth-jwt header from an Account JWT.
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
              });
            }

            ctx.context.session = session;
            return;
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
