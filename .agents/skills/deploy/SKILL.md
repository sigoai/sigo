---
name: deploy
description: Deploy the Sigo static Web workbench, API Worker, and Relay Worker to Cloudflare, run post-deploy verification, and execute rollbacks. Use when deploying or updating Web, `sigo-server`, or `sigo-relay`, configuring `SIGO_WEB_ORIGIN` / `SIGO_SERVICE_ORIGIN` / `SIGO_RELAY_ORIGIN`, setting better-auth / OAuth / APNs secrets, troubleshooting cross-network 401/403/404/426 errors, or checking deploy readiness. Covers Web, API, Relay, and the self-host bundle; Companion, desktop/mobile packaging, and core ops are outside this skill.
---

# Deploy — Web, API & Relay Rollout, Verification, and Rollback

Authoritative sources: [ADR-0040](../../../docs/adr/0040-separate-api-and-relay-origins.md), [README.md](../../../README.md), [docs/self-host.md](../../../docs/self-host.md), `apps/web`, `apps/server`, `apps/relay`, `apps/self-host`, `contexts/relay`, and `packages/relay-tunnel`. This skill covers deployment procedures, verification, and rollback.

## Hard Constraints

- **Never execute remote actions by default.** Only deploy or roll back remote resources when the operator explicitly asks in the current session; otherwise run local checks and report gaps.
- **Secrets belong to the operator.** Never generate-and-commit, read into logs/chat, or bundle secrets into build outputs. Keep secret files outside the repository with `chmod 600`.
- **Releases go through `.github/workflows/release.yml`** (staging, then production, with `/version` probes and rollback). This skill documents the configuration it relies on and the manual fallback; `ci.yml` calls it after `ci-ok` passes on a push to `main` (skipped for documentation-only pushes or when the repository variable `RELEASE_PAUSED` is `true`).
- **External services cannot be proven locally.** Report unexecuted remote checks explicitly as unverified with missing prerequisites and next steps per [docs/agents/acceptance.md](../../../docs/agents/acceptance.md).

## Architecture & Config Map

The official Service has three Workers on three origins (ADR-0040). Each `wrangler.jsonc` has a top-level local/test config with no routes, plus `env.production` and `env.staging` blocks that repeat every binding (Wrangler environments do not inherit bindings or vars) and carry the custom domain and plaintext origins. Always deploy with `--env production` or `--env staging`.

| Role  | Package / directory                | Production                      | Staging                                         | Owns                                                                                                                                                                                                                                                    |
| ----- | ---------------------------------- | ------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web   | `@sigo/web`, `apps/web`            | `sigo-web` on `sigo.sh`         | `sigo-web-staging` on `staging.sigo.sh`         | Static workbench only (`apps/web/dist`, SPA fallback, `/version.json`)                                                                                                                                                                                  |
| API   | `@sigo/server`, `apps/server`      | `sigo-server` on `api.sigo.sh`  | `sigo-server-staging` on `api.staging.sigo.sh`  | Service identity and JWT issuer; `/.well-known/sigo`, `/api/auth/*`, sign-in/handoff, device codes, Environment links, BootstrapGrants, Cloud, webhooks and mailboxes, OAuth callback redirector, push gateway, Live Activities, cron sweep, `/version` |
| Relay | `@sigo/relay-worker`, `apps/relay` | `sigo-relay` on `relay.sigo.sh` | `sigo-relay-staging` on `relay.staging.sigo.sh` | `/v1/environments/:id/{companion,browser,tunnel/:id}` WebSockets, Live Preview proxy, `EnvironmentRelay` DOs, private `RelayControl` entrypoint, `/version`; 404 for everything else                                                                    |

