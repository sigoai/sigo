# SIGO-1041 PoC round 3 (final): gates 2 and 4, regressions on gates 1 and 3

Date: 2026-12-18. Branch: `proto/sigo-1041-nsh-poc` (local only, not pushed). Prototype: `prototypes/nsh-poc/`.
Earlier rounds: [round 1](./sigo-1041-poc-report.md), [round 2](./sigo-1041-poc-round2-report.md). Design under test: ADR-0086, "PoC gates" (thresholds unchanged).
Paths below are relative to `prototypes/nsh-poc/` unless they start with `.scratch/`, `docs/`, `apps/` or `packages/`.

## Verdict

**NO-GO.** Gate 2 now passes on a quiet machine, but gate 4's shared sign-in fails against the real Sigo Service: `apps/web` cannot load Workspace data with an Account JWT, because today's Service rejects the JWT on the session read and the Workspace control plane. By the rules of this round, any gate that does not pass means NO-GO.

| # | Gate | Round 3 verdict | Headline (load = 1-min load average, 12 cores) |
|---|---|---|---|
| 2 | Throughput | **PASS** (quiet, see rule below) | All 10 scenarios valid. Worst render p95 is 1.0 ms and worst frame (acquire to present) p95 is 5.96 ms, both for 12 x cjk (gate <= 8.3 ms; round 2: 14.3-20.2 ms and 45-59 ms). Main thread <= 4.0%. Idle 0 FPS. Load before every run 3.28-4.00; outside CPU <= 237.6%. |
| 4 | Web surface: shared sign-in | **FAIL** | Native holds the credential and mints a 15-minute Account JWT: PASS. `apps/web` booted with the JWT sends it to `/api/auth/get-session`, gets a null session, drops the token and shows "Sign in to Sigo": FAIL. JWT rejected: `get-session` (null), `GET /v1/workspaces` (401), `GET /v1/cloud/usage` (401). JWT accepted: Task search, Document search, Workspace sync RPC. Sign-out clears every Web store: PASS. |
| 1 | Latency (regression) | **PASS** (quiet) | 120 Hz p50: NSH 16.8 ms vs Ghostty 31.0 ms, same session, load during <= 2.96. Round 2: 15.1 ms. The submitter change did not regress latency. |
| 3 | IME (regression) | **PASS** (quiet) | WeType pinyin preedit at the cursor in the terminal font, candidate window at the cursor, single commit in vim: file bytes `e4bda0 e5a5bd 0a`. |

Gates 5 (memory) and 6 (maintainability) passed in round 1 and were not re-run. The gate 4 items that passed in rounds 1 and 2 (shortcut interception, popovers above the WebView, editor state, < 300 ms first open with the pre-warm) were not re-run; the loopback origin conflict from round 2 is unchanged.

### Quiet rule used in this round

- **Before every run** the 1-min load average had to be <= 4. Waiting slept 30 s per step. The single "please pause" message to `t2k4` was sent at 19:38 (load 14.2), 30 minutes after the fixes were built at 19:07.
- **During gates 1 and 3** every load sample had to be <= 4, as specified.
- **During gate 2** that literal rule cannot be met by construction. A 12-pane flood runs 12 shell loops at full speed plus 12 render threads, so the workload itself drives the 1-min load to 12-15. The first 12 x cjk run went from 3.63 before to 14.24 during, with little else running.
  - The owner chose the replacement rule on 2026-12-18: load <= 4 before the run, and the CPU of every process outside the PoC's own process tree <= 400% (about 4 cores) at every 1 s sample during it.
  - Raw load during each run is still recorded in the table.
  - The first 12 x cjk run is recorded as NOISY because outside CPU was not yet sampled; its numbers (render p95 0.56 ms, frame p95 2.72 ms) are within the thresholds anyway.

## What changed since round 2

The round-2 `sigo.pane` component is kept: a Sigo-owned `NSView` with its own `CAMetalLayer`, and one render thread per pane at the `USER_INTERACTIVE` QoS class.

### 1. Async glyph cache with pre-rasterization (`crates/poc-term/src/glyphcache.rs`)

