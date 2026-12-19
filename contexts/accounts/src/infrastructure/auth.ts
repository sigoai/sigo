import { AsyncLocalStorage } from "node:async_hooks";

import { electron } from "@better-auth/electron";
import { expo } from "@better-auth/expo";
import { isAccountToken } from "@sigo/relay/contract";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { bearer } from "better-auth/plugins/bearer";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { jwt, signJWT, type JwtOptions } from "better-auth/plugins/jwt";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { and, eq, inArray, notExists, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  APPLE_REVOKE_FAILED_CODE,
  DESKTOP_CLIENT_ID,
  DESKTOP_WEB_SURFACE_ORIGIN,
  DEVICE_CLIENT_ID,
  MOBILE_APP_ORIGIN,
  OWNED_WORKSPACES_REQUIRE_ACTION_CODE,
  type AccountDeletionBlockingWorkspace,
  type AccountProvider,
} from "../contract.ts";
import { isPersonalAccessTokenBearer } from "../personal-access-token.ts";
import { accountJwt, verifyAccountJwt } from "./account-jwt.ts";
import { addDeviceLogin } from "./add-device-login.ts";
import { appHandOffSource, type AppHandOffSource } from "./app-session-provenance.ts";
import { AppleRevokeFailed, revokeAppleTokens, type AppleConfig } from "./apple.ts";
import type { AuthenticatedAccount } from "./credential.ts";
import { desktopAuthorize } from "./desktop-authorize.ts";
import { readBearer } from "./http.ts";
import {
  personalAccessToken,
  PersonalAccessTokenRateLimited,
  type PersonalAccessTokenOptions,
} from "./personal-access-token.ts";
import {
  accountIdentities,
  accounts,
  accountSessions,
  authVerifications,
  deviceAuthorizations,
  personalAccessTokens,
  rateLimits,
  signingKeys,
} from "./schema.ts";
import { SIGNING_KEY_GRACE_SECONDS } from "./signing-keys.ts";

// better-auth wiring: accounts, sessions, identities, plugins (personal access tokens, desktop, mobile, JWT, device code, one-time handoff), and signing settings for account JWTs and typed tokens.

export type AccountsDatabase = DrizzleD1Database<Record<string, unknown>>;

/** Embed this predicate in a registration write so eligibility cannot change between check and write. */
export function accountAcceptsRegistration(db: AccountsDatabase, accountId: string): SQL<boolean> {
  return sql<boolean>`exists ${db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.deleting, false)))}`;
}

export interface AccountServiceConfig {
  /** better-auth secret: signs session cookies and encrypts JWKS private keys and OAuth tokens. */
  secret: string;
  /** Public origin of this service; also used as iss and aud for account JWTs. */
  serviceOrigin: string;
  /** Independently hosted Web origin: trusted browser origin and post-sign-in landing target; omitted when self-hosted without Web. */
  webOrigin?: string;
  /** Public Relay origin advertised in `/.well-known/sigo` (ADR-0040); equals `serviceOrigin` in a combined self-hosted Worker. */
  relayOrigin: string;
  providers: Partial<
    Record<Exclude<AccountProvider, "apple">, { clientId: string; clientSecret: string }>
  >;
  /** Sign in with Apple; client_secret is signed per request with the developer key. */
  apple?: AppleConfig;
}

/** Device code verification page on Web: `${Web}/device?service=<service origin>`, to which better-auth appends `&user_code=`. */
function deviceVerificationUri(webOrigin: string, serviceOrigin: string) {
  const url = new URL("/device", webOrigin);
  url.searchParams.set("service", serviceOrigin);
  return url.href;
}

/** Data outside the account service that changes with account lifecycle; wired by the composition root (Worker) to other contexts. */
export interface AccountLifecycle {
  /**
   * Checked before Apple revocation and before setting `accounts.deleting`: returns live multi-member Workspaces owned by
   * the account that must be transferred or deleted first (ADR-0052). Non-empty results reject deletion with HTTP 409.
   */
  blockingWorkspacesBeforeDelete?(
    accountId: string,
  ): Promise<readonly AccountDeletionBlockingWorkspace[]>;
  /**
   * Called before deleting an account: tears down cross-context data owned by the account (e.g. EnvironmentLink).
   * Throwing aborts deletion so the account and sessions remain intact for retry.
   */
  beforeDeleteAccount?(accountId: string): Promise<void>;
}

