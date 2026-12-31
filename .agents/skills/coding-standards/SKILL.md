---
name: coding-standards
description: Sigo's strict TypeScript, React, repository layout, and cross-package architecture standards. Read before writing or modifying `.ts`/`.tsx` files - especially when placing code across `apps/`/`contexts/`/`packages/`/`tooling/`, creating or splitting components, extracting hooks, writing `useEffect`/`useState`, using React Query or Zod validation, adding package entrypoints, using `/contract`/`/server`/`/client`/`/headless`, writing Desktop NSH TSX or `sigo-native` code, enforcing layer boundaries, handling errors, or adding tests. Pure doc/config edits may skip; pure styling edits only need the "Design-First UI" section.
---

# Sigo Coding Standards

Read [AGENTS.md](../../../AGENTS.md), [GLOSSARY.md](../../../GLOSSARY.md), and [docs/domain-model.md](../../../docs/domain-model.md) first. Follow `GLOSSARY.md` for terminology and `domain-model.md` for state ownership. This skill covers code constraints.

## Quality Gates

Run at least the following before finishing code changes:

```sh
pnpm format         # oxfmt and cargo fmt in-place formatting
pnpm lint
pnpm types:check
pnpm check:affected # fast iterative gate for affected packages
pnpm check          # full local gate (excludes Playwright); run affected Playwright specs for UI/protocol changes
```

`pnpm lint` runs type-aware `oxlint` (`.oxlintrc.json`) with `--deny-warnings`, covering `correctness`, `suspicious`, `perf`, native `typescript`/`react`/`import`/`unicorn`/`oxc`/`node`/`vitest` plugins, `jsx-a11y` on web, React Compiler rules via `react-hooks-js`, and custom JS rules: `sigo/boundaries`, `sigo/disable-reason`, `sigo/english-comments` (no CJK characters or CJK/full-width punctuation in code comments—always write English comments with ASCII punctuation even when conversing in Chinese), `sigo/shell-visual-literal` (no literal colors or hardcoded font sizes in web/mobile/desktop shell code outside `src/ui/`; no raw `px` values in web), `sigo/ui-copy`, `sigo/no-test-doubles` (production code under `apps/`, `contexts/`, and `packages/` never imports scripted models such as `@sigo/*/testing` entries or the Pi faux provider, nor names test-only switches; ADR-0057), `sigo/terminology` (names retired by ADR-0056: `Project`/`Pages` UI copy, `/v1/spaces`, `space` D1 names and identifiers in Workspace code, `workspace` identifiers outside Workspace code; allowlists in `tooling/terminology-rule.mjs`, D1 migrations checked by `pnpm terms:check`), `sigo/web-text-size` (Web text sizes come from tokens, design decision 0217; stylesheets are checked by `tooling/tests/web-text-size.test.mjs`), and design-decision rules (`sigo/blue-in-progress-only`, `sigo/no-unread-dot`, `sigo/no-dim-unfocused-pane`, `sigo/no-emoji-icon`). Custom rule unit tests live in `tooling/tests/boundaries.test.mjs`, `tooling/tests/design-decision-rules.test.mjs`, and `tooling/tests/terminology.test.mjs`. Disable comments must follow `// oxlint-disable-next-line <rule> -- <reason>`; missing reasons or unused disables fail lint.

When touching user flows or terminal protocols, run the relevant Playwright specs; for real-core tests, use an isolated core per [acceptance.md](../../../docs/agents/acceptance.md):

```sh
SIGO_TEST_HC="$(command -v hc)" pnpm test
```

Default runs use protocol fixtures and skip real-core tests; always distinguish "fixture passed" vs. "real core passed" in verification summaries.

## Strict TypeScript

