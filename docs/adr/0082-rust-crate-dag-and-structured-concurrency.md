---
status: accepted (amended by ADR-0087; sections 1, 3 and 4 amended by ADR-0107)
---

# Rust Workspace Cargo Crate DAG, Encapsulation, and Structured Concurrency

> Amended by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): the 5-layer Cargo workspace DAG adds the Desktop client/machine crate branch (which the Host daemon never depends on), moves the outbound Relay v2 + Noise NK initiator and carrier adapter out of `sigo-peer-environment` into a lower shared crate reused by both `sigo-peer-environment` and `sigo-environment-client`, and extends the automated architecture guards to `apps/desktop/ext/sigo-native`.

> Amended by [ADR-0107](./0107-rust-crate-dag-v2-and-typed-boundaries.md): section 1 becomes a six-layer DAG that splits `sigo-host-core` and moves subsystems out of `sigo-daemon`; section 3 limits when a Port may exist and replaces the soft file limit with a gate; section 4 requires a reason for unbounded channels and one cancellation tree. In section 2, `sigo-environment-store` takes over `environment.sqlite` from `sigo-host-core`.

Date: 2026-12-16. Decided in `SIGO-964` as part of the Rust workspace refactoring map (`SIGO-957`); extends [ADR-0068](./0068-host-daemon-recovery-and-runtime-convergence.md), [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md), [ADR-0079](./0079-rust-layer0-platform-and-types.md), [ADR-0080](./0080-rust-workspace-governance-and-harness.md), and [ADR-0081](./0081-rust-protobuf-rpc-and-declarative-auth.md).

Following the initial Rust rewrite (`SIGO-818`), three monolithic crates accumulated severe structural and concurrency debt:

- **`sigo-daemon` (97,038 LOC, 39 `pub mod`)**: 26 of 39 modules collapsed into a single strongly connected component (SCC). Even removing `rpc_server.rs` (`DaemonRpcState`, a 24-field god struct) left 25 modules in one cycle driven by four duplicated `environment.sqlite` schemas, `streams <-> environment_projection -> terminal_directory -> layout <-> worktree`, `agents <-> notifications` (sharing `notifications.sqlite` plus cross-DB `ATTACH` from `access/store.rs`), `agents <-> operation_approvals`, and `conversations <-> chat_bridge`.
- **`sigo-runtime` (46,974 LOC) and cross-process SQLite leakage**: Clean leaf domains (`connectors`, `model_access`, `routines`, `skills`) compiled inside one monolith with circular `Mutex<Option<Weak<...>>>` hooks between `turns`, `tasks`, and `proofs`, while `sigo-daemon` queried `bots.sqlite` tables directly in three modules (`runtime_supervisor.rs`, `notifications/bot_push.rs`, `cloud_host.rs`).
- **`sigo` (24,305 LOC)**: Mixed the thin multi-personality binary entrypoint with 20 CLI subcommands and reached into 18 internal `sigo-daemon` modules (including opening `AccessStore` directly).
- **Unstructured concurrency and brittle drain/handoff**: Zero `TaskTracker`, `JoinSet`, or `CancellationToken` usage across the workspace; ~93 detached production `tokio::spawn` calls (~77 in `sigo-daemon`, ~16 in `sigo-runtime`); hardcoded `15ms`/`20ms`/`25ms` shutdown sleeps; `SIGO_UPGRADE_DRAIN_MS` validated but never read; `runtime_supervisor` unable to `SIGKILL` a hung child owned by a detached reaper; `sigo-runtime` `Drain` leaving active turns uncancelled and using `sessions_by_id.try_lock()`; `streams::refresh_cores()` holding `tokio::sync::Mutex` across `CoreSession::connect().await`; `remote_computer.rs` using a process-global `OnceLock` registry with an unbounded `locks` map; and `layout.rs` misusing `tokio::sync::Mutex`, forcing `Handle::try_current().spawn(...)` inside `Drop`.

## Decision

### 1. Strict 5-Layer Acyclic Cargo Workspace DAG

