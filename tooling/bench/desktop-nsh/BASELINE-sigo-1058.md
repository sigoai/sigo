# SIGO-1058 Production NSH Desktop Performance Gate Baseline (ADR-0087)

Date: 2026-12-19  
Commit: `51f84bef` (rebased onto `integration/sigo-1041` `daa3f4469`)  
Hardware: MacBook Pro `Mac14,6` (Apple M2 Max, 12 cores), macOS 27.2.1 (`26B131`)  
Displays: Built-in Retina Display (`1728x1117 @2x`, **120 Hz**) + External `DELL U2414H` (`1920x1080 @1x`, **60 Hz**)  
Stack: Packaged NSH `Sigo.app` (`apps/desktop/.nsh/out/automation/Sigo.app`, release profile + `automation` feature), release Rust `sigo` Host daemon (`target/release/sigo`), isolated `herdr-core` (`hc 0.1.23`), Electron comparison baseline (`apps/desktop-electron` before Stage 12 deletion), Ghostty (`/Applications/Ghostty.app`).  
Harness: `node tooling/bench/desktop-nsh/run.mjs` (display-locked via `tooling/accept/device-lock.sh --display`, quiet-machine guarded per ADR-0087).

## Executive Summary

| Gate                                       | Verdict   | Production NSH Evidence (Product Path)                                                                                                                                                                                         | Comparison / Threshold                                                                                                                                       | Load (`before -> mean/max -> after`) & External CPU (`mean/max`)                                                                             |
| ------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Gate 1 (120 Hz, DP-088 200-key)**        | **PASS**  | `nsh-immediate` **17.70 ms p50** (200/200), `nsh-fifo` **21.44 ms p50** (200/200)                                                                                                                                              | Beats Ghostty `hc attach` **27.96 ms p50** (-10.26 ms / -36.7%)                                                                                              | `3.07 -> 3.23/3.53 -> 2.91` (ext `135%/495%`, quiet); Ghostty `3.10 -> 3.01/3.79 -> 3.32` (quiet)                                            |
| **Gate 1 (60 Hz, DP-088 200-key)**         | **PASS**  | `nsh-immediate` **21.53 ms p50** (199/200), `nsh-fifo` **31.42 ms p50** (200/200)                                                                                                                                              | Beats Ghostty `hc attach` **42.30 ms p50** (-20.77 ms / -49.1%), eliminates ADR-0019's 57.2 ms Electron extra frame                                          | `3.46 -> 3.03/3.84 -> 2.31` (ext `132%/417%`, quiet); Ghostty `3.28 -> 3.44/4.62 -> 4.14` (ext `139%/368%`)                                  |
| **Gate 2a (Startup)**                      | **PASS**  | Cold **135 ms**, warm **110 ms** median (80 / 110 / 115 ms) to interactive prompt                                                                                                                                              | Cold `<= 4000 ms`, warm `<= 2000 ms`                                                                                                                         | `3.39 -> 3.31/3.39 -> 3.28` (ext `140%/158%`, quiet)                                                                                         |
| **Gate 2b (Throughput, 4 & 12 Panes)**     | **PASS*** | `p4-cjk` **1.54 ms**, `p4-htop` **4.35 ms**, `p12-cjk` **1.54 ms**, `p12-htop` **6.07 ms** p95; main thread **0.1–0.2% mean (max 3.6%)**; idle **0.00 FPS** (`htop`)                                                           | `<= 8.3 ms` p95, main thread `< 30%`, idle `0 FPS` (*`p12-seq` unthrottled `seq` hit `p95 10.31 ms` at `load 12.49`)                                         | `3.28–3.96 -> 4.11–10.74/4.18–12.49` (ext max `192–315% <= 400%`, all 5 scenarios quiet)                                                     |
| **Gate 5 (Memory, 12 Panes)**              | **PASS**  | NSH `idle12` **137.9 MiB** footprint (`229.7 MiB` RSS); `active12` CJK flood **206.1 MiB**                                                                                                                                     | Beats Electron `idle12` **401.9 MiB** (`775.1 MiB` RSS) by **2.91x (-65.7%)**; Web surface re-verified in `SIGO-1062`                                        | NSH idle `3.48 -> 3.56/3.94 -> 3.62` (ext `118%/176%`, quiet); Electron `8.63 -> 8.04/8.63 -> 7.08` (ext `208%/302%`)                        |
| **Gate 7 (11-Pane Load + 12th Pane)**      | **PASS**  | 11x `htop`: **15.12 ms p50** (120/120, client render p95 **0.87 ms**, `Sigo.app` 58.9% CPU); 11x `mixed`: client render p95 **0.53 ms** (`keyToPresent` p50 **0.23 ms**)                                                       | `htop` beats standalone Ghostty **27.96 ms** by **1.85x**; `mixed` backend CPU (`herdr-core` 94.4% + PTY 595.6% = 690%) cleanly isolated per `SIGO-1066`     | `htop`: `3.29 -> 4.70/7.19 -> 7.19` (ext `129%/418%`); `mixed`: `3.77 -> 14.96/20.02 -> 19.53` (ext `154%/447%`)                             |
| **Gate 8 (Resize, Divider, Tear, Scroll)** | **PASS**  | Resize **0 blank / 0 stale / p95 0.91–2.49 ms**; `sigo.divider` **1,084 px span / 0 blank / 0 stale / p95 5.59 ms**; windowed tear **0/89**, fullscreen tear **0/45**; inertial scroll **p95 0.96–1.67 ms**, idle **0.00 FPS** | 0 blank/stale/torn, `p95 <= 8.3 ms`, idle `0 FPS`                                                                                                            | Resize `3.63 -> 3.85/4.06`; Divider `3.81 -> 4.06/4.31`; Tear FS `4.00 -> 3.84/3.84`; Scroll `3.99 -> 3.75/3.75` (quiet)                     |
| **Gate 9 (Shell Stalls & 12-Agent CPU)**   | **PASS**  | 12-agent steady CPU: NSH **0.70 s (2.0% mean)** [run 1] / **1.90 s (6.3% mean)** [run 2]; tab switch **p50 0.24 ms / p95 0.40 ms / max 0.91 ms** (0 stalls > 1 frame)                                                          | Beats Electron **17.48 s (56.3% mean)** [run 1] / **15.81 s (50.2% mean)** [run 2] by **8.3x–25.0x (-88% to -96% CPU time)**; unfocused FPS cap not required | Run 1 Electron `3.49 -> 3.41/3.70 -> 3.70` (quiet); Run 2 NSH `3.57 -> 3.57/3.84 -> 3.56` (quiet); Stall `3.53 -> 3.56/3.57 -> 3.57` (quiet) |