- Inherit `tooling/typescript-config/base.json`. `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters`, and `verbatimModuleSyntax` are all enabled—never bypass with `// @ts-ignore` or relaxed compiler options.
- Narrow external data from `unknown` using Zod schemas. Do not cast `JSON.parse`, `fetch().json()`, database rows, or `postMessage` payloads directly with `as SomeType`. Reserve `as const` for literal types.
- Under `exactOptionalPropertyTypes`, never assign `undefined` to optional properties; spread conditionally: `...(signal && { signal })`.
- Under `noUncheckedIndexedAccess`, guard indexed array/map lookups before use.
- Under `verbatimModuleSyntax`, use `import type` for type-only imports and `{ type X }` for mixed imports.
- Across the entire repository (including `apps/mobile`), always write explicit `.ts`/`.tsx` extensions on relative imports (never `.js` or extensionless; write `./dir/index.ts` for directory entrypoints).
- Use erasable TypeScript syntax only (`erasableSyntaxOnly`): no `enum`, `namespace`, constructor parameter properties, or `import x = require()`. Use `as const` objects with union types instead of `enum`.
- Prefer named exports everywhere. Use default exports only where required by frameworks (Cloudflare Worker entries `apps/{server,relay,self-host,turbo-cache}/src/index.ts`, `vite.config.ts`, `tooling/tests/playwright.config.ts`).
- Derive TypeScript types from Zod schemas (`type X = z.infer<typeof xSchema>`) instead of duplicating shapes.

## External Input Validation

- Validate all external inputs: HTTP bodies, query strings, response JSON, streamed events, environment variables, `localStorage`/IndexedDB reads, and core wire messages.
- Define wire schemas in the owning context's `/contract` module and parse with `safeParse` at boundaries.
- Map invalid inputs at server boundaries to stable error codes and HTTP statuses (`invalid_request`, `session_required`, `invalid_proof`) without leaking Zod internals or stack traces.
- Parse streamed events line by line with per-event size limits; fail closed on truncation or overflow instead of skipping.
- Preserve unknown fields on shared documents (`z.looseObject`) so newer clients' data is not dropped (see `contexts/layout/src/contract.ts`).
- Validate server responses on the client as well; trust boundaries still apply to our own servers.

## Layering & React-Free Code

Four top-level zones. This list is the single owner of the repository layout; `CONTRIBUTING.md` and other docs link here instead of copying it:

- `apps/` - runnable applications: `web` (account pages, Web surfaces, and settings), `desktop` (native macOS NSH app with the `sigo-native` Rust extension), `mobile` (Expo), `server` (API Worker), `relay` (Relay Worker), `self-host` (combined self-host Worker), `explainer-public` (public Explainer pages), and `turbo-cache` (CI turbo remote cache Worker).
- `crates/` - Rust workspace: the `sigo` CLI and Host daemon (`sigo-daemon`, `sigo-host-core`), `herdr-core` clients, and native domain crates ([ADR-0072](../../../docs/adr/0072-rust-host-daemon-and-sigo-cli.md), [ADR-0080](../../../docs/adr/0080-rust-workspace-governance-and-harness.md)).
- `contexts/` - domain contexts holding domain constraints, contracts, and projections.
- `packages/` - React-free shared libraries (`design-tokens`, `keymap`, `commands`, `state`, `sync-client`, `terminal-engine`, `desktop-bridge`, etc.).
- `tooling/` - quality gates (`tooling/check/`), custom lint rules, design harness, test configurations, and maintainer-only ticket tooling (`tooling/ticket/`).

- Keep context `domain/`, `application/`, and `infrastructure/` layers and all `packages/` React-free: no imports from `react`, `react-dom`, `react-native`, `@types/react*`, or `@tanstack/react-query`, and no JSX or hooks (`sigo/boundaries` enforces this).
- Put I/O in `infrastructure/`, domain rules in `domain/`, and cross-object orchestration in `application/`.
- Keep React rendering inside Web and Mobile client shells (`apps/web/src`, `apps/mobile/src`). Desktop (`apps/desktop`) is a native macOS NSH + Rust (`sigo-native`) application with no Electron or React; follow "Desktop on NSH" below.
- Web three-layer structure ([ADR-0011](../../../docs/adr/0011-web-on-tanstack-start-spa.md)): `src/routes/` holds route definitions only; domain views and logic live under `src/features/<domain>/`; `src/ui/` is the shared UI component library. Navigate via TanStack Router (`Link`, `navigate`, `redirect`); avoid direct `window.location`/`history` access outside `features/account/page-location.ts`. Talk to the Desktop host only through `@sigo/desktop-bridge` (see `apps/web/src/features/desktop-host/`), not module-level `window`.
- Hooks shared by multiple clients go in `contexts/<name>/src/headless/` and must be declared in `package.json` `exports`. Single-client hooks stay in that app shell.
- React-free modules must not import from `src/headless/`.