Decompose the native Rust workspace (`crates/*`, excluding the isolated WASM `packages/terminal-renderer`) into a strict, compiler-enforced 5-layer DAG aligned with `GLOSSARY.md` and `docs/domain-model.md`. Because `[profile.release]` uses `lto = "fat"` and `codegen-units = 1`, crate boundaries improve incremental builds (`pnpm check:affected`) and enforce encapsulation with zero penalty against ADR-0072's `<= 20 MiB` stripped binary budget.

```text
Layer 0 -- Foundation (ADR-0079):
  0a. sigo-types              Pure primitives (IDs, Secret*, UnixMs/Clock, ErrorKind/DomainError, MutexExt/RwLockExt, domain_codes)
  0b. sigo-platform           Sole production unsafe quarantine (default = [], 5 mockable traits, lazy macOS dlopen)
  0c. sigo-terminal-input     (Desktop and Web client branch, ADR-0098) Sans-IO typing, line-edit, paste and key-name rules

Layer 1 -- Transport, Framing, Storage, VT/Rendering, and External Clients:
  sigo-store                  Pure SQLite WAL engine, SchemaPlan rehearsal, InstanceLock
  sigo-channel                Pure Noise NK + Mux transport (opt-level = 3, zero prost)
  sigo-rpc                    Sole compiler of rpc.proto, From<DomainError> for Trailer, non-generic RpcRouter/RpcClient (opt-level = "z")
  sigo-records                Binary terminal records rev-7 + TerminalRef parser (opt-level = 3)
  herdr-client                herdr-core OpenRPC + framed mux client
  sigo-service-client         HTTP/WS client for Cloud API and Relay Worker (plus shared outbound Relay v2 + Noise NK
                              initiator/carrier extracted from sigo-peer-environment per ADR-0087)
  sigo-release                Signed release archive verifier, Ed25519 manifest, hardened tar, sigo-release bin
  sigo-vt-sys                 (Desktop client branch, ADR-0087) Raw FFI to pinned libghostty-vt (unsafe quarantine)
  sigo-vt                     (Desktop client branch, ADR-0087) Safe VT wrapper, dirty-row RenderState, Key/MouseEncoder, search
  sigo-terminal-renderer      (Desktop client branch, ADR-0087) Moved from packages/terminal-renderer/crates/renderer; neutral grid -> wgpu

Layer 2 -- Control-Plane Contract, Shared Host Core, and Sans-IO Client Machines:
  sigo-protocol               Domain proto/sigo/**/*.proto + SigoServiceGenerator + slim DescriptorRegistry (ADR-0081)
  sigo-host-core              Canonical EnvironmentStore (sole owner of environment.sqlite, eliminating 4x duplicated DDL),
                              paths/socket inspection, owner-only Health file, SupervisionRegistry/DegradedCode,
                              LocalOwnerInfo/web-assets resolution, logging init, LocalDaemonClient (Unix socket),
                              OS service facade (wrapping sigo-platform::OsServiceManager), and release updater primitives
  sigo-environment-machine    (Desktop client branch, ADR-0087) Sans-IO connection and reconnect state machine
  sigo-terminal-machine       (Desktop client branch, ADR-0087) Sans-IO attention claims, Take control lease, presize, Observing
  sigo-layout-machine         (Desktop client branch, ADR-0087) Sans-IO scene edits and convergence

Layer 3 -- Bounded-Context Domain Crates (zero cycles; cross-domain interaction via narrow Port traits or event channels):
  Host-daemon domains:
    sigo-access               TrustedDevice, AccessSession, AccessPolicy, PendingApproval, AddDeviceCode, access.sqlite,
                              DaemonAuthorizer (RpcAuthorizer impl). Zero sibling domain deps; accepts narrow ApprovalGate port
                              and emits DeviceRevoked(DeviceId) events.
    sigo-workspace-replica    Local-first Workspace/Task/Project/Document replica & WS sync (workspace-replica.sqlite;
                              named for GLOSSARY.md "Workspace replica"). Zero sibling domain deps.
    sigo-terminal-streams     herdr-core CoreConnectionPool actor, PTY streams, ResumeRing, TerminalControlGroup actor,
                              terminal_images, handoff export/import. Emits CoreStreamEvent broadcast; zero dep on layout/inbox.
    sigo-workbench            Layout (herdr-app CAS JSON), Worktree entrance/repo projection, TerminalDirectory,
                              EnvironmentProjection. Unidirectionally depends on sigo-terminal-streams; accepts narrow
                              AgentLaunchHookPort (breaks layout -> conversations cycle).
    sigo-files                Files root security boundary, local/remote-machine reader, git diff/status, search,
                              FsWatcherBackend, agent-write tracking. Zero sibling domain deps; uses narrow
                              TerminalRootPort and AgentActivityPort.
    sigo-conversations        Transcript tailing (Claude/Codex), Chat view RPC, and Chat bridge (sigo chat) unified
                              under GLOSSARY.md "Chat" (eliminates conversations <-> chat_bridge cycle). Zero sibling deps;
                              uses narrow TerminalInputPort and InboxSeenPort.
    sigo-inbox                Agent projection, Inbox arrangement & marks (own inbox.sqlite), DesktopHandoffTracker,
                              AgentContext classifier, OperationApprovals. Zero dep on sigo-notifications or sigo-access;
                              uses narrow TerminalCorePort and emits InboxEvent broadcast.
    sigo-notifications        Push registrations, E2E push crypto, gateway/Expo/Live Activity transport, notifications.sqlite.
                              Unidirectionally subscribes to sigo-inbox + DeviceRevoked events + BotPushSnapshotPort.
    sigo-peer-environment     PeerEnvironmentPool actor, enrollment, remote attach/RPC forwarding (renamed from
                              remote_computer.rs to match ADR-0081 PeerEnvironment*). Per ADR-0087, the outbound Relay v2
                              + Noise NK initiator and carrier adapter move to a lower shared crate reused by both
                              sigo-peer-environment and sigo-environment-client. Zero sibling deps; uses narrow
                              PeerIdentityPort, ApprovalGatePort, and LocalStreamBridgePort.

  Desktop client domains (ADR-0087; ZERO dependency from Host daemon / Runtime / CLI; ZERO dependency on nsh*):
    sigo-account-client       PKCE desktop sign-in, Keychain-backed bearer, Account JWT minting
    sigo-environment-client   Local Unix mux + shared Relay v2 + Noise NK connections, one Secure channel per app instance
                              and environment (ADR-0066), typed RPC clients, default-deny environment carrier
    sigo-terminal-client      Stream subscription, sigo-vt feed, input encoding (ADR-0016, ADR-0073)
    sigo-layout-client        Tabs, panes, focus, Peek, projected from and edited through LayoutService
    sigo-conversation-client  Native Chat view: Conversation messages, requests, and composer (ADR-0086)

  On-demand Runtime domains (ZERO dependency from sigo-daemon):
    sigo-model-access         LLM provider catalog, credential vault, SSRF guard, probe, OAuth/CLI sign-in, quota/readiness.
    sigo-connectors           External HTTP/MCP connectors, catalog, policy, encrypted vault, frozen manifest loader.
    sigo-routines             Schedule/condition/webhook routines, schedule parser, routine crypto, relay webhook HTTP sync.
    sigo-skills               Skill catalog, official skills, disk files, immutable versions (inverts skills -> turns via
                              narrow RuntimeEventSink trait).
    sigo-tasks                Local Tasks: title, description, outcome; the Task type both homes share (ADR-0103).
    sigo-bots                 Cohesive Bot execution aggregate: durable Turn engine (with a pure, zero-I/O turn_machine
                              submodule for proptest and crash injection), Tasks/RunSupervisor actor, Proofs/git_diff,
                              BotsService, and encrypted Snapshots. Unidirectionally composes the five crates above
                              and replaces all Mutex<Option<Weak<...>>> late-binding with constructor-wired ports/channels.

Layer 4 -- Thin Process Assembly Shells and Binary Entrypoint:
  sigo-daemon                 Thin resident Host daemon composition root (~8-10k LOC): wires Layer 3 services and narrow
                              Port adapters (deleting DaemonRpcState), mounts global singleton Arc<RpcRouter<SessionCaller>>,
                              and hosts transport/supervision (Unix listener, loopback gateway, RelaySupervisor +
                              RelayResponder, LivePreview broker, CloudHost, RuntimeSupervisor actor, AccountLink).
                              Zero dependency on sigo-runtime, sigo-bots, or sigo-cli.
  sigo-runtime                Thin on-demand Runtime process shell (~1-2k LOC): inherited socketpair server,
                              RuntimeInternalService, global Arc<RpcRouter> for Runtime services, bots.sqlite SchemaPlan
                              aggregation, atomic runtime-state.pb publisher, and tracing initialization.
                              Zero dependency on sigo-daemon or sigo-cli.
  sigo-cli                    Pure CLI subcommand library (~20-22k LOC): communicates via sigo-host-core::LocalDaemonClient,
                              sigo-service-client, and public facades of sigo-host-core / sigo-workspace-replica / sigo-inbox /
                              sigo-access / sigo-conversations. Zero dependency on sigo-daemon or sigo-runtime.
  sigo (bin)                  Ultra-thin multi-personality binary (~300 LOC): main.rs (sole Linux musl mimalloc exception per
                              ADR-0079), zero-Tokio fast paths (--help, version, __complete), and dispatch to sigo-cli,
                              sigo-daemon, sigo-runtime (--internal-runtime), sigo-conversations (chat), and upgrade
                              migration rehearsal (--internal-rehearse-migrations aggregating SchemaPlans across crates).
  apps/desktop/ext/sigo-native (Desktop client branch, ADR-0087) Thin composition root (`nsh.json` `"rust"`); sole workspace member allowed
                              to depend on nsh*; owns render/submitter/glyph threads and AppKit native components.
```

