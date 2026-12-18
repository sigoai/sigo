---
status: accepted (Electron renderer MessagePort path superseded by ADR-0087)
---

# Desktop Single Unix Socket Convergence and HTTP-Bridge Removal

> The Electron renderer `MessagePort` path (`bridgeRendererMuxPort` and `DesktopUnixDaemonConnection`) and the loopback Local workbench retention in section 2 are superseded at cutover by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): native Desktop connects directly over `daemon.sock` via `sigo-environment-client` (`MuxSession::open_local_unix`) without an Electron `MessagePort`, and Web retires the loopback workbench. Single-Unix-socket convergence, HTTP-bridge removal, and ADR-0068 observability remain in force.

Date: 2026-12-16. Decided in `SIGO-965` on delegation from the owner ("no legacy constraints, no technical debt, large changes are fine, follow Rust community best practices") as part of the Rust workspace refactoring map (`SIGO-957`); extends [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md), [ADR-0068](./0068-host-daemon-recovery-and-runtime-convergence.md), [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md), [ADR-0081](./0081-rust-protobuf-rpc-and-declarative-auth.md), and [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md).

Following the Rust Host daemon cutover (`SIGO-818` / `SIGO-874`), `apps/desktop` retained substantial HTTP-over-loopback transitional glue and lifecycle defects even though production renderer traffic had largely moved onto the local Unix socket mux:

- **1,183 LOC of HTTP-to-Proto route translators**: Eight files (`apps/desktop/src/proto-{core,access,inbox,bots,model-access,notifications}-routes.ts`, `proto-terminal-directory.ts`, `proto-http-utils.ts`) plus `workbench-protocol.ts` (`serveWorkbenchApi`) and `HostDaemonClient.fetch()` translated HTTP-shaped `/api/*` requests into Protobuf RPCs. Codebase inspection confirmed **zero** production `apps/web/src/` callers fetch `sigo-local://workbench/api/*` in Desktop mode; the entire bridge survived only for 8 internal main-process calls and legacy Playwright E2E assertions.
- **Dead stream channels and loopback credential leaks**: Files and Conversations already used `bridgeRendererMuxPort` in production, yet `preload.cts` and `terminal-records.ts` kept three dead stream bridges (`filesChannel`, `conversationsChannel`, `terminalRecords` + `record-port.ts` + `bridgeRendererRecordsPort`), `local-credential.json` reading, `/api/local/session` cookie redemption, `recordsHandshakeHeaders` cookie injection, a blanket `ws://127.0.0.1:*` CSP rule, and a legacy `readLocalCredential` fallback in `desktop-open-live-preview`.
- **Three broken local Desktop services**: `apps/web/src/features/{bots/model-access-api.ts, routines/routines-api.ts, connectors/connectors-api.ts}` still attempted `createLoopbackChannelCarrier(new URL(pageOrigin()))` when `via === "local"`, failing on `sigo-local://workbench` and falling back to `channel-worker-proto.ts` where those three services were unregistered (`404`).
- **Second-socket polling leaks and reconnect latency**: `ManagedHostDaemon.#monitor()` (every 1-3 s) and `UnixHostDaemon.#superviseLoop()` (every 1 s) called `findServingHostDaemon()`, opening and tearing down a second Unix socket on every tick—violating ADR-0072's idle `<= 1 wakeup/min` budget. Meanwhile `ManagedHostDaemon` never called `unixConnection.start()`, leaving `DesktopUnixDaemonConnection` unmonitored after daemon restart EOF until a lazy RPC arrived.
- **ADR-0068 observability gap**: `daemon-ipc.ts` serialized `HelloResponse.degraded`, but `apps/web` never declared `desktopWorkbench.daemon` and `This computer` Settings surfaced neither `HelloResponse.degraded` capabilities nor `<state_dir>/daemon-health.json` crash-loop diagnostics.

## Decision

### 1. Remove the Desktop HTTP Bridge and Call Protobuf RPCs Directly

- **Delete all HTTP-to-Proto bridge files and dead code in `apps/desktop/src/`**:
  - Delete `proto-core-routes.ts`, `proto-access-routes.ts`, `proto-inbox-routes.ts`, `proto-terminal-directory.ts`, `proto-bots-routes.ts`, `proto-model-access-routes.ts`, `proto-notifications-routes.ts`, and `proto-http-utils.ts`.
  - Delete `serveWorkbenchApi()` (`workbench-protocol.ts`), `OwnerSession.fetch()`, `HostDaemonClient.fetch()`, `hostRequest()` (`main-services.ts`), dead `holder-exit.ts`, and unused `recordHostDaemon()` (`process-log.ts`).
