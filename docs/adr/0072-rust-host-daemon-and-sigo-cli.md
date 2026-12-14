---
status: accepted
---

# Rust Host Daemon and Sigo CLI

Sigo rewrites the `sigo` CLI and the [Host daemon](./0062-os-managed-host-daemon.md), including its Runtime, in Rust. `herdr-core` keeps owning PTYs and terminal lifecycle. The Bun build measured 310 MiB idle physical footprint across six processes, an 82 ms CLI cold start, and a 117 MB executable ([memory baseline](../research/host-daemon-memory-baseline.md), [Bun runtime](../research/sigo-bun-runtime.md)). The daemon stays resident on every Computer, sits on every terminal byte path, and the CLI is invoked by coding agents many times per minute. The goal is extreme performance and user experience with no legacy burden: no backward compatibility with the TypeScript daemon, no migration of its state, and large changes are acceptable. SIGO-817 recorded the decision. Gemini 4 Carbon independently reviewed the plan, and its findings are incorporated below.

## Language boundary

Code that runs on the user's computer and is resident or on a hot path is Rust: the CLI, the Host daemon, the Runtime, the daemon side of the Secure channel, and the `herdr-core` client. UI (Web, Desktop, Mobile) and cloud services (API Worker, Relay Worker, Durable Objects) stay TypeScript. Clients keep their platform's native cryptography (see Secure channel). Apply this rule to new capabilities instead of reopening the language choice per feature.

## Budgets

Measure each budget on a fixed CI runner. A breach fails the build.