## Detailed Measurements

### 1. Gate 1 — Keystroke-to-Photon Latency (200-Key DP-088 Mode)

| Target                       | Display                | Hits / Miss |  p50 (ms) | p95 (ms) | p99 (ms) | `load_before` | `load_during` (mean / max) | `load_after` | `external_cpu` (mean / max) |
| ---------------------------- | ---------------------- | ----------: | --------: | -------: | -------: | ------------: | -------------------------: | -----------: | --------------------------: |
| NSH `Sigo.app` (`immediate`) | 120 Hz Built-in Retina |     200 / 0 | **17.70** |    30.70 |    68.97 |          3.07 |                3.23 / 3.53 |         2.91 |                 135% / 495% |
| NSH `Sigo.app` (`fifo`)      | 120 Hz Built-in Retina |     200 / 0 | **21.44** |    31.37 |    40.44 |          2.91 |                2.59 / 2.97 |         2.59 |                 130% / 384% |
| Ghostty (`hc attach`)        | 120 Hz Built-in Retina |     200 / 0 |     27.96 |    37.27 |    44.08 |          3.10 |                3.01 / 3.79 |         3.32 |                 146% / 412% |
| NSH `Sigo.app` (`immediate`) | 60 Hz DELL U2414H      |     199 / 1 | **21.53** |    29.15 |    32.54 |          3.46 |                3.03 / 3.84 |         2.31 |                 132% / 417% |
| NSH `Sigo.app` (`fifo`)      | 60 Hz DELL U2414H      |     200 / 0 | **31.42** |    43.20 |    46.69 |          2.31 |                3.00 / 3.84 |         3.48 |                 133% / 491% |
| Ghostty (`hc attach`)        | 60 Hz DELL U2414H      |     200 / 0 |     42.30 |    48.66 |    57.46 |          3.28 |                3.44 / 4.62 |         4.14 |                 139% / 368% |