/** The electron plugin writes the authorization code in a service-origin cookie `${prefix}.${client_id}`, which the handoff page reads and passes via deep link to desktop. */
export const DESKTOP_COOKIE_PREFIX: string = "sigo";
export const DESKTOP_CODE_COOKIE: string = `${DESKTOP_COOKIE_PREFIX}.${DESKTOP_CLIENT_ID}`;

/** better-auth origin patterns: loopback hosts on any port (including default port). */
const LOOPBACK_ORIGIN_PATTERNS = [
  "http://127.0.0.1",
  "http://127.0.0.1:*",
  "http://localhost",
  "http://localhost:*",
];

/** Account JWT lifetime. Relay verifies locally via JWKS and cannot revoke within this window, so keep it short. */
const ACCOUNT_JWT_TTL = "15m";

/** Shared signing configuration for account JWTs and typed tokens: uses the same JWKS key with iss set to the service origin. */
function jwtOptions(config: AccountServiceConfig): JwtOptions {
  return {
    schema: { jwks: { modelName: "signingKeys" } },
    jwks: { gracePeriod: SIGNING_KEY_GRACE_SECONDS },
    jwt: {
      issuer: config.serviceOrigin,
      audience: config.serviceOrigin,
      expirationTime: ACCOUNT_JWT_TTL,
      // Include only standard claims such as sub (account id); do not leak email or avatar to Relay.
      definePayload: () => ({}),
    },
  };
}

const typedTokenSchema = z.object({
  typ: z.string().min(1),
  sub: z.string().min(1),
  aud: z.string().min(1),
  ttlSeconds: z.number().int().positive().max(3600),
  claims: z.record(z.string(), z.unknown()),
});
export interface TypedTokenInput {
  /** JWS header `typ`. */
  typ: string;
  sub: string;
  aud: string;
  ttlSeconds: number;
  /** Additional private claims (e.g. `cnf`); standard claims take precedence from the fields above. */
  claims: Record<string, unknown>;
}

/**
 * Server-only endpoint: uses the same JWKS key as account JWTs to sign short-lived JWTs with a dedicated `typ` (such as BootstrapGrant).
 * better-auth's signJWT endpoint cannot set headers, so this invokes the plugin's signJWT directly with typ (RFC 8725 §3.11).
 */
function typedTokens(config: AccountServiceConfig) {
  return {
    id: "sigo-typed-tokens",
    endpoints: {
      signTypedToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: typedTokenSchema },
        async (ctx) => {
          const { typ, sub, aud, ttlSeconds, claims } = ctx.body;
          const iat = Math.floor(Date.now() / 1000);
          const token = await signJWT(ctx, {
            options: jwtOptions(config),
            header: { typ },
            payload: { ...claims, sub, aud, iat, exp: iat + ttlSeconds, jti: crypto.randomUUID() },
          });
          return ctx.json({ token });
        },
      ),
    },
  } as const;
}

/**
 * Constructs a per-request better-auth instance. D1 does not support interactive transactions, so drizzleAdapter disables transactions (ADR-0003);
 * multi-step writes are non-atomic, and rows left on failure paths are covered by the orphan-row test in apps/server/test/accounts.test.ts.
 */