### 2. One-Database-Per-Owner and Zero Cross-Process SQLite Coupling

- Every SQLite database has exactly one owning crate responsible for its `SchemaPlan` and SQL queries:
  - `environment.sqlite` -> `sigo-host-core`
  - `access.sqlite` -> `sigo-access` (removes cross-DB `ATTACH notifications.sqlite` inside `revoke_device`)
  - `inbox.sqlite` -> `sigo-inbox` (separated from `notifications.sqlite` under the zero-legacy policy)
  - `notifications.sqlite` -> `sigo-notifications` (cleans up registrations on `DeviceRevoked` events and reconciles leftovers on startup against `sigo-access`, matching `docs/domain-model.md`)
  - `workspace-replica.sqlite` -> `sigo-workspace-replica`
  - `bots.sqlite` -> `sigo-runtime` (assembling `SchemaPlan`s from `sigo-bots`, `sigo-tasks` and the four capability crates)
- **Eliminate cross-process `bots.sqlite` SQL queries while preserving ADR-0072 zero-idle-runtime boot**:
  - `sigo-daemon` never executes table-level SQL against `bots.sqlite`.
  - Whenever bots, routines, webhooks, degraded connectors, or pending Bot push/Live Activity summaries change, `sigo-runtime` atomically writes a compact owner-only Protobuf snapshot `<state_dir>/runtime-state.pb` (defined in `proto/sigo/runtime/v1/internal.proto`) and pushes live updates over `RuntimeInternalService` while running.
  - A Computer where no Runtime ever ran has no `runtime-state.pb` file: `sigo-daemon` handles `NotFound` immediately with zero SQLite opens and never spawns `sigo-runtime`. Once a Runtime has read its Bots the file stays, also with no Bot in it (amended by [ADR-0118](./0118-a-bot-from-the-first-use-and-trust-in-steps.md)), so that no Bot differs from Bots that could not be read.
  - `sigo-daemon` retains table-agnostic `sigo_store::verify_existing_wal_database` health checks for ADR-0068 degradation reporting; upgrade migration rehearsal in `crates/sigo` invokes `sigo_runtime::schema_plans()`.

