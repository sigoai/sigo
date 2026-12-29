---
status: accepted
---

# Rust Protobuf RPC Single Source of Truth, Naming Alignment, and Declarative Auth

Date: 2026-12-16. Decided in `SIGO-962` as part of the Rust workspace refactoring map (`SIGO-957`); extends [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md), [ADR-0079](./0079-rust-layer0-platform-and-types.md), and [ADR-0080](./0080-rust-workspace-governance-and-harness.md).

After the initial Rust rewrite (`SIGO-818`), the Protobuf control plane accumulated structural and security debt across 25 Protobuf services (195 RPC methods), 8 ad-hoc JSON runtime methods, and 3 raw binary streams:

- `crates/sigo-channel/src/rpc.rs` hand-copied `OpenHeader`, `StatusCode`, and `Trailer` from `proto/sigo/rpc/v1/rpc.proto` while compiling under `sigo-channel`'s `opt-level = 3` override.
- `crates/sigo-protocol/src/lib.rs` hand-maintained ~380 lines of `METHOD_*` constants and 90 `DOMAIN_CODE_*` constants (with duplicate aliases, hardcoded string literals, and drift against TypeScript's 42 scattered constants).
- `sigo-daemon` rebuilt `RpcServer` and ~200 `Arc` handler closures on every connection across three drifting registration sites (Local Unix socket, Loopback WS, and Relay Noise NK), with ad-hoc inline auth checks that produced inconsistent error codes (`not_found`, `permission_denied`, `invalid_proof`, `owner_only`).
- `proto/sigo/*` drifted from `GLOSSARY.md` (split `sigo.terminal.v1` vs `sigo.terminals.v1`, `RemoteComputer*` / `ComputerService`, 9 duplicate `*TerminalRef` messages using `address` instead of `terminal_id`, 3 duplicate Catalog trees, and legacy `WORKING`/`BLOCKED`/`Ticket`/`remote_machine` names).
- `OpenHeader.trace_id` was empty in production with zero `tracing` spans (and `sigo-runtime` never initialized a `tracing` subscriber), while `OpenHeader.deadline_ms` spawned an extra watcher task per RPC, failed to abort unary handlers on timeout, and could emit `Trailer::ok()` with an empty body after expiry.

## Decision

### 1. Three-Layer Acyclic RPC Stack and `rpc.proto` Single Source of Truth

Split the transport, RPC engine, and domain protocol layers into a strict acyclic Cargo DAG:

```text
Layer 0a: sigo-types    (DomainError, ErrorKind, generated domain codes; zero Protobuf)
Layer 1a: sigo-channel  (pure Noise NK + Mux transport; opt-level = 3; zero prost)
               ^
Layer 1b: sigo-rpc      (sole compiler of sigo/rpc/v1/rpc.proto; From<DomainError> for Trailer;
               ^         non-generic RpcClient/RpcRouter/stream handles/CancellationToken/tracing;
               |         opt-level = "z")
Layer 2:  sigo-protocol (domain proto/sigo/**/*.proto via extern_path(".sigo.rpc.v1", "::sigo_rpc::wire")
                         + custom SigoServiceGenerator + slim DescriptorRegistry; opt-level = "z")
```

- Remove `rpc.rs` and the `prost` dependency from `sigo-channel` so `opt-level = 3` applies strictly to cryptographic and mux framing hot paths.
- `sigo-rpc` compiles `proto/sigo/rpc/v1/rpc.proto` once and implements the sole exhaustive `From<sigo_types::error::DomainError> for Trailer` conversion across all 12 `ErrorKind` variants.
- `sigo-protocol` binds `.sigo.rpc.v1` via `prost_build::Config::extern_path` so `sigo_protocol::rpc::v1::Trailer` and `sigo_rpc::Trailer` are the identical Rust type with zero conversions.

### 2. Zero-Bloat `ServiceGenerator` and Global Singleton `Arc<RpcRouter>`

Adopt a "Generic Shell, Concrete Core" code generation and dispatch model designed for the `<= 20 MiB` stripped binary budget and TypeScript-to-Rust ergonomics:

- **Edition 2024 RPITIT Server Traits**: Generate trait methods returning `impl std::future::Future<Output = Result<..., Trailer>> + Send`. Business implementations write plain `async fn` with zero `#[async_trait]` macro overhead and clean compiler diagnostics. Each service has a single production implementation type, avoiding monomorphization bloat.
- **Per-Service Erasure and Global Singleton Router**: Each generated service implements a synchronous `ServiceDispatcher<A: RpcAuthorizer>::dispatch(...) -> Result<Option<BoxFuture<'static, Result<(), Trailer>>>, Trailer>`, erasing once at the dispatch boundary instead of constructing a giant 195-arm `async fn` state machine or 195 per-method closure vtables. Frame I/O, request decoding error formatting, deadlines, and trailer emission live in a single non-generic core in `sigo-rpc`. `sigo-daemon` builds one `Arc<RpcRouter<SessionCaller>>` at startup and shares it across Local Unix socket, Loopback WS, and Relay Noise NK sessions (passing `SessionCaller` per connection), eliminating per-connection allocation and registration drift.
- **Minimal Typed Stream Handles (Zero `futures::Stream`)**: Support all four RPC streaming shapes uniformly with five thin wrappers over non-generic mux handles: `RequestStream<Req>` and `ResponseSink<Res>` (server), `ServerResponseStream<Res>`, `ClientRequestSink<Req, Res>`, and `BidiStream<Req, Res>` with `.split()` (client), plus `ResponseSink::from_push` for server-initiated push streams (`InboxService/StreamInbox`, retiring legacy `/api/channel/topics/inbox` and `/api/inbox/stream` aliases).
- **Generated Constants and Slim Runtime Descriptor**: Auto-generate `SERVICE_NAME` and `methods::*` per service (deleting ~380 lines of manual `METHOD_*` constants). Emit the runtime `file_descriptor_set.bin.zz` (zlib-compressed since SIGO-1433) with `include_source_info(false)` and `include_imports(false)` to reclaim ~150-250 KiB from the current 363 KiB embedded descriptor blob.
- **ADR-0080 Compliant `build.rs`**: Collect codegen and auth validation errors cleanly and return `Result<(), Box<dyn std::error::Error>>` from `main()` with zero `unwrap()`, `expect()`, or `panic!()`.

### 3. Breaking `proto/sigo/*` Consolidation and `GLOSSARY.md` Alignment

Apply a single breaking pass across `proto/sigo/*` (all clients switch in lockstep with no compatibility shims):

- **Unify Terminal Packages (`sigo.terminals.v1`)**: Merge `sigo.terminal.v1` into plural `sigo.terminals.v1` (matching `contexts/terminals` and peer plural packages). Move `PrepareRestart` out of `TerminalService` into `sigo.environment.v1.EnvironmentService`.
- **Align `Environment` and `Add-device code` Terminology**:
  - Rename `remote_computer.proto` to `peer_environment.proto`, `RemoteComputerService` / `RemoteComputerTargetService` to `PeerEnvironmentService` / `PeerEnvironmentTargetService`, `RemoteComputerTarget` / `RemoteComputerOutcome` to `PeerEnvironmentTarget` / `PeerEnvironmentOutcome`, and `computer_id` / `source_computer_id` to `environment_id` / `source_environment_id`.
  - Retire `computer.proto` (`ComputerService`): move `MutateEnvironment` (formerly `MutateComputer`) and `RefreshLink` into `sigo.environment.v1.EnvironmentService`, and delete duplicate `ListLocalDevices` and `Local*Device` messages (superseded by `OwnerAccessService/ListOwnerDevices`).
  - Rename `Access` `Ticket` RPCs and messages to `AddDeviceCode` (`IssueAddDeviceCode`, `RedeemAddDeviceCode`, `GetAddDeviceCodeStatus`, `CancelAddDeviceCode`, `AddDeviceCodeState`), `IssueAddDeviceCodeResponse.computer` to `environment_name`, and `INBOX_CONTROL_HOLDER_KIND_COMPUTER` to `INBOX_CONTROL_HOLDER_KIND_ENVIRONMENT`.
- **Single Shared `TerminalRef` (`terminal_id`) and Catalog Deduplication**: Replace all 9 duplicated `*TerminalRef` messages with one shared `sigo.terminals.v1.TerminalRef { environment_id, core_id, terminal_id }` (renaming every `address` / `terminal_address` field to `terminal_id`, aligned with `GLOSSARY.md` and ADR-0079 `sigo_types::id::TerminalId`). Consolidate the 3 duplicated Catalog trees onto a single `EnvironmentCatalog` message hierarchy and remove redundant `TerminalService/ListCatalog` vs `WorkbenchService/GetCatalog` duplication.
- **Fine-Grained Glossary Alignment**:
  - Deduplicate `AgentState` and `InboxGroup` (removing `RemoteAgentState` / `RemoteAgentInboxGroup`) and align enum values to `AGENT_STATE_{NEEDS_YOU, IN_PROGRESS, DONE, IDLE, ERROR}` and `INBOX_GROUP_{NEEDS_YOU, DONE, IN_PROGRESS, IDLE}`.
  - Rename `is_remote_machine`, `UNAVAILABLE_REASON_REMOTE_MACHINE`, and `ProjectedMachine` to `is_machine_target`, `UNAVAILABLE_REASON_MACHINE_TARGET`, and `ProjectedMachineTarget`.
  - Align `conversations.proto` error/end reasons (`NO_SESSION_FOR_PID`, `INVALID_SESSION_FILE`, `SESSION_ENDED`) to `Conversation`/`Transcript` (`NO_CONVERSATION_FOR_PID`, `INVALID_TRANSCRIPT_FILE`, `CONVERSATION_ENDED`).
  - Delete the dead `"/sigo.models.v1."` prefix.
- **Clean Service-Level Daemon vs Runtime Boundary**:
  - Split `OpenLivePreview` and `WakeLivePreview` out of `sigo.bots.v1.BotsService` into daemon-owned `sigo.bots.v1.LivePreviewService` (`AUTH_POLICY_WORKBENCH`) and delete duplicate dead registrations in `sigo-runtime`. Daemon-to-runtime proxying then routes whole services with zero method-level exemptions.
  - Replace the 8 ad-hoc `/sigo.runtime.internal/*` JSON-over-mux RPCs with typed internal `sigo.runtime.v1.RuntimeInternalService` (`proto/sigo/runtime/v1/internal.proto`), excluded from TypeScript `buf.gen.yaml` codegen and never mounted on the external `RpcRouter<SessionCaller>`.
- **Retire JSON `/api/channel/ping` and Unify Raw Binary Streams**:
  - Replace legacy JSON `/api/channel/ping` mux metadata with typed unary `sigo.environment.v1.EnvironmentService/Ping` (`AUTH_POLICY_PUBLIC_NEGOTIATION`), removing JSON route parsing from `rpc_server.rs` and `relay_responder.rs`.
  - Register the 3 raw binary rev-7 streams declaratively on `RpcRouter<SessionCaller>` via `register_raw_stream(path, policy, handler)` so they share the exact same authorization, revocation cancellation, and tracing span pipeline:
    - `/sigo.terminals.v1.TerminalService/Records` (`AUTH_POLICY_WORKBENCH`)
    - `/sigo.environment.v1.PeerEnvironmentService/AttachTerminal` (`AUTH_POLICY_LOCAL_OWNER`)
    - `/sigo.environment.v1.PeerEnvironmentTargetService/TerminalRecords` (`AUTH_POLICY_TRUSTED_RELAY_DEVICE`)

### 4. Fail-Closed Declarative Auth Model and Capability Contexts

Declare caller authorization directly in `proto/sigo/rpc/v1/rpc.proto` using Protobuf custom options in the reserved `50000-99999` range:

- `enum AuthPolicy` + `google.protobuf.ServiceOptions.default_auth = 50001` + `google.protobuf.MethodOptions.auth = 50001`:
  1. `AUTH_POLICY_PUBLIC_NEGOTIATION`: pre-trust negotiation and keepalive (`EnvironmentService/{Hello, Ping}`).
  2. `AUTH_POLICY_LOCAL_OWNER`: local Unix/loopback owner only (Relay rejected with `PermissionDenied / owner_only`).
  3. `AUTH_POLICY_RELAY_DEVICE`: any Relay Noise NK device including enrolling/untrusted (`RedeemGrant`, `RedeemAddDeviceCode`, `GetApprovalStatus`, `Logout`; Local rejected with `PermissionDenied / device_only`).
  4. `AUTH_POLICY_TRUSTED_RELAY_DEVICE`: actively trusted Relay device only (Local rejected with `device_only`, untrusted/revoked with `Unauthenticated / session_required`).
  5. `AUTH_POLICY_WORKBENCH`: local owner OR actively trusted Relay device.
  6. `AUTH_POLICY_INTERNAL_RUNTIME`: private daemon-to-runtime socketpair only (`sigo.runtime.v1.RuntimeInternalService`); rejected unconditionally by `DaemonAuthorizer` and never mounted externally.
- **Compile-Time Fail-Closed Extraction**: `build.rs` extracts custom options directly from `protox::Compiler::descriptor_pool()` (via `protox::prost_reflect`, adding zero crates and zero runtime bytes) instead of `prost_types::MethodOptions` (which drops unknown extensions). Any RPC missing an explicit or service-default non-`UNSPECIFIED` `AuthPolicy` fails the build.
- **Capability-Token Contexts (`RpcAuthorizer`)**: Generated service traits bind each method's first argument to its policy-matched associated context type (`PublicCtx`, `LocalOwnerCtx`, `RelayDeviceCtx`, `TrustedRelayCtx`, `WorkbenchCtx`, or `RuntimeInternalCtx`), making unauthenticated handler invocation unrepresentable at compile time.
- **Authorization Before the Request, and Again After It**: The dispatcher authorizes a call before it reads the request, so a rejection never waits for one and no handler code sees it. The client decides when the request arrives, so the generated code calls `RpcCapability::revalidate` after it has read the request and before it calls the handler. A device that is revoked in between gets `session_required`. After the trailer, the core discards requests that nobody read, because an unread message keeps its mux stream open.
- **Explicit Completion**: A deadline drops the handler at its current `.await` (section 5). A unary method whose handler changes several systems in turn sets `google.protobuf.MethodOptions.runs_to_completion = 50004` (bool), and its handler then runs on its own task to the end.
- **Eliminate Ad-Hoc Auth Anomalies**: Standardize `NotificationsService/{ReportHandoffFocus, ReportHandoffPresence}` onto `AUTH_POLICY_LOCAL_OWNER` (`PermissionDenied / owner_only`, removing the legacy HTTP 404 disguise) and remove redundant secondary `store().is_trusted()` -> `invalid_proof` checks in `DeviceAccessService` and `RegisterPush` (already enforced atomically by `is_active_trusted()`).
- **Orthogonal Write and Approval Gates**:
  - Static remote write restriction uses `google.protobuf.MethodOptions.requires_remote_write = 50002` (bool), enforced upfront in generated dispatchers (`PermissionDenied / remote_write_disabled`); payload-conditional remote write checks (local vs Machine target) remain explicit in handlers.
  - `OperationApproval` (Agent context Inbox approval) remains explicit in domain/application handlers calling `OperationApprovals::admit(...)` because admission depends on payload conditions and human-readable Inbox card facts; `.proto` annotates guarded methods with `google.protobuf.MethodOptions.approval_guarded = 50003` for static security auditing.
  - Decisions that belong to a person set `google.protobuf.MethodOptions.person_only = 50005` (bool). The Runtime sees only the daemon as its caller, so `DaemonRouter` classifies a local caller before it forwards the call: one inside an agent's or a Bot's terminal gets `PermissionDenied / permission_denied`, one it cannot place gets `FailedPrecondition / caller_identity_unavailable`, and a trusted device passes. While no local core runs there are no such terminals, so a local caller passes too; a core that is there and does not answer is no such proof.
- **Automatic Revocation Cancellation**: Relay device revocation (`revocation_rx`) wires into `sigo-rpc`'s per-call `CancellationToken`, automatically cancelling all active streaming RPCs and raw binary streams without per-handler `revocation_rx` boilerplate.

### 5. Canonical `domain_codes.json`, End-to-End Tracing, and Hard Deadlines

- **Single Source of Truth for `domain_code`**: Maintain all canonical domain error codes in `proto/sigo/rpc/v1/domain_codes.json`, generating:
  - `crates/sigo-types/src/error/codes.rs` (pure `&'static str` constants, preserving Layer 0 `sigo-types`'s zero-Protobuf invariant from ADR-0079);
  - `packages/daemon-protocol/src/gen/domain-codes.ts` (wired into `pnpm proto:gen` with CI drift verification).
  - Delete all 90 hand-written `DOMAIN_CODE_*` constants in `sigo-protocol/src/lib.rs`, duplicate aliases (`outside_root`/`not_found`), `workbench.rs` duplicates, hardcoded string literals, and scattered TS copies.
- **Tracing Span Propagation**: `sigo-rpc` creates `tracing::info_span!("rpc", method, stream_id, trace_id, caller_kind)` in `dispatch_rpc_stream` and wraps handler execution with `.instrument(span)`. When `OpenHeader.trace_id` is empty, the router generates a compact correlation ID; Rust and TypeScript clients generate/propagate `trace_id` by default (including daemon-to-runtime forwarding). Initialize `tracing` logging in `sigo-runtime` (`crates/sigo/src/runtime_host.rs`) so runtime logs are no longer silently discarded.
- **Hard Deadline Cancellation**: Delete the per-RPC `tokio::spawn` `cancel_watcher` task. Wire mux `RESET` and Relay revocation into `RpcContext`'s `CancellationToken`, and race handler execution directly against `tokio::time::sleep(deadline)` via `tokio::select!` in `dispatch_rpc_stream`: on expiry, immediately drop/abort the handler future and deterministically send `Trailer(StatusCode::DeadlineExceeded)` (mirroring the same fix in TypeScript `packages/daemon-protocol/src/rpc-server.ts`).

## Considered Options

- **Merging `rpc.rs` directly into `sigo-protocol` (2-layer DAG)**: Rejected because every domain `.proto` edit would recompile the RPC framing engine and `interop_peer` tests, mixing generic transport framing with 25 business services.
- **`#[async_trait]` or `futures::Stream` associated types (Tonic-style)**: Rejected because `async-trait` adds proc-macro compile time, per-call boxing, and cryptic lifetime diagnostics for TS-to-Rust developers, while `futures::Stream` forces extra `mpsc` + `tokio::spawn` tasks where Sigo's `MuxStream::send(&self)` supports direct `tokio::select!` handlers.
- **Defining `DomainCode` solely as a Protobuf enum**: Rejected because Layer 0 `sigo-types` must stay free of Protobuf dependencies (ADR-0079), while domain crates need typed access to canonical domain error codes without depending on `sigo-protocol`.
- **Handling `OperationApproval` inside the generated RPC router**: Rejected because approval triggers are payload-conditional (such as `SetOwnerPolicy("trust")` vs `"approve"`, or local vs Machine target) and require domain-specific human-readable Inbox card descriptions (`action`, `target`).
- **Keeping legacy `/api/channel/ping` JSON route, `sigo.terminal.v1`, or `RemoteComputer*` compatibility aliases**: Rejected under Sigo's zero-debt breaking migration policy where all first-party clients switch in lockstep.

## Consequences

- Prototype validation (`SIGO-963`) validates `SigoServiceGenerator`, `protox::Compiler::descriptor_pool()` option extraction, Edition 2024 RPITIT diagnostics, and `cargo-bloat` / `cargo-llvm-lines` size impact on `EnvironmentService` + `Access` + `ConversationsService` before full migration.
- Crate DAG design (`SIGO-964`) builds cleanly atop `sigo-types -> sigo-channel -> sigo-rpc -> sigo-protocol` with service-level daemon/runtime separation and unified `CancellationToken` semantics.
- Downstream Desktop Unix-socket convergence and Web/Mobile `@sigo/daemon-protocol` adaptation are now unblocked on the target `.proto` package, naming, and auth contracts.
- `GLOSSARY.md` requires no changes because all product concepts are already canonical there; this ADR realigns `.proto` and Rust code to `GLOSSARY.md`.
