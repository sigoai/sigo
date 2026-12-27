---
status: accepted
---

# Web, Mobile, and Shared Contexts Protobuf Contract Cutover

Date: 2026-12-16. Decided in `SIGO-966` on delegation from the owner ("no legacy constraints, no technical debt, large changes are fine, follow Rust community best practices") as part of the Rust workspace refactoring map (`SIGO-957`); extends [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md), [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md), [ADR-0081](./0081-rust-protobuf-rpc-and-declarative-auth.md), [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md), and [ADR-0083](./0083-desktop-single-unix-socket-convergence.md).

Following the Rust Host daemon rewrite (`SIGO-818`), Host daemon mux transport (`crates/sigo-daemon/src/relay_responder.rs`) no longer served any JSON `/api/*` business routes (only `/api/channel/ping`), yet Web, Mobile, and 12 shared `contexts/*/src/client/` packages kept a heavy HTTP-path translation layer and unfinished Protobuf cutover:

- **Fake HTTP `/api/*` shim and double JSON round-tripping**: Web (`EnvironmentClient.api` `ky` wrapper -> `WebChannelAttachment.fetch()` -> `channel-worker-proto.ts` `openProtoRequest`) and Mobile (`EnvironmentConnection.post()` -> `protoMobileHandlers.openProtoRequest`) dispatched `/api/*` string paths to `callProto*Route` translators, decoded Protobuf responses, re-serialized them to JSON/NDJSON bytes wrapped in synthetic HTTP `Response` objects, and parsed them again with `ky`/Zod. `openProtoConversationsTransport` similarly re-encoded decoded Protobuf messages to JSON bytes for `ConversationsClient`.
- **Broken Web-Relay and Mobile feature gaps**: Web's `ModelAccess`, `Connectors`, and `Routines` clients opened a second loopback WebSocket carrier when `via === "local"` and fell back to synthetic `404` over Relay because those paths were unregistered in `channel-worker-proto.ts`. Mobile's `protoMobileHandlers` intercepted only Access/Core/Terminals, Inbox, and 2 Notifications paths, leaving `Bots`, `ModelAccess`, `Layout`, `TerminalPreviews`, `Conversations`, and `Files` (`apps/mobile/src/files-channel.ts` still using legacy JSON `createFilesChannelClient`) unwired or broken over Protobuf.
- **Hand-maintained `@sigo/daemon-protocol` boilerplate and scattered error codes**: `packages/daemon-protocol/src/` carried 13 hand-maintained domain re-export barrels plus `proto-types.ts` and 46 hand-written `*_DOMAIN_CODE` constants across `@sigo/daemon-protocol`, `contexts/environment`, and `contexts/terminals`, while `buf.gen.yaml` lacked an exclusion for `proto/sigo/runtime/v1/internal.proto`.
- **TS control-plane drift vs ADR-0081**: `packages/daemon-protocol/src/rpc-server.ts` (used by 19 test/harness files) emitted `StatusCode.OK` or `StatusCode.INTERNAL` when `deadlineMs` expired mid-handler; `rpc-client.ts` defaulted `OpenHeader.traceId` to `""` and threw raw `DOMException("TimeoutError")` on local deadline expiry; `ChannelManager` still sent JSON `/api/channel/ping` (with a dead `{ mobile: true }` body ignored by `sigo-daemon`) and Noise Flight 1 `earlyData` with `operation: "/api/channel/topics/inbox"` + JSON `{ cursor }`; and `tooling/check/channel-interop.mjs` hand-rolled proto3 varints instead of exercising `@sigo/daemon-protocol`.

## Decision

### 1. Remove `/api/*` HTTP Shims and Unify Web & Mobile onto Gated `DaemonRpcSession`

- **Delete the fake-HTTP `/api/*` dispatch layer end to end**:
  - Delete `EnvironmentClient.api` (`ky` fake-HTTP wrapper), `WebChannelAttachment.fetch()`, `serveChannelOperation`'s HTTP request branch, `openProtoRequest` / `openProtoStream` fake-`Stream` adapters (`channel-worker-proto.ts`), `EnvironmentConnection.post()` (`apps/mobile/src/environment/{connection,relay-target}.ts`), `protoMobileHandlers.openProtoRequest` (`apps/mobile/src/environment/relay.ts`), and `ChannelManager.{openRequest, openProtoRequest}` (`contexts/relay/src/channel-manager*.ts`).
  - Delete every `callProto*Route`, `createProtoChannelRequestHandler`, and `openProto*ChannelRequest` string-path translator and JSON/NDJSON re-encoder across all 12 environment-facing contexts (`bots`, `connectors`, `conversations`, `environment`, `files`, `layout`, `model-access`, `notifications`, `routines`, `skills`, `terminals`, and legacy `access/channel-join.ts`).
