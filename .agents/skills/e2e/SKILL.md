---
name: e2e
description: Sigo Playwright end-to-end test authoring and review workflow. Activate when writing, fixing, or reviewing `tooling/tests/*.spec.ts`, or choosing test layers and assertions across protocol fixtures, browser tests, real isolated core, or desktop/device verification. Covers account access, observation, takeover, probe byte/PTY size assertions, red-green proof, false-green detection, evidence, and unverified scope.
---

# Sigo E2E Authoring & Verification

Pick the lowest test layer that reliably catches the regression, and anchor assertions on externally observable outcomes.

Shared isolated-core setup, cleanup, and evidence formats live in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md). This skill covers test-layer selection, red-green proof, and false-green traps.

## Test Layers

Unit tests run in Vitest (configured in root `vitest.config.ts` across `web`, `mobile`, `relay`, `tooling`, and package projects; run a single layer via `pnpm vitest run --project <name>`). Playwright end-to-end tests live in `tooling/tests/*.spec.ts`, with Unix-socket protocol fixtures as the lowest E2E layer:

| Layer            | Entrypoint                                                                             | Best for Catching                                                                            | Cannot Prove                                   |
| ---------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Protocol fixture | `createServer` / `startCore` fixture mode in `tooling/tests/*.spec.ts`                 | Single-use grants, API auth, layout version conflicts, push dedupe, relay ciphertext/replays | `hc` wire compatibility, real PTY bytes & size |
| Local workbench  | Playwright `page` + `startLocalEnvironment` (local owner) + fixture or isolated core   | Observing, takeover, Spaces, Inbox, command palette, panes, layouts, new terminal flows      | Accounts, relay, trusted devices, prod core    |
| Account + relay  | Playwright `page` + `startLinkedEnvironment` (local Worker + `sigo login` Host daemon) | Sign-in, opening computers via relay, grants, approvals, revoke/restore, reconnect, push     | Prod core, live Cloudflare relay               |
| Real core        | Same Playwright specs + `SIGO_TEST_HC`                                                 | `hc` `hello`/`terminal.attach`/`doc.*`, real PTY, takeover, CLI interop, real notifications  | Physical mobile devices, live APNs/FCM/relay   |
| Desktop          | `_electron` + real core (`SIGO_TEST_DESKTOP=1`)                                        | Electron bridge, offline discovery, window lifecycle, desktop shortcut/paste paths           | Requires graphical display session             |
| Physical device  | Manual or device-automation verification (`verify-mobile`)                             | iOS/Android touch, OS IME, rotation, VoiceOver/TalkBack                                      | Outside automated CI                           |

`pnpm dev` (daily core or `--dev-core`) is for interactive development only, never for acceptance evidence.

Layer selection order:

1. API state, grants, encryption, or version conflicts only → protocol fixture without real core (`workbench-contract.spec.ts` covers transport parity).
2. Visible UI or multi-page browser flows → local workbench (`startLocalEnvironment`) on protocol fixture by default.
3. Account, relay, trusted-device, or push semantics → account + relay (`startLinkedEnvironment`; use `linked.signInLocal(page)` when testing local owner + remote device side-by-side).
4. `hc` wire protocol, PTY output/sizing, `hc attach`, or real terminal state → real core (`SIGO_TEST_HC`).
5. Electron compositing or native shell capabilities (titlebar, native menus/shortcuts, tray, login item, deep links, window close/reopen, Host daemon host lifecycle, `sigo-local://`) → desktop layer (`SIGO_TEST_DESKTOP=1`).
6. Native touch, OS IME, rotation, screen readers, real push delivery → mobile verification (otherwise mark unverified).

Always ask when editing core contexts (`terminals`, `access`, `layout`, `environment`, `notifications`): "Which existing spec would fail if this regressed?" Add one if none exists.

## Targeted Regressions for Canvas / Scene Changes

When changing canvas lifecycle or grid handoff (Host frames, guard layers, hidden scene restoration), run `terminal-viewport.spec.ts`, `terminal-tab-switch.spec.ts`, and `control-holder.spec.ts` first; if Electron compositing is affected, also run `desktop-terminal-resize.spec.ts` with an isolated core.

