# Packaged Host Daemon Memory, Input Receipt, and Restart Baseline (SIGO-766)

This report establishes the repeatable packaged Host daemon baseline for [ADR-0067](../adr/0067-host-daemon-memory-and-continuity.md) and [ADR-0068](../adr/0068-host-daemon-recovery-and-runtime-convergence.md). It exercises the compiled standalone `sigo` executable against one linked Computer, real isolated `herdr-core` PTYs, and a disposable Service + Relay.

Raw baseline JSON: [host-daemon-memory-baseline-darwin-arm64.json](./data/host-daemon-memory-baseline-darwin-arm64.json).

## Environment

- **Measured at**: `2026-12-13T14:43:08Z`
- **Repository revision**: `a52e840e` (app version `0.0.0`; compiled Bun `1.4.5` binary `117,742,338` bytes from `b045ffa2`, runtime-identical to `a52e840e` where only ADR documentation/comments changed)
- **Host**: `darwin/arm64` (Darwin `27.2.0`, Apple M2 Pro, 32 GiB RAM)
- **Toolchain**: Node `v26.3.1`, Bun `1.4.5` (embedded in compiled binary), `hc 0.1.23`, Chromium via Playwright
- **Verification scope**:
  - **macOS (`darwin/arm64`)**: Executed end-to-end against real isolated `herdr-core` PTYs, disposable Service + Relay, and packaged Bun `1.4.5` Host daemon (`3` iterations, `60` local + `60` Relay input receipts, `9` script reattach restarts, `9` local + `9` Relay real-client auto-reconnect restarts).
  - **Linux (`/proc/<pid>/smaps_rollup` PSS)**: Parser, process-tree aggregation, report schema, and Markdown formatter are unit-tested with real `/proc/<pid>/smaps_rollup` fixtures in `tooling/bench/host-daemon-memory-metrics.test.ts`; live Linux runtime execution is **unverified** on this macOS host and must be run on a Linux host/container using the same benchmark command below.

## Methodology & Sampling Definitions

- **Whole-process-tree memory**: Walks `ps -Ao pid=,ppid=,rss=,comm=` transitively from `sigo daemon run` PID (recording actual process count without assuming a fixed worker layout so the same benchmark compares baseline, Stage 1 on-demand Runtime/Replica, and Stage 2 single-resident-process builds). Sums `vmmap -summary <pid>` `Physical footprint` on macOS or `/proc/<pid>/smaps_rollup` `Pss` on Linux, alongside summed `ps` RSS and continuous peak polling (`100 ms` RSS + `350 ms` primary footprint loop).
- **Scenarios covered in every iteration**:
  1. **Workbench closed**: Clean Host daemon restart with zero configured Bots/Routines and no connected Workbench; median of 3 whole-tree samples.
  2. **Background configured idle**: Seeds 1 Bot (`BenchIdleBot`) + 2 idle Routines (1 future 24h Schedule Routine + 1 idle Webhook Routine) via real `/api/bots/create` and `/api/routines/create`, restarts Host daemon to capture steady-state boot footprint with no active runs; median of 3 whole-tree samples.
  3. **Workspace outbox pending**: Creates a Workspace (`BMK`), pauses the disposable Service, queues 2 offline task mutations via compiled CLI (`sigo task create ... --no-wait --json`), samples footprint before drain, resumes Service with Workbench closed, and measures end-to-end outbox drain elapsed time (verified from a separate daemonless state dir) and post-drain footprint.
  4. **Sustained multi-terminal output + input receipts**: Mounts 3 real PTYs (`t7` probe + two `128 KiB/s` continuous flood PTYs) simultaneously on both local loopback and encrypted Relay records channels, sustains output for `1.5 s` while polling peak memory, then measures `20` sequential single-byte `input` -> accepted `input_receipt` round-trips per channel using event-driven microtask promise resolution (eliminating the `3 ms` polling quantization from the throwaway prototype).
  5. **Ordinary Host daemon restart**: Explicitly separated into two modes (both record-only; release-gate enforcement belongs to a later ticket):
     - **Script explicit reattach**: Start = existing terminal records channel closes when Host daemon stops; End = newly opened local and Relay channels mount `t7`, receive `KEYS[`, take control, and receive an accepted `input_receipt`, with original PTY PID preserved.
     - **Real client auto-reconnect** (target p95 <= `2000 ms` in ADR-0067, record-only here): Pins `SIGO_PORT` across the restart to match an OS-managed Host daemon, opens real Chromium Workbench pages (local and Relay separately), stops/restarts Host daemon without manual reload or reopen, and measures from channel disconnect until the transport banner clears, fresh PTY output renders, and a newly typed character reaches `core.probe().keys` on the original PTY PID.
- **Percentile method**: Nearest-rank (`sorted[Math.ceil(p * n) - 1]`), matching `tooling/bench/relay-measure.ts`.
- **SIGO-751 transport phase alignment**: Metadata records aligned phase vocabulary (`carrier-connected`, `handshake-complete`, `first-snapshot:terminals`, `live:terminals`, `terminal-first-frame`, `resumed`).

## Baseline Results (`darwin/arm64`, 5-Worker Layout, 3 Iterations)