function createAuth(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  lifecycle: AccountLifecycle,
  created: string[],
  appleSecret: string | undefined,
  runtime: AccountServiceRuntime,
  appHandOff: AsyncLocalStorage<AppHandOffSource>,
) {
  const apple = config.apple;
  return betterAuth({
    appName: "Sigo",
    baseURL: config.serviceOrigin,
    basePath: ACCOUNT_AUTH_PATH,
    secret: config.secret,
    // Mobile app scheme: the expo plugin treats expo-origin as the origin, and sign-in callbackURL must stay under it.
    // Apple Web callbacks arrive as cross-site form_post requests from appleid.apple.com.
    // Loopback origins (local development and Miniflare test origins, any port, matching isLoopbackOrigin): call account APIs with Bearer tokens.
    trustedOrigins: [
      ...(config.webOrigin ? [config.webOrigin] : []),
      ...LOOPBACK_ORIGIN_PATTERNS,
      MOBILE_APP_ORIGIN,
      DESKTOP_WEB_SURFACE_ORIGIN,
      ...(apple ? ["https://appleid.apple.com"] : []),
    ],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "sqlite",
      transaction: false,
      schema: {
        accounts,
        accountSessions,
        accountIdentities,
        authVerifications,
        deviceAuthorizations,
        personalAccessTokens,
        signingKeys,
        rateLimits,
      },
    }),
    // In the domain model, better-auth's user is Account; the identity table points to the account via ownerAccountId and stores the third-party id in providerAccountId.
    user: {
      modelName: "accounts",
      // Account deletion: requires a session issued within default freshAge (1 day); better-auth deletes sessions, identities, and the account in order,
      // while device_id/account_id foreign-key rows such as device codes cascade. Removes EnvironmentLinks first so the cloud stops issuing credentials for this account.
      deleteUser: {
        enabled: true,
        // Check unresolved multi-member Workspaces first (ADR-0052) before revoking Apple tokens or marking the account deleting,
        // so the Owner stays able to transfer or delete those Workspaces without breaking sign-in.
        beforeDelete: async (account) => {
          if (lifecycle.blockingWorkspacesBeforeDelete) {
            const blockingWorkspaces = await lifecycle.blockingWorkspacesBeforeDelete(account.id);
            if (blockingWorkspaces.length > 0) {
              throw new APIError("CONFLICT", {
                code: OWNED_WORKSPACES_REQUIRE_ACTION_CODE,
                message:
                  "Transfer or delete multi-member Workspaces you own before deleting your account.",
                workspaces: blockingWorkspaces,
              });
            }
          }
          // Revoke Apple tokens before cleanup (App Store Review Guideline 5.1.1(v)): if revocation fails, nothing is modified and the account stays intact for retry.
          try {
            await revokeAppleTokens(db, config.secret, apple, account.id);
          } catch (error) {
            if (!(error instanceof AppleRevokeFailed)) throw error;
            throw new APIError("SERVICE_UNAVAILABLE", {
              code: APPLE_REVOKE_FAILED_CODE,
              message: "Apple sign-in could not be revoked. Try again later.",
            });
          }
          if (lifecycle.beforeDeleteAccount) {
            // Keep the session usable for retry while preventing registrations from racing cleanup.
            await db.update(accounts).set({ deleting: true }).where(eq(accounts.id, account.id));
            await lifecycle.beforeDeleteAccount(account.id);
          }
        },
      },
    },
    session: {
      modelName: "accountSessions",
      fields: { userId: "accountId" },
      additionalFields: {
        appSession: { type: "boolean", defaultValue: false, input: false },
      },
    },
    account: {
      modelName: "accountIdentities",
      fields: { userId: "ownerAccountId", accountId: "providerAccountId" },
      encryptOAuthTokens: true,
    },
    verification: { modelName: "authVerifications" },
    // Record accounts created during this request so orphan accounts left when first-time identity insertion fails are removed (see removeOrphanAccounts).
    databaseHooks: {
      session: {
        create: {
          before: (session, ctx) => {
            const path = ctx?.path;
            const source = appHandOff.getStore();
            const appSession =
              path?.startsWith("/callback/") === true ||
              path === "/sign-in/social" ||
              (path === "/electron/token" && source?.accountId === session.userId) ||
              (path === "/add-device-login/redeem" && session.appSession === true);
            return Promise.resolve({ data: { ...session, appSession } });
          },
        },
      },
      user: {
        create: {
          after: (account) => {
            created.push(account.id);
            return Promise.resolve();
          },
        },
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rateLimits",
      window: 60,
      max: 100,
      // better-auth only resets its counter after a full silent window; polling device codes every 5s would accumulate continuously and hit the default rule in ~8 minutes.
      // Polling cadence is enforced per code by the device-authorization plugin (returning slow_down if too fast), so set this window shorter than the polling interval:
      // normal polls reset the counter each time, while rapid hammering from the same IP is capped at 10 requests per 4 seconds.
      customRules: {
        "/device/token": { window: 4, max: 10 },
      },
    },
    advanced: {
      // Cloudflare edge overwrites cf-connecting-ip so clients cannot spoof it; do not read x-forwarded-for.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      useSecureCookies: new URL(config.serviceOrigin).protocol === "https:",
    },
    socialProviders: {
      ...(config.providers.github && { github: config.providers.github }),
      ...(config.providers.google && { google: config.providers.google }),
      ...(apple &&
        appleSecret && {
          apple: {
            clientId: apple.servicesId,
            clientSecret: appleSecret,
            appBundleIdentifier: apple.bundleId,
            // Web callback id_token is issued to Services ID; iOS native is issued to bundle id.
            audience: [apple.servicesId, apple.bundleId],
            // After a user authorizes once (e.g. signing in on Web first), iOS native identityToken may omit email.
            // Identity is keyed by Apple sub: existing identities match by sub without overwriting email; new users get a non-routable placeholder email.
            mapProfileToUser: (profile) =>
              profile.email ? {} : { email: `${profile.sub}@apple-sub.invalid` },
          },
        }),
    },
    plugins: [
      // Runs before bearer(): `Bearer sigo_pat_...` becomes an in-memory account session and is limited to an allowlist (ADR-0050).
      personalAccessToken(db, { waitUntil: runtime.waitUntil }),
      // Runs before bearer(): `Bearer <account-jwt>` is verified locally via JWKS and limited to a strict allowlist (ADR-0087 §5).
      accountJwt(db, jwtOptions(config)),
      bearer(),
      // Desktop: after sign-in in the system browser, the plugin issues a one-time authorization code (5 min) on callback, which the desktop main process swaps for a session via PKCE verifier.
      electron({ clientID: DESKTOP_CLIENT_ID, cookiePrefix: DESKTOP_COOKIE_PREFIX }),
      // Mobile: sign-in starts in the app; the system browser goes to the third party via expo-authorization-proxy, and the callback passes the session Set-Cookie
      // back to the app in a `sigo://` deep link; the app uses that session token as a Bearer token.
      expo(),
      jwt(jwtOptions(config)),
      typedTokens(config),
      // Cross-origin between Web and service: OAuth callback first sets a cookie session on the service origin, then hands a one-time token to Web to exchange for a Bearer token.
      oneTimeToken({ storeToken: "hashed", disableClientRequest: true, expiresIn: 3 }),
      // Desktop "Add phone" QR code: the phone redeems a one-time token for a new session on the same account.
      addDeviceLogin(),
      // Web "Continue as": mints a PKCE-bound Desktop authorization code from an active Web Bearer session (decision 0104).
      desktopAuthorize(),
      // `sigo login`: terminal displays a short code and the user approves it on the independently hosted Web confirmation page (RFC 8628).
      ...(config.webOrigin
        ? [
            deviceAuthorization({
              verificationUri: deviceVerificationUri(config.webOrigin, config.serviceOrigin),
              expiresIn: "10m",
              interval: "5s",
              validateClient: (clientId) => clientId === DEVICE_CLIENT_ID,
              schema: {
                deviceCode: { modelName: "deviceAuthorizations", fields: { userId: "accountId" } },
              },
            }),
          ]
        : []),
    ],
  });
}

