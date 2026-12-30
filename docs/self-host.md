# Self-Hosted Service

Self-hosting Sigo deploys one Cloudflare Worker at one URL into your own Cloudflare account. It composes the API and Relay roles that the official Service runs as two Workers on separate origins ([ADR-0040](./adr/0040-separate-api-and-relay-origins.md)), and its `/.well-known/sigo` advertises its own origin as `relay`, so clients build every WebSocket and Live Preview URL from the same address they signed in to. The bundle uses its own D1 database, Durable Objects, R2 bucket, and signing keys, and exposes the same public API paths as the official Service. Clients switch between the official Service and a custom Service on the sign-in screen, validating any custom URL against `/.well-known/sigo`. Accounts and computers belong to their selected Service.

## Standalone bundle and Deploy button

Cloudflare's "Deploy to Cloudflare" button requires the target repository or subdirectory to be self-contained (monorepo subdirectories cannot depend on workspace packages), which `apps/self-host` is not. We therefore generate a standalone bundle:

- `apps/self-host/src/index.ts` routes the Relay paths (`/v1/environments/:id/{browser,companion,tunnel/:id}` and Live Preview) to the Relay handler of `apps/relay` and everything else to the API handler of `apps/server`. The API reaches Relay state in process instead of over the `RelayControl` service binding the official API uses, so the bundle binds no other Worker.
- `apps/self-host/scripts/pack-self-host.ts` packages the built `apps/self-host/dist/index.js`, a `wrangler.jsonc` copied from `apps/self-host/wrangler.jsonc` (bindings, Durable Object migrations, and `no_bundle`, with no routes, domains, or Wrangler environments), `migrations/*.sql` from `apps/server/migrations`, `.dev.vars.example` (secret template), a `package.json` with `cloudflare.bindings` descriptions and a `deploy` script, and the deployment guide `apps/self-host/bundle/README.md`.
- The Worker keeps the name `sigo-relay` and the Durable Object tags `v1` to `v3` of earlier bundles, so existing self-hosted deployments keep their URL and Durable Object namespaces when they upgrade.
- `.github/workflows/self-host.yml` force-pushes this directory to the `self-host` branch on every push to `main`. The button targets `https://deploy.workers.cloudflare.com/?url=https://github.com/sigo-sh/sigo/tree/self-host`.
- The bundle's `deploy` script runs `wrangler d1 migrations apply DB --remote && wrangler deploy`: migrations run before deploy using the binding name so it still works if the user renames the database in the deploy UI (per Cloudflare's guidelines).
- `SIGO_WEB_ORIGIN` and `SIGO_SERVICE_ORIGIN` are left blank in `vars` so the deploy UI prompts for each; if omitted or invalid, the Worker returns `404` on all account routes (fail closed) rather than going live misconfigured.
- `apps/self-host/test/self-host-pack.test.ts` guards against configuration drift between the bundle and the two official Workers.

See [apps/self-host/bundle/README.md](../apps/self-host/bundle/README.md) (distributed with the bundle) for GitHub/Google OAuth setup and CLI deployment steps.

Which Web client to use: a service allows a single `SIGO_WEB_ORIGIN` (used for CORS and device-code verification URLs). Self-hosters can point `SIGO_WEB_ORIGIN` at the official Web origin to use the hosted frontend, or host `apps/web/dist` themselves (see the `deploy` skill).

