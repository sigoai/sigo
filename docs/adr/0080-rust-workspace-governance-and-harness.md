---
status: accepted (sections 2 to 4 superseded by ADR-0097)
---

# Rust Workspace Governance, Zero-Panic Clippy Policy, and Harness Guards

> Sections 2 to 4 are superseded by [ADR-0097](./0097-rust-harness-v2.md): the lint set (including `indexing_slicing`, now enabled), the harness checks, and the invariant guards, which move from `tooling/check/rust-invariants.mjs` to compiler lints, clippy, `cargo-deny`, and a Rust `xtask`. Section 1 stays in force.

Date: 2026-12-16. Decided in `SIGO-961` as part of the Rust workspace refactoring map (`SIGO-957`); extends [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md) and [ADR-0079](./0079-rust-layer0-platform-and-types.md).

Following the initial Rust rewrite (`SIGO-818`), the workspace lacked `[workspace.dependencies]` (allowing `sigo-channel` to accidentally pull `aws-lc-rs` default features across the entire binary and leaving six duplicate normal dependencies, including two Mozilla CA bundles via `webpki-roots` 0.26 and 1.0), had 467 production `.expect()` calls under `panic = "abort"` (351 on `std::sync::Mutex`/`RwLock` poisoning), ran Clippy without `unwrap_used`/`expect_used`/`panic`/`large_futures`, skipped Rust entirely in `pnpm check:affected`, silently exited `0` locally when `cargo` was absent, and lacked PR CI enforcement for macOS/Linux dynamic-library cold-start guards while running `cargo-bloat` against `strip = "symbols"` binaries.

## Decision

### 1. Workspace Dependency and Formatting Governance

- **Centralized `[workspace.dependencies]`**: All native `crates/*` third-party and internal path dependencies move into the root `Cargo.toml` under `[workspace.dependencies]`. `packages/terminal-renderer` remains an isolated WASM domain and is not forced into native rules.
- **Root `default-features = false` baseline**: Although Cargo 1.99 (Edition 2024, RFC 3945) permits member crates to override `default-features = false`, heavy, TLS, crypto, and async crates (`aws-lc-rs`, `tokio`, `reqwest`, `rustls`, `tokio-tungstenite`, `futures-util`, `tracing-subscriber`, `tar`, `secret-service`) must declare `default-features = false` at workspace root so no member can silently opt the whole binary into default features.
- **Duplicate and unused dependency gates**: Fixable duplicate normal dependencies (starting with dual `webpki-roots`) are eliminated, unavoidable upstream splits are documented in `deny.toml` `skip`/`skip-tree`, and `deny.toml` `[bans]` upgrades `multiple-versions = "deny"`. Unused dependencies are checked in PR CI and `pnpm rust:check` via `cargo machete --with-metadata` (stable toolchain, millisecond runtime) with explicit ignores in `[workspace.metadata.cargo-machete]`.
- **Stable-only `rustfmt.toml`**: Keep `rustfmt.toml` strictly on options supported by the locked stable toolchain (`edition = "2024"`, `style_edition = "2024"`, `max_width = 100`, `reorder_imports = true`, `reorder_modules = true`). Do not add nightly-only `imports_granularity` or `group_imports`.

### 2. Zero-Panic Production Clippy and Lock Recovery

- **Workspace Clippy lints (`[workspace.lints.clippy]`)**: Enable `unwrap_used = "deny"`, `expect_used = "deny"`, `panic = "deny"`, `await_holding_lock = "deny"`, `await_holding_refcell_ref = "deny"`, `undocumented_unsafe_blocks = "deny"`, and `large_futures = "warn"` (hard error under `-D warnings`), alongside `dbg_macro`, `todo`, `unimplemented`, and `redundant_clone`. Do not enable `indexing_slicing` globally.
- **Root `clippy.toml`**: Configure `allow-unwrap-in-tests = true`, `allow-expect-in-tests = true`, `allow-panic-in-tests = true`, `allow-dbg-in-tests = true`, and `future-size-threshold = 8192` (down from 16 KiB to protect the 20 MiB resident Host daemon memory budget).
- **Two-pass Clippy in `tooling/check/rust-check.mjs`**: On `rustc 1.99.1`, `clippy.toml`'s `allow-*-in-tests` does not cover non-`#[test]` helpers in `tests/*.rs` or `tests/common/mod.rs` (Clippy `#13981`, affecting 36 of 41 integration test files). `rust-check.mjs` runs:
  1. Strict production pass (`--lib --bins`, covering `build.rs`): `cargo clippy --locked ... --lib --bins -- -D warnings` (refactoring `build.rs` entrypoints to `fn main() -> Result<(), Box<dyn std::error::Error>>`).
  2. Test pass (`--tests`): `cargo clippy --locked ... --tests -- -D warnings -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic` (preserving `await_holding_lock` and correctness lints without pasting `#![allow(...)]` into 36+ test files).
