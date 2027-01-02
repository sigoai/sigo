---
status: accepted (trunk promotion and release gating in force; job lists superseded by ADR-0047 and ADR-0087)
---

# CI Tiers and Trunk-Based Promotion

> Status 2026-12-20: decisions 1, 2, and 6 remain in force. The job lists in decisions 3 to 5 and the Unit Test Cache section describe the Electron and WASM renderer era. [ADR-0047](./0047-dependency-driven-ci.md) replaced the fixed job list and [ADR-0087](./0087-native-desktop-workbench-on-nsh.md) replaced Electron. The current tiers are documented in [Quality Gates](../agents/acceptance.md#quality-gates) and planned by `tooling/check/ci-scope.mjs`. Differences from the text below:
>
> - The required tier also runs `test-discovery`, `sigo-bin`, and `cli-binary`. It is Ubuntu only again since 2026-12-26 (see [Amendment](#amendment-2026-12-26-macos-checks-leave-the-required-tier)).
> - The full tier runs five fixture Web E2E shards and seven `macos-15` real-core shards (`tooling/check/ci-shard-plan.mjs`). There is no `renderer-gpu` job and no xvfb Desktop E2E; Desktop E2E is `.github/workflows/desktop-e2e.yml` on Apple Silicon macOS.
> - Desktop packaging (`.github/workflows/desktop-nsh-package.yml`) does not run Desktop E2E; it verifies the packaged bundle with `apps/desktop/scripts/verify-nsh-bundle.sh`.
> - The renderer and GPU suites, `SIGO_RENDERER_NO_GPU`, and `SIGO_TERMINAL_VT_PREBUILT` are gone with the WASM terminal renderer.

> Status 2027-01-02: [ADR-0138](./0138-a-mac-can-release-the-service.md) adds a release from a Mac that does not depend on `ci-ok`. Decisions 1 and 2 hold for the release that CI makes.

Date: 2026-12-08. This changes when the jobs in `.github/workflows/ci.yml` run and how changes reach `main`. The release order and smoke checks in [ADR-0040](./0040-separate-api-and-relay-origins.md) stay as they are.

## Context

Every push ran the whole suite before release: `check`, fixture E2E, Desktop E2E under xvfb, the Gallery, `renderer-gpu`, and five macOS real-core shards. The hosted macOS runners queued for 1.5 to 13 minutes and sometimes never picked a job up, so `ci-ok` stayed red for reasons unrelated to the change. A green run took more than 40 minutes from push to release. The real-core, GPU, and Desktop suites are the slowest and the least stable jobs. The regressions they find can usually wait until the next day. The post-deploy smoke checks and automatic rollback already catch a release that is unusable.

Moving the macOS jobs and Desktop E2E out of the required tier reduced release time to about 11 minutes. The slowest fixture shard still took about nine minutes, and `check` ran every unit test on every code change.

## Decision

1. **One branch, promoted artifact.** `main` is the only long-lived branch. A code push that passes `ci-ok` deploys the same commit to staging and then to production, with smoke checks and automatic rollback at each step. Production can require approval or a wait timer through the `production` GitHub Environment. Documentation-only pushes skip release. The Service (API and Relay) never waits for anything else. Web waits while it needs a newer Desktop than the published one ([ADR-0108](./0108-one-answer-to-compatibility.md)).
2. **Pull requests are optional for maintainers.** Maintainers can push directly to `main` or squash-merge PRs with Conventional Commit titles. The `main` ruleset must block force pushes and branch deletion, with no required PRs or status checks. `ci-ok` gates release. A new push to a PR cancels its older run. Runs on `main` remain independent so each eligible commit can release.
3. **The required tier runs on Ubuntu only and targets five minutes.** Jobs run in parallel: `static` runs formatting, lint, and repository checks, `types` runs TypeScript checks, `rust` runs Rust checks, `test` runs ordinary unit tests, `test-web` runs Web jsdom unit tests, `test-integration` runs Worker/Companion integration tests, and `mobile-bundle` checks iOS/Android production bundles. Turbo uses the Sigo-owned R2 remote cache (`apps/turbo-cache`, `turbo-cache.sigo.sh`) through `TURBO_API` and `TURBO_TOKEN`. Per-package task caching lets later runs reuse unchanged results and rerun affected packages. The Rust job caches Cargo dependencies and build artifacts. On documentation-only changes, only `static` runs, with formatting and docs tests, unless a PR explicitly requests full CI. Shard jobs when they grow past five minutes.
4. **The full tier adds browser, Gallery, and E2E suites and bypasses Turbo task caches.** Nightly runs, manual dispatches, and PRs labeled `ci:full` add `test-browser` (real Chromium/WebKit terminal suites), `gallery-linux` (Linux Gallery screenshot and axe checks in the official Playwright image), three fixture Web E2E shards, Desktop E2E, `renderer-gpu`, and the macOS real-core shards to the required jobs. All planned jobs feed `ci-ok`. The plan requests Turbo `--force` for full checks to catch regressions hidden by incomplete task inputs. When a PR or push diff is unavailable, the planner selects the required tier with normal cache behavior. Agents add `ci:full` when a PR changes the terminal protocol, Companion, Relay transport, renderer, or design-system UI. A nightly failure opens or updates a single `ci-nightly` issue, and the next green nightly closes it. Nightly results are independent of release eligibility.
5. **Desktop gates its own release.** Desktop packages are built only from `desktop-v*` tags. The packaging workflow runs Desktop E2E first and builds only when it passes.
6. **No canary for now.** Production deploys at 100% after the staging smoke check. Gradual rollout waits until production has error monitoring and enough traffic to judge a step.

## Amendment 2026-12-26: macOS checks leave the required tier

A push to `main` took about 30 minutes to reach production. In [run 51806403633](https://github.com/sigoai/sigo/actions/runs/51806403633), the macOS Rust jobs waited 5 and 15 minutes for a hosted Intel runner and ended 10 minutes after the last Linux job. The release build then took another 5 minutes after `ci-ok`. A push to `main` deploys only the Web app and the Workers, so those macOS checks delayed releases that contain no macOS code.

1. **macOS checks run on a schedule (P1).** `macos-checks.yml` holds the macOS Rust checks and the macOS `sigo` binary and launchd service check. `macos.yml` runs it three times a day, and the full tier (nightly, `ci:full`, manual dispatch) runs it too. A failed scheduled run opens or updates one `ci-macos` issue. It has its own label because a red nightly E2E suite would hide it in `ci-nightly`.
2. **Desktop releases require them (P4).** The Desktop release preflight, which also runs in the tagged workflow, requires a green `macos.yml` run for the exact commit in addition to `ci-ok`.
3. **The release build runs beside the checks (P1).** `ci.yml` starts `build-official-service.yml` with the other jobs. The build holds no credentials, and `release.yml` still authorizes and deploys only after `ci-ok`. Authorization accepts only an artifact of the current run attempt, so `release.yml` builds again when failed jobs are rerun.
4. **Rust checks run in parallel (P1).** The `rust` job ran five clippy passes, the tests, and the documentation build in sequence for 11 minutes with a 99.85 percent sccache hit rate, so more caching could not shorten it. It is now `rust-test` and two `rust-lint` runners. All Rust jobs cache the Zig build of `libghostty-vt`, which sccache does not cover. The Linux jobs stay in the required tier although Desktop is macOS only: they are the complete Rust gate for the platform-independent crates, the Web terminal engine, and the Secure channel and Worker contracts.

The cost is that a macOS-only regression can stay on `main` for some hours. `pnpm check` on a Mac runs the same Rust checks before that, and no Desktop release can contain an unchecked commit.

## Amendment 2026-12-31: the two longest suites run in shards

In [run 52915487113](https://github.com/sigoai/sigo/actions/runs/52915487113), `rust-test` and `test-integration` took 16 minutes each while no other job of the required tier took more than 7. The Service tests were 14m43s of `test-integration`.

1. **The Service tests share one migrated database (P1).** Replaying every migration was more than half of a Service start, and almost every case starts a Service. The fixture migrates one D1 database for each set of migrations and gives every Service a copy, so cases stay isolated.
2. **Alert tests do not wait in real time (P1).** The test-only Worker with the recording email sender can bring the unsent alerts of a Workspace nearer. The production delays have no switch.
3. **`test-server` and `rust-test` run in shards (P1).** This reverses the rejection of sharding below for these two suites: setup takes about 35 seconds, and the tests took more than 11 minutes. Task caching does not help when the changed package is the slow one. `tooling/check/ci-shard-plan.mjs` holds the counts, and `ci-ok` requires a success proof from every shard.
4. **Each Rust shard compiles the tests itself (P3).** One build job with an uploaded nextest archive would add its upload, the downloads and a second queue wait to the critical path. sccache already serves the compilation.

The cost is more runner time and six more concurrent runners for each run.

## Considered Options

- **`develop` for staging and `main` for production**, as in berth. It was rejected because berth uses it to work around a private repository on GitHub Free, which has no branch protection, required checks, or environment approvals. This public repository has all three. Two branches add merge drift and let production run a commit that staging never verified.
- **Run every suite on every PR.** This was the previous setup. It was rejected because it put the macOS runner queue on every release.
- **Run fixture Web E2E on every push.** The slowest fixture shard took about nine minutes and would still set the release time after faster required checks.
- **Shard Vitest across runners.** Superseded for the Service tests by the [2026-12-31 amendment](#amendment-2026-12-31-the-two-longest-suites-run-in-shards). Every shard would repeat setup on every run. Caching tasks by package reuses results for unchanged packages, including across runs with different commits.
- **Path filters per job.** This was rejected. The slowest job sets total time when jobs run in parallel, so skipping a fast job saves nothing, and a path list can miss coverage silently.

## Consequences

A regression that only `test-browser`, `gallery-linux`, fixture E2E, real-core E2E, the GPU gate, or Desktop E2E catches can reach production before the next nightly run. Use `ci:full` on high-risk PRs and run `pnpm check` and targeted Playwright specs before submitting changes.

## Unit Test Cache

`pnpm check` and CI's test job both call `pnpm test:unit:run`. Before any cache lookup, it compares discovery from the root Vitest config with each Turbo task's Vitest invocation, including each browser instance. It also checks discovery with the opt-in renderer suites enabled. Each unit test file needs exactly one execution owner and must be in that owner's hashed inputs. Browser instances of a project share its owner. Root tooling intentionally hashes the whole repository, so its hash inputs overlap package test files. Direct `vitest run` still loads the root project list, and `pnpm test` still runs the unit gate and Playwright.

Package test keys include the package sources, fixtures and config, the lockfile, shared config and relevant upstream build keys. Tasks that read across package roots declare those inputs explicitly. This covers Worker migrations and configuration, design token checks that inspect app and board sources, and dev tooling that reads workspace manifests. Tasks that load built Workers, browser bundles or generated WASM depend on the builds that produce them. Root tooling also hashes Git-tracked path membership because the docs tests inspect the index. Root tooling uses explicit `#test-fixtures/*` aliases for the test fixtures it consumes. This is a narrow exception to resolving through a package export: each alias mirrors an entry in the private `@sigo/test-fixtures` export map. It keeps a workspace dependency out of Turbo's repository-wide root dependency hash.

The test job uses the existing R2 cache credentials, with local caching available when credentials are absent. A local checkout can reuse ordinary CI test results with the same R2 configuration, OS release, architecture, exact Node version, locale, timezone, and test flags. Ubuntu CI uses `CI=true`, `SIGO_RENDERER_NO_GPU=1` and `SIGO_TERMINAL_VT_PREBUILT=1`. Default macOS runs and local runs exercising the hardware GPU suite use separate keys. The mobile task also keys on the available Swift compiler and SDK overrides. Playwright and workerd versions are pinned by the lockfile. Web builds hash dotenv inputs, including ignored files, before Vite loads them. External Core binaries, custom browser or WASM toolchains, local Web dotenv overrides, and evidence or baseline updates bypass the unit graph cache. For full-tier CI, the planner sets `TURBO_FORCE` for all Turbo invocations, including build prerequisites. Turbo executes the tasks and can publish fresh results. The reusable Desktop workflow defaults to ordinary caching when called from desktop packaging. The unit runner limits task concurrency and defaults to two Vitest workers per task. `VITEST_MAX_WORKERS=1` reduces it further. The dedicated GPU job executes the hardware frame-budget test.
