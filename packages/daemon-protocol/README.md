# `@sigo/daemon-protocol`

Generated Protobuf messages, service descriptors, and generic mux RPC framing for the Sigo Host daemon control plane ([ADR-0072](../../docs/adr/0072-rust-host-daemon-and-sigo-cli.md)).

## Protobuf Layout and Commands

Proto definitions live under `proto/sigo/<context>/v1/` and are managed by `buf` (`buf.yaml`, `buf.gen.yaml`):

- `pnpm proto:gen` — generates `protobuf-es` v2 TypeScript files into `packages/daemon-protocol/src/gen/` (gitignored; never committed) and emits the typed schema index that maps `[jstype = JS_NUMBER]` 64-bit integer fields to `number`.
- `pnpm proto:lint` — runs `buf lint` (`STANDARD` rules).
- `pnpm proto:breaking` — runs `buf breaking` against the last stable Desktop release. A break passes only when the Environment protocol version was raised since that release (ADR-0108).

## Package Entrypoint

`src/index.ts` re-exports the generated index (`src/gen/index.ts`) together with the codec, framing, error, and RPC runtime exports. Do not add hand-written domain re-export files. Generated names carry no prefix, so consumers alias collisions in their own import, for example `import { type BotSummary as ProtoBotSummary } from "@sigo/daemon-protocol"`.

## Wire Framing Over `@sigo/secure-channel` Mux

Each RPC call runs on one mux `Stream` (client calls use odd stream IDs; server-initiated early-data streams use even stream IDs):

1. `OPEN.metadata` carries a protobuf-encoded `sigo.rpc.v1.OpenHeader` (`method`, `deadline_ms`, `trace_id`).
2. Client requests are sent as raw protobuf payloads on `DATA` frames followed by mux `CLOSE` (half-close).
3. Server responses are prefixed with a 1-byte frame tag:
   - `0x00` + protobuf response message payload (0..N messages)
   - `0x01` + protobuf `sigo.rpc.v1.Trailer` payload (final frame before mux `CLOSE`)
4. Aborting a call via `AbortSignal` sends mux `RESET`, cancelling the server handler.

## 64-Bit Integer Policy (`[jstype = JS_NUMBER]`)

Fields annotated with `[jstype = JS_NUMBER]` (for example `OpenHeader.deadline_ms`, `DaemonDescriptor.pid`, `DaemonDescriptor.started_at_ms`) stay standard 64-bit integers on the wire (idiomatic `i64`/`u64` in Rust `prost`) while encoding and decoding directly to JavaScript `number` without allocating `BigInt` objects on Hermes. Values outside `Number.isSafeInteger` fail closed with `RangeError`.

## Deadlines and Correlation

- `deadlineMs` is enforced on both ends. The server races the handler against it: on expiry it aborts `ctx.signal`, drops later message frames, and sends `Trailer(StatusCode.DEADLINE_EXCEEDED)`. A message already being written finishes first.
- The client resets the stream and throws `DaemonRpcError` with `StatusCode.DEADLINE_EXCEEDED` when its own timer expires. An explicit `signal.abort(reason)` rejects with the caller's `reason`.
- The client fills `OpenHeader.trace_id` with a random 16-hex correlation ID when `traceId` is omitted or empty.

## Client & Test Transport

Web, Desktop, Mobile, and Node test helpers communicate with the Rust Host daemon exclusively through this Protobuf protocol over `@sigo/secure-channel` (see [docs/agents/proto-test-helpers.md](../../docs/agents/proto-test-helpers.md)).

### Gated session

Context clients take a `DaemonRpcClient` from a `DaemonRpcSession` ([ADR-0084](../../docs/adr/0084-web-mobile-contexts-protobuf-contract-cutover.md)). Each platform builds the session with `createDaemonRpcSession`:

- `open(options, signal)` opens one raw mux stream and may wait for the channel. Its `send()` must settle only after the live stream receives the frame.
- `gate` reports the access error that blocks calls now. A blocked session rejects calls before opening a stream, and a gate change resets open streams with the gate error.
- `isGateError(error)` marks errors that `open` throws for the same reasons. They reach the caller unchanged.
- `signal` closes the session with the attachment or access scope.

`session.rpc` rejects a call with `EnvironmentRequestUnsent` when it fails before its first request frame is sent, so the write is safe to repeat. RPC errors and failures after that frame pass through unchanged. Unary calls have a 45-second default deadline.

`session.guardedRpc(beforeSend)` is the same client for a write that must still be wanted when it leaves. `beforeSend` runs right before the first request frame; throw a subclass of `EnvironmentRequestUnsent` to cancel the call and tell the caller why.

Tests above a context client use `createFakeRpcClient` from `@sigo/daemon-protocol/testing`.