- **Zero-debt legacy cleanup and unpoisoned locks**: Clean all legacy production `.unwrap()` and `.expect()` calls without keeping crate-level `#![allow(clippy::expect_used)]` exemptions. For remaining synchronous in-memory `std::sync::Mutex`/`RwLock` locks (where release `panic = "abort"` makes poisoning unreachable), provide a minimal `sigo_types::sync::{MutexExt, RwLockExt}` extension trait returning native `std::sync::MutexGuard` / `RwLock*Guard` via `.unwrap_or_else(PoisonError::into_inner)` so `clippy::await_holding_lock` continues to fire natively. Compile-time-proven static invariants may only use localized `#[expect(clippy::expect_used, reason = "...")]`.

### 3. Harness Probes, `cargo-nextest`, and Affected-Crate Pruning

- **Harness capability probe**: Add a `rust` probe to `tooling/harness/probes.mjs` verifying `rustc` matches `rust-toolchain.toml`, `rustfmt`/`clippy` components, `wasm32-unknown-unknown` target, and `cargo-{nextest,deny,machete,bloat}` availability with exact `rustup`/`cargo binstall` remedies.
- **Missing-tool severity grading in `rust-check.mjs`**:
  - CI (`CI` set) or `--strict`: every required Rust tool (`cargo`, `rustfmt`, `clippy`, `wasm32`, `cargo-nextest`, `cargo-deny`, `cargo-machete`) fails closed.
  - Local default: missing `cargo`, `rustfmt`, `clippy` (or `wasm32` when `sigo-terminal-renderer` is in scope) is a hard error (no silent `exit 0`); missing `cargo-nextest` falls back to `cargo test --locked` with a prominent warning; missing `cargo-deny`/`cargo-machete` prints a prominent `[SKIP]` notice and install command.