| Scenario / Metric                                                                 | Value                                                                                     |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Workbench closed — process count (median / max)                                   | `6 / 6`                                                                                   |
| Workbench closed — macOS physical footprint (median / p95)                        | `309.5 MiB / 311.7 MiB`                                                                   |
| Workbench closed — RSS (median / p95)                                             | `590.2 MiB / 591.0 MiB`                                                                   |
| Background configured idle (1 Bot, 2 idle Routines) — process count               | `6 / 6`                                                                                   |
| Background configured idle — macOS physical footprint (median / p95)              | `311.9 MiB / 313.2 MiB`                                                                   |
| Workspace outbox pending — before / after drain (physical footprint, median)      | `313.8 MiB / 312.6 MiB`                                                                   |
| Workspace outbox pending — drain elapsed (p50 / p95 / max), drained w/o Workbench | `1537.85 ms / 1925.22 ms / 1925.22 ms` (`n=3`, `all=true`)                                |
| Sustained output (2x 128 KiB/s floods + probe) — loaded / peak physical footprint | `325.4 MiB / 330.8 MiB`                                                                   |
| Sustained output — peak RSS (median / max)                                        | `598.6 MiB / 601.2 MiB`                                                                   |
| Local `input_receipt` latency under load (p50 / p95 / max)                        | `0.27 ms / 4.20 ms / 12.13 ms` (`n=60`)                                                   |
| Relay `input_receipt` latency under load (p50 / p95 / max)                        | `0.75 ms / 5.58 ms / 13.59 ms` (`n=60`)                                                   |
| Script explicit reattach — local (p50 / p95 / max)                                | `798.28 ms / 992.67 ms / 992.67 ms` (`n=9`)                                               |
| Script explicit reattach — relay (p50 / p95 / max)                                | `813.21 ms / 1007.94 ms / 1007.94 ms` (`n=9`)                                             |
| Script explicit reattach — combined (p50 / p95 / max), PTY PID preserved          | `813.21 ms / 1007.94 ms / 1007.94 ms` (`n=9`, `pidPreserved=true`)                        |
| Real client auto-reconnect — local (recovered / attempts)                         | `0/9` (`auth_lost:9`, HTTP 403), `pidPreserved=true`                                      |
| Real client auto-reconnect — relay (recovered / attempts, p50 / p95 / max)        | `9/9` (`recovered:9`), `961.16 ms / 2037.76 ms / 2037.76 ms` (`n=9`), `pidPreserved=true` |

## Key Baseline Findings

1. **Six resident Bun processes cost ~310 MiB idle physical footprint (~590 MiB RSS)** even with all Workbenches closed and zero active Bot/Routine work.
2. **Event-driven receipt timing removes polling noise**: Sub-millisecond medians (`0.27 ms` local, `0.75 ms` Relay) and tight p95s (`4.20 ms` local, `5.58 ms` Relay) establish a clean no-regression baseline for Stage 1 and Stage 2 changes.
3. **Real client auto-reconnect exposes two real baseline gaps hidden by script explicit reattach**:
   - **Local Workbench (`0/9`, `auth_lost`)**: Even with `SIGO_PORT` pinned across the restart, `LocalOwnerAuth` currently generates a fresh ephemeral secret on every `sigo daemon run`, so existing local Workbench cookies receive HTTP `403` and cannot auto-reconnect without manual reopen.
   - **Relay Workbench (`9/9`, p95 `2037.76 ms`)**: Real browser pages over Relay reliably auto-reconnect to the original PTY (PID preserved `9/9`), with median `961.16 ms` and p95 `2037.76 ms`—just above the `2000 ms` ADR-0067 p95 target, whereas script explicit reattach measured `1007.94 ms` p95.

## How to Re-run (macOS & Linux)

Build the test web bundle and standalone CLI binary first (`Node >= 26`, `Bun 1.4.5`, `hc` on `PATH`):

```sh
pnpm build:e2e
```

### Single-build baseline run

```sh
SIGO_TEST_PERF=1 \
SIGO_TEST_HC="$(command -v hc)" \
SIGO_BENCH_ITERATIONS=3 \
SIGO_BENCH_RECEIPT_SAMPLES=20 \
SIGO_BENCH_RESTART_SAMPLES=3 \
SIGO_BENCH_REPORT_JSON=".scratch/host-daemon-bench.json" \
SIGO_BENCH_REPORT_MD=".scratch/host-daemon-bench.md" \
pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts \
  --project web --workers 1 \
  tooling/tests/host-daemon-memory-benchmark.spec.ts
```

### Alternating baseline vs. candidate A/B run (same linked Computer)

```sh
SIGO_TEST_PERF=1 \
SIGO_TEST_HC="$(command -v hc)" \
SIGO_BENCH_BASELINE="/absolute/path/to/baseline/sigo" \
SIGO_BENCH_CANDIDATE="/absolute/path/to/candidate/sigo" \
SIGO_BENCH_ITERATIONS=3 \
SIGO_BENCH_RECEIPT_SAMPLES=20 \
SIGO_BENCH_RESTART_SAMPLES=3 \
SIGO_BENCH_REPORT_JSON=".scratch/host-daemon-ab.json" \
SIGO_BENCH_REPORT_MD=".scratch/host-daemon-ab.md" \
pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts \
  --project web --workers 1 \
  tooling/tests/host-daemon-memory-benchmark.spec.ts
```

On Linux, the exact same command automatically collects whole-process-tree `/proc/<pid>/smaps_rollup` PSS instead of `vmmap -summary` physical footprint and writes `memoryMetric: "linux_pss"` into the report.