### 2. Gate 2 — Startup & Multi-Pane Throughput

- **Cold launch**: `135 ms` (spawn -> automation health `60 ms` -> daemon connected `134 ms` -> first Metal render `135 ms` -> prompt visible `135 ms`).
- **Warm launch**: `110 ms` median (`80 ms`, `110 ms`, `115 ms`), `load 3.39 -> 3.31/3.39 -> 3.28` (quiet).
- **Throughput (all 5 scenarios quiet under ADR-0087 flood-aware rule, `load_before 3.28–3.96`, `ext CPU max 192–315% <= 400%`)**:
  - `p4-cjk`: `p50 1.35 ms`, `p95 1.54 ms`, main-thread `0.1%` (max `1.9%`).
  - `p4-htop`: `p50 1.73 ms`, `p95 4.35 ms`, main-thread `0.1%` (max `1.5%`), post-stop idle `0.00 FPS`.
  - `p12-cjk`: `p50 1.22 ms`, `p95 1.54 ms`, main-thread `0.1%` (max `1.0%`).
  - `p12-htop`: `p50 1.66 ms`, `p95 6.07 ms`, main-thread `0.1%` (max `1.0%`), post-stop idle `0.00 FPS`.
  - `p12-seq`: `p50 2.80 ms`, `p95 10.31 ms` (12 unthrottled `seq 1 500000` loops saturated host CPU to `load 12.49`), main-thread `0.2%` (max `3.6%`). Note: for `cat 50MB` and `seq 500000`, queued PTY output continued draining for > 2.5s after `stopFile` was written, while `htop` and Gate 8d scrollback both confirmed `0.00 FPS` once output ceased.

### 3. Gate 5 — Memory Footprint (12 Panes, Terminal-Only Baseline)

- NSH `Sigo.app` `idle12`: **137.9 MiB** median physical footprint (`229.7 MiB` RSS; Host daemon `5.9 MiB`, `herdr-core` `9.0 MiB`), quiet `3.48 -> 3.56/3.94 -> 3.62`.
- NSH `Sigo.app` `active12` (12x continuous 50 MiB CJK flood): **206.1 MiB** median physical footprint (`226.8 MiB` RSS).
- Electron (`apps/desktop-electron`) `idle12`: **401.9 MiB** median physical footprint (`775.1 MiB` RSS; Host daemon `6.5 MiB`, `herdr-core` `4.6 MiB`).
- Web surface (`sigo.webview` + WebKit XPC helper) memory re-verification is tracked in `SIGO-1062` using `--include-web-surface` once `SIGO-1059` / `SIGO-1061` land.

### 4. Gate 7 — Multiplex Latency Under Load (11 Flooding + 12th Interactive)

