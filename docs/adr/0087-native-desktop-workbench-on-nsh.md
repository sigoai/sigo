---
status: proposed
---

# Native Desktop Workbench on NSH with Web Surfaces

Date: 2026-12-18. Decided in `SIGO-1041` on delegation from the owner ("ultimate user experience, no legacy constraints, no technical debt, large changes are fine, follow Rust community and NSH best practices"). A three-round PoC (see "PoC results") passed every native gate; the owner chose on 2026-12-18 to keep this ADR `proposed` until the acceptance preconditions below are met, and to mark it `rejected` if any of them fails.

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
| `apps/desktop/ext/sigo-native` (nshm binding, composition root) | Exposing Rust client APIs and signals to TSX, the per-pane Metal surface, the AppKit text input view         | Hold domain logic                                                        |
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

- **Unsafe quarantine** ([ADR-0079](./0079-rust-layer0-platform-and-types.md)): `unsafe` is allowed only in `sigo-platform`, `sigo-vt-sys`, and `sigo-native`'s AppKit modules (the pane surface with its raw-layer wgpu surface, and the text input view). Every other client crate is `#![forbid(unsafe_code)]`.
- **NSH churn is contained.** NSH (pinned at `>= 0.10.0`) is two months old with weekly breaking releases; only `sigo-native` and `apps/desktop/src` change when NSH does. The client crates are plain Rust and testable without a window.
- **No third-party ghostty forks.** Sigo, herdr-core, and Mobile run one ghostty commit and one patch set.

### 4. Terminal rendering and input

- **Pane surface.** Each pane is a Sigo-owned NSH native component whose `NSView` is backed by its own `CAMetalLayer`. A dedicated render thread per pane (`USER_INTERACTIVE` QoS) renders `sigo-terminal-renderer` on PTY wake and presents straight to that layer, at most once per display period. Neither the main thread nor NSH's display link is on the frame path.
- **One submitter per window.** Pane threads record command buffers and hand them to the window's single wgpu queue submitter, which submits and presents them. A pane records its next frame only after its previous one was submitted.
- **Async glyph cache.** Platform (CoreText) glyphs, including CJK and emoji, are rasterized off the render threads by one process-wide cache, which pre-rasterizes a common CJK set in the background. A miss draws a placeholder for at most one frame, and `sigo-terminal-renderer` never caches a placeholder in its atlas.
- **Pane chrome.** Name, agent state, and focus ring are native TSX, not part of the GPU pass. This reverses [ADR-0049](./0049-viewport-pooled-zero-frame-presentation.md)'s chrome-in-GPU choice, which existed only to avoid DOM cost.
- **Rejected renderers.**
  - NSH's `gpuView` is rejected. It schedules frames on the main-thread display link and hands an IOSurface to the main thread, which added about one frame at 60 Hz. It also renders every pane of a window serially on one thread.
  - Per-row `nsh_core::canvas` (the `huacnlee/nex` approach) is rejected. On macOS CoreGraphics replays changed rows glyph by glyph on the main thread, which nex measured at 58-80% of the main thread while scrolling.
- **IME.** A child `NSView` of each pane surface implements `NSTextInputClient`. It draws marked text at the cursor in the terminal font and answers `firstRectForCharacterRange` from the VT cursor, so the candidate window follows the cursor. Commit happens once ([ADR-0013](./0013-web-terminal-view-owns-input.md) semantics).
- **Canonical key encoding.** Native libghostty-vt and the wasm build agree on the Kitty keyboard protocol. They differ on legacy encoding with Alt or Super held. Native libghostty-vt, which matches Ghostty and herdr-core, is canonical.

### 5. Web surfaces

- **Source:** a Rust `url_scheme` serves the bundled `apps/web` build at `sigo-app://web/` as the top-level document, versioned with the app. Dev mode loads the Vite dev origin. `capabilities.webview.hosts` allows only the Service and Relay origins.
  - There is no loopback asset server.
  - NSH 0.10 refuses a top-level document from a web view's own scheme, and it applies a `url_scheme` set by a Rust component mounted from TSX only after the platform web view already exists. Sigo contributes both fixes to `longbridge/nsh` (acceptance precondition 3).
- **Process model:** one long-lived `<WebView>` per window hosts one SPA instance.
  - It is mounted hidden at launch, so opening a Web surface only flips visibility (p95 4 ms; about 117 MiB idle cost).
  - It is hidden, not unmounted, while a workbench tab is active.
  - First responder moves explicitly in both directions through `sigo-native` (`makeFirstResponder`), because NSH's `ref.focus()` does not focus a `WKWebView`.
  - The page keeps its editor selection across re-focus, because WebKit resets a `contenteditable` caret when the view becomes first responder.
  - Native drives navigation through bridge messages. The bridge bootstrap ships in the served page itself, because NSH 0.10 does not reliably apply `injectedJavaScriptBeforeContentLoaded` to the first document.
