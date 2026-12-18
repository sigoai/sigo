---
status: proposed
---

# Native Desktop Workbench on NSH with Web Surfaces

Date: 2026-12-18. Decided in `SIGO-1041` on delegation from the owner ("ultimate user experience, no legacy constraints, no technical debt, large changes are fine, follow Rust community and NSH best practices"). A three-round PoC (see "PoC results") passed every native gate; the owner chose on 2026-12-18 to keep this ADR `proposed` until the acceptance preconditions below are met, and to mark it `rejected` if any of them fails.

Revised on 2026-12-18 after a design review against the code, the PoC branch, and NSH v0.10.1. The review changed the Web surface host, the credential model, the Chat view placement, the crate layout, the test seam, the platform scope, and the acceptance preconditions. "Review findings" lists what the evidence showed.

The desktop workbench runs as an Electron shell around the React Web workbench, with terminals drawn by the wasm `packages/terminal-renderer` over WebGPU. [ADR-0019](./0019-macos-native-canvas-prototype.md) rejected a native Metal canvas embedded _inside_ Electron because of layering and latency, and its 2026-12-03 re-benchmark (`SIGO-318`) traced the remaining 60 Hz gap to Ghostty (57.2 ms vs 40.9 ms p50) to Chromium's BeginMainFrame -> Viz -> WindowServer pipeline, which no in-Electron change can remove. Sigo has no external users yet, so the desktop app can be rebuilt without a migration path.