/** Platform hooks from the Worker entry (the request's ExecutionContext). */
export interface AccountServiceRuntime {
  /** Keeps background writes (personal access token lastUsedAt) alive after the response; awaited inline when absent. */
  waitUntil?: PersonalAccessTokenOptions["waitUntil"];
}

/** A cookie on the service origin: cleared by name and attributes once handoff completes. */
export interface AuthCookie {
  name: string;
  attributes: { secure?: boolean | undefined };
}

/**
 * Capabilities of better-auth used by the account service. The better-auth instance type stays encapsulated in this file;
 * routes and sign-in handoff depend only on this interface.
 */
export interface AuthRuntime {
  /** Delegates to better-auth's own endpoints. */
  handler(request: Request): Promise<Response>;
  /** Resolves the authenticated account and credential class (interactive session, PAT, or Account JWT), or undefined. */
  authenticate(headers: Headers): Promise<AuthenticatedAccount | undefined>;
  signTypedToken(input: TypedTokenInput): Promise<string>;
  /** Issues a one-time handoff token for the session in request headers. */
  oneTimeToken(headers: Headers): Promise<string>;
  /** Service-origin cookies to clear on the handoff page: session, OAuth state, and desktop transfer token. */
  cookies(): Promise<{ session: AuthCookie; state: AuthCookie; transferToken: AuthCookie }>;
}