| Budget                                                                          | Target                                                                                                                                              |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sigo --help` and `sigo status` cold start                                      | p50 <= 5 ms, p99 <= 15 ms, after one warm-up run to exclude first-run code-signing checks                                                           |
| Dynamic completion                                                              | p50 <= 5 ms                                                                                                                                         |
| Daemon start to `hello`                                                         | <= 50 ms                                                                                                                                            |
| Idle memory, all daemon processes                                               | <= 20 MiB physical footprint (macOS `vmmap -summary`) and PSS (Linux `smaps_rollup`). RSS is logged only, because it counts shared system libraries |
| Peak memory under multi-terminal sustained output plus a large replica snapshot | <= 60 MiB footprint / PSS                                                                                                                           |
| Per attached terminal                                                           | <= 400 KiB                                                                                                                                          |
| Latency the daemon adds to local terminal input and output                      | p99 <= 1 ms                                                                                                                                         |
| CPU wakeups while idle with no connections                                      | <= 1 per minute                                                                                                                                     |
| Relay ready after sleep or network change                                       | p95 <= 1.5 s                                                                                                                                        |
| Local client resumed after a daemon restart                                     | < 100 ms on the same Computer, p95 <= 2 s worst case                                                                                                |
| Executable, per architecture, stripped                                          | <= 15 MiB, excluding Local workbench assets                                                                                                         |

## Process model

One resident Tokio process hosts Access, Streams, Relay, Files, Conversations (including the Chat bridge), Live preview, Notifications, Cloud environment hosting, Layout, the Workspace replica, the Local owner socket, and the loopback gateway. Modules are supervised individually. A failing non-core store, credential, or watcher degrades only its capability and reports a stable code and recovery action in `hello` and `sigo doctor`. The resident process keeps the full recovery contract of [ADR-0068](./0068-host-daemon-recovery-and-runtime-convergence.md): owner-only health file, classified exits, backoff, and versions that never move backwards.

Bots, Routines, Connectors (including MCP), Model access (including Coding plan subprocess adapters), and Skills run in a separate on-demand Runtime process from the same executable, because they run third-party programs and are the most likely to crash. A Runtime crash never affects terminals or Relay. The Runtime starts on schedules, webhooks, requests, and condition checks, and exits after 5 to 10 idle minutes. A Computer with no configured Bot or Routine never starts it. Coding plan session cursors persist in SQLite so a restarted Runtime resumes incremental sessions and keeps provider prompt caches warm. The durable turn state machine has a written transition specification and crash-injection tests around tool calls, parked decisions, and compaction.

Each SQLite database uses WAL with one writer thread and a pool of `query_only` readers, so replica batch writes never block Access lookups. Set `cache_size` explicitly.

## Protocol

- **Control plane.** Protobuf under `proto/sigo/<context>/v1/`, managed with `buf`, is the only IDL for the daemon API. Rust and TypeScript are both generated from it. CI runs `buf lint` and `buf breaking` against `main`. Generated code is not committed. The `hello` exchange keeps `features` for behavior gating; field evolution replaces most protocol integer bumps.
- **RPC framing.** One call uses one mux stream. `OPEN` carries only a header (method, deadline, trace ID). Requests and responses are `DATA` frames, and an end flag half-closes a direction, so unary, server-streaming, client-streaming, and bidirectional calls share one framing. The final frame carries a structured trailer with a status code, a domain code such as `approval_required` or `update_client`, a message, and details. Abandoning a call sends `RESET`, which cancels the server handler. Even stream IDs are reserved for server-initiated streams, which carry [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md) early-data results. TypeScript clients use protobuf-es descriptors with one generic mux client. Rust uses a small `prost-build` service generator.
- **Terminal data plane.** Terminal records keep their existing binary format (revision 6) on a dedicated mux stream. The format carries size changes at exact byte offsets, control epochs, input receipts, automatic replies, and cross-mount budgets, which a plain byte stream would lose.
- **Files.** Watches, Git status and diff, search, and chunked reads become Protobuf streaming RPCs.
- **Access paths.** All three paths share one mux implementation. The local Unix socket authorizes the Local owner by peer credentials plus process start time, without Noise. It falls back to a short private directory when the state path exceeds the socket path limit. Desktop connects through this socket. The loopback gateway binds only `127.0.0.1`, keeps Host and Origin checks, and persists its Local owner credential as an owner-only file, so a restarted daemon does not sign out open Local workbenches. Remote clients use the Relay with Noise NK.
- **Service API.** The API Worker keeps its oRPC and hand-written routes. A hand-written `sigo-service-client` crate (HTTP and WebSocket) covers Account, Environment link, Bootstrap grants, Relay registration, Workspace replica sync, and [document editing](./0069-documents-architecture.md). CI runs it against a local Worker. OpenAPI client generation was rejected: most of these routes are not in the OpenAPI document, replica sync is a WebSocket subprotocol, and the Workspace API publishes OpenAPI 3.1 while available Rust generators expect 3.0.

## Secure channel

The daemon and CLI implement the Secure channel in Rust with `aws-lc-rs`. `ring` cannot load the static responder key that Noise NK requires for ECDH. Web, Desktop, and Mobile keep the TypeScript implementation on WebCrypto and `react-native-quick-crypto`. Committed golden vectors cover handshake, rekey, mux, and errors, and CI runs differential fuzzing between the two implementations. Device signatures are fixed at 64-byte IEEE P1363 with low-S. Clients convert DER signatures from Secure Enclave and Android Keystore before use.

A single Rust implementation reused through WebAssembly and uniffi was rejected. WebAssembly has no hardware AES or GHASH, so software AES-GCM is much slower than WebCrypto. The native daemon would have been held to a WebAssembly-compatible cryptography library. Mobile already uses Expo modules, Nitro, and quick-crypto rather than uniffi.

## herdr-core and herdr-app

`herdr-core` and `herdr-app` are third-party projects. Sigo depends only on their published contracts and pins them in `herdr.lock.toml`, which records the core version, a hash of `released.openrpc.json`, and the herdr-app commit used for shared data.

- **Core API.** A `herdr-client` crate generates its types from the pinned OpenRPC document and implements framing and byte credits itself. Every response enum has a catch-all variant and no type rejects unknown fields, because a user's `hc` may be newer than the pinned version. Keep event-channel line reassembly across frames and the size-polling fallback for older cores. CI exercises the client against the pinned `hc` binary.
- **Layout document.** The `herdr-app` document is edited in place as an order-preserving JSON value. Typed views only validate known fields. Round-trip tests against documents produced by the pinned herdr-app prove that every other field survives unchanged.
- **Labels.** Pinning uses `herdr.pinned` and Done versus Idle uses `herdr.seen`, following herdr-app `docs/labels.md`, so Sigo and Herdr agree on every device. Read state for Needs you and Error requests, Remind later, Mute, and Task rows stay on the Environment, because labels cannot express them. This amends [design decision 0043](../design/decisions/0043-inbox-pin-and-unread.md).
- Program identification and tab label rules are generated from the pinned herdr-app commit, not copied by hand.

## Upgrades

A planned upgrade restarts the resident process instead of transferring worker generations. The updater verifies a signed release, rehearses store migrations on a copy, and stages the new version. The old process stops admission, drains writes, closes its writers, and writes each terminal's core identity, offset, size, and resume ring to an owner-only handoff file. It passes only the listening socket to the new process, or the new process takes over through an atomic socket rename as verified in SIGO-710. The new process restores the rings, reattaches to `herdr-core`, and registers with the Relay. Clients keep their last frame and resume from their cursor. Any failure restarts the previous version, and a client whose cursor fell outside the ring receives a snapshot.

Handing live Relay, Noise, and core connections to the new process was rejected. TLS session state cannot be exported from rustls, and transferring AES-GCM counters across processes risks nonce reuse. The reconnect path must exist as the fallback anyway, so it becomes the only path.

## CLI

ADR-0063 commands, references, output rules, exit codes, credentials, and Agent context policy stay in effect. `--help`, `version`, and `completion` run synchronously without starting Tokio or touching the keychain. `status` uses a single-threaded runtime over the Unix socket. Tables use `unicode-width`. The CLI honors `NO_COLOR` and removes `SIGO_TOKEN` from the environment of `$EDITOR`. Document editing calls the ADR-0069 service API.

## Distribution and installation

A release is one signed archive per platform containing the `sigo` executable and the Local workbench assets. Its manifest carries the version, an expiry, and an archive digest. The updater refuses versions older than the installed one, and rejects symlinks and path traversal during extraction. The daemon looks for workbench assets in `SIGO_WEB_ASSETS`, next to the executable, and then in the runtime store. If they are missing, it serves a diagnostic page and terminals keep working. Linux builds are statically linked against musl with mimalloc, and use a pure-Rust Secret Service client with the owner-only file fallback from ADR-0063. macOS builds keep Developer ID signing, Hardened Runtime, notarization, and the `AssociatedBundleIdentifiers` attribution from ADR-0062. Builds use `--locked`, a pinned toolchain, and `cargo-deny`. Release profiles use fat LTO, stripped symbols, and `panic = "abort"`. `cargo-bloat` enforces the size budget. Logs use `tracing` with bounded owner-only rotation and never contain credentials or terminal content.

The Rust daemon starts from a new state directory and runtime store path. Nothing from the TypeScript daemon is read or migrated, so users link their Computers and approve their devices again. Installation does idempotently unregister the previous `sh.sigo.daemon.*` LaunchAgent or systemd unit, so the old daemon cannot keep running beside the new one or keep holding a Computer quota slot. macOS and Linux on arm64 and x64 ship first. Transport, service registration, and credential storage sit behind platform traits, and Windows is a later addition.

## Verification and cutover

The first stage blocks all other work. In it, a spike that links the real dependency set measures cold start, `hello`, terminal attach and resume across a restart, peer credentials, listener handoff, and footprint. Its report records any budget it cannot meet together with the revised number. In the same stage, a [capability parity matrix](../rust-rewrite-parity.md) lists every route and capability of the current daemon and CLI with its crate and phase. Golden vectors exported from the TypeScript implementation cover Noise and mux, terminal records, layout intents, Inbox ordering, and terminal reference parsing. The existing black-box Playwright and CLI suites run against the Rust executable through `SIGO_TEST_CLI`.

The Rust daemon is built alongside the TypeScript daemon on `main`, which keeps shipping until parity. Phases are: spike, foundations, daemon, CLI, Workspace replica, Runtime, client switch, cutover. Clients follow expand and contract: Web, Desktop, and Mobile carry the generated daemon client beside the oRPC client, chosen by a build-time switch that defaults to oRPC, so production builds never change before cutover. Each capability slice delivers its Rust daemon behavior and the generated-client path together, and black-box browser and device suites run a generated-client build against the Rust executable. Clients flip the default only after the Runtime reaches parity. One release then installs the Rust daemon and deletes `apps/cli`, `apps/host-daemon`, and `packages/hc-rpc`. The two daemons never serve clients at the same time.

## Superseded decisions

- [ADR-0062](./0062-os-managed-host-daemon.md): the supervisor and worker process model, worker generations with writer and Relay transfer, terminal stream handoff between workers, the oRPC and Zod v4 protocol, and WebSocket over the Unix socket. Its lifetime, service registration, Local owner, `hello` negotiation, and runtime store principles remain.
- [ADR-0063](./0063-sigo-cli.md): Implementation and distribution, Runtime verification (SIGO-682), and the Bun details of Platform verification (SIGO-710).
- [ADR-0067](./0067-host-daemon-memory-and-continuity.md): the decision to keep TypeScript on Bun and its process topology. Its product guarantees are kept above.
- [Design decision 0043](../design/decisions/0043-inbox-pin-and-unread.md): storage of pins on the Environment.

Follow-ups: Windows support. Proposals to herdr upstream for a lightweight protocol crate, a published schema for the `herdr-app` document, and a fixed `herdr.pinned` value format. Whether the service API should also move to Protobuf.