- **Unconditional `404` on `sigo-local://workbench/api/*`**: Retain `isApiPath()` (`workbench-paths.ts`) as a hard isolation boundary so the custom workbench protocol serves only static workbench assets (or proxies non-`/api/` dev assets to Vite via standard `fetch` in `dev-workbench.ts`) and unconditionally refuses `/api/*` with `404 Not Found`.
- **Direct typed main-process Protobuf calls**: Replace the 8 main-process HTTP calls in `main-services.ts`, `main-window.ts`, and `host-daemon-environment.ts` with direct typed `DesktopUnixDaemonConnection.unary(...)` calls consuming ADR-0081's `@sigo/daemon-protocol`:
  - `NotificationsService/{ReportHandoffPresence, ReportHandoffFocus}`
  - `CoreManagementService/{ReportCorePower, GetLocalEnvironment, GetAccountLinkStatus, LinkAccount}`
  - `TerminalDirectoryService/StageScreenshot`

### 2. Converge Desktop onto One `bridgeRendererMuxPort` and Zero Host-Daemon Loopback Dependence

- **Single renderer-to-daemon channel**:
  - Delete `filesChannel`, `conversationsChannel`, and `terminalRecords` bridges from `preload.cts`, `terminal-records.ts`, `desktop-workbench.ts`, and `unix-mux-bridge.ts` (`bridgeRendererRecordsPort`), and delete `apps/desktop/src/record-port.ts`.
  - Narrow Desktop's `secure-channel-link.ts` offer schema to `{ kind: "port" } | { kind: "unavailable" }` (removing the dead `{ kind: "websocket", origin }` variant).
  - All Desktop renderer traffic to the Host daemon—Protobuf unary RPCs, server/client/bidi streams (Files, Conversations, Inbox, Layout, Environment, Bots, Skills, ModelAccess, Routines, Connectors), and raw rev-7 `TerminalService/Records` binary streams (ADR-0081)—multiplexes exclusively over the single `secureChannel` `MessagePort` -> `bridgeRendererMuxPort` -> `DesktopUnixDaemonConnection`.
- **Close the `ModelAccess` / `Routines` / `Connectors` Desktop gap**:
  - Architectural invariant: in Desktop mode (`readDesktopBridge()` present), no renderer feature may construct a loopback WebSocket carrier or dial `127.0.0.1` for Host daemon traffic. `ModelAccessService`, `RoutinesService`, and `ConnectorsService` must route through `channel.protoSession()` (`bridgeRendererMuxPort`), with their typed `@sigo/daemon-protocol` client cutover coordinated in lockstep with `SIGO-966`.
- **Eliminate Host-daemon loopback and `local-credential.json` from Desktop**:
  - Delete `readLocalCredential()`, `issueLocalOwnerToken()`, `HostDaemonClient.credential()`, `OwnerSession.owner()`, `OwnerSession.#redeem()` (`POST /api/local/session`), and `loopbackFetch()` from `apps/desktop/src/host-daemon-client.ts`.
  - Delete `recordsHandshakeHeaders()` and `isStreamChannelPath()` from `records-handshake.ts`. Simplify `terminal-records.ts` / `records-handshake.ts` into a focused `SecureChannelBridge` + `LoopbackSocketGuard` whose `webRequest` guard permits only explicitly configured dev/test `isRelaySocket` and `isAccountServiceSocket` URLs and cancels every other `ws://127.0.0.1:*/*` request.
  - Remove blanket `ws://127.0.0.1:*` (`RECORDS_CONNECT_SOURCE`) from CSP `connect-src` in `workbench-headers.ts` and `dev-workbench.ts`, allowing only configured dev/test `service` and `relay` origins.
  - Remove the legacy `readLocalCredential()` fallback in `main-ipc.ts` (`desktop-open-live-preview`); Desktop requires the explicit isolated `previewOrigin` + `redeemPath` returned by `LivePreviewService/OpenLivePreview` (ADR-0081).
- **Scoped, slimmed `crates/sigo-daemon/src/loopback.rs`**:
  - Keep `loopback.rs` running in the shared OS-managed Host daemon strictly for **Local workbench browser access (`sigo open`)**: static SPA assets, `POST /api/local/session`, `WS /api/channel/local` (plus `POST /api/channel/local` `204` probe), and `/preview/*` isolation redirect. Live Preview continues using its own lazy, isolated ephemeral loopback listener (`127.0.0.1:<previewPort>`).
  - Delete the 10 unused legacy JSON `POST /api/*` routes in `crates/sigo-daemon/src/loopback.rs` (`/api/protocol/hello`, `/api/companion`, `/api/terminals`, `/api/environment`, `/api/account/link/status`, `/api/account/link`, `/api/core`, `/api/core/select`, `/api/core/log`, `/api/core/power`), which neither Desktop nor Local browser uses.

