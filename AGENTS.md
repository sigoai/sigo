# Sigo

Sigo lets developers view `herdr-core` terminals from a browser, desktop app, or mobile app and continue work seamlessly across devices.

This guide applies to all open-source contributors and AI coding agents working in this repository. External contributors use standard **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](./CONTRIBUTING.md)) and do **not** need the maintainer-only Multica workflow described near the end of this document.

## Language & Terminology

- All new or modified code, comments, tests, commit messages, pull requests, and documentation must be written in **English** with ASCII punctuation—even when conversing with a user in another language. `sigo/english-comments` enforces English-only comments (forbidding CJK characters and CJK/full-width punctuation such as `，。：（）「」`) in `pnpm lint` / `pnpm check`; use `// oxlint-disable-next-line sigo/english-comments -- <English reason>` only when a comment genuinely needs an explicit CJK example.
- Before drafting Multica issues with `/to-spec` or `/to-tickets`, read the [issue language and format rules](./docs/agents/issue-tracker.md#issue-language). Those issues and their `.scratch` drafts are exempt from the English-only rule.
- Follow the canonical product and architecture vocabulary in [GLOSSARY.md](./GLOSSARY.md) and [ADR-0029](./docs/adr/0029-english-only-product-and-terminology.md):
  - Use **`Environment`** in architecture, domain, API, and cloud concepts; use **`Computer`** in user-facing UI (`My computers`, `This computer`, `Add computer`, `Computer offline`).
  - Use **`Machine target`** in code/docs and **`Remote machine`** in user-facing UI for `hc machine` targets.
  - Use canonical agent states (`Needs you`, `In progress`, `Done`, `Idle`, `Error`), `Observing` (never `read-only` in UI), and never expose `Run` in user-facing UI copy.
- Terminal support for CJK wide characters, UTF-8 streams, and IME composition remains a first-class capability—preserve technical CJK/IME test fixtures as Chinese/CJK test input while keeping test descriptions and comments in English.

## Architecture & Conventions

- Before deciding state ownership or adding cross-context APIs, read [GLOSSARY.md](./GLOSSARY.md) and [docs/domain-model.md](./docs/domain-model.md). `herdr-core` owns terminal lifecycle; `Access` owns device trust and sessions.
- Repository layout:
  - `apps/` — runnable applications (`web`, `desktop`, `mobile`, `companion`, `server` (API Worker), `relay` (Relay Worker), `self-host` (combined self-host Worker), `turbo-cache` (CI turbo remote cache Worker))
  - `contexts/` — domain contexts holding domain constraints, contracts, and projections
  - `packages/` — React-free shared libraries (`design-tokens`, `keymap`, `terminal-vt`, `terminal-renderer`, `terminal-view`, etc.)
  - `tooling/` — quality gates (`tooling/check/`), custom lint rules, design harness, test configurations, and maintainer-only ticket tooling (`tooling/ticket/`)
- Cross-package imports must go strictly through declared `package.json` `exports`:
  - Context `/contract` publishes wire shapes, Zod schemas, pure helpers, and types.
  - Context `/server` publishes React-free runtime services (Node/Worker only; forbidden in `apps/web` and `apps/mobile`).
  - Context `/client` publishes React-free client-shared flows (`access`, `accounts`, `relay`).
  - React rendering lives inside client shells; hooks shared across multiple clients go into `contexts/<name>/src/headless/`.
- Keep domain and infrastructure layers React-free. Use strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly`), named exports, and explicit Zod validation for all external inputs. React Compiler handles render optimization.
- Before implementing or modifying UI, look up the corresponding board in the [design index](./docs/design/README.md). When a board exists, run `pnpm design:render <Board>` to render state PNGs and match the PNG (visual feel), `spec.md` (checklist), `.dc.html` source (exact values), and design decisions. Route visual values through `packages/design-tokens` and the UI component libraries (`apps/{web,mobile}/src/ui`); record intentional deviations in `docs/design/manifest.json`. When no board exists, follow the design decisions and existing UI components.
- Verify terminal protocol changes against an isolated `herdr-core` using temporary `HOME`, XDG directories, and an explicit `HC_SOCKET`, and stop that core when finished (see [docs/agents/acceptance.md](./docs/agents/acceptance.md)).
- Local development:
  - Everyday entry point: `pnpm dev` (Companion + Vite HMR in your browser). By default it connects to your daily core; when agents run inside a worktree, pass `--dev-core` to use the shared development core (`pnpm dev:core status|stop`) instead of touching the developer's daily core (see the `worktree` skill).
  - Use `pnpm dev:desktop` only when changing native Electron shell features (titlebar, native menus/shortcuts, tray, preload bridges); see the `verify-desktop` skill. Use an isolated core for acceptance verification.
- Quality gates:
  - Run `pnpm check` locally for everyday work (formatting, lint, type checks, Rust checks, design/token checks, builds, schema checks, and unit tests; excludes Playwright).
  - When changing UI or protocol behavior, also run the relevant Playwright specs (`pnpm build:test && SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test --config tooling/tests/playwright.config.ts <spec>`).
  - CI runs the required tier (`static`, `types`, `rust`, `test`, `test-web`, `test-integration`, and `mobile-bundle`) on PRs and pushes to `main`. Add `ci:full` to PRs that change the terminal protocol, Companion, Relay transport, renderer, or design-system UI. The full tier adds `test-browser`, `gallery-linux`, fixture Web E2E, real-core E2E, `renderer-gpu`, and Desktop E2E. It also runs nightly and on manual dispatch. Run `pnpm check:full` locally when reproducing the full gate. See [ADR-0041](./docs/adr/0041-ci-tiers-and-trunk-promotion.md) for CI and release policy.
  - Maintainers can push directly to `main` or squash-merge a PR with a Conventional Commit title. A code push to `main` releases to staging, then production, after `ci-ok` passes and while releases are enabled.

## Project Skills

Before starting a task, load the matching `.agents/skills/<name>/SKILL.md` (`.claude/skills` is a symlink to the same directory). Shared verification rules live in [docs/agents/acceptance.md](./docs/agents/acceptance.md).

- This repository uses the Matt Pocock skill flow (`/grill-with-docs` -> `/prototype` | `/to-spec` -> `/to-tickets` | `/implement` -> `/retro`; `/ask-matt` to route). After `/grill-with-docs` empties the frontier and confirms shared understanding, direct the user to the next workflow command (`/prototype`, `/to-spec`, `/implement`, or `/ask-matt`) instead of offering to edit code directly.
- When `/implement` reaches its commit step, follow this repository's `commit` skill (`git add -- <paths>`, `scan-staged.sh`, Conventional Commits) and ask before committing if on `main` or when unrelated dirty files exist.

### General Engineering Skills

| Task                                                                                                  | Skill              |
| ----------------------------------------------------------------------------------------------------- | ------------------ |
| Write or modify TypeScript / React, layer boundaries, input validation, and design-first UI work      | `coding-standards` |
| Create or edit design boards, export `spec.md` and state PNGs, update `manifest.json`                 | `design-board`     |
| Modify design tokens or UI component libraries, write component specs, update Gallery baselines       | `design-system`    |
| Run Gallery visual regression & axe checks and produce side-by-side board comparisons before shipping | `design-review`    |
| Select platforms based on diff and acceptance criteria, organize targeted verification & evidence     | `verify`           |
| Launch Companion + Web to verify account access, observation, takeover, probe input, and PTY sizing   | `verify-web`       |
| Launch the Electron desktop workbench to verify local core discovery and terminal interaction         | `verify-desktop`   |
| Verify native iOS / Android app (account access, takeover, IME input, rotation, system navigation)    | `verify-mobile`    |
| Write or review Playwright E2E specs, choose test layers and assertions                               | `e2e`              |
| Run scoped exploratory testing, reproduce and classify unknown issues                                 | `dogfood`          |
| Create, list, or clean up isolated git worktrees; run parallel `pnpm dev` instances across worktrees  | `worktree`         |
| Stage authorized changes cleanly, scan for secrets, and write Conventional Commits                    | `commit`           |
| Push the current branch after verifying remote state and quality gates                                | `push`             |
| Deploy the static Web workbench and Relay Worker, run post-deploy verification and rollback           | `deploy`           |
| Build Android APKs, run native iOS device builds, and evaluate iOS distribution                       | `ship-mobile`      |
| Build and verify macOS DMG packages, Developer ID signing, and Apple notarization                     | `package-desktop`  |
| Publish or resume a stable Desktop release                                                            | `release-desktop`  |

### Shared Engineering Reference Docs

- [Acceptance Conventions](./docs/agents/acceptance.md): shared isolated-core harness, Companion/Web startup, cleanup rules, and evidence format.
- [Domain Docs](./docs/agents/domain.md): how to read `GLOSSARY.md`, `docs/domain-model.md`, and `docs/adr/` before changing code.
- [React Diagnostics Evaluation](./docs/agents/react-diagnostics.md): why `react-doctor` is not wired into `pnpm check`, pinned manual usage, and re-evaluation triggers.
- [Storage Data Dictionary](./docs/agents/storage-dictionary.md): persisted files, key shapes, deletion rules, and schema update triggers.

## Maintainer-Only Workflow (Multica)

> **Maintainer-only**: External contributors do **not** use Multica or `tooling/ticket/`. Please use GitHub Issues and Pull Requests per [CONTRIBUTING.md](./CONTRIBUTING.md).

Project maintainers track internal milestones in [Multica](https://multica.sigla.pro/sigo/issues) (`SIGO-<n>`). Read tickets via `node tooling/ticket/cli.mjs show SIGO-<n>` (auto-resolves the `sigo` workspace), and manage ticket lifecycle via `node tooling/ticket/cli.mjs start|close|land|cleanup` rather than running manual tracker write commands.

The following maintainer-only skills carry `disable-model-invocation: true` (for `architecture-to-tickets`, `ticket-pipeline`, `implement-ticket`, and plugin commands `/to-spec`, `/to-tickets`) and must only be invoked when explicitly requested by a maintainer:

| Maintainer Task                                                                        | Skill                      |
| -------------------------------------------------------------------------------------- | -------------------------- |
| Turn a finalized plan into a parent spec ticket and staged child tickets               | `/to-spec` → `/to-tickets` |
| Verify and classify architecture, review, or diagnostic findings into staged tickets   | `architecture-to-tickets`  |
| Batch-triage Multica SIGO tickets                                                      | `triage-batch`             |
| Orchestrate a parent ticket across child sessions, handoffs, unified review, and close | `ticket-pipeline`          |
| Implement a single Multica ticket in an isolated session                               | `implement-ticket`         |

Maintainer-only ticket docs:

- [Multica Conventions](./docs/agents/multica.md): project, status keys, label rules, CLI conventions, and dev-time read-only guardrails.
- [Issue Tracker Mapping](./docs/agents/issue-tracker.md): how planning and triage skills map onto Multica (`SIGO-<n>`).
- [Triage Labels](./docs/agents/triage-labels.md): canonical triage labels and paired Multica status keys.
- When using `/implement-spec` or `ticket-pipeline` for Sigo child tickets, use the current orchestrator session's model for all child sessions. See [Multi-Ticket Orchestration](./docs/agents/multi-ticket-orchestration.md) for worktree setup, shared fixtures, and closing rules.