- **Cache:** one process-wide cache for platform (CoreText) glyphs, which covers CJK and emoji, shared by all panes. Round 2 rasterized each glyph once per pane, inline on that pane's render thread.
- **Pre-rasterization:** the first pane that knows its font metrics starts one background thread (`UTILITY` QoS). It rasterizes the regular style of a common CJK set: 7,708 glyphs from `common-cjk.txt`, covering CJK punctuation, kana, fullwidth forms, GB2312 level 1, JIS X 0208 level 1 and KS X 1001 hangul. That takes 424-572 ms.
- **Miss path:** the render thread queues an urgent job on 2 raster workers (`USER_INTERACTIVE` QoS) and draws a placeholder (an empty cell) for that frame. When the glyph is ready, the worker wakes the pane and the pane rebuilds its rows from the cache.
- **Renderer change (`packages/terminal-renderer`, prototype only):** `Rasterizer::last_was_placeholder()` (default `false`), so a placeholder is not cached in the atlas.
- **A/B switch:** `SIGO_POC_GLYPHS=sync` restores inline rasterization.

### 2. One wgpu queue submitter per window (`app/ext/sigo-native/src/surface.rs`)

- **Pane threads:** each acquires its drawable, records and finishes a command buffer, and sends it with the drawable to its window's submitter thread (`USER_INTERACTIVE` QoS).
- **Submitter:** drains everything pending, makes one `queue.submit`, presents each drawable, and acknowledges each pane.
- **Ordering:** a pane waits for the acknowledgement of its previous frame before it records the next, so its `queue.write_*` uploads never overtake an unsubmitted frame.
- **A/B switch:** `SIGO_POC_SUBMIT=pane` restores the round-2 per-pane submit.
- **Acquire retry:** an occluded or timed-out drawable acquire now retries after one display period instead of spinning, and is counted (`acquireFail`).

### 3. New counters

- **`renderCpu`:** thread CPU time inside `render`, from `CLOCK_THREAD_CPUTIME_ID`. Wall time minus CPU time is time spent descheduled or blocked.
- **`frameCpu`:** CPU time for the whole pane frame.
- **`submitWait` and `submitBatch`:** how long a recorded frame waits for the submitter, and how many buffers each submit carries.
- **`glyphs`:** hits, misses, frames with a placeholder, placeholder frames per glyph per pane, and enqueue-to-ready latency.
- **`gate2.sh` external CPU:** a once-per-second `.ext` line with CPU inside and outside the PoC process tree.

### 4. Gate 4 sign-in probe (`app/ext/sigo-native/src/account.rs`, `App.tsx`, `scripts/g4-signin.sh`)

- **Credential:** native reads it from the login Keychain (generic password, service `sigo-nsh-poc`, account `https://api.sigo.sh`). The human put it there; it is a PAT. It is never logged and never given to JS.
- **Native checks:** `get-session` and `GET /v1/workspaces` with the credential.
- **Minting:** native calls `GET /api/auth/token` and logs only status, length, seconds to `exp`, and whether `iss`/`aud` equal the Service.
- **Bridge:** the shell posts the JWT to the Web surface. The page is the real `apps/web/dist` on loopback with `?service=https://api.sigo.sh`.
- **Page flow:**
  1. Probe routes with the JWT and without credentials; record status and response shape only.
  2. Store the JWT under `apps/web`'s bearer key `sigo-account:https://api.sigo.sh` and reload.
  3. A fetch tap records whether `apps/web` sent a bearer, and the status per Service path.
- **Sign-out:** native forgets the credential and posts `g4-signout`. The page clears localStorage, sessionStorage, every IndexedDB database and CacheStorage. A census after reload checks that all are empty.
- **Log hygiene:** `scripts/g4-signin.sh` redacts any JWT-shaped string before the log is kept. The kept logs contain 0 such strings.

## Environment

