# Sigo NSH Desktop Performance Gate Harness (ADR-0087 / SIGO-1058)

Repeatable production benchmark suite for re-verifying ADR-0087 performance gates on the packaged
macOS Apple Silicon NSH Desktop app (`apps/desktop`) over the real local product path:

```text
isolated herdr-core -> Rust sigo Host daemon -> daemon.sock -> packaged Sigo.app (sigo-native)
```

## Prerequisites

1. **Apple Silicon macOS 14+** with Xcode Command Line Tools (`swiftc`), `python3`, and `hc` (`herdr-core`) on `PATH`.
2. **macOS Permissions** granted to the terminal running the harness (checked by `node tooling/bench/key-to-pixel/cli.ts preflight`):
   - Screen Recording (for `ScreenCaptureKit` frame capture in Gates 1, 2 (startup), 7, 8, 9)
   - Accessibility (for window placement, resize sweeps, and HID key/drag/scroll injection)
3. **Packaged app and Host daemon binaries**:
   - Host daemon: `cargo build --release -p sigo-cli` (produces `target/release/sigo`)
   - Packaged NSH app:
     - Automation-enabled build (recommended for per-pane telemetry, startup prompt verification, and `liveResizePresentCount`): `pnpm --filter @sigo/desktop package:automation`
     - Pure release build: `pnpm --filter @sigo/desktop package:mac`
   - Ghostty installed at `/Applications/Ghostty.app` for Gate 1 reference comparisons.

## Quiet-Machine Measurement Rule (ADR-0087)

Timing gates only count on a quiet machine:

- `load_before <= 4.0` (1-minute load average before starting each run).
- During the run, either `load_during.max <= 4.0`, or for multi-pane flood scenarios that raise load
  by themselves, `external_cpu.max <= 400%` (where external CPU excludes `{Sigo.app, sigo-daemon, herdr-core}`
  and their descendant process trees).
- Every gate result records `load_before`, `load_during (mean/max)`, `load_after`, and `external_cpu (mean/max)`.
- By default, `run.mjs` acquires `tooling/accept/device-lock.sh --display` before touching the shared macOS display and releases it on exit.

## Gate Coverage

| Gate                              | Script                          | What It Measures                                                                                                                                                                                                                                                                                                                                                                                                                              | ADR-0087 Threshold                                                                                                                                                                                                      |
| --------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gate1`                           | `gates/gate1-key-to-pixel.ts`   | Product-path key-to-pixel latency on 120 Hz and 60 Hz displays vs Ghostty `hc attach` (`--dp088` runs 200 keys for `DP-088`)                                                                                                                                                                                                                                                                                                                  | NSH p50 `<=` Ghostty p50 at both 60 Hz and 120 Hz                                                                                                                                                                       |
| `gate2-startup`                   | `gates/gate2-startup.ts`        | Cold and warm launch until the prompt is composited on a display and the pane holds control on packaged `Sigo.app`                                                                                                                                                                                                                                                                                                                            | Cold `<= 4000 ms`, warm `<= 2000 ms`                                                                                                                                                                                    |
| `gate2-throughput`                | `gates/gate2-throughput.ts`     | 4-pane & 12-pane `cjk`, `seq`, `htop` flood throughput, main-thread CPU, and post-stop idle FPS                                                                                                                                                                                                                                                                                                                                               | Frame p95 `<= 8.3 ms`, main-thread `< 30%`, idle `0 FPS`                                                                                                                                                                |
| `gate5`                           | `gates/gate5-memory.ts`         | 12-pane idle & active physical footprint (`/usr/bin/footprint`), RSS, optional `vmmap`, and WebKit XPC helper totals                                                                                                                                                                                                                                                                                                                          | NSH footprint within ADR-0087 memory budget                                                                                                                                                                             |
| `gate7`                           | `gates/gate7-multiplex-load.ts` | 11-pane `htop` (60 FPS ANSI+CJK) and 11-pane `mixed` (`4x cat 50MB + 4x seq 2M + 3x htop`) with 12th interactive pane + backend `herdr-core` CPU isolation                                                                                                                                                                                                                                                                                    | 12th pane p50 `<=` standalone Ghostty; client render p95 `<= 8.3 ms`                                                                                                                                                    |
| `gate8`                           | `gates/gate8-resize-scroll.ts`  | Live window resize, native `sigo.divider` drag, windowed & native fullscreen tearing (DEC 2026), and 120 Hz inertial scrollback                                                                                                                                                                                                                                                                                                               | 0 blank / 0 stale / 0 torn frames; present p95 `<= 8.3 ms`; idle `0 FPS`                                                                                                                                                |
| `gate9`                           | `gates/gate9-steady-cpu.ts`     | QuickJS stall check during divider drag, mouse button down to content on screen for a tab, a Space and an agent (12 Spaces, 60 terminals, 20 agents), and 12-agent steady-state (`steady-agent.py`) CPU time measurement                                                                                                                                                                                                                      | 0 stalls `> 1` frame; content of a click p95 `<= 50 ms`; steady-state CPU within budget                                                                                                                                 |
| `gate10` (`gate10-idle-recovery`) | `gates/gate10-idle-recovery.ts` | ADR-0093 formal idle/recovery baseline: 10 scenarios over isolated core/Host daemon/app, warm steady windows (5 minutes idle, 1 minute recovery), per-role CPU/wakeups/physical memory (Desktop, Host daemon, herdr-core, WebKit helpers, WindowServer, external), candidate commit/version/digest binding, equal-state menu commits, liveness probes and hidden frames; writes `release-evidence.json` for the signed-candidate release gate | Zero extra menu commits, zero periodic liveness probes, zero hidden frames, idle Desktop/Host CPU mean `<= 1%`, disconnected idle daemon wakeups `<= 1/min`, quiet validity; active multi-pane retains existing budgets |

## Working agent CPU diagnostic

Run on macOS with a packaged automation build, the matching release Host binary,
`hc` on PATH and Python 3. Leave the benchmark window unobscured. The script takes
the display lock and creates an isolated core, Host and 22 terminal tabs.

```sh
SIGO_BIN="$PWD/target/release/sigo" node tooling/bench/desktop-nsh/working-cpu.ts /path/to/Sigo.app
```

Each JSON line reports a ten-second sample after settling. Compare all idle,
four Working and one Needs you with static text, four animated titles at 10 Hz,
titles plus visible text, and title-only traffic while minimized. CPU percentages
use one logical CPU as 100%. Desktop, Host and core are separate. Bytes and renders
refer to the first pane. Samples with `quiet: false` are diagnostic only. Use
Gate 10 for release evidence.

## Usage

```sh
# Print all CLI flags
node tooling/bench/desktop-nsh/run.mjs --help

