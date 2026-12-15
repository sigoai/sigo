# Protobuf Daemon Test Helpers (`SIGO-829`)

The 11 `Helper`-class Playwright specs in [docs/rust-rewrite-parity.md](../rust-rewrite-parity.md) drive the Host daemon through shared Node protocol helpers (`environment-client.ts`, `records-channel.ts`, `files-channel.ts`, `conversations-channel.ts`, and `local-environment.ts`).

During the expand-and-contract migration ([ADR-0072](../adr/0072-rust-host-daemon-and-sigo-cli.md)), these helpers expose an unchanged public API backed by a protocol switch so existing specs remain identical while capability slices move onto the generated `@sigo/daemon-protocol` client and the Rust `sigo` executable.

## Protocol Switch and Running Against Rust

| Variable                    | Values             | Default                  | Meaning                                                                                                    |
| --------------------------- | ------------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `SIGO_TEST_DAEMON_PROTOCOL` | `orpc` \| `proto`  | `orpc`                   | Selects the test-helper backend explicitly.                                                                |
| `VITE_SIGO_DAEMON_PROTOCOL` | `orpc` \| `proto`  | `orpc`                   | Client build switch; test helpers automatically inherit `proto` when `SIGO_TEST_DAEMON_PROTOCOL` is unset. |
| `SIGO_TEST_CLI`             | path to executable | `apps/cli/dist-bin/sigo` | Overrides the `sigo` executable launched by `runHostDaemon` / `runSigo`.                                   |
| `SIGO_TEST_HC`              | path to `hc`       | unset                    | Enables isolated real `herdr-core` PTY verification.                                                       |

### Run the Rust Proto Smoke Spec

```sh
cargo build --release --locked -p sigo
SIGO_TEST_DAEMON_PROTOCOL=proto \
SIGO_TEST_CLI="$PWD/target/release/sigo" \
SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/proto-daemon-smoke.spec.ts
```

### Run the Rust Host Daemon Memory Benchmark

Standalone CLI harness (ADR-0072 budgets: idle `<= 20 MiB`, idle terminal `<= 400 KiB`, sustained terminal `<= 640 KiB`, peak `<= 60 MiB`; macOS `vmmap -summary` physical footprint / Linux `/proc/<pid>/smaps_rollup` PSS):

```sh
node --conditions=@sigo/source tooling/check/measure-daemon-memory.mjs \
  target/release/sigo --hc "$(command -v hc)"
```

Playwright `@perf` spec against the Rust binary:

```sh
SIGO_TEST_PERF=1 \
SIGO_TEST_DAEMON_PROTOCOL=proto \
SIGO_TEST_CLI="$PWD/target/release/sigo" \
SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/host-daemon-memory-benchmark.spec.ts
```

## Browser Lane (`SIGO-830`)

The **Browser lane** runs Playwright `Browser`-class specs in Chromium using a `VITE_SIGO_DAEMON_PROTOCOL=proto` Web build served directly by the compiled Rust `sigo` executable over its `127.0.0.1` loopback gateway and `/api/channel/local` WebSocket mux.

### Build and Run the Browser Lane

1. Build the release Rust binary and the proto-enabled Web bundle:

```sh
cargo build --release --locked -p sigo
VITE_SIGO_DAEMON_PROTOCOL=proto VITE_SIGO_TEST_HOOKS=1 pnpm --filter @sigo/web build
```

2. Run Browser lane specs against the Rust executable (add `SIGO_TEST_HC="$(command -v hc)"` for isolated real `herdr-core` verification):

```sh
SIGO_TEST_DAEMON_PROTOCOL=proto \
SIGO_TEST_CLI="$PWD/target/release/sigo" \
SIGO_WEB_ASSETS="$PWD/apps/web/dist" \
SIGO_TEST_HC="$(command -v hc)" \
  pnpm exec playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/loopback-gateway.spec.ts \
  tooling/tests/environment-protocol.spec.ts \
  tooling/tests/local-workbench.spec.ts \
  tooling/tests/sigo-cli.spec.ts \
  tooling/tests/workbench-contract.spec.ts
```

