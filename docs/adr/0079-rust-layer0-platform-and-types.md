---
status: accepted (unsafe quarantine amended by ADR-0087)
---

# Rust Layer 0 Foundation: sigo-platform unsafe Quarantine and sigo-types Primitives

> Amended by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): the production `unsafe` quarantine expands to include `crates/sigo-vt-sys` (raw FFI to `libghostty-vt`) and `apps/desktop/ext/sigo-native`'s AppKit modules (pane surface, text input view, web surface). Every other Desktop client and machine crate enforces `#![forbid(unsafe_code)]`.

Date: 2026-12-16. Decided in `SIGO-960` as part of the Rust workspace refactoring map (`SIGO-957`); extends [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md).

After the initial Rust rewrite (`SIGO-818`), 207 `unsafe` tokens across 40 files were scattered across five crates (`sigo-daemon`, `sigo`, `sigo-runtime`, `sigo-store`, and `herdr-client`), with no `#![forbid(unsafe_code)]` enforcement. At the same time, domain identifiers were raw `String`s with 13 duplicated validators, secrets lacked `zeroize` and leaked through derived `Debug`, wall-clock helpers were duplicated 44 times with inconsistent integer types, and 148 `Result<_, String>` returns bypassed structured error mapping.

## Decision

Establish a strict two-crate Layer 0 foundation at the bottom of the Cargo workspace DAG:

```text
Layer 0a: crates/sigo-types    (pure domain primitives; #![forbid(unsafe_code)])
               ^
Layer 0b: crates/sigo-platform (OS/FFI unsafe quarantine; zero business/SQLite deps)
               ^
Layer 1+: all domain, protocol, runtime, daemon, CLI, machine, and Desktop client crates
          (#![forbid(unsafe_code)], except ADR-0087 quarantines: crates/sigo-vt-sys and
          apps/desktop/ext/sigo-native AppKit modules)
```

### 1. Unsafe Quarantine (`crates/sigo-platform`; extended by ADR-0087)

- Every OS/FFI `unsafe` block in daemon, runtime, and CLI production code moves into `crates/sigo-platform`, including filesystem watching, OS keychain access, Unix socket peer credentials and process inspection, FD inheritance and `SCM_RIGHTS` handoff, raw TTY guards, network interface snapshots, local timezone bounds, host identity (`getpwuid_r` replacing non-thread-safe `getpwuid`, `geteuid`, `getuid`, `gethostname`), and process/process-group signaling.
- Per [ADR-0087](./0087-native-desktop-workbench-on-nsh.md) (section 3), Desktop adds two scoped quarantines for native VT FFI and macOS AppKit bridging: `crates/sigo-vt-sys` (raw `libghostty-vt` FFI) and `apps/desktop/ext/sigo-native`'s AppKit modules (pane surface, text input view, web surface), subject to `deny(clippy::undocumented_unsafe_blocks)` and `deny(unsafe_op_in_unsafe_fn)`.
- Every other workspace crate declares `#![forbid(unsafe_code)]` at crate root (`lib.rs` / `main.rs`). The sole remaining binary-root exception is `crates/sigo/src/main.rs` for Linux musl `#[global_allocator]` (`mimalloc`) and `mi_option_set`, because Rust requires `#[global_allocator]` in the root binary crate; `crates/sigo/src/lib.rs` still enforces `#![forbid(unsafe_code)]`.
- `sigo-platform` enables `#![deny(clippy::undocumented_unsafe_blocks)]` and `#![deny(unsafe_op_in_unsafe_fn)]`. Integration tests reuse `sigo-platform` safe wrappers instead of calling `libc::kill` or `from_raw_fd` directly, and replace `std::env::set_var` with explicit configuration injection.
- `sigo-platform` uses `default = []` Cargo features so leaf crates (`sigo-store`, `herdr-client`) only compile zero-weight POSIX primitives (`host`, `process`, `fd`) without pulling in `secret-service` (`zbus` + Tokio). Heavy subsystems live behind opt-in features: `keychain`, `fs-watch`, `peer-auth`, `service`, `net`, `handoff`, `tty`, and `local-time`.
- Only stateful, externally mockable OS boundaries expose traits (`KeychainBackend`, `FsWatcherBackend`, `PeerAuth`, `OsServiceManager`, `NetworkMonitor`, with fakes under `test-support`); stateless or resource-guard primitives (`InheritableFd`, `RawTerminalGuard`, `host`, `process`, `handoff`, `local-time`) expose plain safe functions and RAII guards.
- `OsServiceManager` owns only OS unit control (`launchd` / `systemd --user` / `codesign` / `loginctl`); Sigo's SQLite registration lock, startup health checks, and legacy unit cleanup remain in `sigo-daemon` so `sigo-platform` stays free of `sigo-store`.
- Public traits avoid leaking `RawFd` or `libc` types so future Windows backends remain viable.

