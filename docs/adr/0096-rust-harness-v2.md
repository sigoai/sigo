---
status: accepted
---

# Rust Harness v2: Locked Desktop Dependencies, Native Guard Mechanisms, and a Strict Lint Set

Date: 2026-12-21. Decided in `SIGO-1165` (recorded by `SIGO-1166`). Supersedes sections 2 to 4 of [ADR-0080](./0080-rust-workspace-governance-and-harness.md). Revises [ADR-0087](./0087-native-desktop-workbench-on-nsh.md) (unsafe quarantine mechanism, thread rule, machine crate constraints, `sigo-native` declaration) and the guard mechanism of [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md) section 5. Decided against the principles of [ADR-0091](./0091-engineering-principles.md); each item below names the principle that decides it.

An audit of `main` on 2026-12-21 (`rustc 1.99.1`, lint counts measured on macOS, production code only) found that the Rust gate from ADR-0080 is strict for the root workspace on Linux but leaves contract gaps and relies on hand-written rules:

- **Desktop dependencies are neither locked nor audited.** NSH generates a Cargo workspace for Desktop (`rust-describe` for `check`/`build`/`package`, `rust` for `run`/`dev`/`test`), each with a gitignored `Cargo.lock`. NSH 0.10.1 never passes `--locked` to cargo and seeds a lock from the root lock only when no lock exists and `nsh.json` declares the crate under `"rust"`; Sigo declares `sigo-native` under `"dependencies"`. Every machine therefore resolves the newest versions on its first build. The measured drift was 21 crate versions (`libc`, `tokio`, `hyper-rustls`, `cc` and others) and 738 versus 486 packages. Neither `cargo deny` nor `--locked` reaches that lock, so `Sigo.app` is not reproducible and its dependencies are not audited.
- **macOS-only code never runs clippy in CI.** The `rust` job runs on Ubuntu only, while `cfg(target_os = "macos")` appears 182 times in 11 crates, including the AppKit modules of `sigo-native` and `sigo-platform`, where `unsafe` concentrates.
- **Version pins are scattered.** The toolchain version is written in 4 places and the NSH version in 4 places, one of them an open range in `nsh.json`. CI installs the NSH CLI from a mutable git tag, which contradicts the fixed-`rev` rule for git sources in `deny.toml`.
- **ADR-0087 promised mechanisms that do not exist.** Machine crates were to be `#![no_std]` where dependencies allow, with clippy `disallowed_methods` banning clocks, threads, `std::fs` and `std::net`. Neither exists; a JS script only checks the dependency tree for I/O crates.
- **Rules are enforced by regular expressions.** `unsafe` quarantine, the ban on detached `tokio::spawn`, the thread ban and NSH isolation live in a 1459-line JS script that scans Rust with regular expressions and parses TOML by hand. It misses `use tokio::spawn; spawn(..)`; the compiler, clippy and `cargo-deny` already do this precisely.
- **Lints miss real failure modes.** Production code has 545 possibly truncating or sign-changing casts, 789 possibly out-of-bounds index or slice expressions (55 of them in `sigo-channel` on untrusted network bytes; release uses `panic = "abort"`, so one out-of-bounds access exits the Host daemon), 1275 `unreachable_pub` hits that hide cross-crate dead code, 79 structs that encode state as several `bool` fields, and about 15 rustdoc warnings, 6 of them broken links. `unwrap_or_else(|| unreachable!())` bypasses `unwrap_used`, and release has no `overflow-checks`, so an oversized length field wraps silently.

## Decision

### 1. Reproducible Desktop dependencies (P4)

