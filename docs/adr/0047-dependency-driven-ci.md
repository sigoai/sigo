---
status: accepted
---

# Dependency-Driven CI

> **Revised 2026-12-20.** The incremental planner was removed without ever being enabled: `tooling/check/verification-plan.mjs`, the `SIGO_CI_PLAN=incremental` mode, the `verification-shadow` comparison job, and the `ci-benchmark` tooling. `tooling/check/ci-scope.mjs` selects jobs by tier: docs-only changes run formatting and docs checks, other PRs and pushes to `main` run the required tier, and nightly, manual dispatch, and PRs labeled `ci:full` run the full matrix. The Rust job keeps crate-level pruning through `tooling/check/rust-affected.mjs` ([ADR-0080](./0080-rust-workspace-governance-and-harness.md)). The impact analysis and rollout experiments below remain the target design; a new planner needs a new decision record.

CI minimizes elapsed time from a push or pull request update to `ci-ok`, including runner queue time. GitHub Actions schedules the planned work and aggregates results. Turbo models package tasks and reuses results across runs. This replaces the fixed required job list in [ADR-0041](./0041-ci-tiers-and-trunk-promotion.md). [ADR-0048](./0048-targeted-release-verification.md) defines the separate release gate.

## Impact and coverage

Build the plan from the changed paths, declared workspace dependencies, task inputs, and explicit verification dependencies for consumers outside the workspace graph. These include protocol peers, browser fixtures, design checks, and tests that launch other processes. Walk reverse dependencies to discover affected checks, and add the prerequisites those checks need. Consider both sides of a change when dependencies or paths are removed or moved. Shared configuration and lockfile changes expand to all dependent tasks unless their impact can be resolved precisely. An unknown path, unavailable diff, or incomplete dependency mapping expands to the full relevant verification matrix. Failure to produce a valid plan fails the gate.

Audit test discovery once for each planned run that includes tests. Compare each selected suite's discovered files and browser instances with the union of its shard assignments. The gate requires a successful result for every planned job and shard. Nightly executes the complete matrix with test-result cache reads disabled, with a clean build lane for checking cache input declarations. During rollout, compare proposed plans against full verification before enforcing them.

## Execution and cache ownership

Lint, type checking, and ordinary unit tests use source, declarations, or the minimum generated package exports they require. Application packaging is a separate task. Browser, integration, and end-to-end suites declare the runnable artifacts they consume. Run independent platform checks concurrently and distribute expensive suites using observed file or suite durations. Share expensive artifacts between consumers when measurements show that transfer and dependency wait cost less than independent restores or builds. Browser and visual checks use compatible pinned environments with their browser and system dependencies provisioned in advance.

Cache deterministic package tasks by declared inputs, dependency artifacts, toolchain, platform, and build mode. Keep dependency downloads, task results, and same-run artifacts distinct. Trusted builds publish shared entries. Fork jobs can read eligible base-branch caches, with writes scoped to the pull request. Privileged release jobs require trusted artifacts for the exact candidate and release mode. Real hardware performance checks execute whenever selected.

## Rollout experiments

Measure representative docs, Web, Server, terminal, Desktop, and cross-package changes on the same SHAs with matched cold and warm cache runs. Include queue, setup, artifact transfer, execution, first failure, and `ci-ok` timings, alongside billed runner minutes. Use representative repeated runs before reporting P95 and report high-risk checks separately. Initial ordinary code PR targets are 2 minutes P50 and 3 minutes P95 with warm caches, and 4 minutes P50 and 5 minutes P95 with cold caches.

- Exercise the planner with removed dependencies, renamed files, shared configuration, cross-process tests, missing inputs, and known regressions. Enable it only after these cases retain their expected checks and shadow runs show no missed change-related failures. Verify separately that a failed release followed by an unrelated commit still selects checks for the unreleased change.
- Compare scoped builds, same-run artifact transfer, and independent cache restores. Use the faster path for each artifact family when measurements show a repeatable reduction on its critical path and the checked output matches a clean build for the same candidate and mode.
- Compare Web shard counts and runner sizes, then tune Server, browser, and Gallery separately. Keep a configuration only if it improves end-to-end P95 across comparable runs without increasing missed coverage or test flakiness. Among configurations with comparable latency, choose the one with lower billed runner minutes. Report the latency gain and additional runner minutes for any faster configuration that costs more.
- Verify that unchanged tasks restore on a repeated run, a changed declared input reruns its affected tasks, and a fork run can restore eligible entries through the unprivileged path. Check that cache restore time is lower than the work it replaces, including for large entries.
