# Protobuf Daemon Test Helpers (`ADR-0072`)

Playwright specs in `tooling/tests/` drive the Rust Host daemon (`target/release/sigo`) strictly as a black box through shared Node protocol helpers (`environment-client.ts`, `records-channel.ts`, `files-channel.ts`, and `local-environment.ts`) backed by `@sigo/daemon-protocol` over `@sigo/secure-channel`.

## Environment Variables

| Variable        | Values             | Default               | Meaning                                                                  |
| --------------- | ------------------ | --------------------- | ------------------------------------------------------------------------ |
| `SIGO_TEST_CLI` | path to executable | `target/release/sigo` | Overrides the `sigo` executable launched by `runHostDaemon` / `runSigo`. |
| `SIGO_TEST_HC`  | path to `hc`       | unset                 | Enables isolated real `herdr-core` PTY verification.                     |

### Run the Rust Proto Smoke Spec

```sh
cargo build --release --locked -p sigo
SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/proto-daemon-smoke.spec.ts
```

### Run the Rust Host Daemon Memory Benchmark

Standalone CLI harness (ADR-0072 budgets: idle `<= 20 MiB`, idle terminal `<= 400 KiB`, sustained terminal `<= 640 KiB`, peak `<= 60 MiB`; macOS `vmmap -summary` physical footprint / Linux `/proc/<pid>/smaps_rollup` PSS):

```sh
node --conditions=@sigo/source tooling/check/measure-daemon-memory.mjs \
  target/release/sigo --hc "$(command -v hc)"
```

The sustained-output phase runs five rounds, each on a fresh daemon (`--sustained-rounds`, odd). The gate uses the median per-terminal cost, because a single round of one binary varies by more than 200 KiB, and the worst peak. The report lists every round.

Playwright `@perf` spec:

```sh
SIGO_TEST_PERF=1 \
SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/host-daemon-memory-benchmark.spec.ts
```

## Host Daemon Black-Box Specs

Build the release Rust binary and test bundles (`pnpm build:e2e`), then run Playwright specs directly:

```sh
pnpm build:e2e
SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/proto-daemon-smoke.spec.ts \
  tooling/tests/daemon-recovery.spec.ts \
  tooling/tests/host-daemon-workers.spec.ts \
  tooling/tests/sigo-cli.spec.ts \
  tooling/tests/workbench-contract.spec.ts
```

## Spec-Import Boundary Guard

`sigo/boundaries` (`tooling/boundaries.mjs`) blocks all `tooling/tests/*.spec.ts` files from importing context server modules (`contexts/*/src/server*`, `@sigo/*/server`, `#test-fixtures/access-server`) with zero allowlist exceptions. `tooling/tests/boundaries.test.mjs` enforces this invariant across every spec file.
