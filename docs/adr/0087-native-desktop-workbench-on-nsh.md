---
status: proposed
---

# Native Desktop Workbench on NSH with Web Surfaces

Date: 2026-12-18. Decided in `SIGO-1041` on delegation from the owner ("ultimate user experience, no legacy constraints, no technical debt, large changes are fine, follow Rust community and NSH best practices"). Status stays `proposed` until the PoC gates below pass; it becomes `accepted` on a passing PoC and `rejected` on any failed gate.

The desktop workbench runs as an Electron shell around the React Web workbench, with terminals drawn by the wasm `packages/terminal-renderer` over WebGPU. [ADR-0019](./0019-macos-native-canvas-prototype.md) rejected a native Metal canvas embedded _inside_ Electron because of layering and latency, and its 2026-12-03 re-benchmark (`SIGO-318`) traced the remaining 60 Hz gap to Ghostty (57.2 ms vs 40.9 ms p50) to Chromium's BeginMainFrame -> Viz -> WindowServer pipeline, which no in-Electron change can remove. Sigo has no external users yet, so the desktop app can be rebuilt without a migration path.

We will rebuild the Desktop app on [`longbridge/nsh`](https://github.com/longbridge/nsh) (native AppKit views, TSX on QuickJS, Rust `nshm` extensions, `nsh-gpu` wgpu views, native `<WebView>`), keep the workbench fully native with a Rust client core, and host the Web features that do not belong to the workbench as **Web surfaces**. The Web app stops offering a workbench. This inverts the ADR-0019 topology: terminals are native and Web content is the embedded guest, so the layering and first-responder conflicts that sank ADR-0019 do not arise.

## Decision

### 1. Scope and cutover

- **macOS only** (Apple Silicon and Intel). No platform keeps Electron. Windows and Linux desktop return as separate work once NSH resolves WebView2 airspace (NSH overlays cannot draw above a WebView2 child window) and custom-view IME (`longbridge/nsh#6143`).
- **One cutover, no coexistence for users.** During development the Electron app moves to `apps/desktop-electron` and `apps/desktop` becomes the NSH app. Electron receives no new workbench features once the PoC passes. The cutover lands when the parity checklist (derived from the existing Electron Playwright specs) is 100% green, and the same change deletes everything in section 8.
- **Mobile is unchanged.** `apps/mobile` keeps its Expo/React Native architecture and its TS contexts.

### 2. Client language boundary (amends ADR-0072)

[ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md) kept every UI client in TypeScript. On acceptance this ADR replaces that boundary with: **resident, hot-path, and desktop-client-core code is Rust; Web and Mobile UI stay TypeScript.** Domain state stays owned by the Host daemon ([ADR-0084](./0084-web-mobile-contexts-protobuf-contract-cutover.md)); what the desktop client owns is connection, session, and terminal presentation.

Desktop is layered as:

| Layer                                                           | Owns                                                                                                         | Must not                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Rust client crates (`crates/`, no NSH dependency)               | Environment connections, account session, terminal byte path, VT, rendering, input encoding, workbench scene | Depend on `nsh*` crates                                                  |
| `apps/desktop/ext/sigo-native` (nshm binding, composition root) | Exposing Rust client APIs and signals to TSX, the `nsh-gpu` adapter, the AppKit text input view              | Hold domain logic                                                        |
| TSX on QuickJS (`apps/desktop/src`)                             | Shell UI only: tab bar, sidebar, pane chrome, dialogs, Command palette, Web surface host                     | Decode terminal bytes, speak the daemon protocol, or decide domain state |

Terminal bytes never enter JavaScript (QuickJS GC pauses of 25-36 ms, `longbridge/nsh#5393`, are unacceptable on the input/output path). TSX reuses only pure shared packages: `@sigo/keymap`, `@sigo/commands`, `@sigo/desktop-bridge`, and `@sigo/design-tokens`, so shortcuts and Commands share one definition with Mobile. The earlier idea of running `contexts/{layout,terminals,environment}` in QuickJS is rejected: they depend on `node:*`, React, and the TS secure channel, and duplicating them in the desktop process would recreate the logic this layering removes.

### 3. Rust client crates and the crate DAG (extends ADR-0079 and ADR-0082)

New crates join the [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md) DAG as a client branch that the daemon never depends on:

```text
Layer 1:
  sigo-vt-sys               Raw FFI to libghostty-vt, built with Zig from the ghostty commit pinned for herdr-core,
                            with the same patch set as packages/terminal-vt (search, kitty graphics, output cwd)
  sigo-vt                   Safe wrapper: Terminal, RenderState with dirty rows, KeyEncoder, MouseEncoder, search
  sigo-terminal-renderer    packages/terminal-renderer/crates/renderer moved into crates/; wasm glue (web.rs) deleted;
                            renders a neutral grid snapshot into a caller-provided wgpu surface
Layer 3 (client domains, mirroring GLOSSARY.md contexts):
  sigo-account-client       Account session: PKCE desktop sign-in, Keychain-backed bearer, short-lived Account JWT minting
  sigo-environment-client   Computers: local Unix mux and Relay v2 + Noise NK connections (sigo-channel initiator),
                            one Secure channel per app instance and environment (ADR-0066), typed RPC clients
  sigo-terminal-client      Terminal views: stream subscription, sigo-vt feed, attention claims, Take control,
                            presize, Observing, input encoding (ADR-0016, ADR-0073)
  sigo-workbench-scene      Workbench scene: tabs, panes, focus, Peek, projected from and edited through LayoutService
Layer 4:
  apps/desktop/ext/sigo-native   Thin nshm composition root; the only crate allowed to depend on nsh
```

- **Unsafe quarantine** ([ADR-0079](./0079-rust-layer0-platform-and-types.md)): `unsafe` is allowed only in `sigo-platform`, `sigo-vt-sys`, and `sigo-native`'s AppKit text input module. Every other client crate is `#![forbid(unsafe_code)]`.
- **NSH churn is contained.** NSH is two months old with weekly breaking releases; only `sigo-native` and `apps/desktop/src` change when NSH does. The client crates are plain Rust and testable without a window.
- **No third-party ghostty forks.** Sigo, herdr-core, and Mobile run one ghostty commit and one patch set.

### 4. Terminal rendering and input

- One `nsh-gpu` view per pane runs `sigo-terminal-renderer` on NSH's render thread (the main thread never waits on the GPU). Pane chrome (name, agent state, focus ring) is native TSX, not part of the GPU pass. This reverses [ADR-0049](./0049-viewport-pooled-zero-frame-presentation.md)'s chrome-in-GPU choice, which existed only to avoid DOM cost.
- Per-row `nsh_core::canvas` (the `huacnlee/nex` approach) is rejected: on macOS CoreGraphics replays changed rows glyph by glyph on the main thread, which nex measured at 58-80% of the main thread while scrolling.
- IME: the pane view implements `NSTextInputClient` itself, drawing marked text at the cursor in the terminal font and answering `firstRectForCharacterRange` so the candidate window follows the cursor; commit happens once ([ADR-0013](./0013-web-terminal-view-owns-input.md) semantics). If the PoC shows NSH cannot host that view, the fallback is a hidden native `Input` on the cursor cell.

### 5. Web surfaces

- **Source:** a Rust `url_scheme` serves the bundled `apps/web` build at `sigo-app://web/`, versioned with the app. Dev mode loads the Vite dev origin. `capabilities.webview.hosts` allows only the Service and Relay origins.
- **Process model:** one long-lived `<WebView>` per window hosts one SPA instance. It is hidden, not unmounted, while a workbench tab is active, so editor selection and scroll survive. Native drives navigation through bridge messages.
- **Placement:** a Web surface fills a whole tab. Explainers also open as Peek over the pane grid. Web surfaces as panes inside the split tree are out of scope and not pre-modeled.
- **Embedded mode:** `apps/web` gains `host: "desktop"`, rendering content only: no Web sidebar, tab bar, or palette. The Electron preload bridge (`window.desktopWorkbench`) is deleted.
- **Bridge:** `packages/desktop-bridge` defines one versioned, zod-validated JSON envelope shared by `apps/web` and `apps/desktop` (NSH messages are strings only). Messages cover navigation (route, open terminal pane, open external), sync (theme, preferences, shortcuts), session (Account JWT, sign-out), and an **environment carrier**: Web surfaces that need an Environment (Bots, Conversations, Routines, Connectors, Skills, Model access, Devices, Explainer follow-ups) back `createDaemonRpcSession`'s injected opener with this carrier, multiplexed onto the Rust-held Secure channel. A Web surface never opens its own channel.
- **Shortcuts:** one Command palette, native. App-global shortcuts are NSH `keymap` bindings with `when: "always"`, generated from `@sigo/commands`; editor keys such as `⌘B` and `⌘Z` are never registered globally.
- **Auth:** the Web surface never holds the long-lived bearer; it requests a 15-minute Account JWT over the bridge. The Service accepts Account JWTs on every account-scoped route, including the Workspace control plane, `/v1/cloud`, `/v1/environments`, and personal access tokens, so the Electron main-process proxy has no successor. Sign-out clears the Web surface's IndexedDB/Yjs persistence, then native clears the WebKit data store. Missing NSH APIs are contributed upstream, never patched locally.

### 6. Web retires the workbench

The Web app no longer has a workbench: Spaces, terminals, Files, Scratch, the loopback Local workbench, and Inbox agent rows are removed. Web keeps Workspaces, Tasks, Documents, Projects, Explainers, Bots, and Settings, and keeps its Environment connection for the non-terminal features in section 5, so the TS Secure channel stays (Mobile needs it anyway). `sigo open` launches the Desktop app instead of a local browser page.

### 7. Packaging, updates, and tests

- `nsh package` builds the signed app with Hardened Runtime; CI notarizes with `notarytool`. The Host daemon stays bundled as a resource and keeps its own updater.
- `nsh/updater` with a signed `latest.json` on R2 replaces `electron-updater` and the [ADR-0051](./0051-desktop-auto-update.md) manifest plane; pause and minimum-version controls move into the feed (upstream contribution if missing). No OTA `.nshpkg` updates: every shipped build is a complete, notarized app.
- Native behavior is tested with `nsh test --target macos` and Rust property/simulation tests ([ADR-0085](./0085-rust-proptest-and-deterministic-simulation-matrix.md)), for example VT feed chunk-invariance and scene-edit convergence. Web surfaces keep browser Playwright coverage.

### 8. Deleted at cutover

`apps/desktop-electron`; `apps/web/src/features/{workbench,terminals,desktop}` and the terminal-only parts of `features/{environment,inbox,computers,files}`; `packages/terminal-view`; the wasm, engine, and worker exports of `packages/terminal-vt` (Mobile's `./flow` and `./layout` stay); `packages/terminal-renderer` (moved to `crates/`); the daemon's loopback workbench gateway and Local owner cookie auth; the Electron account proxy; `electron-updater` and its manifest scripts; Electron Playwright specs once replaced.

### 9. Guardrails

Each is enforced by a check in `pnpm check`, not by review:

- `nsh*` crates appear only in `apps/desktop/ext/sigo-native`'s dependency tree.
- `apps/desktop/src` imports only `@sigo/{keymap,commands,desktop-bridge,design-tokens}` among workspace packages.
- `unsafe` appears only in the quarantined crates from section 3.
- After cutover, no source path, identifier, or dependency names Electron, `desktopWorkbench`, `terminal-view`, or the loopback workbench.
- Desktop UI follows the design-first rule: boards in `docs/design`, values from `packages/design-tokens`.

## PoC gates

All must pass, or the migration stops and this ADR is rejected:

1. **Latency:** keystroke-to-photon p50 no worse than Ghostty at 60 Hz and 120 Hz, removing the ADR-0019 60 Hz extra frame.
2. **Throughput:** 4 and 12 panes at full output (large `cat`, CJK, ANSI, htop-style partial redraw) keep p95 frame time <= 8.3 ms at 120 Hz with main-thread use < 30%, and 0 FPS when idle.
3. **IME:** pinyin preedit drawn at the cursor in the terminal font, candidate window at the cursor, single commit in Claude Code and vim; Kitty keyboard protocol matches herdr-core.
4. **Web surface:** `⌘K`, `⌘W`, and `⌘1-9` intercepted while TipTap has focus without breaking TipTap's own keys; NSH popovers draw above the WebView; shared sign-in; editor state survives tab switches; first Web surface opens in < 300 ms.
5. **Memory:** 12 terminals plus one Web surface use less memory than Electron in the same scene.
6. **Maintainability:** absorbing one NSH minor release during the PoC costs < 1 engineer-day.

## Considered Options

- **Electron and NSH as long-term peers with a shared Rust core:** rejected; the UI and IME glue would be written twice forever.
- **Run TS contexts in QuickJS for Mobile parity:** rejected (section 2). Parity comes from the daemon owning domain state, not from sharing client code.
- **Native Metal canvas inside Electron:** rejected earlier by ADR-0019 and not revisited.
- **Web keeps no Environment access at all:** rejected; Bots, Routines, Connectors, Model access, and Devices are Environment-backed and would vanish from the browser.

## Consequences

- On acceptance: ADR-0019 is superseded; ADR-0072's client language boundary, ADR-0083's renderer `MessagePort` path, ADR-0051, ADR-0043's Electron packaging, and the desktop parts of ADR-0028 and ADR-0049 are superseded; `docs/domain-model.md` drops the Web workbench.
- The Rust client crates make a later Mobile adoption (for example through UniFFI) possible, but nothing in this ADR depends on it.
