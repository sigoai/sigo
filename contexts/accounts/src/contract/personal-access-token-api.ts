import { z } from "zod";

import { PERSONAL_ACCESS_TOKEN_PATTERN } from "../personal-access-token.ts";

/**
 * Management endpoints under better-auth (prefixed with ACCOUNT_AUTH_PATH): `create` (POST), `list` (GET), `revoke` (POST).
 * They accept only an interactive account session; a personal access token gets 403 there.
 */
export const PERSONAL_ACCESS_TOKEN_PATH = "/personal-access-token";

/**
 * Service that development agent mode (`pnpm dev:desktop --agent`) signs in to when SIGO_SERVICE_ORIGIN is unset.
 * Shared by the dev runner and Desktop main so both default to the same Service.
 */
export const AGENT_MODE_DEFAULT_SERVICE = "https://api.staging.sigo.sh";

/** Expiration choices in days; `null` means No expiry. Settings preselects the default. */
export const PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS = [7, 30, 90, 365] as const;
export const DEFAULT_PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS = 90;

/** 401 code for any unusable token (malformed, bad checksum, unknown, expired, issued by another service). */
export const INVALID_PERSONAL_ACCESS_TOKEN_CODE = "INVALID_PERSONAL_ACCESS_TOKEN";
/** 403 code for a valid token on a route outside its allowlist. */
export const PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE = "PERSONAL_ACCESS_TOKEN_FORBIDDEN";
/** Most unexpired tokens one account may hold; expired tokens stay listed but do not count. */
export const PERSONAL_ACCESS_TOKEN_LIMIT = 50;
/** 409 code from `create` when the account already holds `PERSONAL_ACCESS_TOKEN_LIMIT` unexpired tokens. */
export const PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE = "PERSONAL_ACCESS_TOKEN_LIMIT_REACHED";
/**
 * 429 code once an IP has sent too many unusable tokens; `/v1/*` routes answer `{ error: "rate_limited" }` instead.
 * Both carry `Retry-After`.
 */
export const PERSONAL_ACCESS_TOKEN_RATE_LIMITED_CODE = "PERSONAL_ACCESS_TOKEN_RATE_LIMITED";

export const createPersonalAccessTokenSchema: z.ZodObject<{
  name: z.ZodString;
  expiresInDays: z.ZodNullable<
    z.ZodLiteral<(typeof PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS)[number]>
  >;
}> = z.object({
  name: z.string().trim().min(1).max(64),
  expiresInDays: z.literal(PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS).nullable(),
});
export type CreatePersonalAccessToken = z.infer<typeof createPersonalAccessTokenSchema>;

/** Token metadata as listed; never includes the token or its hash. Timestamps are milliseconds; `expiresAt` null is No expiry. */
export const personalAccessTokenSummarySchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  displayPrefix: z.ZodString;
  expiresAt: z.ZodNullable<z.ZodNumber>;
  lastUsedAt: z.ZodNullable<z.ZodNumber>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string().min(1),
  name: z.string(),
  displayPrefix: z.string(),
  expiresAt: z.number().int().nullable(),
  lastUsedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
});
export type PersonalAccessTokenSummary = z.infer<typeof personalAccessTokenSummarySchema>;

/** Response from `create`: the full `token` appears only here. */
export const createdPersonalAccessTokenSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  displayPrefix: z.ZodString;
  expiresAt: z.ZodNullable<z.ZodNumber>;
  createdAt: z.ZodNumber;
  token: z.ZodString;
}> = z.object({
  id: z.string().min(1),
  name: z.string(),
  displayPrefix: z.string(),
  expiresAt: z.number().int().nullable(),
  createdAt: z.number().int(),
  token: z.string().regex(PERSONAL_ACCESS_TOKEN_PATTERN),
});
export type CreatedPersonalAccessToken = z.infer<typeof createdPersonalAccessTokenSchema>;

export const personalAccessTokenListSchema: z.ZodObject<{
  tokens: z.ZodArray<typeof personalAccessTokenSummarySchema>;
}> = z.object({ tokens: z.array(personalAccessTokenSummarySchema) });

export const revokePersonalAccessTokenSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: z.string().min(1).max(128),
});

/**
 * `get-session` answered for a personal access token: the account session shape plus the token's own expiry, so clients can warn
 * before it lapses. The in-memory `session.expiresAt` equals the token expiry, or a rolling one-day horizon for No expiry.
 */
export const personalAccessTokenSessionSchema: z.ZodObject<{
  user: z.ZodObject<{ id: z.ZodString; name: z.ZodString; email: z.ZodString }>;
  session: z.ZodObject<{ expiresAt: z.ZodCoercedDate }>;
  personalAccessToken: z.ZodObject<{ id: z.ZodString; expiresAt: z.ZodNullable<z.ZodNumber> }>;
}> = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  session: z.object({ expiresAt: z.coerce.date() }),
  personalAccessToken: z.object({ id: z.string(), expiresAt: z.number().int().nullable() }),
});
export type PersonalAccessTokenSession = z.infer<typeof personalAccessTokenSessionSchema>;
