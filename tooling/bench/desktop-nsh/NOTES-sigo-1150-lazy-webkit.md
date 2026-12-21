# SIGO-1150 Demand-Allocated WebKit and Web Surface State

Date: 2026-12-21
Ticket: SIGO-1150 (parent SIGO-1138; ADR-0093 Web surfaces, demand and process lifetime)

## Repo-side change

- `SigoWebViewComponent` no longer schedules `WKWebView` construction on mount. The native view
  records `demanded` on the first `visible=true` prop (explicit Web tab open, Explainer Peek, or a
  restored visible Web surface) or a native visibility demand, and only then builds the single
  per-window `WKWebView`. Terminal-only launch, sign-in, appearance sync, and all native shell
  projections therefore run with zero WebKit helpers.
- `WebSurfaceView.tsx` latches demand for the lifetime of the open window and keeps
  `sigo.webview` hidden rather than unmounted after first open. The loading skeleton
  (`web-surface-skeleton`, title + `Loading...`) renders synchronously from the typed
  `WebSurfaceSnapshot.visible`/`!ready` state before WebKit finishes building. Closing the last
  window unmounts the window subtree, drops the native component, tears down the `WKWebView`, and
  clears the demand latch; reopening a restored visible surface demands a new instance.
- Hidden surfaces pause presentation and visibility-dependent work:
  - the native container stays hidden; document-start bridge script installs
    `window.__sigoSetSurfaceVisible(bool)`, `window.__sigoSurfaceVisible`,
    `data-sigo-surface-visible`, a `sigo-surface-visibility` event, and paused CSS animations;
  - outgoing desktop bridge frames (`SyncPreferences`, `SyncShortcuts`, navigation, JWT, etc.) are
    queued (bounded at 32) while the surface is hidden and flushed when it becomes visible again;
  - Web discovery-refresh and Bot streaming-text pacing listen to the same visibility event.
  - Opened Web tabs keep the existing bounded pool (`MAX_WEB_TABS = 8`) and stay mounted while
    hidden, so drafts, selection/caret, and scroll survive tab switches for the window lifetime.
- Pre-WebKit shell data uses the typed `WindowChromeSlice` projection: `themePreference`, `theme`,
  and `density` are projected by `sigo-shell-client`, seeded from the native appearance controller
  and persisted theme before any WebKit exists, and consumed by `App.tsx`, `DesktopShell`, and
  native Appearance settings. The persisted `appearance.json` contract is unchanged.
- Gate 10 `cold-web-open` evidence now records `firstActionableMs` (first actionable view),
  `openTabAckMs` (native open/feedback acknowledgement), `terminalStartupMs` (launch to connected
  interactive terminal), `idlePhysicalFootprintMiB` before first open, and WebKit helper process
  counts before/after demand. Existing release-evidence packaging/verification includes these
  fields under `scenarios[].coldWebOpen`; the Gate 10 evaluator requires a bounded positive
  `firstActionableMs` (`<= 4000 ms`, aligned with the cold-startup budget) and requires
  `openTabAckMs <= firstActionableMs`, while the synchronous open acknowledgement asserts
  `visible=true, ready=false` so the loading skeleton precedes WebKit readiness. The NSH lazy
  fixture test covers cold -> immediate skeleton -> ready clears skeleton -> hide pauses.

## Verification scope

- Rust unit tests cover typed appearance projection/deduplication and pre-WebView persisted layout
  theme application; `sigo-shell-client` and `sigo-native` unit suites pass.
- TSX tests cover the lazy Web surface fixture (cold -> immediate skeleton -> hidden without
  unmounting).
- Packaged automation E2E `tooling/tests/desktop-native-web-lazy.spec.ts` against an isolated real
  `herdr-core` and managed Host daemon covers terminal-only launch with zero new WebKit helper
  PIDs, first open feedback state/allocation, one shared instance across tabs, hidden pause/flush,
  tab switch draft/selection/scroll retention, last-window close WebKit release, and restored
  visible surface reopen demand.
- Existing Web surface/hosting/carrier E2E specs were updated to open a Web tab explicitly
  instead of waiting for startup prewarm.
- Session verification: `cargo test -p sigo-shell-client`, `cargo test -p sigo-native --lib`,
  `pnpm vitest run --project tooling tooling/bench/desktop-nsh`, `pnpm types:check`,
  `pnpm lint`, and TSX `test:nsh` (new lazy Web surface test plus existing suites; three unrelated
  settings fixtures fail on a stale pre-existing `desk-settings-dialog` expectation) passed.
  Packaged automation E2E passed for `desktop-native-web-lazy.spec.ts`,
  `desktop-native-web-surface.spec.ts`, `desktop-native-window-lifecycle.spec.ts`,
  `desktop-native-tray-projection.spec.ts`, `desktop-native-smoke.spec.ts`, and the offline
  `desktop-native-hosting.spec.ts` DP-119 case.
- The formal five-minute Gate 10 quiet-runner evidence (including a fresh cold Web open
  measurement) was not executed on the fixed reference runner in this session; the schema,
  scenario instrumentation, report output, and release-evidence integration are unit-tested, and
  the packaged automation E2E exercises the same lifecycle on this machine. Record the signed
  candidate evidence with the Gate 10 command in the README.