# Validate configuration and print execution plan without launching apps or measurements
node tooling/bench/desktop-nsh/run.mjs --dry-run --gates all

# Run the full quiet-machine suite (writes gate*.json, summary.json, and REPORT.md)
node tooling/bench/desktop-nsh/run.mjs --gates all --out .scratch/desktop-nsh-bench/sigo-1058

# Run Gate 2 startup with enough warm launches for a meaningful p95
node tooling/bench/desktop-nsh/run.mjs --gates gate2-startup --startup-trials 30

# Run Gate 1 in DP-088 200-key mode with both Immediate and FIFO present modes
node tooling/bench/desktop-nsh/run.mjs --gates gate1 --dp088 --include-fifo

# Run Gate 5 with an active Web surface (for SIGO-1062 cutover memory re-verification)
node tooling/bench/desktop-nsh/run.mjs --gates gate5 --include-web-surface

# Run Gate 9 on packaged NSH Sigo.app
node tooling/bench/desktop-nsh/run.mjs --gates gate9

# Re-generate summary.json and REPORT.md from existing gate*.json files
node tooling/bench/desktop-nsh/run.mjs --report-only .scratch/desktop-nsh-bench/sigo-1058

# Run the formal idle/recovery baseline (Gate 10) against a packaged candidate:
#   - warm steady window of 300 s in the four idle scenarios and 60 s in the six recovery ones
#   - candidate identity bound to full commit, app version and package digest
#   - requires the automation build because the runtime measurement hooks and pane controls
#     are exposed only through the `sigo.automation.v1` seam
node tooling/bench/desktop-nsh/run.mjs --gates gate10 \
  --app apps/desktop/.nsh/out/automation/Sigo.app --mode automation \
  --steady-duration 300 --recovery-duration 60 --steady-warmup 15 \
  --candidate-commit "$(git rev-parse HEAD)" \
  --package-archive .scratch/release/Sigo-0.1.27-macos-aarch64.tar.gz \
  --package-digest "$(shasum -a 256 .scratch/release/Sigo-0.1.27-macos-aarch64.tar.gz | awk '{print $1}')" \
  --out .scratch/desktop-nsh-bench/sigo-1140-idle

