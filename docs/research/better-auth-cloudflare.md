# better-auth on Cloudflare Workers: research

Research date: 2026-11-24. Primary sources only: the official better-auth docs and GitHub source (`main` branch), Cloudflare official docs, Apple official docs, and RFC 8628 / RFC 9449. Any GitHub source cited refers to `main` on the research date.

## Summary of conclusions

- **better-auth can run on Workers, and there is an official Cloudflare guide.** It depends on `node:crypto` and `AsyncLocalStorage`, so it needs Node.js compatibility (enabled by default for compatibility date >= 2026-08-04; earlier it requires `nodejs_compat`). The latest version is v1.7.27 (2026-11-20). Confidence: high.
- **D1 is a natively supported database**: use `database: env.DB` directly, with a built-in D1 dialect (Kysely stack). D1 does not support interactive transactions, so better-auth uses `batch()` instead. The CLI cannot connect to D1; migrations go through a `getMigrations` endpoint, or `generate` SQL and apply it yourself. Confidence: high (the last approach is an inference).
- **Durable Object SQLite has no official or documented adapter.** Neither the docs nor the source has one. Confidence: high (that there is none).
- **Workers KV cannot be used as `secondaryStorage`**; the official guide explicitly forbids it. Sessions and rate limiting should go in D1 (`storage: "database"`) or a self-implemented atomic `customStorage`. Confidence: high.
- **Cross-origin SPA**: cookies default to `SameSite=Lax` and `HttpOnly`. For cross-domain the official docs give only two paths: a reverse proxy on the same domain, or a shared parent domain with `crossSubDomainCookies`. A further path is the Bearer plugin (`set-auth-token` header). Confidence: high.
- **The JWT plugin provides `/token` and `/jwks`**, defaulting to EdDSA/Ed25519 with a 15-minute lifetime. Other services can verify signatures locally with the JWKS and do not need to query the database. Workers Web Crypto supports Ed25519 verification. Confidence: high.
- **Expo has the official plugin `@better-auth/expo`, and Electron has the official plugin `@better-auth/electron`** (since 1.5). Electron flow: system browser, custom-protocol deep link, PKCE authorization-code exchange, plus a manual paste-the-code fallback. Confidence: high.
- **Native idToken sign-in** supports Google and Apple (the Expo docs also list Facebook). The GitHub provider has no idToken verification, so native clients can only use a browser redirect. Confidence: high.
- **Where Apple 4.8 applies to Sigo**: if Google/GitHub is used to establish the primary account, an equivalent login service meeting three conditions must also be offered. 5.1.1(v) requires in-app account deletion, and apps that support Sign in with Apple should call the REST API to revoke tokens. No Apple token revocation implementation was found in the better-auth source. Confidence: high (guideline text) / medium (that better-auth does not implement revocation).
- **better-auth has an RFC 8628 device authorization plugin `deviceAuthorization`**, which suits `sigo login`. In standalone mode `/device/token` returns a better-auth session token. Confidence: high.
- **Workers risks**: on the Free plan CPU is 10 ms per request, and on Paid the default is 30 s. scrypt password hashing is risky on the Free plan; not using passwords avoids it. Rate limiting must be configured with `cf-connecting-ip`, otherwise all clients share one bucket. Confidence: high.

---

## 1. Can better-auth run on Cloudflare Workers