## `/contract`, `/client`, and `/server`

- `/contract`: wire shapes, Zod schemas, pure functions, and types only—no Node/Worker APIs, I/O, React, or mutable singletons. Safe for client import.
- `/server`: non-rendering runtime services (Node or Worker APIs allowed, still React-free). Forbidden in `apps/web` and `apps/mobile`; allowed in the Workers (`apps/server`, `apps/relay`, `apps/self-host`) and `tooling/`.
- `/client`: React-free device-side flows using cross-runtime Web APIs (`fetch`, `WebSocket`, WebCrypto), with platform-specific storage/signing injected via ports. Allowed in Web, Mobile, and Workers (`@sigo/access/client`, `@sigo/accounts/client`, `@sigo/relay/client`). Consolidate duplicated client protocol flows here.
- Import across packages only through declared `package.json` `exports`; never reach into `@sigo/*/src/...` or climb relative paths across packages.
- When adding wire fields or commands, update schema, server parsing, client calls, and tests together.

## Design-First UI

For any UI change (including pure styling), follow three steps:

1. **Check the manifest**: Look up the affected board and states in [docs/design/README.md](../../../docs/design/README.md) and `docs/design/manifest.json`. If no board exists, follow `docs/design/principles.md`, `docs/design/decisions/`, and existing UI components.
2. **Inspect PNG, spec, and source**:
   - **PNG for visual feel**: run `pnpm design:render <Board>` and inspect `docs/design/export/<Board>/<state>.<theme>.png` (untracked build output).
   - **`spec.md` for completeness**: check `docs/design/export/<Board>.spec.md` for state axes, copy, shared components, and tokens.
   - **`.dc.html` source for exact values**: inspect `docs/design/<Board>.dc.html` and imported shared boards for exact spacing, typography, radii, token names, and state branches. If PNG and source disagree, trust the source and report the renderer discrepancy.
3. **Route through tokens and UI components**: Implement visual values via `packages/design-tokens` and `apps/{web,mobile,desktop}/src/ui`. Fix token/component mismatches at the source via `design-system` instead of overriding locally in shell code. Register intentional board differences as explicit exceptions in `docs/design/manifest.json`.

Four machine-checked design decisions are enforced by `oxlint` (`tooling/design-decision-rules.mjs`): blue `status-active*` only through status mapping helpers (0008), unread uses bold weight only without unread dots/badges (0009), SVG icons only with no UI emoji or `✓`/`✕` glyphs (0019), and no opacity dimming on unfocused panes (0023).

Run `design-review` before delivering UI changes.

## Motion

Follow [ADR-0010](../../../docs/adr/0010-motion-system.md):

- Use CSS transitions/animations for hover, color, spinners, and skeletons; keep Radix/sonner/vaul CSS transitions as-is; use `motion` for mount/unmount presence, `layout`/`layoutId`, and interruptible movement; on Mobile, use Reanimated with presets from `ui/foundation/motionTokens.ts`.
- On Web, import `m`, `AnimatePresence`, hooks, and presets exclusively from `apps/web/src/ui/motion/index.ts` (enforced by `sigo/motion` and `LazyMotion strict`).
- Never hardcode duration/easing/spring literals in `transition`; extend `@sigo/design-tokens` or `presets.ts` instead. Keep motion displacements subtle.
- `MotionProvider` enforces `reducedMotion="user"`; only read `useReducedMotion` when motion conveys semantic information.
- Vitest skips animations globally; Playwright runs with `reducedMotion: "reduce"` by default (override with `page.emulateMedia({ reducedMotion: "no-preference" })` only when testing animation itself).

