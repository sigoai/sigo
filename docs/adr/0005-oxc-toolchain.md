---
status: accepted
---

# Unifying the Toolchain on Oxc and TypeScript 7

While the project is still early and migration cost is lowest, we unify linting, formatting, transpilation, bundling, and library builds on Oxc / Rolldown and upgrade simultaneously to TypeScript 7.0 (the Go-native compiler). The goal is a single set of source conventions—explicit file extensions on relative imports, erasable TypeScript syntax only, and explicit return types on exports—so Node, Vite, Metro, `tsdown`, and `tsc` can all consume the exact same source files with no compatibility layers or duplicate tools.

## Decision

- **TypeScript 7.0**: upgrade directly to `typescript@7` without staging through 6.0. `tsc --noEmit` performs type checking only and emits no build output. TypeScript 7.0 has no stable JS API, and no repository tool depends on it; if a future tool requires one, install `@typescript/typescript6` scoped to that tool only.
- **Source conventions** (across all `tsconfig` files):
  - Enable `erasableSyntaxOnly`: forbid `enum`, `namespace`, and constructor parameter properties.
  - Enable `allowImportingTsExtensions` + `rewriteRelativeImportExtensions`: all relative imports use real `.ts` / `.tsx` extensions, including in mobile.
  - Enable `isolatedDeclarations` in every package that publishes `exports`.
  - Mobile no longer extends `expo/tsconfig.base`; it inherits from the repo `base.json` directly.
- **Linting with `oxlint`** (removing ESLint, `typescript-eslint`, and Prettier):
  - Treat `correctness`, `suspicious`, and `perf` categories as errors, with `--type-aware` (`tsgolint` v7) and `--deny-warnings`.
  - Enable native plugins `typescript`, `react`, `import`, `unicorn`, `oxc`, `node`, and `vitest`, plus `jsx-a11y` for Web.
  - Rewrite `sigo/boundaries` as an oxlint JS plugin, and load `eslint-plugin-react-hooks` via `jsPlugins` for React Compiler rules.
  - Every rule-disable comment must include a rationale.
- **Formatting with `oxfmt`**: default style with import sorting and Tailwind class sorting enabled; `oxfmt --check` runs inside `pnpm check`. The initial repo-wide format commit is recorded in `.git-blame-ignore-revs`.
- **Web on Vite 8 + `@vitejs/plugin-react` v6**: React Compiler runs natively via Oxc (`react({ compiler: true })`) with no Babel.
- **Library builds with `tsdown`**: contexts, packages, companion, and desktop build `dist` and `.d.ts` via `tsdown`, emitting declarations using Oxc `isolatedDeclarations`.
- **Unit tests on Vitest only**: root `vitest.config.ts` consolidates `web`, `mobile`, `relay`, and `tooling` projects, removing `node --test` and `tsx`. Directly executed TS scripts (such as token generators) run via Node's native type stripping. E2E acceptance remains on Playwright.

## Not migrated

- **Mobile bundling**: Metro + `babel-preset-expo` + NativeWind Babel has no Oxc path yet, so mobile's React Compiler stays wired through Expo/Babel. Linting, formatting, type checking, and unit tests still cover mobile.
- **Relay bundling**: Cloudflare Workers deployment and D1 migrations are coupled to Wrangler ([ADR-0003](./0003-drizzle-on-d1.md)), so Wrangler (esbuild) remains the bundler.
- **Playwright**: outside Oxc scope.

## Fallback conditions

Three areas use alpha, beta, or experimental pieces, each isolated to a single configuration point:

- If Oxc-native React Compiler diverges from Babel without an upstream fix, switch Web to `@rolldown/plugin-babel` + `babel-plugin-react-compiler`.
- If oxlint `jsPlugins` fails or misbehaves, fall back to a standalone Node boundary script under `tooling/`, temporarily pause React Compiler rules, and record a deviation.
- If `oxfmt` becomes non-idempotent, pause `--check` until fixed upstream rather than reverting to Prettier.

## Consequences

- Roughly 1,050 relative imports gain explicit extensions, all exported functions gain explicit return types, and two constructor parameter properties become explicit fields.
- Docs referencing old tools must be updated during migration: `docs/agents/react-diagnostics.md` (re-run probe evidence with `oxlint`) and the `coding-standards`, `e2e`, `verify-desktop`, and `package-desktop` skills.
- Rollout sequence (each step green on `pnpm check`):
  1. Repo-wide `oxfmt` formatting
  2. TS 7, `tsconfig` conventions, and import extensions
  3. `oxlint`
  4. Vite 8 and Vitest consolidation
  5. `tsdown`