### 3. Single Event-Driven `DesktopUnixDaemonConnection` State Machine and ADR-0068 Convergence

- **True single Unix socket (zero polling leaks)**:
  - Delete `findServingHostDaemon()`'s ephemeral polling connections from `ManagedHostDaemon.#monitor()` and `UnixHostDaemon.#superviseLoop()`.
  - One `DesktopUnixDaemonConnection` instance in Desktop main owns the sole persistent Unix socket to `daemon.sock` for the entire app lifetime (shared by main-process RPCs and all windows' `bridgeRendererMuxPort`).
  - Run event-driven monitoring (`start()`) in both `ManagedHostDaemon` and `UnixHostDaemon` modes; only explicit `offline` / `removed` user intent pauses reconnection (`pause()`). When connected and idle, perform zero periodic polling—liveness relies strictly on socket EOF and mux heartbeat (`EnvironmentService/Ping` per ADR-0081), preserving ADR-0072's `<= 1 wakeup/min` budget.
  - Trigger `installHostDaemon()` (`sigo update --bootstrap` + `sigo daemon install`) reactively when `DesktopUnixDaemonConnection` fails initial connect (`ENOENT` / `ECONNREFUSED`) under `intent === "online"`.
- **Explicit connection state machine and `< 100 ms` upgrade reconnect**:
  - Model `DesktopUnixDaemonConnection` explicitly as:
    `paused` | `connecting` | `connected(hello, generation)` | `reconnecting(graceDeadline, lastHello)` | `incompatible(updateTarget: "client" | "daemon")` | `unavailable(reason, startupHealth)`.
  - On planned Host daemon restart (`EnvironmentService/PrepareRestart` + ADR-0082 3-phase drain and `listener_fd` handoff):
    1. Socket EOF transitions `connected -> reconnecting` while holding `serving = true` across the `10 s` silent reconnect grace window (preventing any offline UI flash).
    2. Reconnect loop immediately retries with fast initial backoff `[10, 25, 50, 100, 200, 500, 1000] ms`, meeting ADR-0072's `< 100 ms` local resume budget (`p95 <= 2 s` worst case).
    3. `bridgeRendererMuxPort` keeps the renderer's `MessagePort` / `rendererSession` intact across restarts; active `daemonStream`s reset on EOF and reopened streams await the reconnecting session. Upon `reconnecting -> connected(newGeneration)`, main pushes a `daemon-state-changed` IPC event so idle renderer channels and queries resume from cursors without re-transferring a `MessagePort`.
    4. If the `10 s` grace window expires, state transitions to `unavailable` (`serving = false`) and main reads `<state_dir>/daemon-health.json` once to populate startup failure diagnostics.
- **Unified startup grace and ADR-0068 `This computer` Settings boundary**:
  - Apply the `10 s` startup grace period -> `sigo-local://workbench/?settings=general` (`OfflineComputerSettings`) -> auto-reload-on-connected flow uniformly to `ManagedHostDaemon` and unpackaged `UnixHostDaemon` (except Vite dev mode `SIGO_DEV_WEB_ORIGIN`, which loads immediately for rapid dev feedback). Desktop never renders a blank window (ADR-0068).
  - Declare and consolidate `desktopWorkbench.daemon` in `apps/web/src/features/desktop/desktop-workbench.ts` (pairing `daemon.state()` + `onDaemonStateChange` with `daemon.{hello, status, diagnostics}` and `computerService.change("start" | "stop" | "uninstall")`):
    - **Offline / `attention`**: Read owner-only `<state_dir>/daemon-health.json` (matching `StartupHealth::Failed` in `sigo-host-core`) and surface `{ version, code, message, consecutiveFailures, lastFailureAt }` in `This computer` Settings alongside `Go online`.
    - **Online + `HelloResponse.degraded` non-empty**: Keep the workbench and terminals fully usable (non-blocking per ADR-0068); display each degraded module's stable `code`, message, and `recoveryAction` in `This computer` Settings (with a non-blocking Settings indicator), matching `sigo doctor`.
    - **Incompatible protocol (`update_client` / `update_daemon`)**: Surface an explicit update prompt (`Update Desktop` / `Update this computer`) rather than a generic offline state.

### 4. Verification Matrix and Static Guards

- **Static guards**: Assert zero `apps/desktop/src/proto-*-routes.ts`, `proto-terminal-directory.ts`, `proto-http-utils.ts`, or `record-port.ts` files, zero references to `local-credential.json`, `/api/local/session`, `recordsHandshakeHeaders`, `bridgeRendererRecordsPort`, `filesChannel`, `conversationsChannel`, or `terminalRecords` in `apps/desktop/src/`, and unconditional `404` on `sigo-local://workbench/api/*`.
- **Desktop unit tests (`apps/desktop/test/`)**: Delete obsolete HTTP-bridge and dead-code suites (`proto-{core,access}-routes`, `proto-terminal-directory`, `record-port`, `holder-exit`) and update connection/bridge/guard tests to verify:
  - Exactly one accepted Unix socket connection across idle intervals (zero polling sockets);
  - Proactive managed-mode reconnect within `< 100 ms` on EOF, generation-bump notification, and `10 s` silent grace window;
  - `daemon-health.json` crash-loop parsing and `HelloResponse.degraded` propagation;
  - `LoopbackSocketGuard` allowing only configured dev/test `service`/`relay` sockets.
- **Playwright / Electron E2E (`tooling/tests/`) and `verify-desktop` refresh**:
  - Migrate all 12 E2E specs and helpers (`desktop-unix-socket.spec.ts`, `workbench-contract/desktop.ts`, `proto-backend/core-owner.ts`, `desktop-{computer-service,cli-host-daemon,managed-host-daemon,single-service,updates,update-prompts,local-presentation,hosting,package}.spec.ts`) off `page.evaluate(() => fetch("/api/..."))` and `terminal-records-link` onto typed Unix Protobuf helpers, `desktopWorkbench.daemon`, and real UI assertions.
  - Mandatory E2E acceptance checkpoints: (1) full Desktop workflow (Terminals/CJK, Files, Chat, Inbox, Bots, ModelAccess, Routines, Connectors) over one `daemon.sock` with `sigo-local://workbench/api/*` returning `404` and zero loopback/`local-credential.json` access; (2) `EnvironmentService/PrepareRestart` seamless `< 100 ms` recovery with zero lost/duplicate terminal bytes and no offline flash; (3) ADR-0068 offline `daemon-health.json` recovery and non-blocking `HelloResponse.degraded` display in `This computer` Settings; (4) Live Preview isolated `BrowserWindow` on `previewOrigin`.
  - Update `.agents/skills/verify-desktop/SKILL.md` to remove obsolete Electron utility-process and `/api/*` forwarding descriptions.

## Considered Options

- **Keep a slim `sigo-local://workbench/api/*` bridge for E2E debugging**: Rejected because zero production renderer code calls it, maintaining parallel HTTP-to-Proto translation duplicates ADR-0081 contracts, and E2E tests should verify the real single-socket Protobuf path.
- **Disable `sigo-daemon`'s loopback gateway when started by Desktop**: Rejected because Desktop and `sigo` CLI share one OS-managed Host daemon per Computer, and users may run `sigo open` in a local browser alongside Desktop. Keeping `loopback.rs` slimmed to static SPA + `WS /api/channel/local` preserves browser workflows while Desktop remains 100% Unix-socket-only.
- **Keep a dedicated rev-7 `bridgeRendererRecordsPort` alongside `bridgeRendererMuxPort`**: Rejected because `apps/web/src/` already routes `TerminalService/Records` exclusively through `bridgeRendererMuxPort`, making `bridgeRendererRecordsPort` and `record-port.ts` dead maintenance overhead.
- **Re-transfer a fresh `MessagePort` on every Host daemon restart**: Rejected because resetting streams over the existing `rendererSession` plus pushing a lightweight `daemon-state-changed` generation event avoids IPC port-swap races and minimizes reconnect latency within the `< 100 ms` budget.
- **Keep `ManagedHostDaemon`'s 3-second `findServingHostDaemon()` polling loop**: Rejected because creating a second Unix socket every 1-3 seconds violates both single-socket convergence and ADR-0072's `<= 1 wakeup/min` idle CPU budget.

## Consequences

- `apps/desktop/src/` drops ~1,600+ lines of HTTP translation, dead stream bridges, cookie injection, and loopback credential glue while fixing three broken local Desktop services (`ModelAccess`, `Routines`, `Connectors`), eliminating steady-state Unix socket polling leaks, and fixing managed-mode reconnect latency.
- `crates/sigo-daemon/src/loopback.rs` sheds 10 dead legacy JSON `POST /api/*` routes.
- Desktop finally closes the ADR-0068 loop by surfacing both `<state_dir>/daemon-health.json` startup failures and `HelloResponse.degraded` capability degradations in `This computer` Settings.
- `GLOSSARY.md` requires no changes because all product concepts (`Host daemon`, `Local workbench`, `Local owner`, `Secure channel`, `Environment`, `Computer`, `This computer`, `Live preview`) are already canonical there.