## Assertion Targets

Guard one regression per test at the strongest public boundary—never assert internal state.

### Account Access

- Untrusted devices calling `POST /api/connect` receive 401; unauthenticated `/api/terminals` or session-scoped `/api/challenge` receive 401.
- Opening a computer for the first time requests a grant exactly once; reload and reconnect reuse the existing trust.
- Presenting someone else's `AccessSession` without the matching device key returns 403.
- Disconnecting invalidates the old session (401), and reconnecting restores access using the device key.
- Host daemon's local workbench listener rejects requests without a valid local-owner cookie, non-loopback `Host`, or cross-origin non-GET `Origin` with 403 (see `apps/host-daemon/test/local-owner.test.ts` and `tooling/tests/local-workbench.spec.ts`).

### Observing (Without Typing)

- `captureScreen` reads canvas `fillText` output (UI projection, not PTY truth).
- Takeover is implicit with no "read-only" label. Web and Desktop take control on attention ([ADR-0016](../../../docs/adr/0016-size-follows-attention.md)), so do not assert `grid` never changes on open; instead assert probe `pid` and `keys` stay unchanged while observing and scrolling never changes `grid`.
- After reload or reopen, `pid` stays unchanged and the screen reflects current output.

### Takeover

- Alternating input across clients resizes PTY `grid` to the latest controlling device, appends exact ordered bytes to `keys`, and keeps `pid` constant.
- Simultaneous typing across two browsers on the same generation grants control to one and returns 409 to the other without auto-replaying the rejected input. The displaced client displays `<Device> just typed` / `<Device> just typed in this terminal` until it types again.
- After handoff, inputs and resizes sent on the stale generation are dropped (verified via exact probe `keys`).
- Direct CLI `hc attach` (`direct-viewer.py`) can still type and resize without displaying `<Device> just typed` in the browser.

### Probe Bytes & PTY Size

`docs/prototypes/dual-viewer/probe.py` runs inside a real PTY and exposes JSON over `$ROOT/probe.sock`:

```json
{ "pid": 123, "grid": [80, 24], "keys": "410d" }
```

- `keys` is lowercase hex of raw bytes received (`A` = `41`, Enter = `0d`, Ctrl+C = `03`, `"你好"` = `e4bda0e5a5bd`).
- Compare `grid` as `[cols, rows]` arrays, never derived from screenshots or DOM sizes.
- Poll with `expect.poll(() => readProbe(monitor))` instead of sleeping once.
- IME composition tests must prove Enter during composition sends nothing to PTY (`keys` stays empty) and committing transmits the full UTF-8 bytes plus `0d`.

### Layout, Relay & Notifications

- **Layout**: inspect core's document version via `layoutRpc(coreSocketPath, "doc.get")`; verify conflict replay increments version while preserving unknown fields and valid panes.
- **Relay**: capture WebSocket frames and verify plaintext `KEYS[`, its base64, and `AccessSession` never appear; verify tampered frames and replayed requests are rejected.
- **BootstrapGrant**: test rejection paths (replay, wrong `aud`, wrong `cnf`, wrong account) against real Host daemon via `tooling/tests/environment-client.ts` expecting 403 `invalid_grant`.
- **Push**: point `SIGO_EXPO_PUSH_ORIGIN` to a local stub, verify payloads omit terminal names, decrypt `sealed` with AAD `Sigo push v1\n<registration>`, and assert delivery/read/handled/replaced states.

## Reuse Existing Fixtures

Do not reimplement harness bootstrapping:

- `tooling/tests/local-environment.ts` (`startLocalEnvironment`): real `sigo start` Host daemon without account/relay (default for browser flows).
- `tooling/tests/linked-environment.ts` (`startLinkedEnvironment`): local Worker + `sigo login` Host daemon for account/relay/device/push flows.
- `tooling/tests/api-probe.ts` (`installApiProbe`): intercepts `/api/*` across both encrypted relay tunnels and local loopback fetches (`hold`, `release`, `lose`, `pageAccessSession`).
- `tooling/tests/host-daemon-fixture.ts` (`runHostDaemon`, `runLogin`, `runSigo`): runs built `@sigo/host-daemon` CLI binary.
- `tooling/tests/account-fixture.ts` (`startAccountSite`, `signInAs`) and `apps/server/test/accounts.ts`.
- `tooling/tests/core-fixture.ts` (`readProbe`, `captureScreen`, `captureInput`, `layoutRpc`) — install `captureScreen` / `captureInput` / `installApiProbe` before `page.goto`.
- `tooling/tests/scene-fixture.ts` (`waitForScene`, `openTerminalScene`) and `tooling/tests/canvas-probes.ts` (`requireScreenText`).