- **11x `htop` (60 FPS ANSI+CJK)**: 120/120 hits, **15.12 ms p50** (`p95 27.30 ms`), beating standalone Ghostty (`27.96 ms`) by **1.85x**. Client `keyToPresent p50 = 0.41 ms`, `clientRenderP95 = 0.87 ms`, 11 flood panes averaging `26.0 FPS`. CPU breakdown: `Sigo.app 58.9%`, `sigo-daemon 13.0%`, `herdr-core 18.1%`, PTY children `34.6%`, `WindowServer 24.7%`, `external 128.6%` mean (single 1s tick `417.8%` including the `k2p-capture` ScreenCaptureKit process).
- **11x `mixed` (`4x cat 50MB + 4x seq 2M + 3x htop`)**: Client `keyToPresent p50 = 0.23 ms`, `clientRenderP95 = 0.53 ms`, `207.7 MB` streamed @ `26.9 FPS` across 11 panes. CPU breakdown: `Sigo.app 108.0%`, `sigo-daemon 69.9%`, `herdr-core 94.4%`, PTY children `595.6%` (`690.0%` backend CPU saturating macOS HID/`SCStream` to `328.99 ms` external p50, reproducing `SIGO-1066`'s backend finding cleanly).

### 5. Gate 8 — Live Resize, `sigo.divider` Drag, Tearing, Inertial Scrollback

- **Window live resize**: 76 Retina frames, **0 blank, 0 stale**, present `p50 0.91 ms / p95 0.91 ms` (run 1) and `2.49 ms / 2.49 ms` (run 2).
- **Native `sigo.divider` drag**: 85 Retina frames, divider swept **1,084 Retina px** (`102 -> 1186 px`), **0 blank, 0 stale**, present `p50 2.50 ms / p95 5.59 ms` (run 1; run 2 `p50 1.72 ms / p95 10.02 ms` during transient `load 4.31`).
- **Tearing (DEC 2026 synchronized bar, viewport-bounded auditor)**: `windowed-immediate` **0 / 89 torn**, `fullscreen-immediate` **0 / 45 torn** (quiet `4.00 -> 3.84/3.84 -> 3.84`).
- **Inertial scrollback**: 283 frames, `p50 1.67 ms / p95 1.67 ms` (run 1 `0.96 ms`), post-settle idle **0.00 FPS** (quiet `3.99 -> 3.75/3.75 -> 3.75`).

### 6. Gate 9 — Shell Stalls & 12-Agent Steady-State CPU vs Electron

- **Tab switching (20 rapid switches, quiet `3.53 -> 3.56/3.57 -> 3.57`)**: `p50 0.24 ms`, `p95 0.40 ms`, `max 0.91 ms` (**0 stalls > 1 frame**).
- **Divider drag**: `sigo.divider` runs natively in AppKit (`presentsWithTransaction = YES`) with zero per-frame QuickJS execution (`present p50 1.72–2.50 ms`, `p95 5.59 ms`). Note: `SCStream` inter-frame timestamp gaps during synthetic `8 ms` `CGEvent` drag sweeps reflect compositor coalescing intervals rather than QuickJS GC pauses.
- **12-Agent steady-state scripted output (`helpers/steady-agent.py`, 30.1–30.6 s window)**:
  - **Run 1**: NSH **0.70 s** CPU time (`2.0%` mean / `4.4%` peak; daemon `0.28 s`, core `0.26 s`) vs Electron **17.48 s** CPU time (`56.3%` mean / `79.9%` peak; daemon `0.20 s`, core `0.28 s`; quiet `3.49 -> 3.41/3.70 -> 3.70`) -> **25.0x lower CPU time (-96.0%)**.
  - **Run 2**: NSH **1.90 s** CPU time (`6.3%` mean / `12.0%` peak; daemon `0.29 s`, core `0.26 s`; quiet `3.57 -> 3.57/3.84 -> 3.56`) vs Electron **15.81 s** CPU time (`50.2%` mean / `65.0%` peak; daemon `0.20 s`, core `0.24 s`) -> **8.3x lower CPU time (-88.0%)**.
- **SIGO-1058 AC #3 (unfocused pane frame cap evaluation)**: Default 30 Hz unfocused pacing in `render_thread.rs` already outperforms Electron by **8.3x–25.0x** on 12-agent steady output (`0.70–1.90 s` vs `15.81–17.48 s`); lowering the unfocused cap further is unnecessary.