Linking a computer to a self-hosted service: install the `sigo` CLI (see `README.md` [Installation](../README.md#installation)), run `SIGO_SERVICE_ORIGIN=https://<self-hosted-service> sigo login`, approve in the browser, accept the Computer link prompt, and run `sigo daemon run`. Host daemon automatically connects to the linked service. On servers, run `sigo daemon run` under systemd or launchd (see `README.md` [Running as a daemon](../README.md#running-as-a-daemon)).

## Lock-screen notifications and Live Activities via the official gateway

Only the official service holds the APNs key for `sh.sigo.app`, so self-hosted services cannot send Live Activities directly—nor lock-screen alerts when the official Expo project enforces push access tokens. Self-hosted push therefore routes through the official gateway ([ADR-0007](./adr/0007-agent-status-inbox.md), SIGO-83):

- When the official mobile app signs in to a self-hosted service, it registers a push installation on the official service (an installation ID plus an installation key stored only on the phone), obtains a per-computer push credential, and sends that credential end-to-end encrypted to the computer along with its push registration.
- Host daemon submits sealed alert deliveries, receipt lookups, and Live Activity updates to the official gateway at `/v1/push/credential/*` using that credential. The official gateway authenticates only the credential—not the origin server—enforces a 120 req/min rate limit per credential, and sees only tokens, counts, and ciphertext.
- Revoking a device on the computer revokes its credential on the official gateway; signing out of the self-hosted account (or deleting the account) in the app deletes the entire push installation, invalidating all credentials held by computers.
- Mobile builds without an official service configured (`EXPO_PUBLIC_SIGO_SERVICE_ORIGIN` empty) skip credential issuance; Host daemons without a credential fall back to the self-hosted service's own gateway or direct Expo delivery.

## Switching services on the sign-in screen

- **Web** (bottom of the `WebPair` board): displays `Server · Official` or `Server · <host>`. The official origin is injected at build time via `VITE_SIGO_OFFICIAL_SERVICE`; when unset (e.g., self-hosted Web or test builds), there is no "Official" mode, the button reads **Change server**, and custom-service views offer **Switch back to official**. The active service lives solely in `?service=`: switching navigates to `/?service=<new-service>`, and Bearer sessions are already stored per service origin.
- **Mobile** (bottom of the `IOSStateEmpty` board): the official service comes from build-time `EXPO_PUBLIC_SIGO_SERVICE_ORIGIN`; a custom service selection is saved in SecureStore under `sigo.service` and removed when switching back to official. `expoClient` stores session cookies per service (`sessionStoragePrefix`) so switching away and back preserves sign-in, and records the issuing origin beside each cookie so a session is never sent to another service; switching clears the relay connection cache. When neither an official service nor a custom service is set, the home screen renders a **Connect to Sigo service** form.
- Users may omit `https://` and trailing slashes (`readServiceAddress`); all other rules match `readRelayOrigin` (HTTPS only, plus `http://127.0.0.1` for local development).

### Validation messages for invalid addresses

A Workspace join link that names another service never switches by itself: the app runs the same check, then asks the user to confirm the host.

Before switching, the client fetches `/.well-known/sigo` and validates it with `checkServiceMetadata` (`@sigo/accounts/contract`); on failure it stays on the current service. Navigating directly to a misconfigured service shows the same error on the sign-in screen.

| Condition                                                                  | Message                                                                                                     |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Invalid URL syntax (remote `http://`, path segment, etc.)                  | Service address must start with `https://` and have no path.                                                |
| Network error, timeout, CORS failure, or redirect                          | Could not reach this address. Check the URL and network connection.                                         |
| `404`, HTML page, or non-Sigo JSON                                         | This address is not a Sigo service.                                                                         |
| Metadata version newer than the client                                     | This server is newer than this web app (or mobile app).                                                     |
| `jwks` origin differs from entered origin (`SIGO_SERVICE_ORIGIN` mismatch) | This server declares origin `X`, which does not match the address entered. Check its `SIGO_SERVICE_ORIGIN`. |
| Metadata `web` does not match current Web origin (Web-only check)          | This server only allows sign-in from `X` (with a link to open `X`).                                         |
| Empty `providers` array (missing OAuth credentials)                        | This server has no sign-in providers configured.                                                            |

Metadata includes `web` (the service's `SIGO_WEB_ORIGIN`) for this check—it is already public in CORS headers and device-code URLs, so nothing new is exposed. Checking `jwks` origin matches Host daemon's grant-verification rule (`service-keys.ts` trusts only same-origin JWKS) and catches `SIGO_SERVICE_ORIGIN` misconfigurations right on the sign-in screen.

## Can the official app's native `idToken` be used on self-hosted services?

Conclusion: **technically verifiable, but must not be enabled.** The official app should only offer native Sign in with Apple / Google one-tap against the official service; when pointed at a self-hosted service, it signs in with the computer's `Add phone` QR code. Native Apple sign-in (SIGO-45) already gates visibility on `isOfficial(service)` in `account-screens.tsx`. The analysis below is derived from source code and public documentation and **has not been tested on a physical device with live Apple/Google credentials**.

Evidence:

1. In `better-auth` 1.7.27, `idToken` sign-in (`POST /api/auth/sign-in/social` with `idToken`) performs offline signature verification only: `@better-auth/core`'s `social-providers/google.mjs` verifies against Google JWKS (`issuer: accounts.google.com`, `audience: options.clientId`, which accepts an array); `social-providers/apple.mjs` verifies against Apple JWKS (`issuer: https://appleid.apple.com`, `audience` from `options.audience`, `appBundleIdentifier`, or `clientId`). No secret is needed for verification.
2. An `idToken` obtained by the official app has `aud` set to the official bundle ID (Apple native sign-in) or the official Google iOS/Android client ID. Both are public identifiers, so a self-hosted service could configure them in `audience`/`clientId` and pass verification.
3. Doing so makes the `idToken` replayable across services: `better-auth`'s `idToken.nonce` is supplied by the client with the request (`sign-in.mjs` only compares the token's nonce to the request's nonce rather than pre-issuing and binding a server nonce). If a user points the official app at a malicious self-hosted server and uses native sign-in, that server can replay the captured `idToken` against the official service within `maxTokenAge` (1 hour for Apple) to sign in as that user—and vice versa. Accepting the same `aud` merges two services into one login trust domain, violating "accounts belong strictly to one service."
4. Native Apple sign-in in SIGO-45 (`POST /api/auth/apple/native-sign-in`) also exchanges the authorization code with Apple for a refresh token (`signInNatively` in `contexts/accounts/src/infrastructure/apple.ts`) using `client_id` = official bundle ID and a client secret signed by the official team private key, which self-hosters do not have. Self-hosted services therefore cannot complete native Apple sign-in anyway—yet a malicious server could still forward the raw `identityToken`, authorization code, and nonce directly to the official service within Apple's 5-minute single-use code window, so code exchange does not eliminate the replay risk in point 3.
5. Browser OAuth has its own form of this flaw (SIGO-1262). Authorization codes reach only the redirect URI registered for each OAuth client, but the app receives the finished session as `sigo://auth?cookie=<Set-Cookie>`, which does not name the Service that issued it. The requested Service chooses the page the system browser opens, so a malicious server can start sign-in on the official service there; the app would then store the official session under the malicious server's address and send it to that server.

Policy:

- The app hides native sign-in buttons on non-official services (already enforced via `isOfficial(service)` for native Apple) and hides GitHub/Google browser sign-in there too. `signIn` in `account-client.ts` refuses a non-official service, so the check does not depend on the screen. On a self-hosted service the phone signs in by scanning `Add phone` on a signed-in computer: that handoff is redeemed directly with the service named in the code and never passes through the browser.
- A self-hoster's own GitHub, Google, or Apple (Services ID) credentials serve sign-in on Web and Desktop. App Store Review Guideline 4.8 applies to the official app's built-in sign-in options (the official service always provides Apple).
- Supporting native one-tap on self-hosted services in the future would require server-issued, single-use, session-bound nonces accepted only by the issuing server. Until then, it remains disabled. Browser sign-in could return once the callback names its issuer, set by the issuing service, and the app compares it with the requested service.

## Docker deployment evaluation

Conclusion: **deferred**, keeping [ADR-0002](./adr/0002-accounts-and-relay-replace-invites.md)'s decision to revisit Docker later.

- The service is currently shaped around Workers primitives: the relay is one Durable Object per environment (WebSocket hibernation, `state.storage`), and accounts live in D1 (`drizzle-orm/d1`). Running in Node/containers requires either a DO substitute (per-environment actor + persistence + WebSocket handoff) and a D1 substitute (`better-sqlite3`/`libsql`), plus TLS, reverse proxy, process supervision, and backups.
- Two viable paths exist: running `workerd` (Cloudflare's open-source runtime supporting DOs and local SQLite persistence, also used by Miniflare) inside a container, or writing a Node adapter layer. `workerd` minimizes code changes, but Cloudflare documents that it is not a hardened multi-tenant sandbox and provides no edge network or DDoS protection, leaving TLS and exposure to the operator; a Node adapter commits to maintaining two runtimes long-term.
- Demand: Cloudflare's free tier covers individuals and small teams (Workers daily requests, D1, and SQLite DOs), and one-click deploy requires no server management. Docker is primarily needed for air-gapped or intranet deployments, where there is no current demand.
- Re-evaluation triggers: concrete intranet deployment demand, Cloudflare's free tier dropping SQLite DO coverage, or compliance requirements outside Cloudflare. At that point, evaluate a `workerd` container first, reusing the Miniflare test fixtures in `apps/server/test`.

## Verification status

- **Verified locally**. `tooling/tests/self-host.spec.ts` uses the packaged Worker and Wrangler's local D1 migrations. The fresh install covers the custom Service address, synthetic GitHub sign-in, `sigo login`, local core discovery, a second browser's device approval and terminal output, and Account deletion including the stored identity. The upgrade test keeps the Service origin, D1, and R2 across distinct packed Workers, then uses the original Account session and browser trust to reopen the linked Computer. The Durable Object storage configuration stays the same and the Relay reconnects. Preexisting Durable Object state was not inspected. `apps/self-host/test/self-host-pack.test.ts` checks the bundle configuration and deployment manifest. Wrangler dry-run and local startup cover the deploy entrypoint, discovery, and JWKS.
- **Mobile**: the service-switch entry and unreachable-official-service prompt were rendered on iOS Simulator; end-to-end sign-in and opening a terminal against a self-hosted service were not clicked through on simulator due to missing simulator interaction authorization, relying on the same flow verified in SIGO-43.
- **Not verified**: live Cloudflare button deployment, the `self-host` branch publish workflow, live GitHub/Google OAuth, physical devices, and physical-device verification of the native `idToken` analysis.

Run the browser tests against the packaged Worker with an isolated `herdr-core`:

```sh
pnpm build:e2e
SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts --project=web tooling/tests/self-host.spec.ts
```

The default run covers fresh installation without fetching a prior release. Set `SIGO_TEST_SELF_HOST_BASELINE` to the absolute path of a locally unpacked prior one-click release to opt in to the existing-install test. The upgrade requires different SHA-256 digests for the prior and candidate Worker entries and records both in its evidence. The tests package the current build by default. Set `SIGO_TEST_SELF_HOST_CANDIDATE` to an unpacked candidate archive to test that artifact directly.

## Existing Workspace upgrades

Before upgrading an installation with a pre-0038 Workspaces schema, stop traffic and drain sessions. The default deployment script blocks this upgrade. For an empty installation, verify there are no Workspace rows before applying the migrations manually. For populated installations, prepare the private operator and independent export first. Follow [the reviewed migration procedure](agents/workspace-operator.md#upgrading-existing-workspaces) under maintenance, applying D1 migrations with `npx wrangler d1 migrations apply DB --remote` and deploying with `npx wrangler deploy` only after verifying the export. Keep ingress closed through certification. Never use a pre-isolation Worker for rollback.

## Workspace recovery

**Protection unverified** is the status of the default bundle. The hosted response targets do not apply to a self-hosted Service. A local pack or sync smoke test cannot establish recovery readiness.

1. In an independently administered Cloudflare account or security boundary, provision private file, point, coverage, operator identity, audit and drill buckets. Configure separate writer, reader, deletion and approval roles. Verify that Service credentials cannot change a backup or a report.
2. Adapt the three private Worker configurations in `apps/server/wrangler.{files,backups,operator}.jsonc` to the combined Worker's D1, Durable Object namespaces and source buckets. Mirror the official Service's private bindings and environment variables in a custom deployment. Never reuse official resource names or expose operator HTTP routes. Install independent signing secrets and two-person identities per the [operator runbook](agents/workspace-operator.md).
3. Establish a verified baseline before access and a fresh export before migrations. Test five-minute captures, 10-minute alerts, 15-minute incident escalation, 30-day point retention, seven-day undo, and permanent deletion of all controlled copies within 24 hours. Apply 90-day retention locks only to sanitized audit and drill evidence.
4. Rehearse the same [remote drill profiles](agents/workspace-drills.md) in a dedicated synthetic installation. Supply your own capacity policy and private site integration. Require fresh evidence before promoting a build. Keep protection unverified whenever isolation, permissions, capture continuity, removal or remote client results cannot be established.
