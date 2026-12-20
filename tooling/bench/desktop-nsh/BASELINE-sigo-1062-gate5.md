# SIGO-1062 Gate 5 Memory Re-Verification with Real Web Surface (ADR-0087)

Date: 2026-12-19
Branch: `feat/sigo-1062` (based on `integration/sigo-1041` @ `11ee80136`)
Hardware: MacBook Pro `Mac14,6` (Apple M2 Max, 12 cores), macOS 27.2.1 (`26B131`)
Display: Built-in Retina Display (`1728x1117 @2x`, 120 Hz)
Stack: Packaged production release NSH `Sigo.app` (`apps/desktop/.nsh/out/release/Sigo.app`, bundling `apps/web/dist` at `sigo-app://web/`), release Rust `sigo` Host daemon (`target/release/sigo`), isolated `herdr-core` (`hc 0.1.23`), and Electron comparison baseline (`apps/desktop-electron` captured prior to Stage 12 Electron removal).
Command: `node tooling/bench/desktop-nsh/run.mjs --gates gate5 --mode release --include-web-surface --out .scratch/ticket/SIGO-1062/gate5-bench` (display-locked via `tooling/accept/device-lock.sh --display`, quiet-machine guarded per ADR-0087).

## Executive Summary

- **Verdict**: **PASS**
- **12-pane idle + live `sigo.webview` (`sigo-app://web/`)**: NSH `Sigo.app` total median physical footprint is **208.4 MiB** (including **95.9 MiB** across all three live macOS WebKit XPC helper processes) vs Electron `idle12` **513.4 MiB** (**-305.0 MiB / -59.4% / 2.46x smaller**).
- **12-pane idle + Web RSS**: NSH **274.4 MiB** vs Electron **640.0 MiB** (**-365.6 MiB / -57.1% / 2.33x smaller**).
- **12-pane active CJK flood + live `sigo.webview`**: NSH **238.0 MiB** median physical footprint (**310.3 MiB** RSS), with WebKit helper footprint stable at **95.9 MiB**.

| Runtime        | Scene        | Median Footprint (MiB) | Samples (MiB)       | Median RSS (MiB) | WebKit Helpers (MiB) | Daemon (MiB) | Core (MiB) | Load (`before -> mean/max -> after`) | External CPU (`mean / max`) | Quiet Rule            |
| -------------- | ------------ | ---------------------: | ------------------- | ---------------: | -------------------: | -----------: | ---------: | ------------------------------------ | --------------------------- | --------------------- |
| NSH `Sigo.app` | `idle12-web` |              **208.4** | 207.8, 208.4, 208.5 |            274.4 |                 95.9 |          6.7 |        8.9 | `3.54 -> 3.40/3.54 -> 3.32`          | `111.5% / 177.3%`           | `strict` (**quiet**)  |
| NSH `Sigo.app` | `active12`   |              **238.0** | 238.0, 238.1, 237.7 |            310.3 |                 95.9 |        565.9 |       92.2 | `3.32 -> 9.39/11.27 -> 11.27`        | `94.6% / 220.5%`            | `flood-aware` (quiet) |
| Electron       | `idle12`     |              **513.4** | 654.7, 511.8, 513.4 |            640.0 |                  0.0 |          6.5 |        4.8 | `3.75 -> 3.51/3.75 -> 3.34`          | `113.0% / 211.0%`           | `strict` (**quiet**)  |

## Per-Process Breakdown

### NSH `Sigo.app` (`idle12-web`, release bundle + `sigo-app://web/`)

| Process                        | Role            | Footprint (MiB) | Peak Footprint (MiB) | RSS (MiB) |
| ------------------------------ | --------------- | --------------: | -------------------: | --------: |
| `Sigo.app/Contents/MacOS/Sigo` | `app`           |           112.5 |                115.3 |     166.8 |
| `Sigo Web Content`             | `webkit-helper` |            84.4 |                159.6 |      95.7 |
| `Sigo Graphics and Media`      | `webkit-helper` |             6.0 |                  6.2 |       6.9 |
| `Sigo Networking`              | `webkit-helper` |             5.5 |                  5.5 |       4.9 |
| **NSH + WebKit Subtotal**      | `app + webkit`  |       **208.4** |                    - | **274.3** |
| `sigo` (Host daemon)           | `daemon`        |             6.7 |                  6.7 |      10.7 |
| `hc` (`herdr-core`)            | `core`          |             8.9 |                  9.3 |      11.8 |

### Electron (`apps/desktop-electron`, `idle12` baseline)

| Process                         | Role       | Footprint (MiB) | Peak Footprint (MiB) | RSS (MiB) |
| ------------------------------- | ---------- | --------------: | -------------------: | --------: |
| `Electron` (main)               | `electron` |            97.3 |                189.3 |     206.3 |
| `Electron Helper` (GPU)         | `electron` |           148.3 |                288.0 |      79.3 |
| `Electron Helper` (Utility/Net) | `electron` |             7.3 |                  7.4 |      42.9 |
| `Electron Helper (Renderer)`    | `electron` |           260.4 |                314.4 |     305.2 |
| **Electron Subtotal**           | `electron` |       **513.4** |                    - | **640.0** |
| `sigo` (Host daemon)            | `daemon`   |             6.5 |                  6.5 |      10.6 |
| `hc` (`herdr-core`)             | `core`     |             4.8 |                  4.8 |       9.4 |

## Harness Bug Fixed During Re-Verification

While capturing live WebKit XPC helpers in `SIGO-1062`, we found and fixed a parser bug in `tooling/bench/desktop-nsh/lib/metrics-parse.ts` (`parseLsAppInfoWebKitHelpers`): previously any quoted `key="value"` line (such as `bundleID="com.apple.WebKit.WebContent"`) reset the active helper name before `pid = <N>` was read, causing real macOS `lsappinfo list` output to report `0.0 MiB` WebKit helpers. Matching only numbered entry header lines (`^\s*\d+\)\s+"([^"]+)"`) fixed helper discovery for all three macOS WebKit XPC services (`WebContent`, `GPU`, `Networking`), verified both in `metrics-parse.test.ts` and in the live Gate 5 run above (`95.9 MiB` captured).