/** Wires better-auth and wraps it as an AuthRuntime; parameters match `createAuth`. */
export function createAuthRuntime(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  lifecycle: AccountLifecycle,
  created: string[],
  appleSecret: string | undefined,
  runtime: AccountServiceRuntime = {},
): AuthRuntime {
  const appHandOff = new AsyncLocalStorage<AppHandOffSource>();
  const auth = createAuth(db, config, lifecycle, created, appleSecret, runtime, appHandOff);
  async function readSession(headers: Headers) {
    try {
      return await auth.api.getSession({ headers });
    } catch (error) {
      // An unusable personal access token is rejected with 401; callers treat it like a missing session.
      if (error instanceof APIError && error.status === "UNAUTHORIZED") return undefined;
      if (error instanceof APIError && error.status === "TOO_MANY_REQUESTS")
        throw new PersonalAccessTokenRateLimited();
      throw error;
    }
  }
  return {
    async handler(request) {
      const source = await appHandOffSource(db, request);
      return source ? appHandOff.run(source, () => auth.handler(request)) : auth.handler(request);
    },
    async authenticate(headers) {
      const token = readBearer(headers);
      if (token !== undefined) {
        if (isPersonalAccessTokenBearer(token)) {
          const session = await readSession(headers);
          return session
            ? {
                accountId: session.user.id,
                credentialClass: "personal_access_token",
                appSession: false,
              }
            : undefined;
        }
        if (isAccountToken(token)) {
          const verified = await verifyAccountJwt(
            async (candidate) => (await auth.api.verifyJWT({ body: { token: candidate } })).payload,
            token,
          );
          return verified
            ? { accountId: verified.accountId, credentialClass: "account_jwt", appSession: false }
            : undefined;
        }
      }
      const session = await readSession(headers);
      if (!session) return undefined;
      return {
        accountId: session.user.id,
        credentialClass: "session",
        appSession: session.session.appSession,
      };
    },
    async signTypedToken(input) {
      return (await auth.api.signTypedToken({ body: input })).token;
    },
    async oneTimeToken(headers) {
      return (await auth.api.generateOneTimeToken({ headers })).token;
    },
    async cookies() {
      const context = await auth.$context;
      return {
        session: context.authCookies.sessionToken,
        state: context.createAuthCookie("state"),
        transferToken: context.createAuthCookie("transfer_token"),
      };
    },
  };
}

/**
 * First-time sign-in writes account, identity, and session sequentially (non-atomic on D1, ADR-0003). Failing to write the identity leaves an orphan account with no identity:
 * nobody can sign in to it, while the unique email constraint makes retries with the same email fail permanently (when unverified, better-auth does not auto-link).
 * Delete any account created in this request that still has no identity at request end; sessions cascade on delete.
 */
export async function removeOrphanAccounts(db: AccountsDatabase, created: string[]): Promise<void> {
  if (created.length === 0) return;
  await db
    .delete(accounts)
    .where(
      and(
        inArray(accounts.id, created),
        notExists(
          db
            .select({ id: accountIdentities.id })
            .from(accountIdentities)
            .where(eq(accountIdentities.ownerAccountId, accounts.id)),
        ),
      ),
    );
}