| Surface        | Facts                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web            | Vite static build producing `apps/web/dist` (`index.html` + `assets/*`, including `ghostty-vt-*.wasm`, and `version.json` from `SIGO_RELEASE_SHA`). Optional build-time `VITE_SIGO_OFFICIAL_SERVICE` sets the default service (the API origin); `?service=<origin>` lets one build target any Sigo service                                                                                |
| Routing        | Path routing ([ADR-0011](../../../docs/adr/0011-web-on-tanstack-start-spa.md)): `/` (`My computers`), `/login`, `/device?user_code=`, `/computers/$environmentId`, `/computers/$environmentId/terminals/$coreId/$terminalId`. Unknown paths fall back to `index.html`                                                                                                                     |
| Discovery      | `GET <api>/.well-known/sigo` (metadata version 2) carries `relay`; clients build every WebSocket and Live Preview URL from it and every HTTP call from the API origin                                                                                                                                                                                                                     |
| Cross-Worker   | Only private RPC: `sigo-server` binds `RELAY_CONTROL` → `sigo-relay#RelayControl` (statuses, link disconnects, webhook mailbox). Relay reads link ownership and the API's public signing keys from D1 and binds nothing on the API, so **Relay deploys first** and the API second                                                                                                         |
| D1             | Binding `DB` on both Workers → `sigo` (production) / `sigo-staging` (staging); `database_id` omitted. `apps/server` owns the schema and Drizzle migrations in `apps/server/migrations`; Relay only reads                                                                                                                                                                                  |
| R2             | `CLOUD_STORAGE` on `sigo-server` → `sigo-cloud` / `sigo-cloud-staging`                                                                                                                                                                                                                                                                                                                    |
| Durable Object | `sigo-relay`: `ENVIRONMENT_RELAY` → `EnvironmentRelay`, tags `v1` → `v2` (the tags production already applied). `sigo-server`: `CLOUD_ENVIRONMENT` → `CloudEnvironmentDO`, tag `v1`. DO migrations are forward-only; add a new tag for every class change                                                                                                                                 |
| Plain vars     | In each `env.<name>` block. API: `SIGO_WEB_ORIGIN`, `SIGO_SERVICE_ORIGIN` (its own origin, JWT/grant `iss`), `SIGO_RELAY_ORIGIN` (advertised in discovery). Relay: `SIGO_WEB_ORIGIN` (browser WebSocket `Origin` gate) and `SIGO_SERVICE_ORIGIN` (expected JWT issuer). Both read `SIGO_RELEASE_SHA` / `SIGO_RELEASE` (default `dev`) for `/version`, passed with `--var` at release time |
| API secrets    | `BETTER_AUTH_SECRET`, optional GitHub/Google/Apple OAuth credentials, optional `EXPO_ACCESS_TOKEN`, `SIGO_CLOUD_ADMIN_SECRET`, and optional APNs Live Activity keys (`APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`; `APNS_BUNDLE_ID` defaults to `sh.sigo.app`). Cron trigger (`*/5 * * * *`) on `sigo-server` handles Live Activity expiry. Relay needs no secrets                   |
| Built-in caps  | `SIGO_ENVIRONMENT_QUOTA` (default 3 computers/account), `MAX_TUNNELS` (64/environment), per-IP rate limits via `cf-connecting-ip` (grant 20/min, environments 120/min, push gateway 600/min)                                                                                                                                                                                              |
| Self-host      | `apps/self-host` composes both handlers in one Worker with no service bindings and no envs or domains; discovery `relay` equals its own origin. See [Self-Host Bundle Verification](#self-host-bundle-verification)                                                                                                                                                                       |

If `BETTER_AUTH_SECRET` or either origin is missing on the API, `readAccountServiceConfig` fails closed: account routes and grant issuance return 404. If Relay lacks `SIGO_SERVICE_ORIGIN`, browser tunnels return 401.

## CI Infrastructure (ADR-0041)

These are set by hand once; nothing in the repository creates them.

- **Release switch**: repository variable `RELEASE_PAUSED` (`gh variable set RELEASE_PAUSED --body true`, delete it to resume). CI still runs; only the `release` job is skipped.
- **turbo remote cache**: Worker `sigo-turbo-cache` (`apps/turbo-cache`, `pnpm --filter @sigo/turbo-cache run deploy`) on `turbo-cache.sigo.sh`, R2 bucket `sigo-turbo-cache` with a 30-day object lifecycle rule (`wrangler r2 bucket lifecycle add sigo-turbo-cache expire-30d --expire-days 30`). Worker secrets `TURBO_WRITE_TOKENS` (CI) and optional `TURBO_READ_TOKENS` (local machines) are comma-separated lists; the GitHub Actions secret `TURBO_TOKEN` must be one of the write tokens.
- **Rotating the cache token**: the operator generates the new token, appends it to `TURBO_WRITE_TOKENS` (`wrangler secret put TURBO_WRITE_TOKENS` in `apps/turbo-cache`), updates the `TURBO_TOKEN` Actions secret, waits for one green run, then removes the old token from the list. Never print token values into logs or chat. Without `TURBO_TOKEN` (for example on fork PRs) CI builds without the remote cache.

## Local Pre-Checks (Run First)

```sh
node --version                          # major version must match .nvmrc
pnpm install --frozen-lockfile
pnpm build                              # full workspace build is required before building web or relay
git status --porcelain                  # confirm you are deploying committed code
pnpm exec playwright install chromium   # first time only
pnpm check
```

Full `pnpm build` is mandatory because `apps/web`, `apps/server`, and `apps/relay` import compiled `dist` exports from `contexts/*` and `packages/*`.

## Deploying Web

1. Build and verify outputs:

   ```sh
   pnpm build
   test -f apps/web/dist/index.html
   ls apps/web/dist/assets/*.wasm
   grep -o '/assets/[^"]*' apps/web/dist/index.html | head
   ```

2. Hosting requirements:
   - **HTTPS origin** (required for `crypto.subtle`, IndexedDB device keys, and terminal Wasm).
   - **Separate origin from the API and Relay Workers** ([ADR-0040](../../../docs/adr/0040-separate-api-and-relay-origins.md)): never serve frontend assets from either Worker origin.
   - **SPA fallback**: rewrite non-file routes (`/login`, `/device`, `/computers/...`) to `index.html`, while serving `/assets/*.js` and `/assets/*.wasm` directly.
   - **Headers**: `Referrer-Policy: no-referrer` and CSP in `apps/web/public/_headers` (`script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`; `connect-src` stays open so users can point at self-hosted services).

3. Deploying to Cloudflare Workers Static Assets (`apps/web/wrangler.jsonc`):

   ```sh
   SIGO_RELEASE_SHA=$(git rev-parse HEAD) VITE_SIGO_OFFICIAL_SERVICE=https://api.sigo.sh pnpm --filter @sigo/web build
   cd apps/web && pnpm exec wrangler deploy --env production
   ```

   Never place secrets or `.env*` files inside `public/` or `dist/`.

## Deploying Relay and API (manual fallback)

Prerequisites: Cloudflare account authenticated via interactive `wrangler login`, operator-managed API secrets stored outside the repository, and optional OAuth/APNs secrets. Origins and domains come from `env.<name>` in each `wrangler.jsonc`; do not pass `--domain` or origin `--var`s.

1. Prepare an external JSON secrets file for the API (`chmod 600`, e.g., `~/.sigo-secrets/api-secrets.json`):

   ```json
   {
     "BETTER_AUTH_SECRET": "...",
     "GITHUB_CLIENT_ID": "...",
     "GITHUB_CLIENT_SECRET": "...",
     "GOOGLE_CLIENT_ID": "...",
     "GOOGLE_CLIENT_SECRET": "...",
     "APPLE_CLIENT_ID": "...",
     "APPLE_APP_BUNDLE_IDENTIFIER": "...",
     "APPLE_TEAM_ID": "...",
     "APPLE_KEY_ID": "...",
     "APPLE_PRIVATE_KEY": "<AuthKey_<KEYID>.p8 contents with \\n newlines>"
   }
   ```

   Generate a 32-byte `BETTER_AUTH_SECRET` locally without pasting it into chat or logs:

   ```sh
   node -p "require('node:crypto').randomBytes(32).toString('base64url')"
   ```

   Rotating `BETTER_AUTH_SECRET` invalidates existing sessions, `signing_keys` (clear that table on rotation), issued grants/JWTs, and encrypted OAuth refresh tokens in `account_identities`.

   **Sign in with Apple notes**: All five `APPLE_*` secrets must be present for Apple sign-in to appear in `/.well-known/sigo`. Client secrets are minted on demand as short-lived ES256 JWTs from `.p8`, so no 6-month client-secret rotation is needed; when rotating `.p8`, replace `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` in the same deploy before revoking the old key.

2. Apply additive D1 migrations first (forward-only; split destructive drops across two releases). The first deploy of an environment auto-provisions the D1 database and R2 bucket by name:

   ```sh
   cd apps/server && pnpm exec wrangler d1 migrations apply DB --remote --env production
   ```

3. Deploy Relay, then the API, from a built workspace (`ENV` is `production` or `staging`):

   ```sh
   SHA=$(git rev-parse HEAD)
   (cd apps/relay && pnpm exec wrangler deploy --env "$ENV" --var SIGO_RELEASE_SHA:"$SHA")
   (cd apps/server && pnpm exec wrangler deploy --env "$ENV" --var SIGO_RELEASE_SHA:"$SHA" \
     --secrets-file ~/.sigo-secrets/api-secrets.json)
   ```

   - `--secrets-file` merges/overwrites named secrets without deleting unlisted secrets.
   - Verify `Current Version ID` and the bindings in the output without printing secret values.
   - The existing production `sigo-relay` already applied DO tags `v1`/`v2`, so its `EnvironmentRelay` namespace is preserved; `CloudEnvironmentDO` is created fresh on `sigo-server`.

## Local Verifiable Checks

```sh
pnpm build
for app in web server relay; do for env in production staging; do
  (cd apps/$app && pnpm exec wrangler deploy --env $env --dry-run --outdir "$(mktemp -d)")
done; done
pnpm exec vitest run --project server --project relay --project self-host
pnpm exec playwright test --config tooling/tests/playwright.config.ts bootstrap-grant.spec.ts environment-relay.spec.ts
pnpm check
```

Note that `wrangler deploy --dry-run` validates bindings without checking remote secrets, service-binding targets, or applying migrations.

Expected HTTP boundary matrix (verified locally in `apps/server/test/bootstrap-grant.test.ts` and `apps/relay/test/relay.test.ts`):

| Request                                                             | Expected                                   |
| ------------------------------------------------------------------- | ------------------------------------------ |
| `POST $API/v1/account/environments/<uuid>/grant` (no Bearer)        | 401 `session_required`                     |
| Same request with another account's Bearer                          | 404 `unknown_environment`                  |
| `OPTIONS` same path (`Origin: $WEB`)                                | 204 + ACAO allowing POST and Authorization |
| `OPTIONS` same path (`Origin: https://evil.example`)                | 403                                        |
| `GET $API/v1/environments` (removed legacy route)                   | 404                                        |
| `GET $API/v1/environments/<uuid>/browser`                           | 404 (Relay paths are not on the API)       |
| `GET $RELAY/v1/environments/<uuid>/browser` (non-WebSocket upgrade) | 426                                        |
| `GET $RELAY/.well-known/sigo` or any Account path                   | 404                                        |

## Post-Deploy Verification (Remote, Operator-Authorized)

Web:

```sh
W=https://<web-domain>
curl -sS -m 20 -o /dev/null -w "root=%{http_code}\n" "$W/"
curl -sS -m 20 -D - -o /dev/null "$W/" | grep -i referrer-policy
asset=$(curl -sS -m 20 "$W/" | grep -o '/assets/[^"]*\.js' | head -1)
curl -sS -m 20 -o /dev/null -w "asset=%{http_code} type=%{content_type}\n" "$W$asset"
```

API and Relay:

```sh
A=https://api.sigo.sh R=https://relay.sigo.sh
curl -sS -m 20 "$W/version.json" "$A/version" "$R/version"   # all report the released sha
curl -sS -m 20 "$A/.well-known/sigo"                          # "relay" must equal $R
curl -sS -m 20 -o /dev/null -w "grant=%{http_code}\n" -X POST "$A/v1/account/environments/00000000-0000-4000-8000-000000000000/grant"
curl -sS -m 20 -o /dev/null -w "relay-account=%{http_code}\n" "$R/.well-known/sigo"   # 404
```

Then verify end-to-end: link Companion via `sigo login`, start Companion, sign in at `$W/?service=$A`, open the computer from `My computers`, confirm terminal Wasm renders without CSP/CORS errors, verify reconnect after relay restart, and confirm revocation blocks access.

Common errors:

- Companion upgrade 404 → environment not linked (`sigo login`); 409 → environment key mismatch (state dir recreated); 1008 → challenge signature mismatch.
- Browser 403 → Relay `SIGO_WEB_ORIGIN` mismatch; 401 → invalid/missing account JWT or Relay `SIGO_SERVICE_ORIGIN` differs from the API origin; 503 on grant → Companion cannot fetch `$A/.well-known/sigo` JWKS or clock skew exceeds 30s.
- Clients connecting WebSockets to the API origin get 404: they must use `relay` from discovery.

## Rollback

- **Web**: rebuild from the previous commit (`pnpm install --frozen-lockfile && pnpm build`) and re-upload `apps/web/dist`, or use your hosting platform's version rollback. Same-origin rollback preserves IndexedDB device keys and account sessions as long as the protocol is compatible.
- **API and Relay** (each rolls back independently; roll back the API before Relay when undoing both):

  ```sh
  cd apps/server   # or apps/relay
  pnpm exec wrangler deployments list --env production
  pnpm exec wrangler versions list --env production
  pnpm exec wrangler rollback <version-id> --env production -m "Rollback reason"
  ```

  Rollback switches the Worker version only; it does **not** undo D1 or DO migrations or revert secrets. Confirm the target version is compatible with the current D1/DO schema, then rerun the curl checks above.

## Self-Host Bundle Verification

Verify the standalone Cloudflare self-host bundle (`docs/self-host.md`):

```sh
pnpm turbo run build --filter @sigo/self-host
OUT=$(mktemp -d)/self-host
pnpm --filter @sigo/self-host pack:self-host "$OUT"
(cd "$OUT" && "$OLDPWD/apps/self-host/node_modules/.bin/wrangler" deploy --dry-run --outdir "$(mktemp -d)")
pnpm exec vitest run --project self-host
```

## Completion Criteria

- Local build, Wrangler dry-runs for every Worker and environment, relay Playwright specs, and `pnpm check` are all green (explicitly distinguishing fixture vs. real-core coverage).
- If remote deployment was authorized, record each Worker's `Current Version ID`, the `/version` probes, curl matrix results, and browser E2E results.
- List every unverified remote step explicitly.
