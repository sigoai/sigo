---
status: accepted (hosting, loopback HTTP transport, and Local owner cookie superseded by ADR-0062 and ADR-0087)
---

# One Environment Service per Computer

Previously, two server implementations did the same work on one computer: the Electron main process connected directly to core per [ADR-0006](./0006-desktop-hosted-companion.md) (computing agent projections, arbitrating takeover, writing Inbox marks, and opening remote computers over the relay), while the desktop-hosted Companion did all of it a second time and relied on host IPC messages to synchronize ownership and viewers. That left two copies of state that could diverge, two takeover arbiters, and two writers to `notifications.sqlite`—with `sigo start`'s local browser workbench adding a third entry point.

Rolled out incrementally in SIGO-158 (SIGO-159 through SIGO-170).

> [ADR-0062](./0062-os-managed-host-daemon.md) retains one Environment service and supersedes the Desktop-owned process lifecycle and the local transport implementation. [ADR-0087](./0087-native-desktop-workbench-on-nsh.md) removes the loopback HTTP workbench transport and Local owner cookie authentication at Desktop cutover: native Desktop and the `sigo` CLI connect over the local Unix socket (`daemon.sock`), and Web retires the workbench. The hosting and transport details below describe the original rollout.

## Decision

- **Companion is the sole environment service on a computer**: it owns core connections and core selection, agent projections, `TerminalControl` (the single arbiter of takeover and viewer presence), Inbox marks, repository projections, terminal reruns, layout reads/writes, Access, relay connectivity, and push delivery. Desktop windows, local browsers, hosted Web, and mobile are all clients of Companion.
- **Electron main process owns only native shell capabilities**: windows and title bar, menu shortcut interception, tray, launch-at-login, deep links, OS notifications, and Companion process lifecycle (`CompanionHost`). The main process no longer instantiates `CoreSessions`, `AgentProjection`, `TerminalControl`, `InboxMarks`, `RepositoryProjector`, `TerminalReruns`, or remote-computer forwarding. Host IPC messages narrow to lifecycle (`ready`, `stop`, status); takeover, viewer, focus, and presence sync messages are deleted, and the desktop window reports viewed terminals, focus, and desktop presence through Companion's API like any other client.
- **One API, two identity classes, three transports**:
  - One workbench API implementation (`Request → Response`, streaming via `ReadableStream`). Handlers receive an authenticated identity from the transport to determine holder and permissions without knowing which transport delivered the request.
  - Identities: **local owner** (desktop windows via process boundary, local browsers via local credential—full authority including `AccessPolicy` and device management) and **trusted device** (Access device key + `AccessSession` with existing scopes).
  - Three thin, logic-free transports: **desktop protocol** (`sigo-local://` forwarding requests to Companion), **loopback HTTP** (Companion's `127.0.0.1` listener serving API, local auth endpoints, and static Web assets), and **relay tunnel** (unchanged). After SIGO-162 benchmarks, the desktop protocol forwards via the main process over loopback using the local credential (see below).
- **One rule for capability placement**: environment capabilities belong in the Companion API so every client gets them (terminal catalog, streams, input, takeover, create/rerun, layout, Inbox stream/marks, repo projections, core selection/logs, Companion status, device management & `AccessPolicy`, `Add phone` tickets, account linking, onboarding status). Native shell capabilities belong in the narrow Desktop Host interface.
- **Local authentication**: binds loopback only. Companion mints a high-entropy local secret per startup (rotated on each `sigo start` / desktop host start; preserved across `pnpm dev` auto-restarts so open dev tabs keep their local-owner cookie until `pnpm dev` exits), written to `local-credential.json` (`0600`) in the state directory. One-time tokens exchange at `POST /api/local/session` for an `HttpOnly`, `SameSite=Strict` cookie (namespaced by state directory so multiple local instances never collide), and the page strips the token from the URL. Every local request validates a loopback `Host` header, and non-GET requests validate `Origin` (else `403`). Direct loopback `/api/*` accepts only the local-owner cookie (`403` otherwise); trusted devices enter exclusively through the relay tunnel (carrying Companion's in-memory tunnel secret to route into Access session/proof checks). Local-owner takeover displays as `This computer` to other devices, and each exchanged session gets an independent takeover scope.
- **One relay client for remote computers**: Desktop, local browsers, and hosted Web all share Web's relay client (non-extractable IndexedDB device keys). The desktop main process deletes `RemoteComputers` and `safeStorage` device keys while keeping the account Bearer token strictly in the main process (see below).
- **Account sign-in from local pages (SIGO-163)**: the service's allowed browser origins (`isAllowedWebOrigin`) accept loopback origins (`http://127.0.0.1` and `http://localhost` on any port, per RFC 8252 §7.3) alongside `SIGO_WEB_ORIGIN` across CORS, better-auth trusted origins, relay browser tunnels, and metadata checks. Local pages sign in via standard OAuth redirect passing `?origin=<local-page>` (bound into server OAuth state), and the shell's `<meta name="sigo-local-service">` identifies the computer's service. Linking an account goes through local-owner-only `/api/account/link` (shared with `sigo login`, after which Companion reconnects to the relay itself): local browsers use device code, while Desktop passes its PKCE Bearer for that single registration without persisting or revoking it—so linking works immediately even when a CLI Companion is running. Trade-off: any local process on the same machine can intercept a loopback redirect (the standard native-app loopback threat model; multi-user shared machines are out of scope).
- **Contract tests as the convergence safety net**: `tooling/tests/workbench-contract.spec.ts` runs the same workbench API suite parameterized across `(transport × identity)`, requiring explicit annotations for any temporary divergence.

## Host interface

`window.desktopWorkbench` (`DesktopWorkbench`, accessed via router context `host`) obeys a single criterion: **can this work outside the Electron main process?** If yes, it belongs in Companion API; only main-process-only capabilities remain:

- **Native shell**: `titleBar` (macOS traffic-light clearance), `onShortcut` (main-process intercepted menu shortcuts), `loginItem` / `onLoginItemChange` (OS launch-at-login), and `onCompanionChange` (whether the `CompanionHost` utility process is serving, prompting stream reconnect). Tray, deep links, and OS notifications stay internal to the main process.
- **Desktop account session**: `account` / `signIn` / `cancelSignIn` / `signOut` / `onAccountChange`, `environments`, `relay.{credential, grant}`, `addDeviceLogin.{issue, cancel}`, plus preload parameters `service` and `deviceName`. Retained in Host after SIGO-158 review because desktop sign-in uses PKCE + `sigo://` deep links and stores the account Bearer in `safeStorage` outside the renderer; each IPC performs one narrow action on behalf of the renderer rather than exposing the Bearer or letting an arbitrary local browser reuse Desktop's account session.
- **Main process never touches the environment state directory**: environment ID and link status come from Companion's local-owner API (`/api/environment`, `/api/account/link/status`), and boundary rules forbid the desktop main process from importing `@sigo/environment/server`.
- **Not in Host**: the local environment ID is injected via `<meta name="sigo-local-environment">` in both desktop-protocol and loopback pages so Web detects a local environment uniformly; core selection, logs, Companion status, onboarding, device management, `Add phone` tickets, and Handoff reporting are all local-owner APIs.

The Web shell therefore branches on two orthogonal dimensions: **has local environment connection** (routes local computer calls to same-origin `/api`) and **has Host** (enables native shell features and desktop account delegation). `shell === "desktop"` and `/api/computers/<local>/…` rewrites are deleted.

**Shortcuts**: one registry (`@sigo/keymap`). Desktop intercepts registered shortcuts in the main process (menus + `before-input-event`) and emits IDs via `onShortcut`; browsers match in the `window` capture phase ahead of the terminal while leaving browser-reserved shortcuts (`⌘T`, `⌘W`, `⌘,`) untouched (available via `⌘K`, tab bar, and menus).

## Superseded and revised decisions

- Supersedes "workbench connects directly to core" in [ADR-0006](./0006-desktop-hosted-companion.md) (offline local usage continues through Companion as local owner; host restarts recover automatically), revises its single-instance rule so Desktop attaches to an already-running CLI Companion, and revises A1/A2 so account linking goes through `/api/account/link`.
- Supersedes the "delete Companion local Web UI" and "Desktop direct core path bypasses Access" sentences in item 8 of [ADR-0002](./0002-accounts-and-relay-replace-invites.md).
- Revises [ADR-0011](./0011-web-on-tanstack-start-spa.md): protocol handler forwards `/api/…` verbatim to Companion, router context splits into local-environment vs. Host, and `/api/computers/$environmentId/*` is removed.

## Divergences surfaced and resolved by contract tests (SIGO-159)

| Divergence                                                                                                            | Resolution                                                        |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Request bodies >4096 B: desktop protocol `413`; loopback `403`; relay tunnel closed connection                        | Fixed: loopback and relay both return `413 payload_too_large`     |
| Oversized `413` body: empty on desktop protocol vs. JSON `payload_too_large` on Companion                             | Eliminated (SIGO-162): desktop protocol forwards to Companion     |
| Desktop protocol lacked `/api/inbox` (plus quick reply, `/api/inbox/open`, push registration), returning `404`        | Eliminated (SIGO-162)                                             |
| Desktop protocol served only one window and synced multi-client races via host IPC                                    | Eliminated (SIGO-162): multi-client tests run natively on Desktop |
| Relay tunnel allowed only 2-segment paths, dropping 3-segment local-owner endpoints like `/api/access/devices/revoke` | Fixed (SIGO-166): allows 3 segments and returns `403 owner_only`  |

## How the desktop protocol forwards requests (SIGO-162 measurements)

Chosen design: **main process forwards over loopback using the local credential**. The main process reads `local-credential.json`, exchanges one local-owner session per workbench window (independent takeover scope; cookie never leaves the main process), and proxies `sigo-local://workbench/api/…` verbatim to Companion's `127.0.0.1` listener (`apps/desktop/src/companion-client.ts` using a dedicated `node:http` keep-alive pool bypassing env proxies, plus `workbench-protocol.ts`).

| Dimension                   | Streaming over `MessagePort`                                          | Loopback forwarding (chosen)                                                                    |
| --------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Round-trip latency          | Microbench p50 0.065 ms / p95 0.098 ms / p99 0.132 ms                 | Microbench p50 0.127 ms / p95 0.229 ms / p99 0.426 ms                                           |
| Cancellation / backpressure | Requires custom cancel messages and credit flow control               | Closing stream/window closes the HTTP socket; Companion reuses standard HTTP close & drain      |
| Server entry point          | Requires a second `Request → Response` adapter in Companion           | Single HTTP entry point shared with local browsers, same `Host` / `Origin` / local-owner checks |
| CLI Companion               | Cannot reach an external CLI Companion without adding loopback anyway | Connects identically to a running CLI Companion (SIGO-164)                                      |

Microbenchmark: Electron 45.4.1 main ↔ utility process simulating input → echo (2,000 iterations × 3 rounds on macOS, 2026-11-28). Loopback adds ~0.1 ms—well under the 2 ms budget—while providing one entry point and native cancellation/backpressure.

End-to-end key-echo benchmark (`tooling/accept/desktop-echo-latency.ts`, removed in SIGO-295 alongside legacy streams: isolated `cat` terminal, 500 echoes/round excluding 50 warmups, 5 alternating rounds = 2,500 samples, 2026-11-28, load ~10, 0.1 ms renderer timer):

| Variant                                            | p50    | p95    | p99    | Per-round p95 |
| -------------------------------------------------- | ------ | ------ | ------ | ------------- |
| Before (main process connected directly to core)   | 0.4 ms | 1.2 ms | 2.4 ms | 0.5 – 1.8 ms  |
| After (main process loopback-forwarding Companion) | 0.8 ms | 1.8 ms | 3.5 ms | 1.5 – 2.5 ms  |

p95 increased by 0.6 ms (within the 2 ms budget), attributable to one extra IPC hop.

When a CLI Companion is already running (SIGO-164), Desktop probes `/api/companion` over loopback with the local credential before spawning a utility process; if serving, it enters `external` mode directly without contesting the lock (and also enters `external` if a spawned child reports `already-running`). In `external` mode, tray and settings show "Companion is running via CLI", Desktop does not stop it on quit, and the main process monitors the holder PID (with a 60 s fallback check against PID reuse) to take over hosting automatically if the CLI Companion exits.

Host IPC now carries only lifecycle events (`ready`, `stop`, `already-running`; `refresh-relay` was removed). Core selection, connection logs, Companion status, and onboarding are local-owner APIs (`/api/core`, `/api/core/select`, `/api/core/log`, `/api/companion`, `/api/onboarding`, `/api/onboarding/complete`, SIGO-165), and device management / `Add phone` tickets use local-owner `/api/access/*` (SIGO-166: `403 owner_only` for trusted devices, while trusted-device `/api/devices` and `/api/policy` return `403 device_only` for local owners). Handoff focus (`POST /api/handoff/focus`, sent by the window) and away presence (`POST /api/handoff/presence`, sent by main-process `powerMonitor`) are likewise local-owner-only.

## How Desktop reuses Web's relay client (SIGO-167)

The desktop renderer opens other computers on the account using the exact same relay client code as local browsers (`environmentClient({via: "relay"})`, `readRemoteEnvironment`, `joinRemoteEnvironment`), while the local computer stays on `sigo-local://`. The main process deletes `RemoteComputers`, `safeStorage` device keys, and `remote-computer-retry` IPC. Four least-privilege choices apply:

- **Account Bearer never enters the renderer**: Web reads account environments, relay tunnel JWTs, and one-time `BootstrapGrant`s through a `RelayAccount` port. Desktop's implementation (`features/desktop/host-relay-account.ts`) delegates via two narrow IPCs: `relay-credential` returns only a 15-minute tunnel JWT (unusable as an account or access session), and `relay-grant` strictly validates `environmentId` and a public-only P-256 JWK before returning a 60-second single-use grant (or `{refused: "not_in_account"}`). Account API CORS therefore never needs to allow desktop origins.
- **Relay adds one canonical desktop origin**: renderer WebSockets send `Origin: sigo-local://workbench` (`DESKTOP_WORKBENCH_ORIGIN`). The relay checks exact string equality (rejecting other hosts/ports/paths/casing with `403`) and deletes the old `sh.sigo.desktop://` origin.
- **CSP restricts outbound WebSockets to the configured service**: `connect-src` allows `'self'` plus `wss://<service-host>` (or `ws://` for local `http://127.0.0.1`), disallowing HTTPS fetches and blocking all external connections when no service is configured.
- **Device keys follow the Electron session partition**: non-extractable `CryptoKeyPair`s live in IndexedDB under `persist:sigo-workbench`, keyed by `device:<service>:<environment-id>`, self-reporting `{name: <hostname>, kind: "computer"}` via `--sigo-device-name` rather than guessing from User-Agent.

On upgrade, the main process deletes `userData/remote-devices.bin` without migration: Desktop joins remote computers once via grant as a fresh device, letting the user revoke the old record in Devices.

## Considered options

- **Keep dual servers and add more sync IPC**: expands the sync matrix for every new feature and still leaves two arbiters plus a third local-browser entry point. Rejected.
- **Have the Electron main process serve the local browser page**: impossible on headless servers. Rejected.
- **Restore invite pairing for local browsers**: loopback + `0600` local credential already proves local ownership without reviving legacy pairing. Rejected.

## Consequences

- One environment state per computer; duplicated main-process services and sync IPC are deleted, and every new API endpoint automatically works across all three transports.
- Desktop terminal echo adds one IPC hop, verified within a +2 ms p95 budget.
- Existing cross-computer desktop device keys rotate once on upgrade with no compatibility migration.
- Capability ownership has a crisp rule: environment vs. native shell.