### 2. Zero-Linkage Cold-Start Guarantee

- `sigo-platform` must never statically link Apple frameworks (`CoreFoundation`, `Security`, `CoreServices`, `SystemConfiguration`, `Foundation`, `CFNetwork`).
- macOS Keychain and FSEvents keep `OnceLock`-cached lazy `dlopen`, Linux file watching keeps pure `libc::inotify` + `pipe2` + `poll`, and network snapshots keep `getifaddrs`/`freeifaddrs`. This preserves ADR-0072's `<= 5 ms` CLI cold-start and `<= 16 MiB` stripped binary budgets and is enforced by PR CI `otool -L` allowlist (macOS) and `readelf` static checks (Linux musl).

### 3. Pure Domain Primitives (`crates/sigo-types`)

- `sigo-types` is an absolute leaf crate with zero I/O, zero async runtime, zero SQLite, and zero Protobuf dependencies (only `thiserror`, `zeroize`, and optional `serde` / `test-support` features).
- **Admission rule**: only primitives that cross at least two workspace crates (or cross-cutting safety/testability primitives) belong here. Single-crate IDs (`ClaudeSessionId`, `LivePreviewSessionId`, `ReceiptId`) and domain aggregates remain in their owning crates.
- **Validated newtype IDs (`sigo_types::id`)**: parse-once `String`-backed newtypes implementing `TryFrom<String>`, `FromStr`, `into_inner()`, and `Borrow<str>`, starting with `EnvironmentId`, `DeviceId`, `AccountId`, `CoreId`, `WorkspaceId`, `SpaceId`, `TabId`, `PaneId`, `TerminalId` (aligned with `GLOSSARY.md`), `TerminalRef { core_id, terminal_id }`, `BotId`, `TaskId`, `ProjectId`, `RoutineId`, `ConnectionId`, `SkillId`, `TurnId`, and `DocumentId`.
- **Secrets (`sigo_types::secret`)**: `SecretString`, `SecretBytes`, and `SecretKey32` wrapping `zeroize::Zeroizing<...>`. They zeroize on drop, always render `[REDACTED]` in `Debug`/`Display`, omit `Serialize` and `PartialEq`, and require explicit `.expose_secret()` calls.
- **Clock and time (`sigo_types::time`)**: `UnixMs(i64)` unifying wall-clock timestamps across SQLite/Protobuf/JS, `Clock: Send + Sync` with `SystemClock` and lock-free `FakeClock` (`test-support`), and a single zero-dependency UTC RFC3339 parser/formatter. Monotonic intervals continue using `std::time::Instant` / `tokio::time::Instant`.
- **Layered error contract (`sigo_types::error`)**: an exhaustively matchable 12-variant `ErrorKind` matching every non-`Ok` variant of `sigo.rpc.v1.StatusCode`, plus structured `DomainError { kind, code, message, details }` and `IntoDomainError`. Each domain crate keeps its own narrow `thiserror` enum internally and projects to `DomainError` at boundaries; RPC (`Trailer`), loopback HTTP, and CLI each maintain a single mapping from `DomainError`. Production `src/` code forbids untyped `Result<_, String>`.

## Considered Options

- **General-purpose OS crates (`notify`, `security-framework`, `system-configuration`)**: rejected because they statically link Apple frameworks on macOS (+3.3 ms CLI cold start, breaking ADR-0072's `<= 5 ms` budget) and increase binary size.
- **Single global `DomainError` enum across all contexts**: rejected because adding any domain-specific error variant would force workspace-wide recompilation and tightly couple unrelated bounded contexts.
- **No shared error type in `sigo-types` (direct `From<E> for Trailer`)**: rejected because it couples pure domain crates to RPC transport types and forces duplicated HTTP/CLI error mapping logic.
- **Wrapping every OS helper in a trait**: rejected because stateless helpers (`current_euid`, `RawTerminalGuard`, `InheritableFd`) do not need test mocking and traits would add boilerplate and monomorphization cost without benefit.

## Consequences

- Downstream Harness/Clippy governance (`SIGO-961`) enforces `#![forbid(unsafe_code)]`, `undocumented_unsafe_blocks = "deny"`, and no production `Result<_, String>`.
- Protocol alignment (`SIGO-962`) adopts `DomainError -> Trailer` in `sigo-rpc`, deduplicates `DOMAIN_CODE_*`, and aligns `TerminalId` naming.
- Crate DAG design (`SIGO-964`) builds strictly on top of `sigo-types` (Layer 0a) and `sigo-platform` (Layer 0b).