# Focus one or more Gate 10 scenarios for diagnostics (verdict still reports missing scenarios)
node tooling/bench/desktop-nsh/run.mjs --gates gate10 --scenarios foreground-idle-terminal,menu-only-desktop
```

### Gate 10 runtime measurement hooks (ADR-0093)

The app exposes monotonic counters only (no optimization behavior), read through the automation seam:

- `test.runtimeMetrics.snapshot` returns `{ tray, desktop, environment }` counters: native `Tray.set` commits and equal-projection commits (`NativeTrayBridge` / `SigoNativeMetrics.recordTrayCommit`), tray projection fetches, supervisor periodic ticks/projection refreshes/tray syncs, daemon liveness polls, `connect_available_local` periodic probes, and `EnvironmentClient` connect/hello/ping/status/diagnostics/core-state calls.
- `tooling/bench/desktop-nsh/lib/idle-metrics.ts` samples per-role process usage through the compiled `helpers/process-usage.c` (`proc_pid_rusage`) for CPU time, wakeups, and physical footprint, plus `ps`/`lsappinfo` role discovery. WindowServer CPU and external load remain separate.
- Evidence is written to `gate10.json` and strict release evidence to `release-evidence.json` (`schemaVersion: 2`, `kind: sigo.desktop.idle-release-evidence`), bound to full candidate commit, app version, archive SHA-256, runner hardware/OS, quiet conditions, and all required scenarios. Summary/REPORT.md include candidate identity and per-scenario quiet validity. A noisy run is invalid (`quiet.valid=false`) and fails with a rerun reason.
- Gate 10 `cold-web-open` records the first actionable Web view, native open/feedback acknowledgement, terminal startup time, idle physical footprint before WebKit allocation, and WebKit helper counts before/after demand; terminal-only startup must show zero WebKit helpers before first demand, the synchronous open acknowledgement must report `visible=true, ready=false` so native loading feedback precedes WebKit readiness, and the evaluator requires `0 < firstActionableMs <= 4000 ms` with the feedback ack no later than first-actionable (see `NOTES-sigo-1150-lazy-webkit.md`).
- Gate 10 `desktop-closed-mobile-connected` closes the last workbench window (keeping Desktop menu-only) and holds a real trusted-device encrypted Relay/account protocol fixture channel open against the isolated Host daemon; evidence records the fixture kind and explicit limitation that it is not the native Mobile app binary or Mobile UI screen.
- On 0.1.27-era behavior, the supervisor loops refresh/increment the tray snapshot every 250 ms and probe liveness on a 1 s cadence, so Gate 10 intentionally fails the zero-extra-commit and zero-liveness-probe assertions until downstream tickets drive those counters to zero.
- SIGO-1143 replaces the broad-snapshot tray fetch with a typed latest-value projection and records NSH 0.10.1 equal-commit AppKit evidence in [NOTES-sigo-1143-tray-projection.md](./NOTES-sigo-1143-tray-projection.md).

### Release gate and numeric limits signoff (ADR-0093 / SIGO-1144)

No Desktop release waits for Gate 10 ([ADR-0093](../../../docs/adr/0093-event-driven-desktop-and-idle-release-gate.md#release-evidence-p1-p5), amended 2026-12-28). Run it by hand, or through `desktop-candidate.yml`, to measure idle CPU and recovery. It binds `release-evidence.json` to the measured automation app and, with `--signed-package-app`, to the signed archive. The signed release binary strips automation hooks, so the measured automation app is distinct from the signed GUI binary; see `docs/agents/desktop-release-operations.md`.

Verify a candidate locally:

```sh
node tooling/bench/desktop-nsh/release-evidence.mjs verify \
  --evidence .scratch/desktop-nsh-bench/release-candidate/release-evidence.json \
  --policy tooling/bench/desktop-nsh/release-limits.json \
  --commit "$(git rev-parse HEAD)" \
  --version 0.1.27 \
  --archive .scratch/desktop-nsh-bench/nsh-artifacts/Sigo-0.1.27-macos-aarch64.tar.gz
```

`release-limits.json` starts as `pending-reference-signoff` with the initial 1% Desktop/idle Host daemon CPU engineering targets and ADR-0072/0087 limits. To set the limits, collect at least three passing quiet 300 s Gate 10 reference runs of the same candidate commit/version/archive digest on the same fixed reference runner (same runner hardware, OS, hc, and Node versions), then record the signed-off policy. Signoff derives each numeric limit from the worst observed value across all runs times a documented 1.5 margin, rounded up to 0.01 and hard-capped by the engineering/ADR limits (observed worst above a cap rejects signoff); each reference run's SHA-256 and observed values are stored:

```sh
node tooling/bench/desktop-nsh/release-evidence.mjs signoff \
  --policy tooling/bench/desktop-nsh/release-limits.json \
  --out tooling/bench/desktop-nsh/release-limits.json \
  --run <run1>/release-evidence.json --run <run2>/release-evidence.json --run <run3>/release-evidence.json