- **`cargo-nextest` + doctests**: Add `.config/nextest.toml` with a `process-heavy` test group (`max-threads = 2`), local `profile.default` (`fail-fast = true`, `leak-timeout = warn`), and `profile.ci` (`fail-fast = false`, `retries = 0`, `leak-timeout = fail`, JUnit XML output). Because `cargo-nextest` does not execute doctests, `rust-check.mjs` always runs `cargo test --doc --locked` after `cargo nextest run`. CI installs `cargo-deny,cargo-nextest,cargo-machete,cargo-bloat` via `taiki-e/install-action@v2`.
- **Unified `cargo metadata` incremental pruning**: Add `tooling/check/rust-affected.mjs` powered by offline `cargo metadata --no-deps --format-version 1` (~111 ms), building a reverse dependency graph across `normal`, `build`, and `dev` edges plus explicit global-invalidation inputs (`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `rustfmt.toml`, `clippy.toml`, `deny.toml`, `.config/nextest.toml`, `.cargo/config.toml`, `tooling/check/rust-*.mjs`) and external input mappings (`proto/**`, `herdr.lock.toml`, `packages/golden-vectors/**`, `contexts/conversations/test/fixtures/**`, `tooling/tests/cli-attach-pty.py`). `tooling/check/check-affected.mjs` (crate-scoped `-p` fmt/clippy/nextest/doctest/invariants) and the CI `rust` job consume this single source of truth (the incremental CI planner that also read it was removed on 2026-12-20).

### 4. Two-Tier Automated Invariant Guards

- **Fast static source guard (`tooling/check/rust-invariants.mjs`, about 1 to 5 seconds because it reads `cargo metadata` without compiling, run in `pnpm rust:check`, `pnpm check:affected`, and PR CI)**:
  1. Every native crate root (`lib.rs`/`main.rs`) declares `#![forbid(unsafe_code)]`, with only `crates/sigo-platform` (which must declare `#![deny(clippy::undocumented_unsafe_blocks)]` and `#![deny(unsafe_op_in_unsafe_fn)]`) and `crates/sigo/src/main.rs` (Linux musl `mimalloc`) allowlisted.
  2. Every native `crates/*/Cargo.toml` declares `[lints] workspace = true` and inherits third-party versions from `[workspace.dependencies]`.
  3. Zero `Result<..., String>` in production `crates/*/src/` (outside `#[cfg(test)]`).
  4. Zero crate-level `#![allow(clippy::unwrap_used | expect_used | panic)]` in production `crates/*/src/`.
- **Release binary guard (`tooling/check/rust-binary-guard.mjs`, run in PR CI `rust` job, `cli-binary` Linux + macOS jobs, and release workflows)**:
  - **macOS cold-start linkage allowlist**: `otool -L` permits only `/usr/lib/libSystem.B.dylib` and `/usr/lib/libiconv.2.dylib`.
  - **Linux static linkage check**: `readelf -lW` + `readelf -dW` asserts zero `PT_INTERP` and zero `DT_NEEDED` entries.
  - **Authoritative size budget + isolated `[profile.bloat]`**: `statSync <= 21 MiB on Linux and <= 20 MiB on macOS` plus native section breakdown (`readelf -SW` on Linux, `size -m` on macOS) runs on the real `strip = "symbols"` release artifact. Root `Cargo.toml` defines an isolated `[profile.bloat]` (`inherits = "release"`, `strip = "debuginfo"`, `lto = "thin"`) targeting `target/<triple>/bloat/sigo` so `cargo-bloat` never fails on missing `.symtab` and never overwrites `target/<triple>/release/sigo`. From 512 KiB below the platform limit the guard warns and prints the space that is left. `cargo bloat --profile bloat` runs automatically only when the binary exceeds its platform limit, because it builds `sigo` a second time (105 s in CI; since 2026-12-26, before that it ran from the watermark), and runs unconditionally on scheduled/manual diagnostics and local `pnpm rust:bloat`.

## Considered Options

- **Nightly `rustfmt` (`imports_granularity` / `group_imports`) and `cargo +nightly udeps` in PR CI**: Rejected because introducing a second nightly toolchain breaks single-toolchain reproducibility and doubles CI build cache cost for marginal formatting/unused-dep gains.
- **`cargo-hakari` workspace-hack crate**: Rejected because Sigo has 10-18 native crates plus an isolated WASM renderer; unifying all features across members risks feature bloat against the 20 MiB budget and WASM isolation while adding `hakari` drift maintenance.
- **`parking_lot::Mutex` in `sigo`**: Rejected because `parking_lot` is currently only pulled by `wgpu` in the WASM renderer; adding it to `sigo` introduces external `unsafe` code and binary size overhead when `sigo_types::sync::{MutexExt, RwLockExt}` solves lock ergonomics with zero dependencies and preserves `clippy::await_holding_lock`.
- **Single-pass `cargo clippy --all-targets` with per-file `#![allow(...)]` or `ldd` / `otool -L` blocklists**: Rejected because Clippy `#13981` would force boilerplate across 36+ integration test files, `otool -L` blocklists miss transitive Apple framework loaders (`CoreServices`, `Foundation`), and `ldd` has non-uniform exit codes on static musl binaries and cannot inspect cross-architecture ELF artifacts.
- **Unconditional `cargo bloat --release` with `CARGO_PROFILE_RELEASE_STRIP=none`**: Rejected because mutating release strip settings overwrites `target/<triple>/release/sigo` with an unstripped binary, while a second full `lto = "fat"` link on every clean PR wastes 2-4 minutes of CI time.

## Consequences

- `tooling/check/rust-check.mjs`, `tooling/check/check-affected.mjs`, `tooling/harness/probes.mjs`, and `.github/workflows/ci.yml` share a single Rust workspace graph and enforce ADR-0072 and ADR-0079 invariants automatically.
- `sigo-types` gains a minimal `sync` module (`MutexExt`, `RwLockExt`) with zero added dependencies.
- Crate splitting (`SIGO-964`) and protocol generation (`SIGO-962`) inherit strict zero-panic, zero-`unsafe`, and `[workspace.dependencies]` governance from day one.