### 3. God-Object Removal, Encapsulation, Port Traits, and Module Hygiene

- **Delete `DaemonRpcState`**: Each Layer 3 domain crate implements its own ADR-0081 generated Protobuf `*Service` trait(s) using constructor-injected narrow Port traits (`Arc<dyn ...Port>`). Using object-safe dynamic dispatch at cross-crate domain boundaries avoids generic cascades, speeds incremental compilation, and protects the `<= 20 MiB` budget, while hot inner loops (`ResumeRing`, `sigo-records`, `sigo-channel`) remain concrete and zero-allocation.
- **Strict crate-root facade visibility**:
  - Layer 3 domain crates must not expose internal storage or RPC handler modules (`pub mod store`, `pub mod rpc` forbidden). `lib.rs` re-exports only the minimal public facade: `Service` constructors/handles, `Config`, narrow `Port` traits, public domain DTOs/Errors, `schema_plan()`, and generated Service trait implementations.
  - `sigo-daemon/src/lib.rs` shrinks from 39 `pub mod` exports to a minimal host shell (`start_daemon`, `DaemonOptions`, `RunningDaemon`, `DaemonRestartOutcome`, and host error/status types).
  - `sigo-cli` never imports `sigo-daemon` or reaches into private store types (replacing `crates/sigo/src/device.rs`'s direct `AccessStore` import with `LocalDaemonClient` or `sigo-access`'s encapsulated offline facade).