We will rebuild the Desktop app on [`longbridge/nsh`](https://github.com/longbridge/nsh) (native AppKit views, TSX on QuickJS, Rust `nshm` extensions and native components), keep the workbench fully native with a Rust client core, and host the Web features that do not belong to the workbench as **Web surfaces**. The Web app stops offering a workbench. This inverts the ADR-0019 topology: terminals are native and Web content is the embedded guest, so the layering and first-responder conflicts that sank ADR-0019 do not arise.

## Decision

### 1. Scope and cutover

- **macOS on Apple Silicon only**, macOS 14 or later (NSH's minimum). No platform keeps Electron.
  - Intel Macs are dropped. macOS 27 does not run on Intel, and no PoC gate was measured on Intel.
  - The Linux Desktop app ends. Electron ships `linux-x64` and `linux-arm64` today; after the cutover a Linux computer keeps the Host daemon and the `sigo` CLI, and its terminals are reached from Mobile or from a Mac's Desktop app.
  - Windows and Linux desktop return as separate work once NSH resolves WebView2 airspace (NSH overlays cannot draw above a WebView2 child window) and custom-view IME (`longbridge/nsh#6143`).
- **One cutover, no coexistence for users.** During development the Electron app moves to `apps/desktop-electron` and `apps/desktop` becomes the NSH app. Electron receives no new workbench features once the PoC passes. The cutover lands when the parity checklist is 100% green, and the same change deletes everything in section 8.
- **The parity checklist is a floor.** It is derived from every `@desktop`-tagged Playwright spec (102 files today, of which 47 are named `*desktop*`), plus the native terminal checklist in section 4, which no Electron spec covers.
- **Mobile is unchanged.** `apps/mobile` keeps its Expo/React Native architecture and its TS contexts.

### 2. Client language boundary (amends ADR-0072)

[ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md) kept every UI client in TypeScript. On acceptance this ADR replaces that boundary with: **resident, hot-path, and desktop-client-core code is Rust; Web and Mobile UI stay TypeScript.** Domain state stays owned by the Host daemon ([ADR-0084](./0084-web-mobile-contexts-protobuf-contract-cutover.md)); what the desktop client owns is connection, session, and terminal presentation.

Desktop is layered as:

| Layer                                                           | Owns                                                                                                                        | Must not                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Rust client crates (`crates/`, no NSH dependency)               | Environment connections, account session, terminal byte path, VT, rendering, input encoding, layout, Conversations          | Depend on `nsh*` crates                                                  |
| `apps/desktop/ext/sigo-native` (nshm binding, composition root) | Exposing Rust client APIs and signals to TSX; the Sigo-owned native components (pane surface, text input view, web surface) | Hold domain logic                                                        |
| TSX on QuickJS (`apps/desktop/src`)                             | Shell UI only: tab bar, sidebar, pane chrome, Chat view, dialogs, Command palette, Web surface placement                    | Decode terminal bytes, speak the daemon protocol, or decide domain state |

Terminal bytes never enter JavaScript. QuickJS's cycle collector is stop-the-world and walks the whole live heap (13-24 ms at 80k live objects, `longbridge/nsh#5393`), and the NSH maintainers have stated that no schedule fixes it, so the input/output path cannot cross it. TSX reuses only pure shared packages: `@sigo/keymap`, `@sigo/commands`, and `@sigo/design-tokens`, so shortcuts and Commands share one definition with Mobile. The earlier idea of running `contexts/{layout,terminals,environment}` in QuickJS is rejected: they depend on `node:*`, React, and the TS secure channel, and duplicating them in the desktop process would recreate the logic this layering removes.

**The shell keeps QuickJS off every continuous interaction.**

- View-model snapshots are plain acyclic data, delivered as fine-grained signals, so a change re-renders one pane's chrome and not the scene.
- Anything that changes per frame (split divider drags, Peek and tab transitions) is driven by NSH `AnimatedValue`s committed natively, never by JS per frame.
- Terminal-derived values that change with output (title, working directory, progress) are coalesced in Rust before they reach a signal.
- The JS heap has a budget, checked by gate 9.

### 3. Rust client crates and the crate DAG (extends ADR-0079 and ADR-0082)

New crates join the [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md) DAG as a client branch that the daemon never depends on:

```text
Layer 1:
  sigo-vt-sys               Raw FFI to libghostty-vt, built from the ghostty commit pinned for herdr-core with the
                            `macos` patch set
  sigo-vt                   Safe wrapper: Terminal, RenderState with dirty rows, KeyEncoder, MouseEncoder, search
  sigo-terminal-renderer    packages/terminal-renderer/crates/renderer moved into crates/; wasm glue (web.rs) deleted;
                            renders a neutral grid snapshot into a caller-provided wgpu surface
Layer 2 (sans-IO state machines, one per context that has one):
  sigo-environment-machine  Connection and reconnect state
  sigo-terminal-machine     Attention claims, the Take control lease, presize, Observing
  sigo-layout-machine       Scene edits and their convergence
Layer 3 (client domains, mirroring GLOSSARY.md contexts):
  sigo-account-client       Account session: PKCE desktop sign-in, Keychain-backed bearer, Account JWT minting
  sigo-environment-client   Computers: local Unix mux and Relay v2 + Noise NK connections, one Secure channel per app
                            instance and environment (ADR-0066), typed RPC clients, the environment carrier
  sigo-terminal-client      Terminal views: stream subscription, sigo-vt feed, input encoding (ADR-0016, ADR-0073)
  sigo-layout-client        Tabs, panes, focus, Peek, projected from and edited through LayoutService
  sigo-conversation-client  Chat view: Conversation messages, requests, and the composer (ADR-0086)
Layer 4:
  apps/desktop/ext/sigo-native   Thin nshm composition root; the only crate allowed to depend on nsh
```

- **One implementation per connection path.** The repository already has these, and the client crates reuse them instead of writing a second copy:
  - the local path: `MuxSession::open_local_unix` plus `RpcClient`, as `LocalDaemonClient` in `sigo-host-core` uses them;
  - the Relay path: the Relay v2 + Noise NK initiator and its carrier adapter that live inside `sigo-peer-environment` today. They move to a lower-layer crate that both `sigo-peer-environment` (daemon) and `sigo-environment-client` (desktop) depend on;
  - the Service: PKCE exchange, sign-out, and Account JWT minting in `sigo-service-client`.
- **Layering.** Among the Layer 3 client crates the only allowlisted edges point at `sigo-environment-client`, from `sigo-terminal-client`, `sigo-layout-client`, and `sigo-conversation-client`. Everything else crosses through port traits wired in `sigo-native`.
- **Naming.** The layout crate is `sigo-layout-client`, not `sigo-workbench-scene`: `sigo-workbench` is the daemon crate that serves the same context, and "workbench scene" already names the handoff of [ADR-0025](./0025-unified-workbench-scene-handoff.md).
- **Unsafe quarantine** ([ADR-0079](./0079-rust-layer0-platform-and-types.md), amended): `unsafe` is allowed only in `sigo-platform`, `sigo-vt-sys`, and `sigo-native`'s AppKit modules (pane surface, text input view, web surface). Every other client crate is `#![forbid(unsafe_code)]`.
- **Threads have owners.** The client crates create no threads. `sigo-native` creates the render threads, the queue submitter, and the glyph workers; each is joined when its owner drops.
- **Build profile.** The workspace release profile is tuned for the daemon's size (`opt-level = "z"`). `sigo-vt`, `sigo-terminal-client`, and `sigo-terminal-renderer` get `opt-level = 3` overrides, as `sigo-channel` has today. `panic = "abort"` stays, because unwinding across an AppKit callback is undefined behavior; a panic hook writes the panic to the app log first.
- **NSH churn is contained.** NSH (pinned at `>= 0.10.0`) is two months old with weekly breaking releases, and its compatibility promise covers the TSX surface only, not the Rust host API. Only `sigo-native` and `apps/desktop/src` change when NSH does. The client crates are plain Rust and testable without a window.
- **One ghostty commit, one patch set per target.** Sigo, herdr-core, and Mobile build the same ghostty commit. Patches are per target (`wasm`, `ios`, `android`), and Desktop adds a `macos` target with its own list. No third-party ghostty fork is used.
  - The pin, the patches, and the Zig toolchain move from `packages/terminal-vt` to `tooling/ghostty`, because Mobile's native build and `sigo-vt-sys` both consume them after the wasm package is cut down.
  - Target differences are patches or build options. No build step rewrites sources with `sed` or scripts, as the PoC did.
  - `sigo-vt-sys` sets `links = "ghostty-vt"` and links the static library built for the Cargo target triple, cached by the pin's hash. A test checks the handwritten FFI against the adapter's exported symbols and struct layouts.

### 4. Terminal rendering and input

- **Pane surface.** Each pane is a Sigo-owned NSH native component whose `NSView` is backed by its own `CAMetalLayer`. A dedicated render thread per visible pane (`USER_INTERACTIVE` QoS) renders `sigo-terminal-renderer` on PTY wake and presents straight to that layer, at most once per display period. Neither the main thread nor NSH's display link is on the frame path.
- **Presentation.** A pane that has been quiet for a display period presents its next frame at once (the echo path). The PoC measured this with `displaySyncEnabled = NO`; vsync at 120 Hz also beat Ghostty (20.1 ms vs 29.7 ms). Gate 8 decides the mode: unsynchronized presentation ships only if it shows no tearing in a window and in native full screen, and otherwise sustained output is paced by `CAMetalDisplayLink`.
- **Resize.** During a live window resize or a divider drag the pane presents inside the layer's transaction, so content and bounds change in the same frame. The PTY size follows through presize ([ADR-0016](./0016-size-follows-attention.md)). The PoC did not implement this; gate 8 measures it.
- **One submitter per queue.** Pane threads record command buffers and hand them to the single submitter of the process-wide `wgpu::Queue`, which submits and presents them. A pane records its next frame only after its previous one was submitted.
- **Shared GPU resources.** Pipelines and glyph atlas pages belong to the device and are shared by every pane with the same font, size, and scale, as the wasm renderer does today. The PoC created them per pane.
- **Async glyph cache.** Platform (CoreText) glyphs, including CJK and emoji, are rasterized off the render threads by one process-wide cache, which pre-rasterizes a common CJK set in the background. A miss draws a placeholder for at most one frame, and `sigo-terminal-renderer` never caches a placeholder in its atlas.
- **Visibility.** Panes of a hidden tab, and panes of an occluded or minimized window, have no render thread awake and no drawable. Their VT keeps being fed, and the first frame after they show is drawn from the current VT state.
- **Pointer input is native.** Scroll, selection, mouse reporting, link hit-testing, and file drops are handled by the pane's AppKit view in Rust. They never pass through TSX.
- **Native terminal checklist** (part of the parity floor): scrollback with inertial scrolling, selection and copy, paste and bracketed paste, search, hyperlinks, mouse reporting, Kitty graphics, font and size settings, file drop as a path, secure keyboard entry, and accessibility of the terminal text.
- **Pane chrome.** Name, agent state, and focus ring are native TSX, not part of the GPU pass. This reverses [ADR-0049](./0049-viewport-pooled-zero-frame-presentation.md)'s chrome-in-GPU choice, which existed only to avoid DOM cost.
- **Chat view.** A pane's Chat view ([ADR-0086](./0086-chat-view-over-the-agents-own-program.md)) is workbench content, so it is native: TSX rendering view-model snapshots from `sigo-conversation-client`, in the same pane as the terminal view. It is not a Web surface. Transcripts update per step, not per token, so the rendering rate is low. Acceptance precondition 4 proves it.
- **Rejected renderers.**
  - NSH's `gpuView` is rejected. On NSH 0.10.0 it scheduled frames on the main-thread display link and measured 62.8 ms at 60 Hz. NSH 0.10.1 moved presentation to the render thread (`longbridge/nsh#6617`), but it still shares one IOSurface-backed layer path with no per-view `CAMetalLayer`, and it renders every pane of a window on one thread. The 0.10.1 path is re-measured once for the record (precondition 5).
  - NSH's `<Terminal>` element is rejected. Its bytes pass through TSX (`write` and `onData`), and it draws with the platform text engine instead of the shared ghostty VT.
  - Per-row `nsh_core::canvas` (the `huacnlee/nex` approach) is rejected. On macOS CoreGraphics replays changed rows glyph by glyph on the main thread, which nex measured at 58-80% of the main thread while scrolling.
- **IME.** A child `NSView` of each pane surface implements `NSTextInputClient`. It draws marked text at the cursor in the terminal font and answers `firstRectForCharacterRange` from the VT cursor, so the candidate window follows the cursor. Commit happens once ([ADR-0013](./0013-web-terminal-view-owns-input.md) semantics).
- **Canonical key encoding.** Native libghostty-vt and the wasm build agree on the Kitty keyboard protocol. They differ on legacy encoding with Alt or Super held. Native libghostty-vt, which matches Ghostty and herdr-core, is canonical.

### 5. Web surfaces

- **Host: a Sigo-owned web view component.** A Web surface is a Sigo-owned NSH native component in `sigo-native` that holds a `WKWebView` directly, the same pattern as the pane surface. NSH's `<WebView>` is not used.
  - NSH's own guidance sends platform-specific needs to an nshm, and its contribution rules decline "wrappers of individual platform APIs" for web views (cookies, downloads, developer tools); `longbridge/nsh#3838` was closed on that basis.
  - The PoC hit four `<WebView>` defects (`#6734`, `#6735`, no way to focus the `WKWebView`, no TSX scheme binding). The stock element also has no data store selection or clearing, no Web Inspector in packaged builds, no JS dialogs, no `target=_blank` handling, and string-only messaging.
  - The component owns the `WKURLSchemeHandler`, user scripts installed before the first navigation, `makeFirstResponder` in both directions, the data store, the navigation and UI delegates, and the Web Inspector in development builds.
- **Source:** the scheme handler serves the bundled `apps/web` build at `sigo-app://web/` as the top-level document, versioned with the app. Dev mode loads the Vite dev origin. There is no loopback asset server.
- **Origin allowlists.** The Service's CORS, WebSocket Origin check, and auth trusted origins gain `sigo-app://web`; today they all reject it.
- **Network policy.**
  - The main frame can only be `sigo-app://web/`. Any other navigation is cancelled and, when it is `http` or `https`, opened in the system browser.
  - The scheme handler sends a Content Security Policy whose `connect-src` is the Service origin only and whose scripts come from the bundle only. A `WKContentRuleList` blocks other loads as a second layer.
  - Images from any `https` host stay allowed (account avatars, Markdown images). This is the documented exception.
  - The Relay origin is not reachable from a Web surface; Environment traffic goes through the carrier.
- **Process model:** one long-lived web view per window hosts one SPA instance.
  - It is mounted hidden at launch, so opening a Web surface only flips visibility (p95 4 ms; about 117 MiB idle cost). A surface opened before the pre-warm finished shows its own skeleton.
  - It is hidden, not unmounted, while a workbench tab is active.
  - The SPA keeps every open Web tab mounted, up to a bound, so switching between two Web tabs keeps scroll position, selection, and unsaved input, the same as switching to a workbench tab and back.
  - The page keeps its editor selection across re-focus, because WebKit resets a `contenteditable` caret when the view becomes first responder.
- **Placement:** a Web surface fills a whole tab. Explainers also open as Peek over the pane grid. Web surfaces as panes inside the split tree are out of scope and not pre-modeled.
- **Embedded mode:** `apps/web` gains `host: "desktop"`, rendering content only: no Web sidebar, tab bar, palette, or sign-in screen. It takes its token from the bridge, never from `localStorage`, and asks native to sign in when it has none. The Electron preload bridge (`window.desktopWorkbench`) is deleted.
- **Bridge.** The bridge runs between the page and Rust; TSX is not on it.
  - Its messages are Protobuf (`sigo.desktop_bridge.v1`), generated for TypeScript and Rust by the ADR-0081 toolchain, so neither side hand-copies the other. `packages/desktop-bridge` holds the generated types and pure helpers.
  - Messages cover navigation (route, open terminal pane, open external), sync (theme, preferences, shortcuts), session (Account JWT, sign-out), sensitive account actions (below), and the environment carrier.
  - Native accepts a message only from the main frame at the `sigo-app://web` origin. Explainer content runs in sandboxed frames and cannot reach the bridge.
  - Every intent is validated in Rust. "Open external" accepts `http` and `https` only.
- **Environment carrier.** Web surfaces that need an Environment back `createDaemonRpcSession`'s injected opener with the carrier, multiplexed onto the Rust-held Secure channel. A Web surface never opens its own channel.
  - The local channel carries Local owner authority, and the RPC layer has no per-channel scope ([ADR-0081](./0081-rust-protobuf-rpc-and-declarative-auth.md)). So the carrier is a default-deny proxy: one table in `sigo-environment-client` classifies every RPC service as allowed, native-confirmed, or denied, and a test fails when a service in the protocol is unclassified.
  - Allowed: Bots, Bot snapshots, Live Preview, Routines, Connectors, Skills, Model access, Device access, Source comparison, and Explainer publication.
  - Native-confirmed: Owner access (approving a device). The page sends an intent and native shows the confirmation.
  - Denied: Terminals, Conversations, Layout, Files, Worktrees, Inbox, Environment streams, and Core management. Those belong to the workbench.
- **Shortcuts:** one Command palette, native. App-global shortcuts are NSH `keymap` bindings with `when: "always"`, generated from `@sigo/commands`; editor keys such as `⌘B` and `⌘Z` are never registered globally.
- **Auth:**
  - The Web surface never holds the long-lived bearer. It requests a 15-minute Account JWT over the bridge and keeps it in memory only.
  - The Service has one authentication entry that returns the account and the credential class: interactive session, personal access token, or Account JWT. Each route declares the weakest class it accepts, and a test fails for an unclassified route.
  - An Account JWT is accepted on account-scoped routes except those that mint a credential or change who is trusted: personal access token creation, the Bootstrap grant, add-device sign-in, desktop authorization, device-code approval, linking an Environment, and account deletion. Those stay session-only. Today personal access token creation refuses even a personal access token, and it can mint a token that never expires.
  - In the Desktop app those sensitive actions are native-mediated: the page sends an intent, native shows a confirmation that names the action, and native calls the Service with the Keychain credential. This is the only successor of the Electron main-process proxy.
  - Each account has its own `WKWebsiteDataStore`, created by identifier. Sign-out destroys the web view and removes that store, which clears IndexedDB, Yjs persistence, and every other WebKit store in one step.
  - A JWT already handed to the page stays valid until it expires, at most 15 minutes. That window is accepted because the JWT lived only in the destroyed page and cannot mint a longer-lived credential.
- **NSH gaps.** A platform-specific need becomes a Sigo-owned native component in `sigo-native`. A defect in NSH itself is reported or contributed upstream. NSH is never patched locally. `longbridge/nsh#6734` and `#6735` stay open upstream but no longer block anything.

### 6. Web retires the workbench

The Web app no longer has a workbench: Spaces, terminals, the Chat view, Files, Scratch, the loopback Local workbench, and Inbox agent rows are removed. Web keeps Workspaces, Tasks, Documents, Projects, Explainers, Bots, and Settings, and keeps its Environment connection for the non-terminal features in section 5, so the TS Secure channel stays (Mobile needs it anyway).

Every CLI entry that opened a browser workbench launches the Desktop app instead: `sigo open`, `sigo space open` (its `--web` flag is removed), and the terminal and agent views.

This narrows the product promise. A browser no longer shows terminals, and a computer without a Mac nearby is supervised from Mobile. [ADR-0055](./0055-ai-workbench-positioning.md), `README.md`, and `AGENTS.md` still say work continues "from a browser", and are amended on acceptance.

### 7. Packaging, updates, and tests

- `nsh package --arch arm64` builds the signed app with Hardened Runtime.
- **The Host daemon is bundled by Sigo's release pipeline, not by NSH.** NSH has no setting to bundle or sign a helper executable. The pipeline copies the daemon into the bundle after packaging, signs inside-out, notarizes with `notarytool`, staples, and only then builds and signs the update archive. It verifies the result with `codesign --verify --deep --strict` and `spctl`. The daemon keeps its own updater.
- `nsh/updater` with a signed `latest.json` on R2 replaces `electron-updater` and the [ADR-0051](./0051-desktop-auto-update.md) manifest plane. A release is paused by not advancing the feed. The minimum-version gate is a Sigo-owned signed file beside the feed, read by `sigo-native`; it is not an NSH feature request. No OTA `.nshpkg` updates: every shipped build is a complete, notarized app.
- **The acceptance seam is Sigo-owned.** `nsh test --target macos` drives the development host with synthesized input, has no web view DOM step, and cannot use a real input method, so it cannot carry the parity checklist.
  - `sigo-native` has an automation endpoint, compiled only into test builds, that dispatches typed intents, returns view-model snapshots and a pane's grid text, and evaluates script in the Web surface.
  - Parity specs keep the Playwright test runner and the isolated-core flow of `docs/agents/acceptance.md`, with a fixture that drives the packaged app through that endpoint. PTY size and input are still asserted from the probe.
  - Real key events and a real input method are used for the latency, IME, and shortcut specs, through the `tooling/bench/key-to-pixel` injection path.
  - `nsh test` is kept for TSX shell components only.
- Rust property and simulation tests ([ADR-0085](./0085-rust-proptest-and-deterministic-simulation-matrix.md)) cover the machine crates and `sigo-vt`, for example VT feed chunk-invariance and scene-edit convergence. Web surfaces keep browser Playwright coverage.

### 8. Deleted at cutover

`apps/desktop-electron`; `apps/web/src/features/{workbench,terminals,desktop,conversations}` and the terminal-only parts of `features/{environment,inbox,computers,files}`; `packages/terminal-view`; the wasm, engine, and worker exports of `packages/terminal-vt` (Mobile's `./flow` and `./layout` stay, and its `./ghostty-toolchain` moves to `tooling/ghostty` first); `packages/terminal-renderer` (moved to `crates/`); the daemon's loopback workbench gateway and Local owner cookie auth; the Electron account proxy; the Service-side `sigo-local://workbench` allowances that only the Electron renderer used (the daemon's peer pool still presents that origin to the Relay); `electron-updater` and its manifest scripts; Electron Playwright specs once replaced.

Bots, Settings, and Explainers import from `features/workbench` and `features/desktop` today (more than 30 imports). They are decoupled before the cutover, not in it.

### 9. Internal architecture

Strategic DDD carries over unchanged from the TypeScript contexts:

- the same bounded contexts;
- the GLOSSARY.md vocabulary as the ubiquitous language;
- state ownership as in `docs/domain-model.md`;
- the Host daemon as the only owner of domain state.

The tactics inside each Rust crate follow Rust idioms instead of copying the TypeScript `domain/`/`application/`/`infrastructure/` folders. The daemon crates of [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md) are organized by feature module, with `ports`, actors, and RPC services; they have no fixed layer folders, and the client crates add none. The rules below are properties, not folder names.

- **A crate is a bounded context.** Each client crate in section 3 maps to one context:

  | Rust client crate          | TypeScript context                              |
  | -------------------------- | ----------------------------------------------- |
  | `sigo-account-client`      | `accounts`                                      |
  | `sigo-environment-client`  | client side of `environment`, `relay`, `access` |
  | `sigo-terminal-client`     | client side of `terminals`                      |
  | `sigo-layout-client`       | `layout`                                        |
  | `sigo-conversation-client` | client side of `conversations`                  |

  The Cargo DAG makes cycles impossible.

- **Protobuf is the published language.** Each client crate translates the generated `sigo-protocol` types into its own domain types inside a private module at its edge. Domain types never wrap or re-export generated types, and no generated type reaches `sigo-native` or TSX. This is the anti-corruption layer that lets the protocol evolve without touching the UI.
- **A state machine that must stay pure is a crate, not a folder.** The Layer 2 machine crates are sans-IO: plain types and synchronous transitions, with time and randomness passed in (`sigo_types::time::Clock`).
  - The compiler and Cargo enforce it. A machine crate is `#![no_std]` with `alloc` where its dependencies allow; otherwise its dependency tree has no async runtime or I/O crate, and clippy's `disallowed_methods` bans clocks, threads, `std::fs`, and `std::net`.
  - They are named "machine", not "core", because **core** already means herdr-core in GLOSSARY.md.
  - They carry the property and simulation tests ([ADR-0085](./0085-rust-proptest-and-deterministic-simulation-matrix.md)).
  - A context with no state machine worth those tests does not get an empty machine crate; sign-in is an exhaustive enum inside `sigo-account-client`.
- **Client crates drive the machines.** Each is single-owner actors that reach the outside world only through port traits, with structured concurrency per ADR-0082 (`TaskTracker`, `CancellationToken`, no detached `tokio::spawn`). I/O implementations of the ports (Unix socket, Relay, Keychain, HTTP) live beside them; the AppKit and wgpu ones live in `sigo-native`.
- **Ports belong to their consumer.** The crate that needs a capability defines the trait. Adapters are wired by constructor injection in one composition root, `sigo-native`. There are no global singletons, service locators, or DI frameworks.
- **Types carry the rules.**
  - IDs are newtypes from `sigo-types`.
  - Lifecycles with illegal states (connection, control lease, sign-in) use typestate or exhaustive enums.
  - Input is parsed at boundaries into types that cannot be invalid ("parse, don't validate").
  - Each crate has its own `thiserror` error enum. `anyhow` is allowed only in the composition root and tests.
- **Presentation is unidirectional.**
  - `sigo-native` exposes read-only view-model snapshots as NSH signals, plus typed intents that TSX sends back.
  - TSX renders snapshots and dispatches intents. It never mutates state or makes a domain decision.
  - The main thread never blocks. The Tokio runtime and the render threads are owned by `sigo-native`.
- **No ceremony without a job.** There are no generic `Repository` or `Aggregate` base types, no layer folders for their own sake, and no `/contract`/`/client`/`/server` entrypoints in Rust. Crate boundaries, `pub` visibility, and Cargo features do that work.
- **Tests follow the shape:**
  - machine crates: unit, property, and simulation tests;
  - client crates: tests of their public interface with in-memory fake ports;
  - I/O adapters: integration tests against an isolated `herdr-core` and Host daemon;
  - the app: the automation seam of section 7.
- **TypeScript is unchanged.** `apps/web`, `apps/mobile`, and `contexts/*` keep their existing DDD layering and `/contract`/`/client`/`/server`/`/headless` entrypoints.

### 10. Guardrails

Each is enforced by a check in `pnpm check`, not by review. The Rust invariant guard scans only `crates/` today; it is extended to `apps/desktop/ext/sigo-native`, which becomes a workspace member.

- `nsh*` crates appear only in `apps/desktop/ext/sigo-native`'s dependency tree.
- `apps/desktop/src` imports only `@sigo/{keymap,commands,design-tokens}` among workspace packages.
- `unsafe` appears only in the quarantined crates and modules from section 3.
- After cutover, no source path, identifier, or dependency names Electron, `desktopWorkbench`, `terminal-view`, or the loopback workbench.
- Desktop UI follows the design-first rule: boards in `docs/design`, values from `packages/design-tokens`.
- The client and machine crates are in the ADR-0082 layer map with the allowlisted edges of section 3, and the daemon never depends on them.
- Machine crates have no async runtime or I/O crate in their dependency tree.
- Generated protocol types never appear in a client crate's public API, in `sigo-native`'s TSX bindings, or in `apps/desktop/src`.
- No detached `tokio::spawn` and no `std::thread` creation in client or machine crates.
- Every RPC service is classified in the carrier table, and every Service route declares its credential class.

## PoC gates

Thresholds:

1. **Latency:** keystroke-to-photon p50 no worse than Ghostty at 60 Hz and 120 Hz, removing the ADR-0019 60 Hz extra frame.
2. **Throughput:** 4 and 12 panes at full output (large `cat`, CJK, ANSI, htop-style partial redraw) keep p95 frame time <= 8.3 ms at 120 Hz with main-thread use < 30%, and 0 FPS when idle.
3. **IME:** pinyin preedit drawn at the cursor in the terminal font, candidate window at the cursor, single commit in Claude Code and vim; Kitty keyboard protocol matches herdr-core.
4. **Web surface:** `⌘K`, `⌘W`, and `⌘1-9` intercepted while TipTap has focus without breaking TipTap's own keys; native popovers draw above the web view; shared sign-in; editor state survives tab switches; first Web surface opens in < 300 ms.
5. **Memory:** 12 terminals plus one Web surface use less memory than Electron in the same scene.
6. **Maintainability:** absorbing one NSH minor release during the PoC costs < 1 engineer-day.
7. **Latency under load:** with 11 panes at full output, keystroke-to-photon p50 in the 12th pane stays no worse than Ghostty running alone.
8. **Resize and presentation:** during a window resize and a divider drag, no frame shows stretched, blank, or stale content, and frame time p95 stays <= 8.3 ms at 120 Hz; no tearing in a window or in native full screen; inertial scrollback scrolling keeps p95 <= 8.3 ms.
9. **Shell and energy:** dragging a divider and switching tabs never stalls longer than one frame on a QuickJS collection; with 12 agents producing ordinary output, the app's CPU time is below Electron's in the same scene.

Gates 1 and 7 are measured on the product path: herdr-core -> Host daemon -> `daemon.sock` -> client.

**Measurement rule:** timing gates count only on a quiet machine. The 1-minute load average must be <= 4 before the run. During the run, either the load stays <= 4 or, for multi-pane floods that raise the load by themselves, CPU outside the app's process tree stays <= 400%. Every number records its load.

## PoC results

Three rounds on 2026-12-18. Code and reports are on branch `proto/sigo-1041-nsh-poc` (`prototypes/nsh-poc/`, reports `REPORT.md` and `.scratch/sigo-1041-poc-*report.md`). Hardware: MacBook Pro M2 Pro, macOS 27.2.1, NSH 0.10.0.

| Gate               | Verdict | Evidence                                                                                                                                                                              |
| ------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Latency         | Pass\*  | Quiet, 120 Hz: p50 16.8 ms vs Ghostty 31.0 ms. 60 Hz (noisy): p50 12.0 ms vs 43.1 ms. Needed the Sigo-owned pane surface; NSH's `gpuView` measured 62.8 ms at 60 Hz.                  |
| 2. Throughput      | Pass    | Quiet, 12 x CJK flood: render p95 1.0 ms, frame p95 5.96 ms. Every scenario <= 8.3 ms, main thread <= 4%, idle 0 FPS.                                                                 |
| 3. IME             | Pass    | WeType preedit and candidate window at the cursor, single commit in vim and Claude Code. Kitty encoding: 0 mismatches in 1.73M vectors.                                               |
| 4. Web surface     | Open    | Shortcuts, popovers above the web view, editor state, and the < 300 ms open (pre-warmed) pass. Shared sign-in fails against today's Service, and the bundled origin was never loaded. |
| 5. Memory          | Pass\*  | 213 MiB vs Electron 475 MiB for 12 terminals plus one Web surface.                                                                                                                    |
| 6. Maintainability | Pass    | NSH 0.9 -> 0.10 absorbed in 10 min 25 s.                                                                                                                                              |
| 7-9                | Open    | Not measured.                                                                                                                                                                         |

\* See "Review findings": gate 1 was measured without herdr-core or the Host daemon, and gate 5 on a skeleton app.

## Review findings

What the 2026-12-18 review found, with the section that now answers it:

- **The PoC terminal read an in-process PTY.** Neither herdr-core nor the Host daemon was on its byte path, while the product path has both, and `SIGO-318`'s Electron number included both. Gate 1 is re-measured on the product path (precondition 5).
- **The PoC memory number is a skeleton's.** It has no RPC, layout, or account code. Gate 5 is re-measured after the tracer bullet.
- **The PoC has no scroll, selection, mouse reporting, search, links, resize synchronization, or hidden-tab handling**, keeps rendering hidden panes, and builds pipelines and an atlas per pane (section 4, gates 7-9).
- **The bundled origin was never exercised.** Round 3 ran the Web surface from loopback, which the Service already allows; `sigo-app://web` is rejected by every Service origin check today (section 5, precondition 2).
- **NSH will not take the web view changes this design needed**, by its own contribution rules, and `#6734` has no maintainer reply (section 5).
- **`capabilities.webview.hosts` checks only `src` and top-level navigation**, not `fetch`, WebSockets, or subresources, so it could not confine a Web surface to two origins (section 5, Network policy).
- **An Account JWT on personal access token creation could mint a credential that never expires**, and the carrier would have given a Web surface Local owner authority over terminals, files, and device approval (section 5, Auth and Environment carrier).
- **The Chat view had no place.** It is pane content ([ADR-0086](./0086-chat-view-over-the-agents-own-program.md)), and Web surfaces are not in the split tree (section 4).
- **`nsh test` cannot carry the parity checklist** (section 7).
- **The daemon crates have no `core`/`service`/`adapter` layout**, so the earlier claim of matching them was wrong, and three connection implementations already exist in Rust (sections 3 and 9).
- **Ghostty patches are per target** and there is no macOS target; Mobile builds with `./ghostty-toolchain`, which the earlier deletion list dropped (sections 3 and 8).
- **Electron ships Linux builds today**, and the positioning documents promise terminals in a browser (sections 1 and 6).

## Acceptance preconditions

This ADR becomes `accepted` when all five hold. It becomes `rejected` if any of them fails:

1. **Service credential classes.** The Service has one authentication entry that returns the credential class, every route declares the class it accepts, and Account JWTs work on the account-scoped routes of section 5 while the sensitive routes refuse them.
2. **Web surface on its real origin.** A Sigo-owned web view component serves `apps/web` at `sigo-app://web/` in the PoC app. On that origin, against the real Service: shared sign-in, Workspace sync and collab WebSockets, IndexedDB and Yjs persistence, a secure context with WebCrypto, the Content Security Policy, and sign-out by removing the data store all work. The gate 4 items that passed on NSH's `<WebView>` are re-run on the new component: shortcut interception over TipTap, native popovers above the web view, editor state across tab switches, and a first open under 300 ms.
3. **Web desktop host.** `apps/web` desktop host mode reads its token from the bridge, shows no sign-in screen, and routes the sensitive account actions to native.
4. **Native Chat view.** A prototype in the PoC app renders a real Claude Code Conversation in a pane from Rust-held snapshots, with a streaming reply, a permission request, a code block, and a diff, and switches between the terminal view and the Chat view in under 100 ms with no QuickJS collection longer than one frame while a reply streams.
5. **Product-path gates.** Gate 1 is re-measured through herdr-core and the Host daemon, gates 7 and 8 are measured, and `gpuView` on NSH 0.10.1 is measured once for the record.

No precondition depends on a third party.

## Considered Options

- **Electron and NSH as long-term peers with a shared Rust core:** rejected; the UI and IME glue would be written twice forever.
- **Keep a Web workbench on the shared Rust core compiled to wasm:** rejected. A browser keeps the compositor pipeline that causes the latency this ADR removes, and a second shell, IME path, and test matrix would be maintained for the slower surface.
- **Run TS contexts in QuickJS for Mobile parity:** rejected (section 2). Parity comes from the daemon owning domain state, not from sharing client code.
- **NSH's pure-Rust mode, with no QuickJS:** rejected. NSH's compatibility promise covers the TSX surface and excludes the Rust host API, so a Rust shell would widen exposure to the unstable half, and Commands and shortcuts would stop sharing a definition with Mobile. The rules of section 2 contain the collector instead.
- **Native Metal canvas inside Electron:** rejected earlier by ADR-0019 and not revisited.
- **NSH's `<WebView>` with upstream fixes:** rejected. It made acceptance wait on a third party's reply, and the element lacks six further capabilities that NSH's rules place out of scope.
- **Loopback asset server for Web surfaces:** rejected. It brings back the loopback surface this ADR deletes.
- **Chat view as a Web surface inside a pane:** rejected. It needs a web content process per Chat pane, and it would put Conversations, which type into agents, on the carrier of a page that renders shared content.
- **Web keeps no Environment access at all:** rejected; Bots, Routines, Connectors, Model access, and Devices are Environment-backed and would vanish from the browser.
- **Keep Intel Macs:** rejected. macOS 27 is Apple Silicon only, and it would double the release and gate matrix for hardware no gate was measured on.

## Consequences

- On acceptance: ADR-0019 is superseded; ADR-0072's client language boundary, ADR-0083's renderer `MessagePort` path, ADR-0051, ADR-0043's Electron packaging, and the desktop parts of ADR-0028 and ADR-0049 are superseded; `docs/domain-model.md` drops the Web workbench.
- Also amended on acceptance:
  - [ADR-0055](./0055-ai-workbench-positioning.md), `README.md`, and `AGENTS.md`: work continues from the Desktop app or Mobile, not from a browser. GLOSSARY.md's "Web has no workbench" cites this ADR instead of ADR-0055.
  - [ADR-0079](./0079-rust-layer0-platform-and-types.md): the unsafe quarantine gains `sigo-vt-sys` and `sigo-native`'s AppKit modules.
  - [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md): the layer map gains the client branch, and the Relay initiator leaves `sigo-peer-environment`.
  - [ADR-0086](./0086-chat-view-over-the-agents-own-program.md): on Desktop the Chat view is native; Web has none.
  - [ADR-0050](./0050-personal-access-tokens-for-cli-and-automation.md): personal access token creation is native-mediated in the Desktop app.
  - [ADR-0014](./0014-one-environment-service-per-computer.md): the loopback HTTP transport and the Local owner cookie are removed.
- Linux loses its Desktop app, and browsers lose terminals, until NSH supports those platforms.
- The Rust client crates make a later Mobile adoption (for example through UniFFI) possible, but nothing in this ADR depends on it.
