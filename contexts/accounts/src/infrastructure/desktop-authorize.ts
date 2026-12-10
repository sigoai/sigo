import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";

import {
  DESKTOP_AUTHORIZE_PATH,
  desktopAuthorizeRequestSchema,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
} from "../contract.ts";
import { isPersonalAccessTokenBearer } from "../personal-access-token.ts";

// Bearer-only "Continue as" Desktop authorization endpoint (SIGO-552 / Decision 0101):
// Allows an already signed-in Web browser to mint a fresh one-time PKCE-bound Desktop authorization code
// (`electron:<identifier>`, identical to the @better-auth/electron OAuth handoff record consumed by `/electron/token`)
// only on explicit user action. Strictly rejects cookie-only authentication (no CSRF surface), rejects Personal Access
// Tokens (handled by the personalAccessToken plugin before-hook + defense-in-depth here), and reuses the sign-in IP rate limit.

/** Matches @better-auth/electron's default authorization code TTL (300s). */
const DESKTOP_CODE_LIFETIME_MS = 5 * 60 * 1000;
const IDENTIFIER_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const IDENTIFIER_LENGTH = 32;
/** Largest multiple of 62 <= 256 so rejection sampling is unbiased. */
const UNBIASED_BYTE_LIMIT = 248;

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeBase64(input: string): Uint8Array<ArrayBuffer> | undefined {
  const normalized = input.replaceAll("-", "+").replaceAll("_", "/");
  const remainder = normalized.length % 4;
  if (remainder === 1) return undefined;
  const padded = remainder === 0 ? normalized : normalized + "=".repeat(4 - remainder);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return undefined;
  }
}

function tryDecodePercent(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function readBearer(headers: Headers | undefined): string | undefined {
  const authorization = headers?.get("authorization");
  if (!authorization || authorization.slice(0, 7).toLowerCase() !== "bearer ") return undefined;
  const token = authorization.slice(7).trim();
  return token.length > 0 ? token : undefined;
}

/** Verifies a signed better-auth Bearer token (`<rawToken>.<hmac>`) or accepts an unsigned raw token; never reads cookies. */
async function extractSessionToken(rawBearer: string, secret: string): Promise<string | undefined> {
  if (!rawBearer.includes(".")) return rawBearer;
  const decoded = tryDecodePercent(rawBearer);
  const dot = decoded.indexOf(".");
  if (dot <= 0 || dot === decoded.length - 1 || decoded.indexOf(".", dot + 1) !== -1) {
    return undefined;
  }
  const token = decoded.slice(0, dot);
  const signature = decodeBase64(decoded.slice(dot + 1));
  if (!signature) return undefined;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify("HMAC", key, signature, encoder.encode(token));
  return valid ? token : undefined;
}

/** Generates a 32-char alphanumeric identifier matching @better-auth/electron and `desktopHandoffTokenSchema`. */
function generateIdentifier(): string {
  let out = "";
  const buffer = new Uint8Array(64);
  while (out.length < IDENTIFIER_LENGTH) {
    crypto.getRandomValues(buffer);
    for (const byte of buffer) {
      if (byte >= UNBIASED_BYTE_LIMIT) continue;
      out += IDENTIFIER_ALPHABET[byte % IDENTIFIER_ALPHABET.length];
      if (out.length === IDENTIFIER_LENGTH) break;
    }
  }
  return out;
}

/** Matches @better-auth/electron's `hashSessionToken`: SHA-256 encoded as unpadded base64url. */
async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return encodeBase64Url(new Uint8Array(digest));
}

export function desktopAuthorize(): BetterAuthPlugin {
  return {
    id: "sigo-desktop-authorize",
    // Match better-auth's sign-in IP rate limit (3 requests / 10s per cf-connecting-ip).
    rateLimit: [
      {
        pathMatcher: (path) => path === DESKTOP_AUTHORIZE_PATH,
        window: 10,
        max: 3,
      },
    ],
    hooks: {
      before: [
        {
          matcher: (context) => context.path === DESKTOP_AUTHORIZE_PATH,
          handler: createAuthMiddleware((ctx) => {
            const rawBearer = readBearer(ctx.request?.headers ?? ctx.headers);
            if (!rawBearer) {
              throw new APIError("UNAUTHORIZED", {
                code: "SESSION_REQUIRED",
                message: "Bearer account session required.",
              });
            }
            return Promise.resolve();
          }),
        },
      ],
    },
    endpoints: {
      authorizeDesktop: createAuthEndpoint(
        DESKTOP_AUTHORIZE_PATH,
        { method: "POST", body: desktopAuthorizeRequestSchema },
        async (ctx) => {
          const rawBearer = readBearer(ctx.request?.headers ?? ctx.headers);
          if (!rawBearer) {
            throw new APIError("UNAUTHORIZED", {
              code: "SESSION_REQUIRED",
              message: "Bearer account session required.",
            });
          }
          if (isPersonalAccessTokenBearer(rawBearer)) {
            throw new APIError("FORBIDDEN", {
              code: PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
              message: "Personal access tokens cannot call this endpoint.",
            });
          }
          const sessionToken = await extractSessionToken(rawBearer, ctx.context.secret);
          if (!sessionToken) {
            throw new APIError("UNAUTHORIZED", {
              code: "SESSION_EXPIRED",
              message: "Invalid account session.",
            });
          }
          const found = await ctx.context.internalAdapter.findSession(sessionToken);
          if (!found || new Date(found.session.expiresAt).getTime() <= Date.now()) {
            throw new APIError("UNAUTHORIZED", {
              code: "SESSION_EXPIRED",
              message: "Account session expired.",
            });
          }
          const identifier = generateIdentifier();
          const sourceSessionTokenHash = await hashSessionToken(found.session.token);
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: `electron:${identifier}`,
            value: JSON.stringify({
              userId: found.user.id,
              sourceSessionTokenHash,
              codeChallenge: ctx.body.code_challenge,
              state: ctx.body.state,
            }),
            expiresAt: new Date(Date.now() + DESKTOP_CODE_LIFETIME_MS),
          });
          const token = encodeBase64Url(
            new TextEncoder().encode(JSON.stringify({ identifier, state: ctx.body.state })),
          );
          ctx.setHeader("cache-control", "no-store");
          return ctx.json({ token });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