## React & React Compiler

- React Compiler is enabled on both Web (`apps/web/vite.config.ts`) and Mobile (`apps/mobile/app.json`).
- Do not add manual `useMemo`, `useCallback`, or `React.memo` by default; only add them with profiling proof and a comment explaining why the compiler cannot cover it.
- Keep components and hooks compiler-friendly (pure render, no prop/state mutation, move `try/finally` and `for await` async orchestration out of component bodies into module helpers where practical without dropping necessary cleanup).
- Use `useEffect` strictly for synchronizing external systems; compute derived values during render and run user actions in event handlers.
- Clean up every effect (`AbortController`, `clearTimeout`, `removeEventListener`, `observer.disconnect()`, terminal `dispose()`) and check `signal.aborted` after `await` before setting state.
- Use React Query (`useQuery`/`useMutation`) for server state with environment/core/view keys; keep `useState` for local UI drafts and toggles. When forwarding a query's loading gate to a child view, pass its error and retry state alongside loading so fetch failures never trap the screen in an infinite skeleton.
- Never auto-replay ambiguous-outcome writes (terminal input, layout edits); surface unconfirmed state so the user can inspect and decide.
- Ensure keyboard and screen-reader accessibility: explicit labels, `aria-*`, `type="button"` on non-submit buttons, focus management, and preserving CJK IME composition state without triggering unintended takeover.

## Desktop on NSH

Desktop (`apps/desktop`, `apps/desktop/ext/sigo-native`) is built on NSH ([ADR-0087](../../../docs/adr/0087-native-desktop-workbench-on-nsh.md)). Load the vendored `nsh` skill ([.agents/skills/nsh/SKILL.md](../nsh/SKILL.md)) for NSH APIs, reactivity, elements, nshm crates and `nsh test`. It is upstream `longbridge/nsh` at the pinned `NSH_VERSION`; never edit it (`pnpm skills:sync-nsh` re-vendors it after an NSH bump). Where it and this section disagree, this section and ADR-0087 win:

- **API truth is the pinned version**: check `apps/desktop/types/nsh/*.d.ts` and the NSH 0.10.x crate sources from `cargo metadata`. `nsh.dev` follows the latest release and is a pointer, not the contract.
- **QuickJS draws the shell only**: tab bar, sidebar, pane chrome, Chat view, Settings, dialogs, Command palette and Web surface placement. Terminal bytes, the daemon protocol and domain state stay in the Rust client crates (`crates/`), exposed through `sigo-native`; TSX imports only the pure `@sigo/keymap`, `@sigo/commands` and `@sigo/design-tokens` packages.
- **No per-frame JS and no notification noise**: never use `global::<T>()` or `Signal::update` for view models, even where the `nsh` skill shows them. Publish `PartialEq` slices from `sigo-shell-client` through `signal.set`, `computed` or `Memo`, omit always-changing fields, and coalesce terminal-derived values in Rust. Divider drags, resizes and transitions run natively.
- **Sigo native components replace NSH ones**: terminals are `sigo.pane` (not `gpuView`), split handles are `sigo.divider`, Web content is `sigo.webview` (not NSH `<WebView>`). A platform need becomes a component in `sigo-native`.
- **Design comes from Sigo boards**: ignore the `nsh` skill's `nsh-design-guides`, `DESIGN.md` and motion-inventory steps. Use "Design-First UI" above, `apps/desktop/theme.json` from `@sigo/design-tokens`, and the `apps/desktop/src/ui/` layer and rules in [apps/desktop/src/ui/README.md](../../../apps/desktop/src/ui/README.md).
- **NSH defects go upstream**: reproduce without Sigo code, then report or contribute to `longbridge/nsh`; never patch NSH locally.
- **Verify** with `pnpm --filter @sigo/desktop test:nsh`, `cargo test -p sigo-native`, and `verify-desktop` for native behavior.

## Client State

Follow [ADR-0042](../../../docs/adr/0042-client-state-management.md).