- **One committed Desktop lock.** `apps/desktop` commits the complete lock of the NSH-generated workspace (root dependencies plus the NSH host crates). The NSH wrapper script copies it into every generated workspace (`rust`, `rust-describe`, and the automation app's generated directory) before each NSH command and compares it afterwards. In CI a difference fails the command; locally the wrapper writes the result back and tells the maintainer to commit it.
- **Why this works.** NSH 0.10.1 keeps an existing lock and only lets cargo resolve incrementally on top of it. This was confirmed in the `nsh-cli` 0.10.1 source (`seed_lock` runs only when no lock exists and the crate is declared under `"rust"`; cargo is never invoked with `--locked`; `CARGO_*` variables and `.cargo/config.toml` are inherited) and by experiment: seeding from the root lock and running `nsh check` cut the drift from 21 crates to 7, all of them the wasm-bindgen family NSH pins.
- **Zero-allowlist version alignment.** The root lock moves the wasm-bindgen family (`wasm-bindgen` and its macro crates, `js-sys`, `web-sys`, `wasm-bindgen-futures`) to NSH's `=0.2.129` line. These compile only for `wasm32`, so no native binary changes. The xtask (section 4) checks that every crate present in both locks has the same version, with no allowlist.
- **`sigo-native` is declared under `"rust"`** in `nsh.json`, because it carries `#[native_module("sigo-native")]` at its crate root and is the app's own Rust component in NSH's model; this also turns on NSH's lock seeding. It is accepted only after `nsh check`, `package:automation` and the desktop-native smoke spec pass. If verification shows different behavior, `sigo-native` stays under `"dependencies"` and this ADR records why. ADR-0087's "nshm composition root" wording follows whichever declaration ships.
- **One audit policy for both workspaces.** `deny.toml` sets `[graph] targets` to the shipped targets (`x86_64` and `aarch64` `unknown-linux-musl` and `apple-darwin`) plus the CI test host `x86_64-unknown-linux-gnu`. NSH's host crates for iOS, Android, Windows and web stop producing false positives, and the Windows `skip` entries are deleted. The desktop CI job runs `cargo deny check` against the generated workspace with the same policy.
- **Rejected alternatives.** A `CARGO` wrapper that forces `--locked` fights NSH's own cargo invocation and breaks when NSH legitimately adds a host crate. Relying on NSH's seeding alone leaves the lock uncommitted and unaudited. The upstream request (`--locked`, and seeding a path nshm from its own workspace) is drafted for maintainer review; once NSH ships it, the copy step can go.

### 2. One source per pinned version (P4, P3)

- **Toolchain.** `rust-toolchain.toml` is the only place the toolchain version and components appear. CI installs through one reusable step that runs `rustup toolchain install` with no arguments; every hard-coded `dtolnay/rust-toolchain` pin is removed.
- **NSH.** The workspace dependencies pin NSH exactly (`=0.10.1`) and `nsh.json` uses the same exact version. CI installs the CLI with `cargo install --locked nsh-cli --version =<v>` from crates.io, which verifies checksums and does not depend on a movable tag. The xtask checks that the workspace dependency, `nsh.json` and the cached CLI version agree. The single source is `apps/desktop/nsh.json` `"nsh"`: `apps/desktop/scripts/nsh-cli.mjs` parses it (rejecting anything but `=X.Y.Z`) to derive the CLI cache path `~/.cache/sigo-nsh/nsh-v<v>`, and `.github/actions/setup-nsh` reads it through `node apps/desktop/scripts/nsh-cli.mjs version`, so no workflow or action writes the version. Cargo cannot read `nsh.json`, so the workspace pin stays a literal guarded by that check.

### 3. Native mechanisms replace regular expressions (P5, P3)

Each rule moves to the tool that understands the code. Failure messages name the location and the fix (P1).

- **`unsafe` quarantine (revises ADR-0087 section 3 and ADR-0080 section 4).** `[workspace.lints.rust]` sets `unsafe_code = "deny"` and `unsafe_op_in_unsafe_fn = "deny"`, which covers tests, examples and build scripts at `cargo build` time. `unsafe` is permitted only by an `expect(unsafe_code, reason = "...")` at: the crate roots of `sigo-platform` and `sigo-vt-sys`; the four AppKit module declarations in `sigo-native`; and the musl `mimalloc` allocator in `sigo`, wrapped in `cfg_attr`. The per-crate `#![forbid(unsafe_code)]` and duplicate deny attributes are removed. The xtask checks that `expect(unsafe_code)` appears only at those locations.
- **Structured concurrency and threads (revises ADR-0087 sections 3 and 10).** Clippy `disallowed-methods` bans `tokio::spawn` and `tokio::task::spawn` (reason points to ADR-0082 section 4) and `std::thread::spawn` and `std::thread::Builder::spawn` (reason points to ADR-0087). Clippy resolves paths by type, so aliased imports are caught. The rule covers the whole workspace, not only client and machine crates: each of the 10 existing production thread creations and every former `sigo-allow-raw-spawn` comment becomes a local `expect` with a reason. The test clippy pass allows `disallowed_methods`.
- **NSH isolation.** `cargo-deny` `[bans] deny` uses `wrappers` so only `sigo-native` may depend on NSH crates.
- **Machine crates are sans-IO by construction (revises ADR-0087 section 9).** Each machine crate is `#![no_std]` with `alloc` where its dependencies allow, so the compiler offers no file system, network, thread or clock (P2). A machine crate that cannot be `no_std` has its own `clippy.toml` banning clocks, threads, `std::fs` and `std::net`, and the xtask checks that it contains every entry of the root clippy configuration, so a crate-level file cannot silently drop root rules.
- **Fewer `unsafe` sites.** POSIX calls in `sigo-platform` (`fd`, `tty`, `process`, `net`, `peer_auth`, `host`, `local_time`, Linux `fs_watch`) move to `rustix` safe wrappers, using the version already in the lock. Calls `rustix` does not cover stay on `libc` inside the quarantine with a stated reason. macOS Keychain, FSEvents and the hand-written `extern` blocks in `apple.rs` are evaluated against objc2-ecosystem bindings (`objc2` is already in the lock) under the [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md) size budget; if the bindings exceed it, the hand-written FFI stays and the trade-off is recorded here.

### 4. A Rust `xtask` replaces the JS invariant script (P5, P3)

- **Placement.** `tooling/xtask` is a Cargo workspace member (`publish = false`) that inherits the workspace lints, including zero panic, and runs as `cargo xtask` through a `.cargo/config.toml` alias. It is outside the crate layer DAG. It parses source with `syn` (`full`, `visit`), reads `cargo metadata` JSON with `serde_json`, and reads manifests with `toml`, reusing versions already in the lock.
- **Rules.** `cargo xtask invariants` checks: the crate layer DAG and allowlisted edges (ADR-0082 section 1, ADR-0087 section 3); no I/O crate in machine crates; no `sigo_protocol` type in a client crate's public API; facade encapsulation; no `Result<_, String>` in production code; no crate-level panic-lint exemptions in production code; manifest governance; the `unsafe` allowlist; NSH version agreement; lock agreement; the `arithmetic_side_effects` declaration in the five untrusted-input crates (section 5); and machine crate clippy configuration containment. It also computes the macOS-specific crate set from source `cfg(target_os = "macos")` and macOS-targeted dependencies, so the list is never maintained by hand.
- **Node only orchestrates.** `pnpm rust:check` and `pnpm check` stay the single entry points; the Rust gate script calls `cargo xtask invariants` first, and the xtask directory is a global input for affected-crate pruning. The JS rule script and its tests, the command builder used only by tests, and the unreachable partial branch in `check:affected` are deleted; the checklist the gate actually runs gets its own test. `checkDomainCodesSync` stays in Node because it compares TypeScript with Rust.

### 5. Lint set (P1, P2, P3)

- **Rust lints.** `rust_2018_idioms` (deny, priority -1), `unreachable_pub`, `unused_qualifications`, `trivial_casts`, `trivial_numeric_casts`, `redundant_lifetimes`, `unused_lifetimes`.
- **Rustdoc lints.** `broken_intra_doc_links`, `private_intra_doc_links`, `invalid_html_tags`, `bare_urls` and `redundant_explicit_links` are deny, and `rust:check` runs `cargo doc --no-deps` with warnings as errors.
- **Clippy.** `pedantic` is on (warn, priority -1), so lints added by future toolchains apply automatically. Exactly seven are allowed because they are noise for `publish = false` applications: `missing_errors_doc`, `missing_panics_doc`, `must_use_candidate`, `return_self_not_must_use`, `doc_markdown`, `too_many_lines`, `similar_names`. The ADR-0080 zero-panic set stays and gains `unreachable = "deny"`, closing the `unwrap_or_else(|| unreachable!())` bypass. `indexing_slicing = "deny"` is new. From restriction: `print_stdout`, `print_stderr`, `exit`, `multiple_unsafe_ops_per_block`, `str_to_string`, `clone_on_ref_ptr`, `mem_forget`.
- **Overturning ADR-0080 on `indexing_slicing` (P1 over P3).** ADR-0080 kept it off to avoid churn. Under `panic = "abort"` an out-of-bounds index exits the Host daemon, ending the user's terminal and Bot work, and in `sigo-channel` a malformed frame from a remote peer can trigger it. P1 (no lost work, no remote crash) outranks P3 (fewer edits). Indexing in render and VT hot paths that is proven in bounds keeps a local `expect` whose reason states the proof, so performance does not regress.
- **Integer overflow in untrusted-input crates.** `sigo-channel`, `sigo-rpc`, `sigo-protocol`, `sigo-files` and `sigo-relay-initiator` declare `#![deny(clippy::arithmetic_side_effects)]` at their crate root, because `lints.workspace = true` cannot be combined with a crate-level lint table, and use `checked_*` or `saturating_*` with typed errors. It is not global (too noisy in render and VT hot paths), and release does not enable `overflow-checks`, which under `panic = "abort"` only trades silent wraparound for a process exit.
- **Casts.** Casts that can truncate, change sign or lose precision become `try_from` with typed errors.
- **State as enums (P2).** Structs that encode state in several `bool` fields become enums so illegal combinations cannot be represented.
- **Output.** CLI output goes through one output module per crate, with a module-level `expect` and reason; `sigo-native` and the daemon log through `tracing`; build scripts emitting `cargo:` directives use a local `expect`.
- **Levels.** General lints are `warn` in the manifest and fail the gate under `-D warnings`, so local iteration is not interrupted by style. `unsafe_code`, the zero-panic set, `indexing_slicing` and the rustdoc link lints are `deny`, so they fail at local compile time.
- **No debt.** Every hit is fixed in this work. Crate-level or module-level bulk `expect` is not allowed, except for the CLI output modules and the AppKit `unsafe` modules, which are themselves the isolated boundaries. Every remaining `expect` states a reason that proves it holds.

### 6. Two clippy passes stay (P5)

Clippy `#13981` still reproduces on `rustc 1.99.1`: a single pass reports 744 `unwrap`/`expect`/`panic` errors in `tests/` helpers outside `#[test]` functions. The strict production pass (`--lib --bins`) and the test pass (`--tests`, allowing `unwrap_used`, `expect_used`, `panic` and `disallowed_methods`) from ADR-0080 therefore stay until the upstream fix lands.

### 7. CI coverage and the development loop (P1, P3)

- **macOS CI.** A `macos-15` job reusing sccache runs the two clippy passes and nextest for macOS-specific crates. Pull requests run it when the affected crates intersect the macOS-specific set from section 4; `main` pushes and scheduled runs always run it. The Rust gate script gains an argument to select checks for this job.
- **Development profile.** The root manifest sets the dev profile to `line-tables-only` debug info and turns debug info off for third-party dependencies, matching CI, which drops its environment-variable override.
- **CI `rust` job.** One computed output says whether Rust work is needed and later steps reference it, replacing five copies of the same condition. `real_hc_contract` runs under nextest.

## Considered Options

- **Keep the JS invariant script and extend its regular expressions.** Rejected: regular expressions cannot follow imports or types, and a second hand-written TOML parser duplicates Cargo (P5, P3).
- **Move all gate orchestration into the xtask.** Rejected: the monorepo keeps `pnpm check` as its single entry point; the xtask owns Rust-specific rules only (P3).
- **Global `arithmetic_side_effects` or release `overflow-checks`.** Rejected as described in section 5.
- **`missing_debug_implementations`.** Rejected: it pushes `Debug` onto types that hold key material, against the zeroize goal.
- **`let_underscore_drop` and `let_underscore_must_use`.** Rejected: about 1,350 hits each, sampled as legitimate `tx.send` and cleanup code; the default-on `let_underscore_lock` already covers immediately released locks.
- **Miri, dylint and other nightly tools; `cargo-hakari`; `cargo-semver-checks`.** Rejected: Miri cannot run the FFI, a single stable toolchain is kept, ADR-0080's `cargo-hakari` rejection stands, and every crate is `publish = false`.
- **Unify terminal size types.** Out of scope: `TerminalSize` and `GridSize` differ in field names and invariants, which is domain modeling; cast fixes use `try_from` in place.
- **Upgrade the Rust toolchain.** Out of scope.

## Consequences

- `Sigo.app` builds from committed locks on every machine, and `cargo deny` audits everything it ships.
- AppKit, Keychain and file-watching code runs under the same zero-panic and `unsafe` rules as Linux code.
- Coding agents get compiler and clippy errors for `unsafe`, spawn and thread violations during `cargo build` and `cargo clippy`, and `cargo xtask invariants` gives the remaining rules in seconds.
- The Host daemon cannot be exited by an out-of-bounds index or a wrapped length field from a malformed frame.
- Later tickets under `SIGO-1165` append to this ADR when verification changes a conditional decision (the `sigo-native` declaration, objc2 bindings, `no_std` per machine crate).
- [GLOSSARY.md](../../GLOSSARY.md) is unchanged: harness terms are not product domain language.