- **Official guide**: [better-auth Cloudflare Guide](https://better-auth.com/docs/guides/cloudflare) ([markdown version](https://better-auth.com/docs/guides/cloudflare.md)). The framework tabs of the installation docs also include `cloudflare-workers` and link to this guide ([installation.mdx source](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/installation.mdx)).
- **Node.js compatibility**: the guide states that better-auth depends on `node:crypto` and `AsyncLocalStorage`. With compatibility date >= `2026-08-04`, Workers enables Node.js compatibility by default; for earlier dates add `"compatibility_flags": ["nodejs_compat"]` ([guide](https://better-auth.com/docs/guides/cloudflare)). Original Cloudflare text: "For compatibility dates of `2026-08-04` or later, Workers enables both `nodejs_compat` and `nodejs_compat_v2` by default." ([Workers Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)). The same page lists crypto and AsyncLocalStorage as supported, and provides a `nodejs_als` flag that enables only ALS.
- **Environment variables**: better-auth reads `process.env`. `nodejs_compat_populate_process_env` is on by default for compatibility date >= 2025-04-01 ([Cloudflare process](https://developers.cloudflare.com/workers/runtime-apis/nodejs/process/)). Projects with an earlier date read via `import { env } from "cloudflare:workers"` instead ([guide](https://better-auth.com/docs/guides/cloudflare.md)).
- **Database connections**: Workers do not allow I/O to be reused across requests. A module-scope auth instance cannot hold a `pg` / `mysql2` connection pool, even via Hyperdrive; use an HTTP driver ([guide](https://better-auth.com/docs/guides/cloudflare.md)). D1 is a binding and is not subject to this restriction.
- **Background tasks**: `waitUntil` from `cloudflare:workers` can be passed to `advanced.backgroundTasks.handler` ([guide](https://better-auth.com/docs/guides/cloudflare.md)).
- **Password hashing**: default `scrypt`, customizable via `password.hash/verify` ([Security](https://www.better-auth.com/docs/reference/security)). Sigo does not use passwords, so this is not expanded.
- **Version**: the latest GitHub release is `v1.7.27`, published 2026-11-20; `version` in `packages/better-auth/package.json` is also `1.7.27` ([releases](https://github.com/better-auth/better-auth/releases)).

## 2. Database adapters

### D1

- **Native support**: the 1.5 release notes say, verbatim, "Better Auth now natively supports Cloudflare D1 ... Pass your D1 binding directly", with the example `database: env.DB, // D1 binding, auto-detected`. The same text says "D1 does not support interactive transactions — Better Auth uses D1's `batch()` API for atomicity instead." ([Better Auth 1.5 blog source](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)).
- **Implementation location**: `packages/kysely-adapter/src/d1-sqlite-dialect.ts`, a custom D1 Dialect built on Kysely's `SqliteAdapter` / `SqliteQueryCompiler`, using D1's `batch` and `PRAGMA` for introspection ([source](https://github.com/better-auth/better-auth/blob/main/packages/kysely-adapter/src/d1-sqlite-dialect.ts)). In other words, D1 goes through the built-in Kysely path and does not need the third-party `kysely-d1`.
- **Drizzle / Prisma + D1**: also usable. The database docs point to the Drizzle and Prisma D1 guides respectively ([Database concepts](https://www.better-auth.com/docs/concepts/database)).
- **Binding scope**: the doc examples show two styles: construct auth at module scope with `import { env } from "cloudflare:workers"` ([database.mdx](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/concepts/database.mdx)), or construct it per request inside `fetch(request, env)` ([1.5 blog](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)).

### Migrations

- The CLI's `migrate` supports only the built-in Kysely adapter. For Kysely, `generate` produces SQL files; for Drizzle / Prisma it produces ORM schemas ([Database concepts](https://www.better-auth.com/docs/concepts/database)). The commands in the current docs are written `npx auth@latest migrate` / `npx auth@latest generate` ([SQLite adapter](https://www.better-auth.com/docs/adapters/sqlite)); since 1.5 the CLI is called the "Auth CLI" ([1.5 blog](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)).
- D1 is reachable only through a Worker, so the CLI cannot connect directly. The official approach is to expose an endpoint in the Worker that calls `getMigrations(auth.options)` and then `runMigrations()`. `getMigrations` is limited to the Kysely adapter ([database.mdx "Example: Cloudflare D1"](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/concepts/database.mdx)).
- Runtime schema validation: on first use the auth instance checks tables and columns; this can be turned off with `advanced.database.validateSchema: false` (same source).
- Core tables: `user`, `session`, `account`, `verification` ([Database concepts](https://www.better-auth.com/docs/concepts/database)).

### Durable Object SQLite

- The better-auth docs and source have **no** DO SQLite adapter. Searching the repo for `DurableObject` hits only the CLI's `cloudflare-virtual-modules.ts`, which is a stub for the `cloudflare:workers` module used when the CLI loads config ([source](https://github.com/better-auth/better-auth/blob/main/packages/cli/src/utils/cloudflare-virtual-modules.ts)).
- On the Cloudflare side, `ctx.storage.sql.exec()` is a synchronous API and storage is private to a single DO instance: "A Durable Object's attached storage is private to its unique instance and cannot be accessed by other objects." The page mentions no ORM or adapter ([DO SQLite Storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)). Using a DO to store account data would require writing an adapter and routing all account requests to the same DO (feasibility not verified).

### Secondary storage (KV)

- Interface: `get`, `getAndDelete`, `increment(key, ttl)`, `set(key, value, ttl?)`, `delete`. Uses include sessions, verification, and rate-limit counters ([Database concepts](https://www.better-auth.com/docs/concepts/database)).
- **KV is not usable**: the official Cloudflare guide states KV cannot be used for `secondaryStorage`, because it is eventually consistent, expiration cannot be shorter than 60 seconds, and it has no atomic operations, and it recommends Redis-like storage ([guide](https://better-auth.com/docs/guides/cloudflare.md)). Cloudflare also states "Changes may take up to 60 seconds or more to be visible in other global network locations" ([How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/)).
- Without secondary storage, sessions are stored in the primary database (that is, D1).

## 3. Sessions

### Lifecycle

- Default expiry is 7 days. When a session is used and more than `updateAge` (default 1 day) has passed since the last refresh, the expiry is extended by `expiresIn`. `disableSessionRefresh` can be set; for read-replica scenarios there is `deferSessionRefresh`. `freshAge` defaults to 1 day ([Session Management](https://www.better-auth.com/docs/concepts/session-management)).
- `cookieCache` additionally writes a `session_data` cookie, which avoids database lookups. The cost is that a revoked session remains valid for the cache `maxAge`. The encoding can be `jwt`, by default HS256 signed with the better-auth secret; after enabling `sessionCookieCache: true` on the JWT plugin it switches to JWKS asymmetric keys (same source).

### Cookies and cross-origin SPA

- Default attributes: `sameSite: "lax"`, `httpOnly: true`, `path: "/"`; `secure` depends on whether a secure prefix is used, and can be overridden by `advanced.defaultCookieAttributes` and per-cookie attributes ([cookies/index.ts](https://github.com/better-auth/better-auth/blob/main/packages/better-auth/src/cookies/index.ts), [Options](https://www.better-auth.com/docs/reference/options)).
- Names look like `${prefix}.session_token`, with default prefix `better-auth`. `advanced.crossSubDomainCookies: { enabled, domain }` is for subdomain sharing. The docs warn that Safari ITP blocks cookies when the API and front end are on different domains, and give only two solutions: a reverse proxy on the same domain, or a shared parent domain plus cross-subdomain cookies ([Cookies](https://www.better-auth.com/docs/concepts/cookies)). That page **does not discuss** `SameSite=None` or `Partitioned`.
- `trustedOrigins`: only `baseURL` is trusted by default, other origins must be added explicitly, and both static arrays and functions are supported ([Options](https://www.better-auth.com/docs/reference/options)). In the Hono integration example, CORS sets `credentials: true` plus an explicit origin, and the same origin is also written into `trustedOrigins`. The same page says: "The Better Auth client sends credentials by default" ([Hono integration](https://www.better-auth.com/docs/integrations/hono)).

### Bearer plugin

- `bearer()` makes `Authorization: Bearer <session token>` equivalent to a cookie session. The sign-in response header `set-auth-token` returns the token, and server-side `auth.api.getSession({ headers })` recognizes it directly. The option `requireSignature` defaults to `false`. The docs warn that this plugin is only suitable for "APIs that do not support cookies" and is easy to misuse in ways that cause security problems ([Bearer](https://www.better-auth.com/docs/plugins/bearer)).

### JWT plugin / JWKS (so the relay can verify signatures without a database lookup)

- The `/token` endpoint (or `authClient.token()`) issues JWTs; the `getSession` response carries a `set-auth-jwt` header. `/jwks` publishes public keys, which can be cached and re-fetched on an unknown `kid`. The verification example uses `jose`'s `createRemoteJWKSet` + `jwtVerify`, and `issuer` / `audience` default to the baseURL ([JWT](https://www.better-auth.com/docs/plugins/jwt)).
- Default EdDSA / Ed25519, also supporting ES256, RS256, PS256, and others. Default lifetime is 15 minutes (`expirationTime`). `rotationInterval` enables automatic rotation, and `gracePeriod` defaults to 30 days. `definePayload` customizes claims, and by default the whole user object is included. Private keys are stored in the database encrypted with AES-256-GCM by default. `jwks.remoteUrl` and `jwksPath` can change where keys are published (same source).
- The docs say verbatim that it is "not meant as a replacement for the session" (same source).
- Workers Web Crypto sign/verify supports Ed25519 and ECDSA P-256 ([Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)), so a relay DO can verify EdDSA/ES256 JWTs locally.

## 4. OAuth callbacks and clients

- **Callback shape**: the default `redirectURI` is `/api/auth/callback/${providerName}` and can be overridden per provider ([OAuth concepts](https://www.better-auth.com/docs/concepts/oauth)); `basePath` defaults to `/api/auth` ([Options](https://www.better-auth.com/docs/reference/options)). The callback endpoint `/callback/:id` accepts both GET and POST. A POST (for example Apple's form_post) is 302-redirected to GET, and a source comment says this is so the cookie can be sent along with the request ([callback.ts](https://github.com/better-auth/better-auth/blob/main/packages/better-auth/src/api/routes/callback.ts)).
- **baseURL**: when unset it reads `BETTER_AUTH_URL`, and failing that it is inferred from the request. The official docs warn against relying on inference. The object form `{ allowedHosts, protocol, fallback }` supports multiple domains; forwarded headers are ignored by default and take effect only with `advanced.trustedProxyHeaders: true` ([Options](https://www.better-auth.com/docs/reference/options), [Dynamic Base URL](https://www.better-auth.com/docs/guides/dynamic-base-url)).

### Expo / React Native

- Packages: `better-auth` + `@better-auth/expo`; the client also needs `expo-secure-store` and `expo-network`, and social sign-in additionally needs `expo-linking`, `expo-web-browser`, and `expo-constants`. Add `expo()` on the server and `expoClient({ scheme, storage, ... })` on the client ([Expo integration](https://www.better-auth.com/docs/integrations/expo)).
- The scheme in `app.json` (such as `myapp://`) must be written into `trustedOrigins`, and wildcards are supported. The development-time `exp://` wildcard should be used only in development (same source).
- A relative `callbackURL` in `signIn.social` is converted to a deep link via `Linking.createURL`; native clients do not navigate automatically and must navigate themselves (same source).
- Cookies are stored in SecureStore and attached automatically to auth requests. When calling your own API, use `authClient.getCookie()` to build the `Cookie` header and set `credentials: "omit"` (same source).
- The server plugin reads the `expo-origin` header to override the origin so as to pass origin validation; this can be turned off with `disableOriginOverride` ([expo source](https://github.com/better-auth/better-auth/blob/main/packages/expo/src/index.ts)).

### Electron

- Official `@better-auth/electron` (new in 1.5) ([Electron integration](https://www.better-auth.com/docs/integrations/electron), [1.5 blog](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)). Flow: `requestAuth()` opens the system browser to the web login page (`signInURL`); the web side uses `electronProxyClient` plus `ensureElectronRedirect()` and keeps PKCE and state; it then returns to the app through a custom-protocol deep link, and the main process exchanges the code verifier for a session.
- Server-side `electron()`, with options including `codeExpiresIn` (default 300 s), `redirectCookieExpiresIn`, and `clientID`. The protocol scheme is written into `trustedOrigins`, in the form `"com.example.app:/"` (same source).
- **Manual fallback**: when deep links are unreliable (the docs list some Linux desktop environments, sandboxed browsers, and not being registered as the default handler), the web side displays a 32-character one-time authorization code, which the user pastes into the app and `window.authenticate()` exchanges (same source).
- Security requirements: the authClient must not be exposed to the renderer and should go through an IPC bridge; `contextIsolation: true`, `nodeIntegration: false` (same source).
- Note: the Electron approach depends on a **web front end that runs the better-auth client** as the login page.

### Native idToken sign-in

- `signIn.social({ provider, idToken: { token, nonce?, accessToken? } })` skips redirects; the server verifies the signature and signs the user in directly. The Expo docs list Google, Apple, and Facebook ([Expo integration](https://www.better-auth.com/docs/integrations/expo), [Apple](https://www.better-auth.com/docs/authentication/apple)).
- A provider-level `verifyIdToken` can replace the built-in validation, and `disableIdTokenSignIn` can turn it off ([OAuth concepts](https://www.better-auth.com/docs/concepts/oauth)).
- The GitHub provider source has no idToken-related implementation ([github.ts](https://github.com/better-auth/better-auth/blob/main/packages/core/src/social-providers/github.ts)), so GitHub can only use a browser redirect.

## 5. Sign in with Apple

### App Store Review Guideline 4.8 (verbatim, from [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/))

> Apps that use a third-party or social login service (such as Facebook Login, Google Sign-In, Log in with X, Sign In with LinkedIn, Login with Amazon, or WeChat Login) to set up or authenticate the user's primary account with the app must also offer as an equivalent option another login service with the following features:
>
> - the login service limits data collection to the user's name and email address;
> - the login service allows users to keep their email address private as part of setting up their account; and
> - the login service does not collect interactions with your app for advertising purposes without consent.

"Primary account" means the account the user uses in the app to identify themselves, sign in, and access features. There are five exemptions: using only your own account system; alternative app marketplaces; requiring an existing education or enterprise account; government or industry electronic ID; and clients of specific third-party services (same source).

- The guideline text **does not name** Sign in with Apple as required; it only requires offering "another login service" with the three features. That Sign in with Apple meets all three is an inference.
- If Sigo uses Google/GitHub on iOS to establish the primary account, it does not fall under the five exemptions above (inference).

### 5.1.1(v) Account deletion

- Verbatim: "If your app supports account creation, you must also offer account deletion within the app." ([Guidelines](https://developer.apple.com/app-store/review/guidelines/))
- Details: the whole account record and related personal data must be deletable, and deactivation alone is not enough; it may be completed on a website, but the app must link directly to the deletion page; it may not require a phone call or email; completion may be non-immediate, but the duration must be disclosed. Verbatim: "Apps that support Sign in with Apple should use the Sign in with Apple REST API to revoke user tokens." ([Offering account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/))
- Revocation endpoint: `POST https://appleid.apple.com/auth/revoke`, with parameters `client_id`, `client_secret`, `token` (refresh or access token), and `token_type_hint`. It returns 200 with no body on success or when the token is already invalid. This requires holding the user's refresh token or access token ([Revoke tokens](https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens)).

### Apple-side configuration

- Services ID: all registered top-level domains and subdomains must be verified; the return URL must be an absolute URL with scheme, host, and path. The organization limit is 100 URLs. Each primary app can have at most 2 private keys. Using the Private Email Relay requires registering the sending domain first and passing SPF/DKIM authentication. The server-to-server notification endpoint requires TLS 1.2+, and events include changes to email forwarding preferences, a user deleting the app account, and permanent deletion of the Apple account ([Configuring your environment](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple)).
- The same page says verbatim: "For users to authenticate with your web service, you must have an existing app in the App Store that uses Sign in with Apple." That is, web Sign in with Apple presupposes an existing App ID with the capability enabled. Whether "existing app in the App Store" requires the app to be published is covered in the unverified list.
- Client secret JWT: header `alg: ES256` and `kid`; claims `iss` is the Team ID, `iat`, `exp` at most `15777000` seconds (about 6 months) later, `aud` is `https://appleid.apple.com`, and `sub` is the App ID or Services ID used as `client_id`. Signed with ECDSA over P-256 + SHA-256 ([Creating a client secret](https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret)).

### better-auth Apple provider

- Configure `clientId` (the Services ID), `clientSecret`, and optional `appBundleIdentifier`. The doc example generates the clientSecret with `jose` in an async function, valid for 180 days, and reminds you to regenerate it before it expires. `https://appleid.apple.com` must be written into `trustedOrigins`. The return URL looks like `https://yourdomain.com/api/auth/callback/apple`, and `localhost` or non-HTTPS is not accepted ([Apple](https://www.better-auth.com/docs/authentication/apple)).
- For native iOS the idToken audience is the bundle ID rather than the Services ID, so `appBundleIdentifier` must be configured, otherwise `JWTClaimValidationFailed` is raised. Multiple audiences can be passed as an array (same source). In the source, the audience is chosen in the order `audience` -> `appBundleIdentifier` -> `clientId` ([apple.ts](https://github.com/better-auth/better-auth/blob/main/packages/core/src/social-providers/apple.ts)).
- Redirect authorization is fixed at `responseMode: "form_post"` and `responseType: "code id_token"` (same source). See section 4 for how the callback POST is handled.
- Apple returns the email only on first authorization and it cannot be fetched again, so it must be saved on first sign-in ([Apple](https://www.better-auth.com/docs/authentication/apple)).
- **Token revocation**: the core types contain an optional `revokeToken` interface ([oauth-provider.ts](https://github.com/better-auth/better-auth/blob/main/packages/core/src/oauth2/oauth-provider.ts)), but `apple.ts` does not implement it, and searching the repo for `auth/revoke` finds no code calling the Apple endpoint. Whether Apple tokens are revoked automatically when a user is deleted is in the unverified list; the lean is that it must be implemented by us.

## 6. Device code sign-in (RFC 8628)

- Plugins: server-side `deviceAuthorization` (`better-auth/plugins`), client-side `deviceAuthorizationClient` (`better-auth/client/plugins`). The docs note it implements RFC 8628 and is meant for devices such as CLIs ([Device Authorization](https://www.better-auth.com/docs/plugins/device-authorization)).
- Endpoints: `POST /device/code` issues a device_code and user_code; `GET /device` validates the user code and binds it to the current session, and the caller must already be signed in; `POST /device/token` is polled by the device; `POST /device/approve` and `/device/deny` are decided by the signed-in user. Only the bound session can approve or deny (same source).
- Options: `verificationUri` (default `/device`), `expiresIn` (default 30 minutes), `interval` (default 5 seconds), `userCodeLength` (default 8), `deviceCodeLength` (default 40), `generateUserCode` / `generateDeviceCode`, `validateClient` (applies to both `/device/code` and `/device/token`, returning `invalid_client` on rejection), and `onDeviceAuthRequest` (same source).
- User code: the default alphabet is uppercase letters plus digits 2-9, with 0, O, 1, and I removed; it is case-insensitive, and hyphens and spaces are tolerated on input. Three consecutive generation collisions return `server_error`. The rate limit on `/device` is 5 attempts per code lifetime window (same source). RFC 8628 section 6.1 recommends a base-20 vowel-free character set `BCDFGHJKLMNPQRSTVWXZ` with 8 characters, giving 20^8 entropy ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)). The better-auth default alphabet differs from the RFC recommendation and can be changed to the RFC form with `generateUserCode`.
- Polling error codes: `authorization_pending`, `slow_down`, `access_denied`, `expired_token`, `invalid_client`, `invalid_grant` ([Device Authorization](https://www.better-auth.com/docs/plugins/device-authorization)), corresponding to RFC 8628 section 3.5. The RFC requires that after receiving `slow_down`, the polling interval for this and all later polls must increase by 5 seconds; when the response lacks `interval`, 5 seconds is the default ([RFC 8628 section 3.2 / section 3.5](https://www.rfc-editor.org/rfc/rfc8628)).
- Returned content: in standalone mode, `/device/token` returns a **better-auth session token** in the `access_token` field. When combined with `oauthDeviceAuthorization()` from `@better-auth/oauth-provider`, `/oauth2/token` instead issues an audience-scoped JWT, with a refresh token attached when `offline_access` is requested ([Device Authorization](https://www.better-auth.com/docs/plugins/device-authorization)). The grant type is `urn:ietf:params:oauth:grant-type:device_code` (same source docs, corresponding to RFC section 3.4).
- Mapping to RFC sections: section 3.1 request <-> `/device/code`; section 3.2 response fields (`device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in`, `interval`); section 3.3 user interaction <-> the `/device` verification page; section 3.4 / section 3.5 <-> `/device/token`; section 5.4 remote phishing <-> the docs require the approval page to show client information and require explicit approval ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628), [device-authorization.mdx](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/plugins/device-authorization.mdx)).

## 7. Other relevant capabilities

- **multi-session**: keeps sessions for multiple accounts in the same browser and lets you switch between them; `maximumSessions` defaults to 5 per device ([Multi Session](https://www.better-auth.com/docs/plugins/multi-session)).
- **passkey**: separate package `@better-auth/passkey`, built on SimpleWebAuthn ([Passkey](https://www.better-auth.com/docs/plugins/passkey)). Whether it works under Expo and Electron is unverified.
- **one-time token**: `/one-time-token/generate` requires a signed-in user and generates a single-use token for the current session, expiring in 3 minutes by default; `/one-time-token/verify` returns the bound session. The docs position it for cross-domain authentication ([One-Time Token](https://www.better-auth.com/docs/plugins/one-time-token)).
- **API key**: separate package `@better-auth/api-key`. Features include creation, verification (`/api-key/verify` is callable server-side only), expiry, remaining uses and refill, per-key rate limits, permissions, sessions derived from an API key, and a secondary-storage mode; a key can belong to a user or an organization ([API Key](https://www.better-auth.com/docs/plugins/api-key), [api-key/index.mdx](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/plugins/api-key/index.mdx)).
- **Rate limiting**: on by default in production, 100 requests per 10 seconds; `/sign-in/email` is 3 per 10 seconds. It is stored in memory by default, and the docs say plainly this is unsuitable for serverless. Options are `storage: "database"` (requires migrating the rate limit table), `"secondary-storage"`, or `customStorage.consume`, the latter of which must complete the check and increment in a single operation ([Rate Limit](https://www.better-auth.com/docs/concepts/rate-limit)). On Workers, `advanced.ipAddress.ipAddressHeaders: ["cf-connecting-ip"]` must be configured, otherwise all clients on the same path share one bucket ([guide](https://better-auth.com/docs/guides/cloudflare.md)).
- **DPoP (RFC 9449)**: appears only in `@better-auth/oauth-provider` and MCP-related packages. It supports issuing DPoP-bound tokens, and `verifyAccessTokenRequest` validates the proof ([oauth-provider tokens#dpop](https://www.better-auth.com/docs/plugins/oauth-provider/tokens), [resource-server](https://www.better-auth.com/docs/plugins/oauth-provider/resource-server), [RFC 9449](https://datatracker.ietf.org/doc/html/rfc9449)). Plain sessions, the Bearer plugin, and the JWT plugin do not involve DPoP.

## 8. Risks on Workers

- **CPU**: the Free plan allows 10 ms per HTTP request; Paid defaults to 30 s and can be set up to 5 minutes. Memory is 128 MB per isolate. Startup time for global-scope code is capped at 1 s ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)). scrypt risks timing out under a 10 ms budget (inference); a passwordless approach does not involve it. The cost of JWT signing and JWKS private-key decryption was not measured.
- **Cold start**: bound by the 1 s startup cap above. The bundle size and initialization time of better-auth plus each plugin were not measured.
- **D1 consistency**: without the Sessions API, all queries go to the primary. After enabling read replicas, `withSession()` must be used, and sequential consistency guarantees such as "read your own writes" come from bookmarks ([D1 read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/)). Whether better-auth's D1 dialect uses the Sessions API is unverified. `deferSessionRefresh`, new in 1.5, targets read-replica scenarios ([1.5 blog](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)). D1 does not support interactive transactions, and better-auth uses `batch()` for atomicity (same source).
- **baseURL / custom domains**: set `baseURL` or `BETTER_AUTH_URL` explicitly and do not rely on request inference. For multiple domains use `allowedHosts`; forwarded headers are not trusted by default. The cookie `Secure` flag is affected by `protocol` and `NODE_ENV`, and can be forced with `advanced.useSecureCookies` ([Options](https://www.better-auth.com/docs/reference/options)). Whether `NODE_ENV` is `production` on Workers is unverified; setting `useSecureCookies` explicitly is recommended.
- **cookieCache and revocation**: once enabled, a revoked session remains valid within `maxAge` ([Session Management](https://www.better-auth.com/docs/concepts/session-management)). The same holds for the JWT plugin: it cannot be revoked within the 15-minute lifetime (inference).

## Unverified / to validate

1. Whether better-auth's D1 dialect uses, and can work with, the D1 Sessions API (read replicas).
2. Whether `deleteUser` automatically calls Apple `/auth/revoke`. No implementation was found in the source; the lean is that it must be implemented by us.
3. What "must have an existing app in the App Store" in the Apple docs actually means for a web Services ID: whether the app must be published, or a registered App ID is enough.
4. Whether the passkey plugin works in Expo (React Native) and Electron.
5. Measured CPU time for better-auth cold start and JWT signing on the Workers Free plan.
6. The value of `process.env.NODE_ENV` in the Workers runtime and its effect on the cookie `Secure` flag.
7. Feasibility of cross-site `SameSite=None` cookies for a cross-origin SPA (especially Safari ITP and third-party cookie restrictions). The official docs do not cover it.
8. Feasibility and consistency of a self-written better-auth adapter on DO SQLite (synchronous `sql.exec`, single-DO serialization).
9. Whether the session token returned in device authorization standalone mode can be exchanged through the Bearer plugin for the JWT plugin's `/token` (inferred yes, not measured).
10. How the Electron plugin requires the web login page and the auth service to be deployed (same origin, or how cookies work when cross-origin).

## Implications for Sigo

- better-auth can be deployed as a Worker in the same Cloudflare account as the existing relay Worker; storing account data in D1 has official support, while DO SQLite does not.
- KV cannot hold sessions or rate-limit state. Without introducing an external Redis, these two kinds of data land in D1.
- The relay DO can verify signatures locally with the JWT plugin's JWKS (Ed25519/ES256 are both supported by Web Crypto), without querying the account database each time; the cost is that a token cannot be revoked during its lifetime.
- The web SPA and the Worker are on different origins: the officially recommended cookie approaches are a same-domain proxy or a shared parent domain; alternatively the Bearer plugin switches to a header token.
- All four kinds of client have an official path: Expo uses `@better-auth/expo`, Electron uses `@better-auth/electron` (which depends on a web login page), the CLI uses `deviceAuthorization`, and the web uses the standard client. GitHub on native can only use a browser redirect; Google and Apple can use idToken.
- When iOS offers Google/GitHub primary-account sign-in, 4.8 requires an equivalent login service as well; 5.1.1(v) requires in-app account deletion and, for Sign in with Apple, token revocation. Revocation most likely has to be implemented by us. The Apple client secret is valid for at most 6 months and must be regenerated periodically.
- For Host daemon machine credentials, `@better-auth/api-key` can be evaluated (expiry, rate limiting, permissions, derived sessions).