- **Machine:** MacBook Pro Mac14,10, Apple M2 Pro (12 cores), 32 GB, macOS 27.2.1.
- **Display:** built-in Retina at 120 Hz.
- **Software:** nsh v0.10.0 (138a434) built from source. wgpu 30.0.2. Same VT, renderer and font stack as rounds 1 and 2.
- **Load:**
  - From 18:49 to 19:40 the load ranged from 180 down to about 10.
  - A large part of the remaining load came from macOS Storage Management extensions: about 150% CPU for 10.5 h, from an open System Settings "Storage" pane. The owner had it quit at 19:42.
  - All valid measurements ran between 19:50 and 20:31.

## Gate 2: throughput: PASS

**Method:** `scripts/round3-quiet-queue.sh`, which runs `scripts/gate2.sh` per scenario. The setup is the same as rounds 1 and 2:
- Packaged dev host via `nsh run --release`, 1200x800 window pinned to the 120 Hz display.
- 20 s warm-up, then 30 s of sampling.
- Workloads: `cjk` (50 MB SGR+CJK payload in a loop), `seq 1 2000000` in a loop, `htop` (alt-screen partial redraw at about 60 Hz with CJK), `mixed` (rotates the three), `idle`.

**Signals:**
- **render p95:** per-pane scene render on that pane's thread, worst 5 s window over all panes. This is the round-2 metric.
- **frame p95/p99:** per-pane wall time from drawable acquire to `present`, now including the hand-off to the submitter, worst 5 s window.
- **render CPU p95:** thread CPU time inside `render`.
- **Main thread %CPU:** from `ps -M` once a second.

**Pass criteria:** unchanged from round 2. Frame time p95 <= 8.3 ms, applied to both render p95 and frame p95; main thread < 30%; 0 FPS idle.