```

Signoff rejects fewer than three runs, noisy/incomplete runs, mixed runner/candidate identities, and runs that exceed proposed limits. Active multi-pane key-to-pixel/frame budgets in Gates 1, 2, 7, 8, 9 remain unchanged; Gate 10 active-multipane retains the `<= 8.3 ms` present p95 budget and records key-to-echo p50/p95.

## Unit Tests

Pure quiet-guard, geometry, process-metric parser, threshold evaluator, CLI planner, and report
generator tests run under Vitest's `tooling` project:

```sh
pnpm vitest run --project tooling tooling/bench/desktop-nsh
```

## Compare pane interactions with Herdr App

Use the optimized NSH automation app and a release Host daemon built from the same Sigo checkout.
Use the official Herdr App binary and set `SIGO_TEST_HC` to the same absolute, pinned `hc` for
both products. The collector needs Node, `swiftc`, macOS Accessibility and Screen Recording,
and the same display as the foreground window. The analyzer needs Python and Pillow 12.2+.

```sh
cargo build --release --locked -p sigo
pnpm exec turbo run build --filter=@sigo/web
pnpm --filter @sigo/desktop package:automation
export SIGO_TEST_HC="$(command -v hc)"
export SIGO_BENCH_PANE_ROI=1 SIGO_BENCH_PANE_REQUIRE_READY=1 SIGO_BENCH_PANE_QUIET=1
sigo_app="$PWD/apps/desktop/.nsh/out/automation/Sigo.app/Contents/MacOS/Sigo"
herdr_app="$HOME/Applications/Herdr.app/Contents/MacOS/Herdr"
driver=$(node --input-type=module -e 'import {ensureDesktopDriverBinary} from "./tooling/bench/desktop-nsh/lib/native-driver.ts"; console.log(ensureDesktopDriverBinary());')
"$driver" displays
"$driver" display-cadence 2
for load in idle output; do
  node tooling/bench/desktop-nsh/pane-latency.mjs sigo "$load" 25 2 \
    ".scratch/pane-latency/sigo-$load" "$sigo_app" "$PWD/target/release/sigo"
  node tooling/bench/desktop-nsh/pane-latency.mjs herdr "$load" 25 2 \
    ".scratch/pane-latency/herdr-$load" "$herdr_app"
done
python3 tooling/bench/desktop-nsh/analyze-pane-latency.py .scratch/pane-latency/sigo-idle
```

Replace the example display ID with the same fixed-refresh display for every run. Use the same
keyboard input source and shell fixture, keep the benchmark window foregrounded, and record each
condition even when another process interrupts a run. Test both product orders when repeating
the matrix. Each invocation uses isolated app state and an isolated core, and saves its window
bounds, measured refresh period, binary hashes and versions, system load, raw events, and
presentation timestamps. ROI mode measures sampled BGRA pixels without image encoding in the
capture callback. Run a short separate calibration with ROI mode off to retain representative
PNGs. Keep the capture mode fixed across latency comparisons. The `output` scenario uses the same existing PTY probe for both apps,
with repeated ANSI output and graphics in the original pane. Herdr App uses an isolated shortcut
file so the same physical commands trigger split and Close in both apps. Its Close ends the
terminal, and Sigo Close preserves it.

Four warm-ups precede the measured samples. Each set of 25 yields 50 observations for each
split axis, each prompt axis, explicit Close, and exit collapse. `SIGO_BENCH_PANE_WIRE=1` enables
a separate Sigo-only diagnostic run that timestamps core requests and responses. Run the
comparison without that proxy. The analyzer scores layout and prompt pixels independently of
the application, verifies exit against the shell and the core, and ranks missing outcomes
as failures. The collector can restore a Sigo pane left open at the cutoff via a scoped Close
after capture, and records that recovery separately. The ZLE input proof records a control key accepted by the shell after the split.
Sigo's sampled input-control state, the shell proof, and visible prompt are separate observations.
ScreenCaptureKit gives the first _captured_ complete changed frame, so capture gaps and missing
frames remain a measurement limitation. The quiet guard rejects a busy start when enabled. Each completed run records the sampled
system load, external CPU, and quiet-machine verdict in `quiet.json`. Results outside those
limits are diagnostic.
