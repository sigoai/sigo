---
status: accepted
---

# Web on TanStack Start SPA Mode with Protocol-Hosted Desktop Assets

> Revised in three places by [ADR-0014](./0014-one-environment-service-per-computer.md): Desktop's protocol handler no longer implements workbench endpoints itself and instead forwards `/api/…` verbatim to Companion; router context replaces the single `shell` (`desktop | browser`) dimension with two orthogonal dimensions (local environment connection vs. native Host); and `/api/computers/$environmentId/*` was removed because the protocol serves only the local computer while remote computers open over the relay from the renderer. All other items remain in effect.

Web originally used hand-rolled routing on Vite + React with every screen mounted at `/` via query strings and shell constants read from `location` at module load time. To gain typed file-based routing and a standard SPA shell build setup, we migrated in one step to [TanStack Start](https://tanstack.com/start/latest) and re-implemented Electron asset hosting following Electron best practices, with no compatibility layer or legacy URLs retained.

## Decision

- **SPA mode only (`spa.enabled`)**: the build outputs a purely static client bundle with the SPA shell in `index.html`. No runtime SSR, no server functions, no server routes, and no Start server artifact deployed (Start may prerender the static shell in Node at build time).
- **One build artifact for both shells**: the static Web site, Desktop, and `tooling/tests` fixtures all consume the same `apps/web/dist` via `@sigo/web/assets` rather than separate per-shell builds.
- **Path-based routing**: file routes live under `src/routes/` with `autoCodeSplitting` enabled and `routeTree.gen.ts` committed to git. All search params are validated via Zod `validateSearch`, with `service` validated at the root route and preserved across links via `retainSearchParams`. Computers and terminals use path segments (`/computers/$environmentId/...`); the local desktop environment uses its real `environmentId` with no special `local` segment. Device-code confirmation lives at `/device`, matching better-auth's verification URI.
- **Router context carries shell and data dependencies**: `createRootRouteWithContext` injects shell/host context and `QueryClient`. Auth and shell guards run in `beforeLoad` with `redirect`, data prefetching runs in `loader` via `ensureQueryData`, and components read via `useSuspenseQuery`. Long-lived streams (terminal streams, relay tunnels) remain in components or headless hooks rather than loaders. Components never read module-level shell constants or `location`.
- **Directory layout**: `src/router.tsx` creates the router, `src/routes/` holds route definitions only, feature screens and logic live in `src/features/<domain>/`, and `src/ui/` stays unchanged.
- **Desktop protocol hosting**: `protocol.handle` serves static assets directly from the web `dist` directory (with path-traversal guards) and falls back to `index.html` for missing non-`/api/` GETs, allowing browser history in both shells. (Originally the handler also served workbench APIs directly; under ADR-0014 it forwards `/api/…` to Companion.)
- **`/api/` is the sole reserved prefix**: all non-page protocol paths live under `/api/`, and the route tree may never claim `/api/`.

## Why no SSR or server functions

[ADR-0002](./0002-accounts-and-relay-replace-invites.md) requires hosting the Web site separately from the Relay Worker so the Worker never serves frontend code—preventing a compromised relay from swapping scripts that hold device keys. Running SSR or server functions inside the Worker would violate that boundary, while running a second server adds another attack surface and trust model. Sigo has no SEO requirements and fetches data via Bearer auth over the account service and relay, so SSR offers no benefit.

## Considered options

- **TanStack Router alone**: provides typed routing, but lacks Start's integrated Vite plugin, directory conventions, and SPA shell build setup; Start's SPA mode carries zero runtime overhead.
- **Hash history or `file://` in Desktop**: a standard, secure custom protocol supports browser history cleanly, whereas `file://` has overly permissive origin rules and violates Electron security guidance.

## Consequences

- React Compiler continues to run via Oxc in `@vitejs/plugin-react` ([ADR-0005](./0005-oxc-toolchain.md)), placed after `tanstackStart()` in the Vite plugin list.
- Test fixtures hosting `apps/web/dist`, acceptance skills (`verify-web`, `verify-desktop`, `e2e`), and `README.md` URLs must stay aligned with the path routes.
