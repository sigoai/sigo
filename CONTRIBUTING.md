# Contributing to Sigo

Thank you for your interest in contributing to Sigo! Sigo is an AI workbench for coding agents: run and supervise agents in `herdr-core` terminals on your own computers, and continue that work from the desktop app or mobile app.

External contributors use standard **GitHub Issues and Pull Requests**. You do **not** need a Sigo account or Workspace: maintainers track their own work in Sigo Tasks (`SIGO-<n>` in commits), and nothing in the repository depends on them.

## Prerequisites

- **Node.js** `>= 26` (see [`.nvmrc`](./.nvmrc))
- **pnpm** `10.x` (declared in `package.json`'s `packageManager` field)
- **Rust toolchain** (required when building or checking `crates/` and `apps/desktop/ext/sigo-native`)
- **Playwright Chromium** (`pnpm exec playwright install chromium`) when running browser end-to-end tests
- **`herdr-core` (`hc`)** installed locally when developing against a real core or running real-core acceptance tests

Install workspace dependencies from the repository root:

```sh
pnpm install --frozen-lockfile
```

## Repository layout

The top-level zones are `apps/`, `crates/`, `contexts/`, `packages/`, and `tooling/`. Their contents and layering rules are maintained in one place: [Layering & React-Free Code](./.agents/skills/coding-standards/SKILL.md#layering--react-free-code) in the coding standards.

`docs/` holds architecture and design documentation ([domain model](./docs/domain-model.md), [ADRs](./docs/adr/0029-english-only-product-and-terminology.md), [design boards](./docs/design/README.md), [design system](./docs/design-system/README.md), [self-hosting](./docs/self-host.md))

Before changing domain state ownership or adding cross-context APIs, read [GLOSSARY.md](./GLOSSARY.md) and [docs/domain-model.md](./docs/domain-model.md). `herdr-core` owns terminal lifecycle; `Access` owns device trust and sessions.

## Local development

Start the everyday development stack (this worktree's Host daemon plus Vite HMR for the Web surfaces):

```sh
pnpm dev
```

Useful variants:

- `pnpm dev --dev-core` — connect to a shared development `herdr-core` instead of your daily core (`pnpm dev:core status` / `pnpm dev:core stop` manages it)
- `pnpm dev --isolated` — start against a temporary isolated `herdr-core`
- `pnpm dev:workspace` — run the Web app against a local Service with demo data for Workspaces, Tasks, Projects, Documents, and Explainers ([guide](./.agents/skills/run-workspaces/SKILL.md))
- `pnpm dev:desktop` — also build and launch the native NSH Desktop app (macOS) against the same Host daemon, loading Web surfaces from Vite (needed when changing `apps/desktop`, native menus, titlebar, or the menu bar)

See [README.md](./README.md) for platform-specific setup (iOS/Android simulators, relay worker, and desktop packaging).

## Quality gates

Run the standard local gate before opening or updating a pull request:

```sh
pnpm check
```

`pnpm check` runs formatting (`pnpm format:check`), linting (`pnpm lint`), type checking (`pnpm types:check`), Rust checks (`pnpm rust:check`), design/token checks (`pnpm tokens:check`, `pnpm design:check`), package builds (`pnpm build:test`), database schema checks (`pnpm db:check`), mobile bundle check, and all Vitest unit tests (`vitest run`).

Additional commands:

```sh
# Auto-format with oxfmt and cargo fmt
pnpm format

# Run a single Vitest project (e.g. web, mobile, relay, tooling, design-tokens)
pnpm vitest run --project tooling

# Run a targeted Playwright E2E spec when touching UI or protocol behavior
pnpm exec playwright test --config tooling/tests/playwright.config.ts tooling/tests/<spec>.spec.ts

# Run real-core acceptance tests against an isolated herdr-core instance
SIGO_TEST_HC="$(command -v hc)" pnpm test

# Perf lane: per-frame and latency budgets that CI skips (run before landing rendering, switching, or input-latency changes)
SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test --config tooling/tests/playwright.config.ts --project=web --grep @perf

# Reproduce the full local gate (fast gate + full Playwright E2E suite)
pnpm check:full
```

For day-to-day work, run `pnpm check:affected` while iterating, then `pnpm check` plus the Playwright specs relevant to your change. CI tiers are described in [Quality Gates](./docs/agents/acceptance.md#quality-gates): the required tier runs on PRs and pushes to `main`, and a documentation-only diff runs only `static`. Maintainers can add `ci:full` to run browser tests, Linux Gallery, fixture Web E2E, real-core E2E, and NSH Desktop E2E on a PR. The full tier also runs nightly and on manual dispatch. Run the perf lane (`@perf`) locally on an idle machine when your change touches rendering, switching, or input latency. Hosted runners cannot hold its per-frame and latency budgets.

## Coding standards

- **Language & terminology**: Product UI, public documentation, and all new or modified code, comments, and tests must be written in English using the canonical vocabulary in [GLOSSARY.md](./GLOSSARY.md) and [ADR-0029](./docs/adr/0029-english-only-product-and-terminology.md). Terminal CJK wide-character rendering, UTF-8 streaming, and IME composition remain first-class capabilities—keep technical CJK/IME test fixtures intact.
- **Strict TypeScript**: Follow `tooling/typescript-config/base.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly`). Use named exports (except framework-required defaults such as `vite.config.ts` or Worker entrypoints) and explicit `.ts`/`.tsx` extensions on relative imports.
- **Boundary validation**: Treat HTTP bodies, query params, responses, streamed events, environment variables, storage reads, and core wire payloads as `unknown` and validate them with Zod schemas from context `/contract` modules. Fail closed on authentication, signature, proof, and origin checks.
- **Layering & package boundaries**: Keep `packages/` and context `domain/`, `application/`, and `infrastructure/` layers React-free. Import across packages only through declared `package.json` `exports` (`/contract`, `/client`, `/server`, `/headless`). Custom oxlint rules in [`.oxlintrc.json`](./.oxlintrc.json) enforce these boundaries.
- **React Compiler**: React Compiler is enabled on Web and Mobile; avoid adding manual `useMemo`, `useCallback`, or `React.memo` unless justified by profiling. Clean up every `useEffect` subscription, timer, or `AbortController`.
- **Design tokens & UI**: Route all visual values through `packages/design-tokens` and `apps/{web,mobile}/src/ui` instead of hardcoded colors or pixel literals in shell code. Check [docs/design/README.md](./docs/design/README.md) before modifying UI surfaces.
- **Formatting & lint**: Formatting is handled by `oxfmt` ([`.oxfmtrc.json`](./.oxfmtrc.json)) and linting by type-aware `oxlint` (`--deny-warnings`). Any `oxlint-disable-next-line` comment must include `-- <reason>`.

## Pull request workflow

External contributors submit changes through PRs. Maintainers can also push directly to `main`. A code push to `main` releases after `ci-ok` passes and while releases are enabled. See [ADR-0041](./docs/adr/0041-ci-tiers-and-trunk-promotion.md).

1. **Discuss larger changes first**: For new features or architectural changes, open a GitHub Issue describing the problem and proposed direction before writing code.
2. **Branch from `main`**: Create a focused branch for one logical change.
3. **Write tests alongside your change**: Verify behavior through public interfaces and cover both success and failure/conflict paths.
4. **Use Conventional Commits**: Format commit messages as `<type>(<scope>): <summary>` (for example, `feat(desktop): support terminal search wrap-around` or `fix(daemon): handle empty layout snapshot`).
5. **Verify locally**: Run `pnpm check` and any affected Playwright specs. Note in your PR description which checks ran and whether any platform-specific checks (such as real iOS/Android hardware or isolated `herdr-core`) were not run.
6. **Keep PRs focused**: Avoid bundling unrelated refactors or formatting churn with functional changes.

## Maintainer-only skills

`ship-ticket`, `ticket-pipeline`, `triage-batch`, and `architecture-to-tickets` under `.agents/skills/` work on the Tasks of the maintainers. Ignore them, and the `sigo` line of `pnpm harness status`, when you contribute from outside.

## Security

Please do not report security vulnerabilities through public GitHub issues. Follow the disclosure process in [SECURITY.md](./SECURITY.md).