- **Test stratification**:
  - Domain black-box contract tests move into each Layer 3 crate's `tests/` directory, driven through its public facade with `sigo-platform/test-support` fakes and temporary SQLite stores.
  - White-box unit tests stay inside `#[cfg(test)]` submodules.
  - `sigo-daemon/tests/` retains only true end-to-end assembly tests driven through `start_daemon` and real Unix/Loopback/Mock Relay transports (no manual `DaemonRpcState` construction).
- **Large-file decomposition hygiene**: During crate extraction, monoliths (`remote_computer.rs`, `turns/mod.rs`, `streams.rs`, `worktree.rs`, `workspace_replica/store.rs`, `layout.rs`, `inbox_service.rs`, `terminal_directory.rs`, `conversations/claude.rs`) are split along functional seams (actor loop, pure state machine, repository/SQLite adapter, RPC service adapter, ports) targeting a soft ceiling of `<= 1,000` non-test LOC per file.

### 4. Structured Concurrency, Two-Track Actor Model, and Deterministic Drain

- **Workspace dependency**: Add `tokio-util` to root `[workspace.dependencies]` with `default-features = false, features = ["rt"]` (providing `TaskTracker` and `CancellationToken`).
- **Hierarchical cancellation and zero orphan tasks**:
  - Maintain a rooted `CancellationToken` hierarchy: `daemon_token -> subsystem_token -> session_token (linked to Relay revocation per ADR-0081) -> rpc_call_token`, and `runtime_token -> {active_turns_token, attempts_token, snapshot_publisher_token}` inside `sigo-runtime`.
  - Production code must not spawn detached `tokio::spawn` tasks with dropped `JoinHandle`s. Every background loop, connection handler, RPC stream, Relay data tunnel, Live Preview proxy connection, file watcher, transcript tailer, and Bot turn executes inside an owning `TaskTracker` or `JoinSet`.