- **Placement:** a Web surface fills a whole tab. Explainers also open as Peek over the pane grid. Web surfaces as panes inside the split tree are out of scope and not pre-modeled.
- **Embedded mode:** `apps/web` gains `host: "desktop"`, rendering content only: no Web sidebar, tab bar, palette, or sign-in screen. It takes its bearer from the bridge, never from `localStorage`, and asks native to sign in when it has none. The Electron preload bridge (`window.desktopWorkbench`) is deleted.
- **Bridge:** `packages/desktop-bridge` defines one versioned, zod-validated JSON envelope shared by `apps/web` and `apps/desktop` (NSH messages are strings only). Messages cover navigation (route, open terminal pane, open external), sync (theme, preferences, shortcuts), session (Account JWT, sign-out), and an **environment carrier**: Web surfaces that need an Environment (Bots, Conversations, Routines, Connectors, Skills, Model access, Devices, Explainer follow-ups) back `createDaemonRpcSession`'s injected opener with this carrier, multiplexed onto the Rust-held Secure channel. A Web surface never opens its own channel.
- **Shortcuts:** one Command palette, native. App-global shortcuts are NSH `keymap` bindings with `when: "always"`, generated from `@sigo/commands`; editor keys such as `⌘B` and `⌘Z` are never registered globally.
- **Auth:**
  - The Web surface never holds the long-lived bearer. It requests a 15-minute Account JWT over the bridge and keeps it in memory only.
  - The Service accepts Account JWTs on every account-scoped route: the session read, the Workspace control plane, `/v1/cloud`, `/v1/environments`, and personal access tokens. So the Electron main-process proxy has no successor. Today only Task and Document search, Workspace sync, and collab accept them (acceptance precondition 1).
  - Sign-out clears the Web surface's IndexedDB/Yjs persistence, then native clears the WebKit data store.
  - A JWT already handed to the page stays valid until it expires, at most 15 minutes. That window is accepted because the JWT lived only in the wiped page.
- **Missing NSH APIs** are contributed upstream, never patched locally.

### 6. Web retires the workbench

The Web app no longer has a workbench: Spaces, terminals, Files, Scratch, the loopback Local workbench, and Inbox agent rows are removed. Web keeps Workspaces, Tasks, Documents, Projects, Explainers, Bots, and Settings, and keeps its Environment connection for the non-terminal features in section 5, so the TS Secure channel stays (Mobile needs it anyway). `sigo open` launches the Desktop app instead of a local browser page.

### 7. Packaging, updates, and tests

- `nsh package` builds the signed app with Hardened Runtime; CI notarizes with `notarytool`. The Host daemon stays bundled as a resource and keeps its own updater.
- `nsh/updater` with a signed `latest.json` on R2 replaces `electron-updater` and the [ADR-0051](./0051-desktop-auto-update.md) manifest plane; pause and minimum-version controls move into the feed (upstream contribution if missing). No OTA `.nshpkg` updates: every shipped build is a complete, notarized app.
- Native behavior is tested with `nsh test --target macos` and Rust property/simulation tests ([ADR-0085](./0085-rust-proptest-and-deterministic-simulation-matrix.md)), for example VT feed chunk-invariance and scene-edit convergence. Web surfaces keep browser Playwright coverage.

### 8. Deleted at cutover

