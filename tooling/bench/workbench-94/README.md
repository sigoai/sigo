# Sigo 94-Pane Production-Scale Desktop Benchmark (`SIGO-458`)

Reproducible same-machine desktop benchmark reproducing Sigo's heavy multi-project workflow without touching the developer's daily `herdr-core`, `HC_SOCKET`, or `~/.sigo` profile.

## Topology & Scale

- **Window**: `1440x900` pt on a `2x` Retina display (`2880x1800` physical pixels).
- **Local `default` isolated core**:
  - `9` Spaces, `40` Tabs, `90` mounted local panes (`84` live + `6` mounted finished).
  - `90` live local terminals + `60` finished local terminals (`150` local directory entries).
  - Foreground Tab (`Space 1 / Tab 1`): `2`-pane horizontal split (`left`: controllable workload pane; `right`: interactive echo pane).
  - `5` background `In progress` (`OSC 7501` `state=working`) sessions distributed across hidden background Tabs.
- **Loopback `Machine target` (`bench-remote`)**:
  - Second isolated `herdr-core` wired via a local `--via` wrapper (no SSH or external host needed).
  - `1` Space, `4` Tabs, `4` mounted live panes.
- **Total mounted across workbench**: **`10` Spaces, `44` Tabs, `94` Panes** (`88` live surface canvases + `6` mounted finished exit bars).

## Four Standard Workloads

1. `idle`: Foreground dual-pane Tab visible; all background and neighbor sessions silent.
2. `neighbor-10hz`: Left neighbor pane refreshes at `10 Hz`; right foreground pane idle + interactive typing.
3. `agent-title-churn`: `5` hidden `In progress` sessions each emit `10 Hz` `OSC 0` braille spinner title updates (`50` events/s total); foreground dual-pane Tab idle + interactive typing.
4. `neighbor-cjk-flood`: Left neighbor pane streams high-throughput `24`-bit/`256`-color ANSI SGR + Chinese, Japanese, Korean, and ASCII mixed text while right foreground pane measures interactive typing and mixed CJK screen rendering.

## Prerequisites

1. Build desktop, Host daemon, and Web bundles with acceptance/test hooks enabled:
   ```sh
   pnpm build:test
   ```
2. For ScreenCaptureKit `key-to-pixel` latency capture, run from a terminal granted macOS **Screen & System Audio Recording** permission (`--k2p-driver window`, default: captures the Electron window independently via `SCContentFilter(desktopIndependentWindow:)` + focus-emulated CDP key dispatch without stealing macOS frontmost focus or switching global IME; pass `--k2p-driver hid` for frontmost OS `CGEvent` HID injection via `tooling/bench/key-to-pixel/cli.ts`):
   ```sh
   node tooling/bench/key-to-pixel/cli.ts preflight
   ```

## Archived Baseline & Post-Change Comparison (`SIGO-458` -> `SIGO-463`)

- Pre-change baseline JSON (`SIGO-458`): `docs/research/data/sigo-458-workbench-94-baseline.json`
- Pre-change baseline summary & hotspot attribution (`SIGO-458`): `docs/research/data/sigo-458-workbench-94-baseline.md`
- Post-change integrated JSON (`SIGO-463`): `docs/research/data/sigo-463-workbench-94-after.json`
- Same-machine before/after comparison report (`SIGO-463`): `docs/research/data/sigo-463-workbench-94-comparison.md`

## ADR-0049 Acceptance (`SIGO-531`)

- Baseline / after JSON (two runs each): `docs/research/data/sigo-531-workbench-94-{baseline,after}{,-repeat}.json`
- Marginal pane memory: `docs/research/data/sigo-531-workbench-94-marginal.json`; switch frame sampling: `docs/research/data/sigo-531-local-switch-frames.json`
- Before/after report with target verdicts: `docs/research/data/sigo-531-workbench-94-comparison.md`

## Attach Channels & Marginal Pane Memory (`SIGO-531`)

- The desktop Host daemon reaches the isolated host core through a counting Unix-socket proxy (`attach-proxy.ts`, its own process, bytes forwarded unchanged). At the end of each steady window the report records open `terminal.attach` channels (observe / active), terminals holding more than one channel, and mounted terminals (`window.sigoTerminalRuntime.mounted()` after ADR-0049, live surface canvases before it). "Host daemon -> Core Sockets" now counts Host daemon connections to the proxy, which mirrors them one-to-one to the core.
- `--marginal-panes <n>` (formal default `40`, smoke `0`) adds `n` idle never-shown panes after the workloads and reports the total physical footprint delta per added pane. Run it as its own pass so flood residue does not skew it: `--workloads idle --skip-k2p --marginal-panes 40`.
- With the workbench runtime only the shown Tab has DOM; the topology check accepts runtime-mounted terminals instead of DOM Tabs. Background Presize is waited out before sampling.

## Usage

```sh
# Quick isolated 94-pane smoke check (skips ScreenCaptureKit key-to-pixel when --skip-k2p is set)
node tooling/bench/workbench-94/run-bench.ts --smoke --skip-k2p

# Quick isolated 94-pane smoke check including primary-display key-to-pixel
node tooling/bench/workbench-94/run-bench.ts --smoke

# Formal baseline / post-change sampling (auto-runs 120Hz and 60Hz key-to-pixel when both displays are connected)
node tooling/bench/workbench-94/run-bench.ts --out .scratch/workbench-94/run

# Re-render same-machine before/after comparison Markdown from archived JSON reports
node tooling/bench/workbench-94/compare.ts \
  --before docs/research/data/sigo-458-workbench-94-baseline.json \
  --after docs/research/data/sigo-463-workbench-94-after.json \
  --out docs/research/data/sigo-463-workbench-94-comparison.md

# Single-display host: explicitly specify 120Hz or 60Hz per run
node tooling/bench/workbench-94/run-bench.ts --hz 120 --out .scratch/workbench-94/run-120hz
node tooling/bench/workbench-94/run-bench.ts --hz 60 --out .scratch/workbench-94/run-60hz
```