- **Single gated `DaemonRpcSession` boundary for Web and Mobile**:
  - Standardize both Web (`channel.protoSession()` over SharedWorker `serveProtoStream` `MessagePort`, sharing ADR-0083's `bridgeRendererMuxPort` in Desktop) and Mobile (in-process `ChannelManager.openRawStream()`-backed `Session` on `EnvironmentConnection`) onto a single lifecycle-gated `Session` / `DaemonRpcClient` abstraction.
  - Preserve `ChannelManager` access gating and write safety natively at the `DaemonRpcSession` layer: reject calls immediately on active gate errors (`RemoteAccessRefused` / `AccessRefused`, `LocalOwnerRequired`, `EnvironmentUpdateRequired`, `WebApprovalPending` / `ApprovalPending`), abort/reset in-flight RPC streams on revocation or gate transitions, and preserve `EnvironmentRequestUnsent` semantics for non-idempotent writes via a lightweight `{ type: "sent" }` ack from `serveProtoStream` (and `beforeSend` in Mobile) once the initial request frame reaches the live mux stream.
- **Direct typed `contexts/*/src/client/` RPC facades and full Web-Relay / Mobile parity**:
  - Every environment-facing `contexts/*/src/client/` exports typed Protobuf RPC functions/clients directly over `Session` / `DaemonRpcClient` (following `createProtoFilesChannelClient` and `proto-layout.ts`), with zero `/api/*` paths and zero JSON/Zod round-trips.
  - Refactor `ConversationsClient` (`contexts/conversations/src/client/`) to consume typed `ConversationsService/Channel` bidi RPC directly (deleting `openProtoConversationsTransport`'s JSON double-codec).
  - Migrate `apps/mobile/src/files-channel.ts` onto `createProtoFilesChannelClient` and delete legacy JSON `files-channel-client*.ts` repo-wide.
  - Route `ModelAccessService`, `ConnectorsService`, and `RoutinesService` through `channel.protoSession()` in Web-Local, Web-Relay, and Desktop (deleting the redundant second loopback WebSocket carrier in `apps/web/src/features/bots/{model-access,connectors,routines}-api.ts`, fulfilling ADR-0083). Wire Mobile onto the exact same shared `contexts/*/src/client/` facades for `BotsService`, `LivePreviewService`, `ModelAccessService`, `LayoutService`, `TerminalDirectoryService`, `ConversationsService`, and `FilesService`.
- **Scoped SharedWorker multi-tab topic fan-out (4 live subscriptions only)**:
  - Retain multi-tab subscription fan-out inside Web's SharedWorker (`channel-worker-host.ts` + `ChannelManager`) strictly for the 4 shared live subscriptions (`EnvironmentStreamService/StreamEnvironment`, `InboxService/StreamInbox`, `LayoutService/WatchLayouts`, `TerminalDirectoryService/StreamTerminalPreviews`) so N tabs share one mux stream per ADR-0066.
  - Key topic definitions by canonical Protobuf method descriptor (`method.path` + typed parameters), never `/api/*` path strings, and forward structured values over `MessagePort` without JSON/NDJSON re-encoding.
- **Real HTTP boundaries stay clean**:
  - Cloud API (`apps/server`) and the slimmed Host daemon loopback gateway (`POST /api/local/session`, `GET/POST /api/channel/local`, `GET/HEAD /preview/*`, static SPA assets; with the 10 dead loopback JSON `POST /api/*` routes deleted per ADR-0083) remain standard HTTP/WS.

### 2. Lockstep `.proto` Renames and Sigo-Owned TS Contract Alignment

- **Wire and client lockstep cutover (zero legacy compatibility shims)**:
  - Cut over all TS clients, contexts, Web, Mobile, and the 22 `tooling/tests/proto-backend/` modules to ADR-0081 in lockstep: `sigo.terminals.v1` (`METHOD_TERMINAL_RECORDS = "/sigo.terminals.v1.TerminalService/Records"`), `EnvironmentService/{PrepareRestart,MutateEnvironment,RefreshLink,Ping}`, `PeerEnvironment*` (removing `ComputerService`, `RemoteComputer*`, `ListLocalDevices`), single shared `sigo.terminals.v1.TerminalRef { environment_id, core_id, terminal_id }`, single `EnvironmentCatalog` (removing `ListCatalog` vs `GetCatalog` duplication), `LivePreviewService/{OpenLivePreview,WakeLivePreview}`, `AddDeviceCode` RPCs/messages (`environment_name`, `INBOX_CONTROL_HOLDER_KIND_ENVIRONMENT`), `is_machine_target` / `UNAVAILABLE_REASON_MACHINE_TARGET` / `ProjectedMachineTarget`, `NotificationsService/{ReportHandoffFocus,ReportHandoffPresence}` returning `PermissionDenied / owner_only` (`403`, replacing the legacy `404` disguise and updating `tooling/tests/workbench-contract/cases.ts`), and retiring `invalid_proof` in favor of `Unauthenticated / session_required`.
- **Align Sigo-owned `contexts/*/src/contract` terminology to `GLOSSARY.md`**:
  - Under the zero-debt policy, align Sigo-owned internal TypeScript domain contracts rather than keeping permanent translation layers:
    - `@sigo/access/contract` and enrollment flows: `ChannelTicket` / `redeemMobileTicket` -> `AddDeviceCode` / `redeemAddDeviceCode`.
    - `@sigo/conversations/contract`: `"no_session_for_pid"` / `"invalid_session_file"` / `"session_ended"` -> `"no_conversation_for_pid"` / `"invalid_transcript_file"` / `"conversation_ended"`.
    - `@sigo/terminals/contract`: `TerminalReference.address` -> `TerminalReference.terminalId`, and `AGENT_STATES` / `AgentState` -> `"needs_you" | "in_progress" | "done" | "idle" | "error"`. Offline snapshot caches bump schema version and rebuild cleanly on upgrade.
  - **External protocol boundary**: Only third-party wire formats outside Sigo's authority retain their native field names at the single serialization edge: `herdr-app` shared layout JSON (`address`) and `herdr-core` OSC 7501 status words (`working`, `blocked`).

### 3. `@sigo/daemon-protocol` Codegen Cleanup, `domain_codes.json`, and `proto:breaking` Gate

- **Eliminate hand-maintained re-exports and error constants**:
  - Add `inputs: [{ directory: proto, exclude_paths: [proto/sigo/runtime/v1/internal.proto] }]` to `buf.gen.yaml` so internal runtime RPCs never enter TS codegen or collide in `src/gen/index.ts`.
  - Extend `packages/daemon-protocol/scripts/generate.mjs` (`pnpm proto:gen`) to generate `packages/daemon-protocol/src/gen/domain-codes.ts` (`DOMAIN_CODES` and `type DomainCode`) from `proto/sigo/rpc/v1/domain_codes.json`, and include `proto/sigo/rpc/v1/domain_codes.json` in `turbo.json` `//#proto:gen` inputs.
  - Delete all 13 hand-maintained domain barrel files (`src/{bots,bot-snapshots,connectors,conversations,files,inbox,layout,model-access,notifications,remote-computer,skills,terminal-directory,worktree}.ts`), `src/proto-types.ts`, and all 46 scattered hand-written `*_DOMAIN_CODE` constants. `packages/daemon-protocol/src/index.ts` re-exports `./gen/index.ts` and `./gen/domain-codes.ts` directly alongside codec/framing/error/RPC runtime exports; consumers alias collisions locally where needed.
  - Keep `packages/daemon-protocol/src/gen/` gitignored (deterministically regenerated by Turbo/CI), and enforce `domain_codes.json <-> crates/sigo-types/src/error/codes.rs` synchronization via CI drift check (or `sigo-types/build.rs` generation into `OUT_DIR`).
- **Auditable one-shot `pnpm proto:breaking` cutover window** (_replaced by [ADR-0108](./0108-one-answer-to-compatibility.md)_):
  - Keep `tooling/check/proto-breaking.mjs` (`buf breaking --against origin/main`) fail-closed in `pnpm check` and PR CI by default.
  - Permit the single atomic ADR-0081 breaking cutover PR to pass via an explicit, audited ADR-0081 marker (`SIGO_PROTO_BREAKING_ALLOW_ADR=0081` or single-PR waiver) that is removed immediately once the cutover lands on `main`.

### 4. TS Control-Plane Parity and Real Cross-Language Interop

- **Hard deadline cancellation in `packages/daemon-protocol/src/rpc-server.ts`**:
  - Race handler execution against `AbortSignal.timeout(deadlineMs)` (mirroring ADR-0081's Rust `tokio::select!`): on expiry, abort `ctx.signal`, suppress subsequent message frames, and deterministically send `Trailer(StatusCode.DEADLINE_EXCEEDED)` (never `OK` or `INTERNAL`).
- **Default `trace_id` and structured deadline errors in `packages/daemon-protocol/src/rpc-client.ts`**:
  - Generate a compact 16-hex random correlation ID (via `crypto.getRandomValues`, compatible across Browser, Node, and Hermes) whenever `options?.traceId` is omitted or empty, populating `OpenHeader.traceId`.
  - Throw `new DaemonRpcError(StatusCode.DEADLINE_EXCEEDED, "", ...)` on local `deadlineMs` timeout while preserving the caller's abort reason on explicit `options.signal.abort()`.
- **Retire `/api/channel/ping` -> `EnvironmentService/Ping`**:
  - Switch `ChannelManager.heartbeat` and Mobile's `verifyRestored` / `relay-connect` / `relay-target` from JSON `/api/channel/ping` (dropping dead `{ mobile: true }`) to typed unary `EnvironmentService/Ping`, removing `CHANNEL_PING_PATH` and dead JSON channel-stream route code.
- **Pure Protobuf Noise NK `earlyData` (`InboxService/StreamInbox`)**:
  - Switch Noise Flight 1 `earlyData` in `contexts/relay/src/channel-manager.ts` and `crates/sigo-daemon/src/relay_responder.rs` to canonical `operation = "/sigo.terminals.v1.InboxService/StreamInbox"` and `payload = encodeProto(StreamInboxRequestSchema, ...)`, deleting `serde_json` `EarlyInboxPayload`, `/api/channel/topics/inbox`, and `/api/inbox/stream` aliases everywhere and regenerating `packages/golden-vectors/vectors/secure-channel/handshake.json` + `packages/secure-channel/test/golden/` in lockstep.
- **Real `@sigo/daemon-protocol` interop in `tooling/check/channel-interop.mjs`**:
  - Delete hand-rolled proto3 varint encoders/decoders in `channel-interop.mjs`, import real `@sigo/daemon-protocol` (`createDaemonRpcClient` / `createDaemonRpcServer`) against Rust `sigo-rpc` (`interop_peer`), and add bidirectional assertions for `deadlineMs -> DEADLINE_EXCEEDED` and `OpenHeader.trace_id` propagation.

### 5. Two-Phase Implementation Sequencing and Cross-Platform Verification Matrix

Execute the cutover in two clean phases during `/to-spec` -> `/to-tickets`:

1. **Phase A -- Non-Breaking Transport & Shim Removal (incremental green PRs on current `proto/`)**:
   - Upgrade `@sigo/daemon-protocol` (`rpc-server.ts` hard deadline, `rpc-client.ts` `DEADLINE_EXCEEDED` + default `traceId`, delete 13 manual domain barrels + `proto-types.ts`, upgrade `channel-interop.mjs` to real `@sigo/daemon-protocol`).
   - Introduce gated `DaemonRpcSession` on Web and Mobile, move the 4 SharedWorker topics off `/api/*` strings and JSON framing, convert `ConversationsClient` and Mobile `files-channel.ts` to direct Protobuf RPC, and migrate all 12 `contexts/*/src/client/` + Web + Mobile off `/api/*` shims (closing Web-Relay and Mobile gaps).
2. **Phase B -- Single Atomic Lockstep `.proto` Cutover (ADR-0081 + ADR-0083 + ADR-0084)**:
   - Apply ADR-0081 `.proto` consolidation, `domain_codes.json`, `buf.gen.yaml` `internal.proto` exclusion, `EnvironmentService/Ping`, Protobuf `earlyData`, Sigo TS contract terminology alignment, and auth error standardization across Rust, `@sigo/daemon-protocol`, `contexts/*`, Web, Mobile, `packages/golden-vectors`, and all 22 `tooling/tests/proto-backend/` modules in one compiler-guided lockstep cutover.
   - Delete the 10 dead loopback HTTP POST routes in `loopback.rs` and immediately restore strict `pnpm proto:breaking` after merge.

**Mandatory Verification Gates**:

- **CI static & unit gates**: `pnpm proto:gen`, `domain_codes.json` Rust/TS sync check, `pnpm proto:lint`, `pnpm proto:breaking` (post-cutover), `pnpm check` (full TS typecheck, Web 315 / Mobile 161 / Desktop 42 / Contexts 178 unit suites plus new proto contract unit tests for `layout`, `notifications`, `skills`, and Mobile `bots`/`layout`/`files`/`conversations`, `@sigo/mobile bundle:check`, Rust `cargo nextest`, and real-`@sigo/daemon-protocol` `channel-interop.mjs`), plus a static regression guard rejecting `callProto*Route`, `openProtoRequest`, `/api/channel/ping`, `/api/channel/topics/inbox`, `/api/inbox/stream`, `sigo.terminal.v1`, `RemoteComputerService`, `ComputerService`, and hand-written `*_DOMAIN_CODE` constants.
- **Web E2E & live isolated-core verification**: Playwright suites (`proto-daemon-smoke`, `workbench-contract`, `environment-protocol`, `cli-api`, `add-device`, `bootstrap-grant`, `desktop-handoff`, `bot-live-preview-relay`, `rust-connectors`, `rust-runtime-host`) plus `verify-web` against a real isolated `herdr-core` (local loopback WS + Relay Noise NK).
- **Mobile verification**: PR CI enforces Mobile Vitest contract suites and Metro `bundle:check`; pre-ship acceptance runs `verify-mobile` on iOS Simulator against a real isolated `herdr-core` + Relay verifying `EnvironmentService/Ping`, Noise `earlyData` `InboxService/StreamInbox`, terminal observe/take-control/CJK, `FilesService`, `LayoutService`, `ConversationsService`, and `BotsService`.

## Considered Options

- **Keep `ChannelManager.openProtoRequest` and `/api/*` HTTP-path shims, only updating proto symbols**: Rejected because it preserves double JSON/NDJSON serialization overhead, keeps string-path routing drift that already broke Web-Relay (`models`/`connectors`/`routines`) and Mobile (`bots`/`models`/`layout`/`files`/`conversations`), and violates the zero-debt mandate.
- **Move all RPC calls into SharedWorker without `protoSession()` or remove SharedWorker topic fan-out completely**: Rejected because routing every unary RPC through Worker-side domain decoders forces monolithic worker bundles (causing current drift), while removing SharedWorker fan-out for the 4 shared live topics (`EnvironmentStream`, `Inbox`, `Layout`, `TerminalPreviews`) would duplicate N live streams across N browser tabs in violation of ADR-0066.
- **Isolate ADR-0081 terminology renames (`AddDeviceCode`, `terminalId`, `AgentState`, `Conversations`) inside `proto-*` mappers without updating `contexts/*/src/contract`**: Rejected because keeping permanent dual vocabularies between Rust/Protobuf and TypeScript contracts creates recurring translation bugs and violates `GLOSSARY.md` consistency; only external third-party wire formats (`herdr-app` JSON `address`, `herdr-core` OSC words) remain mapped at the edge.
- **Commit `packages/daemon-protocol/src/gen/` to git for drift checking**: Rejected because generated TS files exceed 6,600+ lines across 24 files, create noisy PR diffs, and are already deterministically rebuilt by Turbo (`//#proto:gen`) and CI; drift checks apply only to committed Rust/contract artifacts synced from `domain_codes.json`.
- **Combine `/api/*` shim removal and breaking `.proto` renames into one big-bang PR**: Rejected because decoupling non-breaking shim removal (Phase A) from the atomic `.proto` rename cutover (Phase B) lets Phase A land incrementally with green CI and shrinks Phase B to a clean compiler-guided swap.

## Consequences

- Web, Desktop renderer, and Mobile converge onto one shared typed `contexts/*/src/client/` Protobuf RPC stack over gated `DaemonRpcSession`, eliminating thousands of lines of fake-HTTP `/api/*` translation and double-JSON codecs while closing all existing Web-Relay and Mobile feature gaps.
- `@sigo/daemon-protocol` becomes fully auto-generated from `proto/` and `domain_codes.json` with zero hand-maintained domain barrels or error-code constants, verified end to end against Rust `sigo-rpc` by `channel-interop.mjs`.
- `GLOSSARY.md` requires no changes because all aligned concepts (`Environment`, `Add-device code`, `Terminal ID`, `Machine target`, `Agent state`, `Conversation`, `Transcript`, `Inbox`, `Live preview`, `Offline snapshot`) are already canonical there.