- **Precision two-track state machine model** (balancing async safety with ADR-0072's `p99 <= 1 ms` local terminal latency budget):
  - **Track A -- Single-Owner Actors** (owned mutable state + bounded `mpsc` command channel + `oneshot` replies + `tokio::select!` loop):
    1. `CoreConnectionPool` (`sigo-terminal-streams`): owns `herdr-core` connections and heartbeat monitors; eliminates holding `tokio::sync::Mutex` across `CoreSession::connect().await`.
    2. `TerminalControlGroup` (`sigo-terminal-streams`): owns viewer control leases, epochs, and attention arbitration; eliminates multi-lock nesting.
    3. `RuntimeSupervisor` (`sigo-daemon`): owns `tokio::process::Child`, backoff state, idle/wake timers, and `RuntimeInternalService` session; guarantees deterministic `Drain -> SIGTERM -> SIGKILL` escalation and child reaping.
    4. `PeerEnvironmentPool` (`sigo-peer-environment`): daemon-owned actor replacing the process-global `OnceLock` registry and unbounded per-key `locks` map.
    5. `RelaySupervisor` (`sigo-daemon`): retains its single-owner `select!` loop and tracks spawned data tunnels and preview proxies in an owned `JoinSet`.
    6. `RunSupervisor` and `TurnSupervisor` (`sigo-bots`): own `sessions_by_id`, monitor `JoinSet`, and active-turn `TaskTracker`; eliminate `sessions_by_id.try_lock()` shutdown leaks, uncancelled turns during `Drain`, and unbounded `terminal_locks`.
  - **Track B -- Lock-Minimal Shared State** (`std::sync::Mutex` via ADR-0080 `MutexExt` + `Notify`/`watch`, zero channel hop latency):
    1. `ResumeRing` (`sigo-terminal-streams`): stays short-lock shared state to protect the `<= 1 ms` local terminal latency budget.
    2. `layout` `feeds` (`sigo-workbench`): downgraded from misused `tokio::sync::Mutex` to `std::sync::Mutex`, removing `Handle::try_current().spawn(...)` from `Drop`.
    3. `sigo-access`, `sigo-inbox`, and `live_preview` broker state: read-heavy state with constructor-injected immutable `Arc` dependencies (eliminating `InboxService`'s three post-construction `Arc<Mutex<Option<...>>>` setter locks and unbounded `seen_locks` map).
  - **General lock policy**: Avoid `tokio::sync::Mutex` across `.await` points in production code; use Actors for async I/O coordination and `std::sync::Mutex` + `MutexExt` for short in-memory critical sections so `clippy::await_holding_lock = "deny"` enforces non-blocking lock discipline at compile time. Exception: a `tokio::sync::Mutex<()>` that guards no data and exists only to keep whole async steps in order may stay locked across `.await`, with a comment that names the order. For example, `report_order` in `handoff.rs` keeps the handoff reports to the Host daemon in the order the events happened.
- **Three-phase deterministic shutdown and hot-upgrade `handoff` drain** (deleting all hardcoded `15ms`/`20ms`/`25ms` sleeps):
  1. **Phase 1 -- Stop Admission**: Stop accepting new Unix/Loopback/Relay connections (planned restart extracts the live `UnixListener` fd without unlinking `daemon.sock`; regular shutdown unlinks it) and close subsystem `TaskTracker` admission.
  2. **Phase 2 -- Bounded Drain**: Honor `SIGO_UPGRADE_DRAIN_MS` (default `2000` ms, bounded): flush in-flight non-terminal RPC responses (including explicit transport flush of `PrepareRestartResponse` and `Drain` trailers before closing streams); export terminal streams at frame boundaries into owner-only `handoff.pb` with inheritable `herdr-core` fds (planned restart) or close them cleanly (regular stop); close non-terminal control `cores` and `PeerEnvironmentPool` connections; await `WorkspaceReplica` tracker exit; drain `sigo-runtime` (cancelling `active_turns_token` cleanly at durable turn checkpoints, flushing `runtime-state.pb`, and escalating `SIGTERM -> SIGKILL` if timeout expires); stop loopback and await `TcpListener` drop.
  3. **Phase 3 -- Hard Cancel, Join, and Release**: Cancel remaining child tokens, await `tracker.wait()` under a hard cap, close SQLite writer threads explicitly, release `InstanceLock`, and (on planned restart) spawn the replacement `sigo daemon run` with `SIGO_HANDOFF_PATH`.

### 5. Automated Architecture Guards (`tooling/check/rust-invariants.mjs`)

Extend ADR-0080's static fast guard (`< 50 ms`) with three workspace-level checks:

1. **Cargo DAG Layer Guard** (via `cargo metadata --no-deps`, extended to `apps/desktop/ext/sigo-native` per ADR-0087): enforces strict downward layer dependencies plus the explicitly allowlisted unidirectional same-layer edges (`sigo-vt -> sigo-vt-sys` in Layer 1; `sigo-workbench -> sigo-terminal-streams`, `sigo-notifications -> sigo-inbox`, `sigo-bots -> {sigo-model-access, sigo-connectors, sigo-routines, sigo-skills, sigo-tasks}`, and `sigo-{terminal,layout,conversation}-client -> sigo-environment-client` in Layer 3), forbidding `sigo-daemon -> sigo-runtime|sigo-bots`, `sigo-cli -> sigo-daemon|sigo-runtime`, any daemon/runtime/CLI edge into the Desktop client/machine crates, any `nsh*` dependency outside `sigo-native`, and any async runtime or I/O crate in Layer 2 `sigo-*-machine` crates.
2. **No Bare Detached `tokio::spawn` Guard**: rejects bare `tokio::spawn(` / `tokio::task::spawn(` in production `crates/*/src/` outside `#[cfg(test)]` unless routed through `TaskTracker::spawn` or `JoinSet::spawn` (or annotated with an explicit localized `// sigo-allow-raw-spawn: <reason>` for top-level signal adapters).
3. **Facade Encapsulation Guard**: rejects `pub mod store` and `pub mod rpc` exports in Layer 3 domain crate `lib.rs` files.

## Considered Options

- **Coarser split (keeping `sigo-runtime` monolithic and splitting `sigo-daemon` into 3-4 big crates)**: Rejected because `sigo-runtime` (47k LOC) and coarse daemon crates still force slow serial recompilation, fail to isolate per-context SQLite schemas (`inbox.sqlite` vs `notifications.sqlite`), and leak `sigo-notifications` push dependencies into `sigo-cli`.
- **Placing `sigo-turns` at the bottom of `sigo-runtime`**: Rejected after codebase inspection proved `turns` sits at the top of `sigo-runtime`'s dependency graph (depending on `connectors`, `model_access`, `routines`, `skills`, `tasks`, and `proofs`); keeping `sigo-bots` cohesive on top of four leaf capability crates while isolating a pure `turn_machine` submodule avoids artificial trait inversion across an aggregate while enabling deterministic `proptest` and crash-injection testing.
- **Making `ResumeRing` an Actor**: Rejected because adding an `mpsc` channel hop on every terminal output frame risks breaching ADR-0072's `p99 <= 1 ms` local terminal latency budget, whereas a short-critical-section `std::sync::Mutex` + `Notify` satisfies both latency and `clippy::await_holding_lock`.
- **Keeping `query_only` `bots.sqlite` reads inside `sigo-daemon` or waking `sigo-runtime` via RPC on daemon startup**: Rejected because raw cross-process SQL couples `sigo-daemon` to `bots.sqlite` internal table names across three modules, while eager RPC probing violates ADR-0072's zero-idle-runtime invariant for Computers without Bots or Routines; atomic `<state_dir>/runtime-state.pb` gives single-process DB ownership with zero idle boot.
- **Keeping `notifications.sqlite` shared across `sigo-access`, `sigo-inbox`, and `sigo-notifications`**: Rejected under the zero-legacy principle because cross-DB `ATTACH` and dual `SchemaPlan`s violate bounded-context ownership.

## Consequences

- `sigo-daemon` drops from ~97k LOC / 39 `pub mod` / 26-module SCC to a thin ~8-10k LOC composition shell with compiler-enforced acyclic Layer 3 crates.
- `pnpm check:affected` and `cargo-nextest` run cleanly scoped to individual domain crates rather than rebuilding the full daemon or runtime on every edit.
- All remaining `SIGO-957` fog items graduate cleanly: Desktop Unix-socket convergence, Web/Mobile Protobuf contract cutover, and the `proptest`/deterministic simulation matrix become concrete Stage 4 decision tickets, while large-file decomposition is governed directly by this ADR's crate/submodule hygiene rules for `/to-spec` -> `/to-tickets`.
- `GLOSSARY.md` requires no new entries; crate names (`sigo-workspace-replica`, `sigo-peer-environment`) align directly with existing canonical terminology in `GLOSSARY.md` and ADR-0081.
