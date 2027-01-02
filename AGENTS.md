# Sigo

Sigo is an AI workbench for coding agents: run and supervise agents in `herdr-core` terminals on your own computers, and continue that work from the desktop app, the mobile app, or a browser ([ADR-0055](./docs/adr/0055-ai-workbench-positioning.md), [ADR-0087](./docs/adr/0087-native-desktop-workbench-on-nsh.md), [ADR-0098](./docs/adr/0098-web-workbench-through-the-relay.md), [client capabilities](./docs/client-capabilities.md)). External contributors use standard **GitHub Issues and Pull Requests** (see [CONTRIBUTING.md](./CONTRIBUTING.md)) and need no Sigo Workspace.

## Principles

Design and review against these; cite them by id. Rationale: [ADR-0091](./docs/adr/0091-engineering-principles.md).

1. **P1 Experience first, measured**: does the user wait, lose work, make a decision we could make, or meet a non-native feel? Recovery from network loss, sleep and core restart is a normal path; every error names the next action.
2. **P2 Model before code**: who owns this state, and can the types reject illegal combinations? One owning context per state; parse once at boundaries.
3. **P3 Simple and deep**: fewest concepts, narrowest interface, abstraction only at the third real use; React, Rust and nsh best practice.
4. **P4 No legacy in code; strict contracts**: rewrite code freely with no compat shims. Persisted data, protocols and trust boundaries are contracts: ship a migration or a version bump ([ADR-0090](./docs/adr/0090-versioned-workspace-sync-contract.md)).
5. **P5 Mechanisms and evidence**: encode rules as types, lint or gates; done means reproducible evidence.

On conflict: contract safety (P4) > P1 > P2 > P3 > P5. Every recommendation (interview, plan, review) names the principle that decides it; when two conflict, state the trade-off and apply this order.

## Language & Terminology

- Write all new or modified code, comments, tests, commit messages, pull requests, and docs in **English** with ASCII punctuation, even when conversing in another language. `sigo/english-comments` enforces English-only comments in `pnpm lint` / `pnpm check` (use `// oxlint-disable-next-line sigo/english-comments -- <English reason>` only when an explicit CJK example is required).
- Exemption: before drafting `/to-spec` or `/to-tickets` Tasks and their `.scratch` drafts, follow [issue-tracker.md](./docs/agents/issue-tracker.md#writing-a-task).
- Follow canonical vocabulary in [GLOSSARY.md](./GLOSSARY.md) and [ADR-0029](./docs/adr/0029-english-only-product-and-terminology.md):
  - **`Environment`** in architecture/domain/API/cloud; **`Computer`** in user-facing UI (`My computers`, `This computer`, `Add computer`, `Computer offline`).
  - **`Machine target`** in code/docs; **`Remote machine`** in user-facing UI for `hc machine` targets.
  - Canonical agent states: `Needs you`, `Working`, `Done`, `Idle`, `Error`; use `Observing` (never `read-only` in UI) and never expose `Run` in user-facing UI copy.
- Preserve CJK wide-character, UTF-8, and IME support: keep technical CJK/IME test fixtures as CJK input while writing test descriptions and comments in English.

## Pointers

- **Domain & engineering docs**: before deciding state ownership or cross-context APIs (`herdr-core` owns terminal lifecycle; `Access` owns device trust and sessions), read [GLOSSARY.md](./GLOSSARY.md), [docs/domain-model.md](./docs/domain-model.md), and [docs/agents/domain.md](./docs/agents/domain.md). Also consult [storage-dictionary.md](./docs/agents/storage-dictionary.md) for persisted keys, [react-diagnostics.md](./docs/agents/react-diagnostics.md) for `react-doctor`, and [acceptance.md](./docs/agents/acceptance.md) for isolated-core verification and evidence.
- **Design-first UI**: before implementing or modifying UI, look up the board in [docs/design/README.md](./docs/design/README.md), run `pnpm design:render <Board>`, match PNG/spec/`.dc.html`/design decisions, route visual values through `packages/design-tokens` and `apps/{web,mobile}/src/ui`, and register intentional differences as explicit exceptions in `docs/design/manifest.json`.
- **Desktop on NSH**: for `apps/desktop` TSX or `apps/desktop/ext/sigo-native` work, load the vendored `nsh` skill for NSH APIs (pinned upstream copy; never edit it, re-vendor with `pnpm skills:sync-nsh`) together with `coding-standards`, whose "Desktop on NSH" section and [ADR-0087](./docs/adr/0087-native-desktop-workbench-on-nsh.md) override it.
- **Workspaces in a browser**: for work on Tasks, Projects, Documents, or Explainers, load the `run-workspaces` skill (`pnpm dev:workspace`; `--isolated` for evidence).
- **Tasks (`SIGO-<n>`)**: maintainers keep the work on Sigo in Sigo Workspace Tasks ([ADR-0132](./docs/adr/0132-sigo-is-built-with-sigo-tasks.md)). Before you create, triage or plan one, read [issue-tracker.md](./docs/agents/issue-tracker.md). Work on one goes through `/ship-ticket` (also from `/implement`), and on a parent with Sub-tasks through `/implement-spec`, which needs no further go-ahead to dispatch, push its branch and open a pull request: follow [implement-spec.md](./docs/agents/implement-spec.md). Only a person accepts a result or merges.
- **Shared devices**: use [tooling/accept/device-lock.sh](./tooling/accept/device-lock.sh) with the per-device/display locks and ownership rules in [acceptance.md](./docs/agents/acceptance.md#code--device-ownership); close only your own `agent-device` session before releasing.
- **Quality gates & harness**: for implementation tasks, run `pnpm harness status` at start and targeted or affected checks during iteration. Scheduled CI runs the full matrix. What could not run locally is reported as `not verified`. The code is good when `ci-ok` is green for the exact commit. A request to commit or push runs no local gate (`pnpm check`, `pnpm check:affected`, or `pnpm check:full`): CI is the gate, and `ci-ok` blocks a release, except one that the user asks for with [release-local](./.agents/skills/release-local/SKILL.md) ([ADR-0138](./docs/adr/0138-a-mac-can-release-the-service.md)). Follow the [commit](./.agents/skills/commit/SKILL.md) and [push](./.agents/skills/push/SKILL.md) workflows. See [acceptance.md](./docs/agents/acceptance.md) and [ADR-0041](./docs/adr/0041-ci-tiers-and-trunk-promotion.md) for Playwright specs and CI/release tiers.