`apps/desktop-electron`; `apps/web/src/features/{workbench,terminals,desktop}` and the terminal-only parts of `features/{environment,inbox,computers,files}`; `packages/terminal-view`; the wasm, engine, and worker exports of `packages/terminal-vt` (Mobile's `./flow` and `./layout` stay); `packages/terminal-renderer` (moved to `crates/`); the daemon's loopback workbench gateway and Local owner cookie auth; the Electron account proxy; `electron-updater` and its manifest scripts; Electron Playwright specs once replaced.

### 9. Internal architecture

Strategic DDD carries over unchanged from the TypeScript contexts:

- the same bounded contexts;
- the GLOSSARY.md vocabulary as the ubiquitous language;
- state ownership as in `docs/domain-model.md`;
- the Host daemon as the only owner of domain state.

The tactics inside each Rust crate follow Rust idioms instead of copying the TypeScript `domain/`/`application/`/`infrastructure/` folders. They match the daemon crates of [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md), so the repository has one Rust architecture.

- **A crate is a bounded context.** Each client crate in section 3 maps to one context:

  | Rust client crate         | TypeScript context                              |
  | ------------------------- | ----------------------------------------------- |
  | `sigo-account-client`     | `accounts`                                      |
  | `sigo-environment-client` | client side of `environment`, `relay`, `access` |
  | `sigo-terminal-client`    | client side of `terminals`                      |
  | `sigo-workbench-scene`    | `layout`                                        |

  Contexts interact only through each other's public domain types or through port traits. The Cargo DAG makes cycles impossible.

- **Protobuf is the published language.** Each client crate translates the generated `sigo-protocol` types into its own domain types inside a private module at its edge. Domain types never wrap or re-export generated types, and no generated type reaches `sigo-native` or TSX. This is the anti-corruption layer that lets the protocol evolve without touching the UI.
- **Functional core, imperative shell.** Every crate has three parts:
  - **`core`** is sans-IO: plain types and synchronous state machines. Examples are VT feeding, attention and Take control, scene edits, and connection and reconnect state. It has no `async`, no I/O, no threads, and no clock; time and randomness come in as arguments. It is deterministic and covered by unit, property, and simulation tests ([ADR-0085](./0085-rust-proptest-and-deterministic-simulation-matrix.md)).
  - **`service`** is single-owner actors that drive the core and reach the outside world only through port traits, with structured concurrency per ADR-0082 (`TaskTracker`, `CancellationToken`, no detached `tokio::spawn`).
  - **`adapter`** holds the I/O implementations of the ports: Unix socket, Relay, Keychain, HTTP, wgpu, AppKit.
- **Ports belong to their consumer.** The crate that needs a capability defines the trait. Adapters are wired by constructor injection in one composition root, `sigo-native`. There are no global singletons, service locators, or DI frameworks.
- **Types carry the rules.**
  - IDs are newtypes from `sigo-types`.
  - Lifecycles with illegal states (connection, control lease, sign-in) use typestate or exhaustive enums.
  - Input is parsed at boundaries into types that cannot be invalid ("parse, don't validate").
  - Each crate has its own `thiserror` error enum. `anyhow` is allowed only in the composition root and tests.
- **Presentation is unidirectional.**
  - `sigo-native` exposes read-only view-model snapshots as NSH signals, plus typed intents that TSX sends back.
  - TSX renders snapshots and dispatches intents. It never mutates state or makes a domain decision.
  - The main thread never blocks. The Tokio runtime and the per-pane render threads are owned by `sigo-native`.
- **No ceremony without a job.** There are no generic `Repository` or `Aggregate` base types, no layer folders for their own sake, and no `/contract`/`/client`/`/server` entrypoints in Rust. Crate boundaries, `pub` visibility, and Cargo features do that work.
- **Tests follow the shape:**
  - `core`: unit, property, and simulation tests;
  - `service`: tests with in-memory fake ports;
  - `adapter`: integration tests against an isolated `herdr-core` and Host daemon;
  - UI: `nsh test --target macos`.
- **TypeScript is unchanged.** `apps/web`, `apps/mobile`, and `contexts/*` keep their existing DDD layering and `/contract`/`/client`/`/server`/`/headless` entrypoints. `packages/desktop-bridge` follows the `/contract` rules: zod schemas and pure functions only.

### 10. Guardrails

Each is enforced by a check in `pnpm check`, not by review:

- `nsh*` crates appear only in `apps/desktop/ext/sigo-native`'s dependency tree.
- `apps/desktop/src` imports only `@sigo/{keymap,commands,desktop-bridge,design-tokens}` among workspace packages.
- `unsafe` appears only in the quarantined crates from section 3.
- After cutover, no source path, identifier, or dependency names Electron, `desktopWorkbench`, `terminal-view`, or the loopback workbench.
- Desktop UI follows the design-first rule: boards in `docs/design`, values from `packages/design-tokens`.
- The client crates join the ADR-0082 crate DAG check, and the daemon never depends on them.
- `core` modules of client crates import nothing that does I/O, spawns, or reads a clock: no `tokio`, `std::fs`, `std::net`, `std::thread`, or `Instant::now`/`SystemTime::now`.
- Generated protocol types never appear in a client crate's public API, in `sigo-native`'s TSX bindings, or in `apps/desktop/src`.
- No detached `tokio::spawn` in client crates (ADR-0082).

## PoC gates

Thresholds:

1. **Latency:** keystroke-to-photon p50 no worse than Ghostty at 60 Hz and 120 Hz, removing the ADR-0019 60 Hz extra frame.
2. **Throughput:** 4 and 12 panes at full output (large `cat`, CJK, ANSI, htop-style partial redraw) keep p95 frame time <= 8.3 ms at 120 Hz with main-thread use < 30%, and 0 FPS when idle.
3. **IME:** pinyin preedit drawn at the cursor in the terminal font, candidate window at the cursor, single commit in Claude Code and vim; Kitty keyboard protocol matches herdr-core.
4. **Web surface:** `⌘K`, `⌘W`, and `⌘1-9` intercepted while TipTap has focus without breaking TipTap's own keys; NSH popovers draw above the WebView; shared sign-in; editor state survives tab switches; first Web surface opens in < 300 ms.
5. **Memory:** 12 terminals plus one Web surface use less memory than Electron in the same scene.
6. **Maintainability:** absorbing one NSH minor release during the PoC costs < 1 engineer-day.

**Measurement rule:** timing gates count only on a quiet machine. The 1-minute load average must be <= 4 before the run. During the run, either the load stays <= 4 or, for multi-pane floods that raise the load by themselves, CPU outside the app's process tree stays <= 400%. Every number records its load.

## PoC results

Three rounds on 2026-12-18. Code and reports are on branch `proto/sigo-1041-nsh-poc` (`prototypes/nsh-poc/`, reports `REPORT.md` and `.scratch/sigo-1041-poc-*report.md`). Hardware: MacBook Pro M2 Pro, macOS 27.2.1, NSH 0.10.0.

| Gate               | Verdict | Evidence                                                                                                                                                                                                                |
| ------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Latency         | Pass    | Quiet, 120 Hz: p50 16.8 ms vs Ghostty 31.0 ms. 60 Hz (noisy): p50 12.0 ms vs 43.1 ms. Needed the Sigo-owned pane surface; NSH's `gpuView` measured 62.8 ms at 60 Hz.                                                    |
| 2. Throughput      | Pass    | Quiet, 12 x CJK flood: render p95 1.0 ms, frame p95 5.96 ms. Every scenario <= 8.3 ms, main thread <= 4%, idle 0 FPS.                                                                                                   |
| 3. IME             | Pass    | WeType preedit and candidate window at the cursor, single commit in vim and Claude Code. Kitty encoding: 0 mismatches in 1.73M vectors.                                                                                 |
| 4. Web surface     | Open    | Shortcuts, popovers above the WebView, editor state, and the < 300 ms open (pre-warmed) pass. Shared sign-in fails against today's Service (precondition 1), and the bundled origin needs NSH changes (precondition 3). |
| 5. Memory          | Pass    | 213 MiB vs Electron 475 MiB for 12 terminals plus one Web surface.                                                                                                                                                      |
| 6. Maintainability | Pass    | NSH 0.9 -> 0.10 absorbed in 10 min 25 s.                                                                                                                                                                                |

## Acceptance preconditions

This ADR becomes `accepted` when all three hold. It becomes `rejected` if any of them fails:

1. **Service JWT.** The Service accepts Account JWTs on every account-scoped route in section 5 (Auth).
2. **Web desktop host.** `apps/web` desktop host mode reads its bearer from the bridge and shows no sign-in screen. Gate 4 shared sign-in is then re-verified against the real Service.
3. **NSH upstream.** The `longbridge/nsh` maintainers accept the direction for serving a top-level document from a web view's own URL scheme, including applying a Rust component's schemes before the platform web view exists. The fixes must be released in NSH before the cutover, not before acceptance.

## Considered Options

- **Electron and NSH as long-term peers with a shared Rust core:** rejected; the UI and IME glue would be written twice forever.
- **Run TS contexts in QuickJS for Mobile parity:** rejected (section 2). Parity comes from the daemon owning domain state, not from sharing client code.
- **Native Metal canvas inside Electron:** rejected earlier by ADR-0019 and not revisited.
- **Loopback asset server for Web surfaces:** rejected. It works on NSH 0.10 today, but it brings back the loopback surface this ADR deletes. Fixing NSH upstream is the cleaner end state.
- **Web keeps no Environment access at all:** rejected; Bots, Routines, Connectors, Model access, and Devices are Environment-backed and would vanish from the browser.

## Consequences

- On acceptance: ADR-0019 is superseded; ADR-0072's client language boundary, ADR-0083's renderer `MessagePort` path, ADR-0051, ADR-0043's Electron packaging, and the desktop parts of ADR-0028 and ADR-0049 are superseded; `docs/domain-model.md` drops the Web workbench.
- The Rust client crates make a later Mobile adoption (for example through UniFFI) possible, but nothing in this ADR depends on it.
