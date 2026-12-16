# Herdr Contracts and Upgrade Procedure

Sigo treats `herdr-core` (`hc`) and `herdr-app` as third-party projects and depends only on their published contracts ([ADR-0072](./adr/0072-rust-host-daemon-and-sigo-cli.md)).

## Pinning Manifest (`herdr.lock.toml`)

The root [herdr.lock.toml](../herdr.lock.toml) file is the single source of truth for the pinned versions and cryptographic digests consumed by `crates/herdr-client`:

- **`[herdr_core]`**:
  - `version`: pinned `hc` release version (must match `.github/actions/setup-herdr-core/action.yml`).
  - `openrpc_path` / `openrpc_sha256`: checked-in OpenRPC 1.3.2 document (`released.openrpc.json` emitted by `hc schema --json`) and its SHA-256 digest.
  - `[herdr_core.archives]`: SHA-256 digests of the five platform release archives from `https://releases.herdr.dev/core/<version>/`.
- **`[herdr_app]`**:
  - `repository` / `commit`: upstream `herdr-app` commit whose shared contracts Sigo implements.
  - `programs_path` / `programs_sha256`: verbatim `defaults/programs.json` from the pinned commit.
  - `tab_label_rules_path` / `tab_label_rules_sha256`: tab-label contract extracted from `defaults/mods/tabs/main.js` at the pinned commit.
  - `labels_doc`: upstream label convention (`docs/labels.md` defining `herdr.pinned` and `herdr.seen`).

## Build-Time Verification and Code Generation

`crates/herdr-client/build.rs` runs automatically on every build:

1. Reads `herdr.lock.toml` and computes the SHA-256 of each pinned contract snapshot (`released.openrpc.json`, `herdr-app-programs.json`, `herdr-app-tab-label.json`). Any drift fails compilation.
2. Generates Rust method parameter structs, response structs, and open response enums from `released.openrpc.json` into `OUT_DIR/openrpc_generated.rs`:
   - Every response enum includes an `Unknown(String)` catch-all variant that preserves unrecognized wire strings.
   - No generated struct uses `#[serde(deny_unknown_fields)]`, so a user running a newer `hc` than the pinned version continues working cleanly.
3. Generates the built-in program table and tab-label constants from the pinned `herdr-app` snapshots into `OUT_DIR/herdr_app_generated.rs`.

## Upgrading `herdr-core`

1. Install or download the target `hc` release (`<NEW_VERSION>`) and verify its version:
   ```sh
   hc --version
   ```
2. Export the new OpenRPC document and compute its SHA-256:
   ```sh
   hc schema --json > crates/herdr-client/contracts/released.openrpc.json
   shasum -a 256 crates/herdr-client/contracts/released.openrpc.json
   ```
3. Compute the SHA-256 digest of each release archive (`linux-x86_64.tar.gz`, `linux-aarch64.tar.gz`, `macos-aarch64.tar.gz`, `macos-x86_64.tar.gz`, `windows-x86_64.zip`) from `https://releases.herdr.dev/core/<NEW_VERSION>/`.
4. Update `[herdr_core]` in `herdr.lock.toml` and update the matching `HC_VERSION` and `HC_SHA256_*` entries in `.github/actions/setup-herdr-core/action.yml`.
5. Run the `herdr-client` test suite (including real-`hc` contract tests) and Rust quality gates:
   ```sh
   SIGO_TEST_HC="$(command -v hc)" cargo test --locked -p herdr-client
   pnpm rust:check
   ```
6. If the new OpenRPC schema introduces new response enum variants or fields used by Sigo, review `crates/herdr-client/build.rs` and add forward/backward-compatibility test cases.

## Upgrading `herdr-app` Shared Contracts

1. Choose the target upstream `herdr-app` commit (`<NEW_COMMIT>`).
2. Refresh `defaults/programs.json`:
   ```sh
   curl -fsSL "https://raw.githubusercontent.com/herdrdev/herdr-app/<NEW_COMMIT>/defaults/programs.json" \
     -o crates/herdr-client/contracts/herdr-app-programs.json
   shasum -a 256 crates/herdr-client/contracts/herdr-app-programs.json
   ```
3. Inspect upstream `defaults/mods/tabs/main.js`, `docs/labels.md`, and `src/mirror.rs` at `<NEW_COMMIT>` for changes to tab labels, label semantics (`herdr.pinned`, `herdr.seen`), or the `"herdr-app"` layout document format:
   - Update `crates/herdr-client/contracts/herdr-app-tab-label.json` (including `source_commit`) if tab-label rules changed, and recompute its SHA-256.
   - Add or update locked-version layout sample fixtures in `crates/herdr-client/tests/layout_roundtrip.rs` to prove unknown fields survive edits byte-for-byte.
4. Update `[herdr_app]` in `herdr.lock.toml`.
5. Verify with:
   ```sh
   cargo test --locked -p herdr-client
   pnpm rust:check
   ```
