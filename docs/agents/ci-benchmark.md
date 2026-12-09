# CI performance benchmark

The benchmark measures elapsed time from GitHub Actions run creation to the completion of `ci-ok`. This includes runner queue time and dependency waits. The [sample manifest](../../tooling/check/ci-benchmark-samples.json) pins the head and base SHAs, event, mode, run ID, run attempt, and cache condition where available. It also records sample slots without a historical run.

## Reproduce the report

From the repository root with Node 26, workspace dependencies, and an authenticated GitHub CLI with Actions read access:

```sh
node tooling/check/ci-benchmark.mjs > ci-benchmark-report.json
node tooling/check/ci-benchmark.mjs path/to/experiment-samples.json > experiment-report.json
```

The command collects each pinned attempt and emits a JSON report. It reads Actions metadata and logs. If logs have expired or are inaccessible, the report still contains metadata timings and marks log-derived fields unavailable.

For a new experiment, copy the sample manifest and keep the workload head and base SHAs fixed. For a PR, also verify the checkout used the same head and base trees. GitHub can test a synthetic merge commit, which the report records as `checkedOutSha` when the checkout log contains it. Record the workflow and runner configuration and use a separate manifest for each variant. Replace the run entries with new, complete runs. If using a rerun, record the attempt's own queue request timestamp in `queuedAt`. Capture that time when requesting a rerun, because the creation timestamp in the attempt API can belong to the original run. For first attempts the report defaults to the Actions creation timestamp, the observable proxy for the trigger time.

For a cold task-cache sample, use an isolated empty task-result cache with writes enabled. For a warm sample, repeat the same tested inputs with that cache available. Record the cache policy and key or namespace used for the experiment and hold dependency-cache policy constant. Turbo's force flag bypasses reads and measures a different case. Leave historical or otherwise uncontrolled runs labeled `uncontrolled`. Within each mode, repeat both conditions across the same workloads and keep docs and high-risk changes out of the ordinary PR cohort.

## Measurement

- Per run, report the outcome and time of `ci-ok` and the time to the first completed failing step. If a failed or timed-out job has no failed step, use its completion time. Percentiles use successful gates only, with failures visible separately. The report groups by risk, event, mode, and cache condition and uses nearest rank. P95 requires at least 20 successful observations in a cohort. A P50 from one success is that observation.
- Per job, queue is the Actions job creation-to-start interval. Setup includes runner and container initialization, checkout, toolchain and dependency setup, and browser installation. Transfer covers named artifact upload and download actions. Execution covers other workflow steps. Overhead includes cleanup and time outside the measured step intervals. An artifact restore embedded inside setup or Turbo appears within that step's duration. The job timings describe parallel work and cannot be added to obtain elapsed time.
- Cache observations sum the Turbo summaries emitted by included jobs and separately count successful dependency-cache lookups that log a restore key. These counts are limited to available logs and summaries. A zero task denominator means the logs provide no Turbo rate.
- Runner minutes sum GitHub job start-to-completion durations through the gate, including the `ci-ok` job. The rounded estimate rounds each job up to a minute prior to summing. Both are usage estimates. Charges and billing multipliers depend on runner class and the repository's billing terms. [GitHub workflow jobs API](https://docs.github.com/en/rest/actions/workflow-jobs), [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions).

## Fixed-tier baseline

Collected on 2026-12-09. The available history yielded six completed attempts. All six had uncontrolled caches. The manifest contains full SHAs and links are specific to attempt one. A failed gate duration shows the time until the gate reported failure. Failed samples are excluded from successful-gate percentiles.

| Sample                 | Head SHA  | Event / mode                                              |                                                                               Gate | First failure | Turbo hits / observed tasks | Runner minutes / rounded estimate |
| ---------------------- | --------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------: | ------------: | --------------------------: | --------------------------------: |
| Docs fast path         | `6604260` | No individual hosted run                                  |                                                                                n/a |           n/a |                         n/a |                               n/a |
| Docs and design boards | `f939994` | PR / required                                             | [459 s failed](https://github.com/sigoai/sigo/actions/runs/48227284097/attempts/1) |         319 s |                     0 / 224 |                        22.05 / 27 |
| Web local VT rendering | `4331a7c` | PR / required                                             | [225 s failed](https://github.com/sigoai/sigo/actions/runs/48097889361/attempts/1) |          35 s |                      0 / 88 |                         6.82 / 11 |
| Server-only            | n/a       | No separate Server change in the available hosted history |                                                                                n/a |           n/a |                         n/a |                               n/a |

High-risk changes ran in separate cohorts. The required tier skipped the targeted real Core, GPU, and Desktop jobs in these observations. The full dispatch ran the real Core, GPU and Desktop jobs alongside ordinary validation.

| Sample                                   | Head SHA  | Event / mode    |                                                                                Gate | First failure | Turbo hits / observed tasks | Runner minutes / rounded estimate |
| ---------------------------------------- | --------- | --------------- | ----------------------------------------------------------------------------------: | ------------: | --------------------------: | --------------------------------: |
| Terminal IME                             | `5359b14` | Push / required |  [655 s failed](https://github.com/sigoai/sigo/actions/runs/48221423203/attempts/1) |         647 s |                     0 / 237 |                        27.50 / 31 |
| Desktop keyboard                         | `6d9a499` | Push / required |  [660 s passed](https://github.com/sigoai/sigo/actions/runs/48225285016/attempts/1) |           n/a |                     0 / 237 |                        26.82 / 31 |
| Cross-package access and terminal checks | `95717d7` | PR / required   |  [500 s passed](https://github.com/sigoai/sigo/actions/runs/48215313779/attempts/1) |           n/a |                     0 / 237 |                        23.63 / 29 |
| Cross-package access and terminal checks | `95717d7` | Dispatch / full | [2198 s failed](https://github.com/sigoai/sigo/actions/runs/48215161427/attempts/1) |        2118 s |                     0 / 556 |                      154.95 / 165 |

The successful reference PR's longest job was `test`, with 2 s in the runner queue, 69 s of setup, 409 s of execution, and 6 s of runner overhead. It completed 484 s after its runner started. `static` used 362 s and Gallery used 328 s of runner time. No measured same-run artifact transfer occurred. The `test` Turbo summary showed 0 of 70 tasks cached. The run also logged 11 dependency restore keys across jobs.

The full dispatch reached `ci-ok` after 36 min 38 s. The last real Core shard to finish queued 606 s, then used 123 s for setup, 1437 s for execution, 3 s for artifact transfer, and 15 s for overhead. Two real Core shards failed. The dispatch shared a head SHA with the reference PR. The PR checked out merge commit `c6971aa` while the dispatch checked out `95717d7`. The dispatch has no comparison base. The events, checkouts, and task-cache policies differ.

The Web run failed while sourcing the terminal VT WASM, the docs/design run failed a WASM digest assertion, and the Terminal run hit a duplicated ADR number. The Desktop push passed `ci-ok` before a separate release failure. The high-risk PR and push cohorts have P50 values of 500 s and 660 s respectively, each from one successful gate. There are zero controlled cold/warm pairs and no cohort with enough successes for P95. The docs fast path, Server-only workload, and ordinary warm and cold PR targets remain unmeasured.
