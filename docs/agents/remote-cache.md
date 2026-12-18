# Remote build cache

Sigo uses a five-tier CI cache architecture backed by Cloudflare R2 and GitHub Actions caches. Developers can attach their local shells and new git worktrees to the read-only Turbo (L1) and `sccache` (L2) tiers to avoid cold rebuilds.

## Five-tier CI cache architecture

| Tier | Layer                          | Mechanism                                                                                              | Purpose                                                                                                                                    |
| ---- | ------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| L0   | Incremental pruning            | `tooling/check/ci-scope.mjs`, `tooling/check/verification-plan.mjs`, `tooling/check/rust-affected.mjs` | Skip unaffected CI jobs and Rust crates on pull requests.                                                                                  |
| L1   | Turbo remote cache (R2)        | `@sigo/turbo-cache` Worker (`https://turbo-cache.sigo.sh`)                                             | Share deterministic Turborepo build, typecheck, and test outputs across CI and developer machines.                                         |
| L2   | Rust `sccache` (R2)            | `.github/actions/setup-sccache` against R2 bucket `sigo-rust-sccache`                                  | Cache Rust, C, and CMake object compilation outputs across jobs and worktrees.                                                             |
| L3   | Rust release binary cache (R2) | `tooling/check/rust-bin-cache.mjs` (`/v1/rust-bin/<target>/<sha256>`)                                  | Restore content-addressed `sigo` release binaries once per platform in `sigo-bin` for `cli-binary`, `e2e`, `e2e-real-core`, and `desktop`. |
| L4   | Lightweight download caches    | `actions/cache` and pinned Playwright container image                                                  | Reuse pnpm store, Cargo registry/git metadata, `wasm-bindgen`, C `*-sys` build scripts, and browser binaries.                              |

See [CI task cache](./ci-task-cache.md) for Turbo task hashing and cache isolation rules.

## Security boundary: read-only on developer machines

- Only trusted CI runs (`push` to `main` and nightly `schedule`) hold write credentials (`TURBO_TOKEN` and `SCCACHE_RW_*`).
- **Never distribute write tokens or read-write R2 keys to developer machines or pull request runs.** A compromised write credential can poison build artifacts for every contributor and CI run.
- Always pair developer read-only R2 keys with `SCCACHE_S3_RW_MODE=READ_ONLY` so `sccache` never attempts startup write probes or `PUT` uploads.

## Developer setup (`~/.zshrc` or `~/.bashrc`)

Install `sccache` first (for example `brew install sccache` on macOS or `cargo install sccache`), then export the read-only variables in your shell profile. Every local checkout and newly created git worktree inherits them automatically:

```sh
# L1: Turbo read-only remote cache (R2 Worker)
export TURBO_API="https://turbo-cache.sigo.sh"
export TURBO_TEAM="sigo"
export TURBO_TOKEN="<read-only-turbo-token>"

# L2: Rust sccache read-only remote cache (R2 S3 API)
export RUSTC_WRAPPER="sccache"
export CMAKE_C_COMPILER_LAUNCHER="sccache"
export CMAKE_CXX_COMPILER_LAUNCHER="sccache"
export CARGO_INCREMENTAL="0"
export SCCACHE_BUCKET="sigo-rust-sccache"
export SCCACHE_ENDPOINT="https://<r2-account-id>.r2.cloudflarestorage.com"
export SCCACHE_REGION="auto"
export SCCACHE_S3_USE_SSL="true"
export SCCACHE_S3_RW_MODE="READ_ONLY"
export AWS_ACCESS_KEY_ID="<read-only-r2-access-key-id>"
export AWS_SECRET_ACCESS_KEY="<read-only-r2-secret-access-key>"
```

Unsetting these variables cleanly falls back to normal local compilation with no code changes.

## Observability and troubleshooting

- **Verify local configuration**: run `pnpm harness status`. The `remoteCache` probe checks whether Turbo and `sccache` variables are present without printing any token or secret value, and warns if `SCCACHE_S3_RW_MODE=READ_ONLY` is not set.
- **Inspect Rust cache hit rate**: run `sccache --show-stats` to see compile requests, cache hits/misses, and S3 errors. After changing `SCCACHE_*` or `AWS_*` variables, restart the background daemon with `sccache --stop-server`.
- **Bypass Turbo cache for one run**: prefix any command with `TURBO_FORCE=true` (for example `TURBO_FORCE=true pnpm build`) to force local task execution when diagnosing a stale input or suspect cache entry.