Each test uses a fresh `mkdtempSync` root, `SIGO_PORT=0`, and releases every resource in `finally`. Never read or write `~/.sigo`. Name all new Playwright tests and comments in English (keep CJK test data intact when testing CJK/IME behavior).

## Workflow

1. **State layer, command, and expected result before editing**:
   ```text
   Layer: real core
   Command: SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test --config tooling/tests/playwright.config.ts tooling/tests/observe.spec.ts -g "<test name>"
   Expected: 1 passed; probe keys=410d420d, grid follows takeover, pid unchanged
   ```
2. **Choose lowest layer & assert public boundaries** (at least one UI/external behavior assertion and one probe/API assertion).
3. **Write the minimal test** with a single path and deterministic `finally` cleanup.
4. **Prove Red before Green**: temporarily break the behavior under test or flip the assertion to verify the failure points at the intended assertion (not startup/locator/timeout), then restore immediately.
5. **Run Green and full verification**:

```sh
pnpm exec playwright install chromium   # first time only
pnpm build:test && pnpm exec playwright test --config tooling/tests/playwright.config.ts
SIGO_TEST_HC="$(command -v hc)" pnpm test
pnpm check:full                         # when reproducing the full suite locally
```

Useful Playwright flags: `--headed`, `--ui`, `--debug`, `--workers=1`, `--trace=on`, and `SIGO_TEST_BROWSER=chrome`.

## False-Green Traps

1. **Default runs skip real core** (`SIGO_TEST_HC` unset). Never claim `hc` wire compatibility from fixture-only runs.
2. **Skipped is not passed**: inspect passed/skipped counts, not just exit code.
3. **Silent conditional assertions**: avoid `if (core.monitor)` guards that hide missing coverage; either assert both modes or call `test.skip` explicitly.
4. **Canvas is not PTY**: always verify exact bytes and dimensions via `probe.sock`.
5. **Fixture tautology**: fixture mode echoes its own state; real core is required to prove `hc` compatibility.
6. **Hex casing mismatch**: compare `keys` as lowercase hex.
7. **Stale builds**: run `pnpm build:test` (sets `VITE_SIGO_TEST_HOOKS=1`) before invoking `playwright test` directly.
8. **Shared state dirs or ports**: always isolate `SIGO_STATE_DIR` and use `SIGO_PORT=0`.
9. **Non-concurrent takeover tests**: hold both takeovers on the same generation before releasing.
10. **UI-only assertions**: back UI status text with API or probe assertions.
11. **Masking hangs with huge timeouts**: fix root causes rather than inflating `expect.poll` timeouts.
12. **Process leaks**: clean up every spawned Host daemon/core in `finally`.

## When Real Core Is Mandatory

Set `SIGO_TEST_HC` whenever verifying or changing `hc` wire messages (`hello`, `terminal.list`, framed `terminal.attach`, `resize_notifications`, `doc.get`/`doc.set`), real PTY bytes/grid/PID stability, `hc attach` interop, real notification `blocked`/exit transitions, or local desktop core discovery.

## Evidence & Failure Diagnosis

Record results per [docs/agents/acceptance.md](../../../docs/agents/acceptance.md) (verdict, environment including `hc --version`, exact commands & passed/failed/skipped counts, probe JSON samples, red-green proof, and explicit unverified scope). Copy failure traces/screenshots from `test-results/` or `playwright-report/` into `.scratch/<task>/` when preserving evidence.

For intermittent timeouts, stress-test on the baseline commit with `--repeat-each=10 --workers=6` to separate pre-existing flake from regressions introduced by your change.
