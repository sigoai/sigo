# CI task cache

CI uses three storage paths with different lifetimes.

| Path                       | Contents                                                                               | Scope                                                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Tool and dependency caches | pnpm downloads, Playwright browsers, and the versioned wasm-bindgen CLI                | Reusable setup inputs. Steps install from the lockfile and set up the tools on each runner.                                |
| Turbo task cache           | Turbo archives of declared build outputs and logs of successful deterministic tasks    | Validation results. Turbo checks each task hash before reuse. The GitHub archive for the test job is an opt-in experiment. |
| Workflow artifacts         | Files deliberately uploaded by a job, such as Playwright traces or a release candidate | An individual workflow run. Release workflows select their own verified inputs.                                            |

GitHub owns cache archive visibility. An ordinary push to `main` can save an archive for the exact checked-out SHA. An ordinary `pull_request` run first asks for its merge SHA, then for the target base SHA. Fork jobs use the same GitHub cache service and read-only workflow permissions. GitHub scopes any archive created by the PR to its merge ref. The archive excludes dependency downloads, credentials, and release artifacts. This validation workflow does not receive the Turbo Worker token. [GitHub cache scope rules](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache).

The archive key selects a candidate collection of results. Turbo task hashes include workspace inputs and upstream task hashes, shared config, and relevant environment inputs. CI records runner image and architecture, installed Node and pnpm versions, and the Rust and Zig versions for their dependent build tasks. Vite configuration and release/build mode variables are part of applicable build hashes. Changes to tools or a declared input can therefore produce a task miss inside a restored archive.

The test runner audits test discovery before attempting cache reads. Active external tools, evidence writes, and local Web overrides bypass task caching. The renderer suite runs without a test-result cache because it can execute a hardware frame budget check. Full tier validation skips the archive experiment, and nightly forces task execution. Release packaging and promotion use their own workflows and cache policies.

## Measure the archive experiment

Set the repository variable `SIGO_CI_TASK_CACHE` to `true` for a controlled experiment. An ordinary `main` push must finish the test job before a fork PR based on that SHA can attempt a baseline restore. Repeat the same checked-out SHA to measure an exact archive hit. Leave tool and dependency download settings fixed. Record the archive restore and save step durations and sizes and the Turbo task execution summary. Confirm a fork run reports the base SHA key, and confirm a rerun on `main` cannot retrieve the fork's merge-ref archive.

Benchmark a cold run without a matching archive and a repeated warm run on the same runner class. Compare restore, save, and task execution against the time of the work reused. Verify output equivalence for the same candidate and build mode. Keep the experiment opt-in until the hosted transfer and rerun timings show a repeatable gain. Same-run build sharing requires its own transfer and consumer wait measurements. [Benchmark procedure](./ci-benchmark.md).
