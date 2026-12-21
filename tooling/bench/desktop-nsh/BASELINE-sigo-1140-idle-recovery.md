# SIGO-1140 Formal Idle/Recovery Benchmark Baseline (ADR-0093)

Date: 2026-12-21
Ticket: SIGO-1140 (parent SIGO-1138; ADR-0093 event-driven Desktop lifecycle and idle release gate)

## Scope and reproducible command

The formal baseline extends `tooling/bench/desktop-nsh` with Gate 10 (`gate10-idle-recovery`):

- Ten required scenarios: `foreground-idle-terminal`, `menu-only-desktop`,
  `disconnected-idle-host-daemon`, `desktop-closed-mobile-connected`,
  `hidden-restored-pane`, `cold-web-open`, `sleep-wake`, `host-daemon-restart`,
  `core-restart`, `active-multipane`.
- Every scenario uses an isolated `/tmp/sigo-b-*` stack (real `herdr-core`, Rust `sigo` Host
  daemon and packaged `Sigo.app`), a warm-up settle, then a default 300 s steady window.
- Evidence is bound to candidate full commit, app version/build (`Contents/Info.plist` with
  `nsh.json` fallback), app bundle/executable digests and optional archive/package digest.
- CPU time, wakeups (interrupt + package idle wakeups) and physical footprint are attributed
  separately to Desktop, Host daemon, herdr-core, WebKit helpers, PTY children; WindowServer
  and external CPU are recorded separately; quiet-machine load/external CPU validity is
  preserved from ADR-0087 (`quiet.valid=false` invalidates the run and requires a rerun).
- Existing Gate 1/2/5/7/8/9 schemas, thresholds, and active key-to-pixel/frame tests are
  unchanged. Gate 10 active-multipane records activity/render/present/key-to-echo evidence while
  existing gates remain the owners of the ADR-0087 active multi-pane budgets.

Repeatable reference-run command (fixed quiet Apple Silicon runner, signed/automation candidate
package and archive from the release workflow):

```sh
node tooling/bench/desktop-nsh/run.mjs --gates gate10 \
  --app apps/desktop/.nsh/out/automation/Sigo.app --mode automation \
  --steady-duration 300 --steady-warmup 15 \
  --candidate-commit "$(git rev-parse HEAD)" \
  --package-archive <Sigo-0.1.27-macos-aarch64.tar.gz> \
  --package-digest "$(shasum -a 256 <Sigo-0.1.27-macos-aarch64.tar.gz> | awk '{print $1}')" \
  --out .scratch/desktop-nsh-bench/sigo-1140-idle
```

The command requires the packaged automation build because runtime measurement hooks and
pane/Web/visibility controls are exposed through the `sigo.automation.v1` seam; the release
pipeline's signed-candidate gate (SIGO-1144) is intentionally not implemented in this ticket.

## 0.1.27 behavior evidence (code paths and reproducible harness tests)

The delivered measurement hooks make the two 0.1.27 idle defects observable in isolated runs:

1. **Equal-state extra native tray commits.**
   - `ComputerController::refresh_projection` (`apps/desktop/ext/sigo-native/src/daemon_supervisor.rs`)
     runs on every 250 ms supervisor tick, calls `MenuBarController::sync_tray`, writes the
     `ShellStore` tray hooks and increments `ComputerSnapshot.revision`.
   - `NativeTrayBridge` (`apps/desktop/src/platform/NativeTrayBridge.tsx`) subscribes to that
     broad revision, re-fetches `SigoComputer.traySnapshotJson()` and always calls `Tray.set`
     with an equivalent menu projection. Each call now records `SigoNativeMetrics.recordTrayCommit`
     (`tray.commits`, `tray.equivalentCommits`, `tray.projectionFetches` in
     `test.runtimeMetrics.snapshot`), and Rust `menu_bar::sync_tray` / `menu_probe` flows are
     unchanged behaviorally.
   - Reproducible tests: `idle-thresholds.test.ts` ("rejects 0.1.27-style equal-state extra
     menu commits and periodic health probes") fails any steady window with non-zero
     `trayEquivalentCommits`/`trayCommits`; `native_metrics.rs` unit tests verify equivalent
     vs changed projection accounting; `SettingsDialog.test.tsx` verifies stable commit
     signatures for equal menu projections.

2. **Periodic health probes on a healthy local connection.**
   - The same 250 ms supervisor loop calls `DaemonHostCoordinator::poll_liveness` every tick
     (`desktop.daemonLivenessPolls`), and when no active environment exists calls the 1 s
     `WorkbenchManager::connect_available_local` probe (`desktop.localConnectProbes`).
     `EnvironmentClient` RPCs count `connectAttempts`, `helloCalls`, `pingCalls`,
     `statusCalls`, `diagnosticsCalls`, `coreStateCalls`, and `reconnectRequests` in
     `crates/sigo-environment-client/src/metrics.rs` and surface through
     `test.runtimeMetrics.snapshot`.
   - Reproducible tests: `metrics.rs` unit test verifies counter increments; the automation
     Rust test asserts `test.runtimeMetrics.snapshot` shape; `runtime-metrics.test.ts` verifies
     delta calculation; `idle-thresholds.ts` fails any healthy steady window with non-zero
     periodic liveness probe deltas.

## Reference-run status

A real 300 s reference-run baseline on the fixed quiet Apple Silicon runner with the 0.1.27
packaged automation candidate (and the subsequent signed candidate package) was **not executed
in this worktree session** because no packaged `apps/desktop/.nsh/out/automation/Sigo.app` or
0.1.27 release archive is present in this environment and the session must not touch the
developer's daily core/display state. The harness, schema, identity binding, metrics
collection, evaluator and unit/Rust tests are complete and reproducible via the command above;
run the command on the reference runner to record the numeric 0.1.27 baseline JSON/REPORT.md
and signed-candidate release limits.

SIGO-1144 wires this Gate 10 evidence into signed-candidate Desktop release publication,
strict release-limit policy/signoff (`tooling/bench/desktop-nsh/release-limits.json`), and
rejection checks. The committed policy remains `pending-reference-signoff` until repeated
controlled reference runs on the fixed runner are recorded; see
[NOTES-sigo-1144-release-gate.md](./NOTES-sigo-1144-release-gate.md) and
[desktop-release-operations.md](../../../docs/agents/desktop-release-operations.md#signed-candidate-idlerecovery-gate-adr-0093).