3. Restore the default `orpc` Web build before running non-proto suites:

```sh
pnpm --filter @sigo/web build
```

> Note: When running `workbench-contract.spec.ts` in proto mode (`SIGO_TEST_DAEMON_PROTOCOL=proto`), `tooling/tests/workbench-contract/loopback.ts` drives the Rust binary over loopback and explicitly annotates non-gateway cases owned by subsequent Stage 6/7 slices (`layout`, `inbox`, `access`, `core-choice`, `handoff`) as `deviations`.

## Convention: How Capability Slice Tickets Extend the Proto Backend

Future Stage 6/7 slice tickets (for example `SIGO-830` Local owner loopback, `SIGO-832` Relay/Noise NK, `SIGO-836` Bots CRUD/Materials) MUST follow this convention so existing `Helper` specs run against Rust with zero spec edits:

1. **Keep helper signatures unchanged.** Never change the exported signatures of `tooling/tests/environment-client.ts`, `records-channel.ts`, `files-channel.ts`, `conversations-channel.ts`, or `local-environment.ts` when adding a slice.
2. **Place slice adapters in `tooling/tests/proto-backend/<slice>.ts`.** Keep each capability slice in its own file (for example `local-owner.ts`, `bots.ts`, `relay.ts`, `files.ts`, `conversations.ts`) to avoid cross-slice merge conflicts.
3. **Call generated `@sigo/daemon-protocol` descriptors over `@sigo/secure-channel`.** Reuse `connectProtoLocalDaemon(stateDirectory).rpc` (Unix socket mux) or the Noise NK / loopback `Session` with `createDaemonRpcClient(session)`. Never hand-roll a second framing layer.
4. **Register handlers on `defaultProtoBackendRegistry`.**
   - Local owner routes (`localOwnerFetch(path, body)`): call `defaultProtoBackendRegistry.registerLocalOwnerRoute(path, handler)` and return a Web `Response` matching the contract shape expected by existing specs.
   - Trusted device RPCs (`environmentRequest` / `environmentStream`): call `defaultProtoBackendRegistry.registerDeviceRequestHandler(path, handler)` or `registerDeviceStreamHandler(path, handler)`.
   - Stream channels (`Files` / `Conversations`): call `defaultProtoBackendRegistry.setFilesChannelOpeners(...)` or `setConversationsChannelOpeners(...)`.
5. **Fail closed on unported paths.** Any path not yet registered throws `ProtoBackendNotImplementedError`; never silently fall back to oRPC when `isProtoTestBackend()` is true.
6. **Add a slice test and verify both modes.**
   - Default mode (`SIGO_TEST_DAEMON_PROTOCOL` unset): existing `orpc` specs stay green.
   - Proto mode (`SIGO_TEST_DAEMON_PROTOCOL=proto SIGO_TEST_CLI=target/release/sigo`): newly enabled `Helper` specs pass against the Rust binary.

## Spec-Import Boundary Guard

`sigo/boundaries` (`tooling/boundaries.mjs`) blocks `tooling/tests/*.spec.ts` from importing Host daemon modules (`apps/host-daemon/**`, `@sigo/host-daemon*`) or context server modules (`contexts/*/src/server*`, `@sigo/*/server`, `#test-fixtures/access-server`).

- Existing pre-cutover specs are listed in the shrink-only `SPEC_SERVER_IMPORT_ALLOWLIST` in `tooling/boundaries.mjs`.
- New specs are rejected immediately by `pnpm lint`.
- `tooling/tests/boundaries.test.mjs` enforces that every allowlisted spec still carries a forbidden import: as soon as a slice ticket removes the last server import from an allowlisted spec, remove that spec from `SPEC_SERVER_IMPORT_ALLOWLIST` in the same commit.