- Define stores with `@sigo/state`. Use explicit selectors through `@sigo/state/react` and keyed subscriptions for high-frequency entity projections. Register only device-wide preferences and dispose of scoped resources with their owner.
- Use `createPersistedStore` for synchronous, Zod-validated preferences and document every persisted key in the storage data dictionary. Keep credentials and cryptographic keys in secure platform storage.
- Use `createSigoQueryClient` in application roots and `createTestQueryClient` in tests. Keep HTTP cache data in Query. Use the Service, Environment, and host key helpers and register related cleanup with the relevant scope.
- Keep the client state stack out of contracts, server code, and Workers. Keep React bindings in headless modules or client shells.

## Error Handling

- Model expected domain failures with typed errors or discriminated unions (`TerminalUnavailable`, `CoreRpcError`, `"conflict" | "unavailable"`), never by string-matching error messages.
- Handle `catch` values as `unknown` and narrow with `instanceof`. Only catch errors you actually handle.
- Only use empty `catch {}` for non-fatal cleanup/cancellation/optional probes with an inline comment explaining why.
- Return stable error codes at HTTP boundaries and never log or display tokens, grants, device keys, or internal core paths.
- Fail closed on security boundaries (signature, proof, origin, session).
- Guard concurrent writes with transactions or CAS (layout version CAS; atomic session + device revocation).

## File Size & Splitting Signals

Oxlint limits TypeScript files to 400 lines and TypeScript test files and helpers to 800 lines. Blank lines and comment-only lines do not count. Generated TypeScript is exempt from the file-length rule. Split by responsibility and keep related behavior together.

Use these additional signals when deciding where to split:

| Signal                     | Threshold               | Action                                            |
| -------------------------- | ----------------------- | ------------------------------------------------- |
| Long component             | > 300 lines             | Split sub-components or extract a hook            |
| Long or deeply nested fn   | > 60 lines or depth > 4 | Return early and extract named helpers            |
| Too many `useState` calls  | > 5                     | Group related state or extract a hook             |
| Too many `useEffect` calls | > 3                     | Split hooks by external-system source             |
| Prop drilling              | > 7 props or > 2 levels | Group options, compose components, or use context |
| Utility file               | > 150 lines             | Split by domain                                   |

## Testing

- Use Playwright (`tooling/tests/*.spec.ts`) for user-visible behavior and HTTP/terminal protocol flows (protocol fixture by default; `SIGO_TEST_HC` for real core). Drive public entrypoints without mocking internals.
- Use Vitest for boundary rules, pure functions, schema helpers, and in-process services (never `node --test` or `tsx`; standalone TS scripts run under Node native type stripping via `node script.ts`).
  - Place package tests inside each package (`apps/server/test`, `apps/relay/test`, `apps/web/src/**/*.test.{ts,tsx}`, `apps/mobile/src/**/*.test.{ts,tsx}`), registered in both the package's `vitest.config.ts` and the root `vitest.config.ts` `projects` list.
  - Cross-package boundary and repository checks live in `tooling/tests/*.test.mjs` (`tooling` project).
  - Run a single project with `pnpm vitest run --project <name>` (run `pnpm build` first when testing against built workspace `dist` exports).
- Derive expected values from independent sources (specs, literals, real probe output), never by recomputing with the same algorithm as the implementation.
- Prove a new lint rule, gate, or regression test goes red on the real mistake it guards (the original bad code or a faithful copy) before relying on its green result.
- Cover at least one success path and one failure/conflict path for new behavior. Note whether terminal changes affect PTY dimensions, input byte ordering, or takeover generations.

## Final Checklist

- No imports bypass declared `exports`, and no React enters domain/infrastructure/packages.
- All external inputs are schema-validated, error codes are stable, and ambiguous writes do not auto-replay.
- No unnecessary manual memoization; effects clean up and guard against abort.
- Tests added; `pnpm check` and affected Playwright specs pass; explicitly note if real core was not run.
- `react-doctor` is not a quality gate; see [react-diagnostics.md](../../../docs/agents/react-diagnostics.md).