| Scenario | Load before | Load during (median / max) | Outside CPU max | render p95 ms | frame p95 ms | frame p99 ms | render CPU p95 ms | Pane updates/s (median) | Main thread %CPU (mean / max) | Process %CPU (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| 12 x cjk | 3.66 | 11.8 / 14.75 | 237.6% | **1.00** | **5.96** | 21.58 | 0.20 | 97.4 | 1.3 / 1.6 | 400 |
| 12 x seq | 3.61 | 12.4 / 14.70 | 220.6% | **0.91** | **4.00** | 12.85 | 0.18 | 96.4 | 1.3 / 1.8 | 235 |
| 12 x htop | 3.57 | 3.3 / 4.05 | 222.6% | **0.67** | **2.61** | 10.34 | 0.35 | 44.2 (source about 60 Hz) | 2.8 / 3.7 | 65 |
| 12 x mixed | 3.85 | 10.9 / 12.14 | 175.0% | **0.28** | **0.70** | 3.98 | 0.19 | 97.8 | 1.3 / 1.7 | 379 |
| 12 x idle | 3.56 | 4.2 / 5.88 | 205.9% | no frames | - | - | - | 0 | 2.7 / 3.9 | 4 |
| 4 x cjk | 3.49 | 7.2 / 8.12 | 214.8% | **0.23** | **0.44** | 0.82 | 0.19 | 85.6 | 1.0 / 1.2 | 321 |
| 4 x seq | 3.28 | 6.3 / 7.05 | 209.7% | **0.15** | **0.38** | 2.53 | 0.13 | 87.0 | 1.0 / 1.3 | 212 |
| 4 x htop | 3.30 | 5.7 / 6.11 | 196.9% | **0.93** | **1.94** | 6.43 | 0.75 | 44.0 | 2.8 / 3.8 | 36 |
| 4 x mixed | 4.00 | 6.1 / 7.90 | 192.0% | **0.19** | **0.37** | 0.72 | 0.18 | 86.4 | 0.9 / 1.2 | 237 |
| 4 x idle | 3.68 | 3.4 / 3.49 | 215.2% | no frames | - | - | - | 0 | 2.8 / 4.0 | 4 |
| 12 x cjk (first run, NOISY: no outside CPU sample) | 3.63 | 12.4 / 14.24 | n/a | 0.56 | 2.72 | 15.50 | 0.21 | 97.0 | 1.2 / 1.8 | 405 |

The two idle scenarios also meet the literal during-load rule (max 3.49 for 4 x idle; 12 x htop reached 4.05).

**Idle:** in every 5 s window, each pane reports 0 renders and nsh's own monitor reports `fps 0`.

### Glyph placeholders (async cache)

Counted over the whole run, including warm-up:

| Scenario | Pane frames | Frames with a placeholder | Glyph misses | Placeholder frames per glyph per pane | Miss to ready (p50 / p95 / max) |
|---|---|---|---|---|---|
| 12 x cjk | 60,851 | 6 (0.010%) | 46 | 1 frame in all 53 cases | 0.4 / 6.1 / 6.1 ms |
| 12 x mixed | 52,026 | 3 (0.006%) | 46 | 1 frame in all 68 cases | 5.7 / 6.3 / 6.4 ms |
| 4 x cjk | 18,105 | 4 (0.022%) | 111 | 1 frame in all 221 cases | 2.1 / 5.8 / 6.0 ms |

- **One frame at most:** no glyph showed its placeholder for more than one frame. Every miss was ready within 6.4 ms, under one 120 Hz frame.
- **Where misses happen:** all misses happen in the first seconds of a run. They are the bold variants (pre-rasterization covers the regular style only), the `渲` glyph, which is not in the common set, and glyphs requested before pre-rasterization finished.
- **Sampling window:** there were 0 misses and 0 placeholders inside every 30 s sampling window.

### What made the difference

- **The round-2 explanation was incomplete.** The CJK payload contains only 66 distinct CJK glyphs, so once warmed up, round 2 was not rasterizing new glyphs either.
- **Round 3 shows that rendering is cheap.** Render CPU p95 is 0.13-0.75 ms everywhere, and render wall time is close to it (p95 <= 1.0 ms). The submitter batches stay at 1 buffer (p50), and submit wait p95 is <= 0.37 ms. There is no queue contention left to remove at these rates.
- **The likely cause of round 2's 14-20 ms render p95 is the load, not the renderer.** Round 2 ran at load 30-60, where its per-pane threads were descheduled. Round 2 already measured render threads at about 1.2% CPU each, while wall time was 14-20 ms.
- **Not measured:** the share of the improvement due to each round-3 change alone was not separated. A quiet A/B with `SIGO_POC_GLYPHS=sync` and `SIGO_POC_SUBMIT=pane` was not run.
- **Smoke evidence only:** a 4 x cjk smoke at load about 10 showed frame p95 spikes of about 10 ms with the per-pane submit and <= 1.5 ms with the window submitter. That run is NOISY and is evidence for the direction only.

### Caveats

- **Memory:** pre-rasterization holds about 7.7k bitmaps per font size, roughly 10-15 MiB estimated (not measured separately). The nsh monitor reports 268-279 MiB for the process under a 12-pane flood (round 2's memory scene was idle panes).
  - It ran twice per launch, once per backing scale seen during window setup. Only the second run is needed.
- **Fonts:** fonts and the absence of herdr-core in the byte path are as in rounds 1 and 2.
- **Frame p99:** frame p99 reaches 21.6 ms in 12 x cjk. The gate is on p95.

**Evidence:**
- `evidence/round3/gate2/a1/` and `a1-1797594650/` (the valid 12 x cjk run): per-scenario `.log` with stats JSON every 5 s, `.threads` with load per sample, `.ext` with CPU inside and outside the PoC tree per second, `.footprint.txt`, `.png`, `summary.json` and `summary.md`.
- `evidence/round3/gate2/verdicts.txt`.
- `evidence/round3-queue.log`.

## Gate 4: shared sign-in: FAIL

**Method:** `scripts/g4-signin.sh evidence/round3/g4 run2`, using the packaged app, the real `apps/web/dist` on loopback with `?service=https://api.sigo.sh`, and the real Service (`https://api.sigo.sh`) with the owner's Account. Load before was 22.6; load does not affect this gate.

| Step | Result |
|---|---|
| Native reads the Keychain credential | PASS. The credential is a PAT, present in this process only. |
| Native `GET /api/auth/get-session` | 200 |
| Native `GET /v1/workspaces` | 200, 2 Workspaces |
| Native mints an Account JWT (`GET /api/auth/token`) | 200. Length 339, `exp` in 900 s, `iss` and `aud` equal the Service origin. |
| JWT handed to the Web surface over the bridge | PASS. Received by the page; never logged. |
| `apps/web` boots with the JWT as its bearer | **FAIL.** `apps/web` sent `[bearer] /api/auth/get-session` and got 200 with a null session. It then dropped the token and ran its storage clear, leaving `hasAccountKey: false` and only `sigo:service-fence:…` in localStorage. The screen is "Sign in to Sigo" (`run2-apps-web-with-jwt.png`). No Workspace data loaded. |
| Sign-out clears Web storage | **PASS.** Before sign-out: localStorage 1 key, 6 IndexedDB databases. After sign-out and reload: localStorage 0, sessionStorage 0, IndexedDB 0, CacheStorage 0. |

**Per-route results with the JWT vs without credentials** (from the Web surface, origin `http://127.0.0.1:<port>`):

| Route | JWT | No credentials | Reading |
|---|---|---|---|
| `GET /api/auth/get-session` | 200, body `null` | 200, body `null` | **Rejects the JWT** (treated as signed out) |
| `GET /v1/workspaces` | **401** | 401 | **Rejects the JWT** (Workspace control plane) |
| `GET /v1/cloud/usage` | **401** | 401 | **Rejects the JWT** |
| `GET /v1/workspaces/tasks/search?q=task` | 200 (`hits`, `incomplete`) | 401 | Accepts the JWT |
| `GET /v1/workspaces/documents/search?q=doc` | 200 (`hits`, `incomplete`) | 401 | Accepts the JWT |
| `GET /v1/workspaces/:id/sync/rpc/__poc_probe` | 404 (auth passed; the procedure does not exist) | 401 | Accepts the JWT |

This matches the server code:
- `accounts.authenticate` (session bearer or PAT only) guards `get-session`, `/v1/workspaces*` and `/v1/cloud/*`.
- `authenticateAccountSyncToken` (session, PAT or JWT) guards search, sync and collab (`apps/server/src/account-sync-auth.ts`, `workspaces-api*.ts`).

ADR-0086 section 5 assumes "the Service accepts Account JWTs on every account-scoped route, including the Workspace control plane, `/v1/cloud`, `/v1/environments`". That is not true today, and no server code was changed in this PoC.

### Also found

1. **OAuth sign-in from the Web surface is blocked by nsh.**
   - Clicking "Continue with Google" in the Web surface navigates to `https://api.sigo.sh/v1/web/sign-in/google?...`, which nsh refuses: `ERR_ACCESS_DENIED … is not granted`, because the Service is not in `capabilities.webview.hosts`. This was seen in the first run log, which was replaced by later runs.
   - That is the right outcome for ADR-0086 (the Web surface never signs in itself), but `apps/web`'s sign-in screen must not be reachable in desktop mode, or must route to native sign-in.
2. **nsh applies user scripts racily on a WebView's first document.**
   - The first launch showed that `injectedJavaScriptBeforeContentLoaded` was not present in the first document (`__g4loaded` undefined). nsh adds the `WKUserScript`s in `set()` after `make()` has created the web view with its source.
   - The probe now re-injects from `onLoad` if needed and records where it ran; in the final runs it ran at document start.
   - An upstream fix is to add the user scripts to the configuration before the first navigation.
3. **Sign-out cannot revoke a minted JWT.** A JWT minted before sign-out stays valid until `exp`, up to 15 minutes, because it is verified locally against JWKS. This was not measured here (the PAT was not revoked); it follows from `auth.ts`.

**Evidence:** `evidence/round3/g4/run2.app.log` (redacted), `run2-apps-web-with-jwt.png`, `run2-after-signout.png`, `run1.*` (first full run, same results), `run2.meta`.

## Gate 1 regression: PASS

**Method:** `scripts/g1.sh` via the queue, using the unchanged ADR-0019 harness `tooling/bench/key-to-pixel`. The setup is the same as round 2: HID `x`, ScreenCaptureKit at 120 Hz, first frame with at least 20 changed pixels, 5 warm-up plus 120 samples, packaged single-pane PoC, built-in display.

| Terminal | Run | Valid | p50 ms | p95 ms | p99 ms | min | max | Load before | Load during (mean / max) |
|---|---|---|---|---|---|---|---|---|---|
| NSH PoC (Immediate, window submitter) | a3 | QUIET | **16.8** | 26.1 | 38.5 | 7.1 | 119.2 | 3.05 | 2.2 / 2.74 |
| Ghostty 1.4.0 | a2 | QUIET | **31.0** | 44.1 | 61.1 | 18.4 | 63.9 | 3.26 | 2.4 / 2.96 |
| NSH PoC | a1 | NOISY | 15.2 | 26.3 | 29.7 | 6.6 | 46.4 | 3.22 | max 4.93 |
| NSH PoC | a2 | NOISY | 16.9 | 28.7 | 42.2 | 6.9 | 119.3 | 3.13 | max 4.72 |
| Ghostty 1.4.0 | a1 | NOISY | 30.6 | 45.1 | 50.9 | 20.7 | 55.8 | 1.79 | max 6.05 |

- **Margin:** NSH is 14.2 ms ahead of Ghostty at p50 in the same session.
- **No regression:** round 2 measured 15.1 ms (NOISY), and round 3 measures 16.8 ms (QUIET).
- **Changed-pixel count:** 418 on every NSH sample, so the harness detected the typed glyph each time.
- **Not re-run:** 60 Hz.

**Evidence:** `evidence/round3/g1/a{1,2,3}/` (`*.json`, `*.meta`, `*.out`), `verdicts.txt`.

## Gate 3 regression: PASS

**Method:** `scripts/g3-ime.sh`, run from the queue (quiet: load 1.90 before, 3.13 after).
1. Launch the packaged single-pane PoC running `vim -u NONE -N <tmpfile>`.
2. Type `i`, then select WeType pinyin while the app is frontmost.
3. Type HID `nihao` and take screenshots.
4. Commit with space, switch back to ABC, then `:wq`.

**Results:**
- The preedit `ni'hao` is underlined at the cursor in the terminal font. The 微信输入法 candidate window frame is `279,281,510,32`, directly under the cursor row (`a1-preedit-screen.png`).
- The saved file is exactly `e4bda0 e5a5bd 0a` (`你好\n`): a single commit, under the round-2 surface and the round-3 submitter.
- Two manual attempts earlier, at load 10-17, were aborted because another session's Sigo desktop test app took the foreground (`ime.log`, `ime2.log`). They are kept as evidence and do not count.

**Not re-run:** Claude Code (round 1 passed it).

## Go / no-go

**NO-GO.** Gate 2 now passes with a wide margin, and gates 1 and 3 hold. Gate 4's shared sign-in fails against the real Service. Together with round 2's unresolved loopback origin, this makes the Web-surface half of ADR-0086 the blocker. The native terminal half is not the blocker.

For a future GO, all of these are needed; each is a decision outside this PoC:
1. **Service accepts the Account JWT** on `get-session` (or a JWT-aware session read), the Workspace control plane (`/v1/workspaces*`), `/v1/cloud/*` and `/v1/environments/*`. This is the server change ADR-0086 section 5 assumes.
2. **`apps/web` desktop host mode** obtains and refreshes its bearer from the bridge instead of localStorage, and never shows its own OAuth sign-in screen.
3. **A Web surface origin decision** from round 2, amendment 5: upstream nsh custom-scheme support or a loopback asset server. Shared sign-in must then be re-verified on that origin.

## ADR-0086 amendments

1. **Section 4, throughput.** Replace round 2's amendment 3 with what round 3 measured:
   - Platform (CoreText) glyphs are rasterized off the render threads by a process-wide async cache shared by all panes, with background pre-rasterization of a common CJK set. A miss draws a placeholder for at most one frame; measured miss-to-ready latency is <= 6.4 ms.
   - Each window has one wgpu queue submitter. Pane render threads record command buffers and hand them over; a pane waits for its previous frame's submission before recording the next.
   - Measured with both changes, on a quiet machine: 12 x cjk render p95 1.0 ms, frame p95 5.96 ms; every scenario <= 8.3 ms; main thread <= 4%.
   - State that the round-2 failures were consistent with load-induced descheduling; render CPU p95 is <= 0.75 ms everywhere.
2. **`sigo-terminal-renderer` API.** Adopt `Rasterizer::last_was_placeholder()` (or an equivalent "pending" result) so an async rasterizer's placeholders are not cached in the atlas.
3. **Section 5, Auth.** Turn the JWT sentence from an assumption into a precondition with a checklist. Today the Service rejects the Account JWT on:
   - `GET /api/auth/get-session` (returns a null session);
   - `GET /v1/workspaces` (401);
   - `GET /v1/cloud/usage` (401);
   - and, by code, the rest of `/v1/workspaces*` control plane, `/v1/cloud/*` and `/v1/environments/*`, which all use `accounts.authenticate`.

   It accepts the JWT on Task search, Document search, Workspace sync and collab. Gate 4's shared-sign-in item stays failed until the Service change lands and `apps/web` reads its bearer from the bridge in desktop mode.
4. **Section 5, Auth, sign-out.** Sign-out cannot revoke JWTs already handed to a Web surface; they stay valid until `exp`, up to 15 minutes. Either accept that window or add a revocation check (for example a session-version claim checked on account-scoped routes).
5. **Section 5, Web surfaces.**
   - `apps/web` in desktop mode must not render its OAuth sign-in screen; nsh blocks the navigation anyway (`ERR_ACCESS_DENIED`).
   - User scripts (`injectedJavaScriptBeforeContentLoaded`) are not reliably present on a WebView's first document in nsh v0.10.0. Add an upstream fix to the list of NSH contributions, or deliver the bridge bootstrap from the served page itself.
6. **PoC gates, measurement rule.** Define "quiet" for throughput gates as:
   - 1-min load <= 4 before the run;
   - CPU outside the app's own process tree <= 400% during the run;
   - record the raw load anyway.

   A 12-pane flood lifts the load average past 12 by itself, so a during-run load limit can never be met.

## How to reproduce

- **Build:** `cd prototypes/nsh-poc/app && SIGO_POC_DIR=$PWD/.. nsh package --target macos`, using the nsh v0.10.0 CLI.
- **Everything load-sensitive:** `scripts/round3-quiet-queue.sh [g2:<panes>:<workload> | g1:<nsh|ghostty>:<hz> | g3 ...]`. Every run is gated as described above; per-scenario verdicts go to `evidence/round3/*/verdicts.txt`.
- **Gate 2 single scenario:** `scripts/gate2.sh <4|12> <workload> <outdir>`, summarized with `scripts/gate2-summary.py <outdir>`.
  - `SIGO_POC_GLYPHS=sync` and `SIGO_POC_SUBMIT=pane` select the round-2 paths for A/B runs.
  - `SIGO_POC_PREWARM=0` disables pre-rasterization.
  - `SIGO_POC_GLYPH_WORKERS` sets the number of raster workers.
- **Gate 4:** `scripts/g4-signin.sh <outdir> <tag>`. It needs the Keychain item: service `sigo-nsh-poc`, account `https://api.sigo.sh`, holding a session bearer or PAT, created by a human with `security add-generic-password -s sigo-nsh-poc -a https://api.sigo.sh -w`.
- **Gate 3:** `scripts/g3-ime.sh <outdir> <tag>`. It needs WeType and a free foreground.

Not done: no pushes, no Multica changes, no GitHub posts, no hc agents. `integration/sigo-968`, `main`, `/Applications/Sigo.app` and the user's daily herdr-core were not touched. One `hc send t2k4` asked the owner for the credential, and one asked for a quiet machine.
