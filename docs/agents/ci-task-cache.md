# CI task cache

CI uses three storage paths with different lifetimes.

| Path                       | Contents                                                                               | Scope                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Tool and dependency caches | pnpm downloads, Playwright browsers, Cargo metadata, and C `*-sys` build outputs       | Reusable setup inputs. Steps install from the lockfile and set up the tools on each runner.       |
| Turbo task cache           | Turbo archives of declared build outputs and logs of successful deterministic tasks    | Validation results in the R2-backed Turbo remote cache. Turbo checks each task hash before reuse. |
| Workflow artifacts         | Files deliberately uploaded by a job, such as Playwright traces or a release candidate | An individual workflow run. Release workflows select their own verified inputs.                   |

Turbo-backed jobs set `TURBO_API=https://turbo-cache.sigo.sh` and `TURBO_TEAM=sigo`. Only pushes to `main` and the nightly schedule receive the read-write `TURBO_TOKEN`; pull requests and manual dispatches get the read-only `TURBO_READ_TOKEN`, so a PR can reuse trusted results but never write them. When neither token is available (for example on a fork), `TURBO_API` is empty and tasks run without a remote cache. See [Remote build cache](./remote-cache.md) for the credential boundary.

Turbo task hashes include workspace inputs and upstream task hashes, shared config, and relevant environment inputs. CI records runner image and architecture, installed Node and pnpm versions, and the Rust and Zig versions for their dependent build tasks. Vite configuration and release/build mode variables are part of applicable build hashes. Changes to tools or a declared input therefore produce a task miss.

The test runner audits test discovery before attempting cache reads. Active external tools, evidence writes, and local Web overrides bypass task caching. Full tier runs (`ci:full`, nightly, manual dispatch) set `TURBO_FORCE` from the plan job and execute every task, and `clean-build` disables the cache (`TURBO_CACHE: "local:,remote:"`). Release packaging and promotion use their own workflows and cache policies.
