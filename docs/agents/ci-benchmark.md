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
- Cache observations sum the Turbo task hits and task totals emitted by included jobs. They count `sigo-ci-test-` archive restores in `turboArchiveRestores` and dependency restores in `dependencyRestores`. Both counters depend on available restore-key log lines. A zero task denominator means the logs provide no Turbo hit rate.
- Runner minutes sum GitHub job start-to-completion durations through the gate, including the `ci-ok` job. The rounded estimate rounds each job up to a minute prior to summing. Both are usage estimates. Charges and billing multipliers depend on runner class and the repository's billing terms. [GitHub workflow jobs API](https://docs.github.com/en/rest/actions/workflow-jobs), [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions).

## Fixed-tier baseline

Collected on 2026-12-09. The available history yielded seven completed attempts with uncontrolled caches, including one repeat. The manifest contains full SHAs and links point to specific attempts. A failed gate duration shows the time until the gate reported failure. Failed samples are excluded from successful-gate percentiles.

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
| Cross-package access and terminal repeat | `95717d7` | PR / required   |  [521 s passed](https://github.com/sigoai/sigo/actions/runs/48215313779/attempts/2) |           n/a |                     0 / 237 |                        22.72 / 28 |
| Cross-package access and terminal checks | `95717d7` | Dispatch / full | [2198 s failed](https://github.com/sigoai/sigo/actions/runs/48215161427/attempts/1) |        2118 s |                     0 / 556 |                      154.95 / 165 |

The reference PR checked out merge SHA `c6971aa` from head `95717d7` and base `8e7c7f7` in both attempts. Attempt 2 was requested at `2026-12-09T04:54:05Z`. The gate took 21 s longer while runner usage fell by 55 s (0.92 runner minutes, or one estimated rounded runner minute). `test` was the longest job in both attempts, going from 484 to 503 s of runner time. Its runner queue was 2 s in each attempt. Setup went from 69 to 73 s, execution from 409 to 422 s, and measured artifact transfer was 0 s in both. Static went from 362 to 303 s and Gallery from 328 to 309 s. Both attempts logged 11 dependency restore keys across jobs. The first `test` summary showed 0 of 70 tasks cached.

The full dispatch reached `ci-ok` after 36 min 38 s. The last real Core shard to finish queued 606 s, then used 123 s for setup, 1437 s for execution, 3 s for artifact transfer, and 15 s for overhead. Two real Core shards failed. The dispatch shared a head SHA with the reference PR. The PR checked out merge commit `c6971aa` while the dispatch checked out `95717d7`. The dispatch has no comparison base. The events, checkouts, and task-cache policies differ.

The logs recorded four dependency restores in the ordinary Web failure, 31 in the full dispatch, and 11 in each of the other five attempts. All seven recorded zero Turbo archive restores.

The Web run failed while sourcing the terminal VT WASM, the docs/design run failed a WASM digest assertion, and the Terminal run hit a duplicated ADR number. The Desktop push passed `ci-ok` before a separate release failure. The high-risk required PR P50 is 500 s (two passes in two attempts) and the high-risk required push P50 is 660 s (one pass in two attempts). The ordinary required PR cohort has one attempt and zero passes. There are zero controlled cold/warm pairs and no cohort with enough successes for P95. The docs fast path and Server-only workload lack hosted samples.

## Rollout acceptance

Incremental planning and the Actions Turbo cache remain opt-in. The local measurements below cover task execution and output equivalence. The hosted runs measure the full gate, including lanes that do not restore the ordinary task archive.

| Local comparison             | Observed result                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scoped lint and declarations | On `a7ec292`, scoped lint took 26.74 s versus 116.49 s for legacy lint. Scoped types took 19.21 s versus 26.82 s with warm native intermediates for legacy types. All 112 compared declaration digests matched.                                                                                                                   |
| Turbo Web build and keymap   | On `fe9060e`, one fresh local sample took 20.76 s (0/27 task hits) and one warm sample took 1.51 s (27/27). The 117 compared Web output digests matched. Local compression and extraction used 0.62 and 0.37 s for a 6,834,271-byte archive. A changed declared input caused a miss and force mode executed the baseline task.    |
| Web shard experiment         | Duration history put the largest shard at 263.33, 134.76, 92.79, and 72.75 aggregate file seconds for 1, 2, 3, and 4 shards. One local three-shard run took 91.80, 66.18, and 47.25 s with varying concurrent load. These totals leave runner startup, queue, and runner minutes to hosted trials.                                |
| Test artifact experiment     | A local scoped build took 8.83 s and the full build took 11.42 s. Independent warm reuse took 0.43-0.54 s. Packing and unpacking the roughly 7.8 MiB archive took 1.12-1.82 s and 0.34-0.38 s. All 214 archived paths restored byte-for-byte. Fresh builds compared equal after normalizing timestamps and generated asset names. |

The ordinary lane initially reported two five-second file watcher timeouts. A focused retry passed all five tests in the watcher file. The separate full lane retry still failed `@sigo/files:test` with 39/40 Turbo tasks successful and no named failing assertion in the captured output. A pinned-image fixture experiment had one motion failure in five tests, and the discarded VM-thread experiment failed 14 assertions. The integrated stage-two full check passed 218 fixture E2E and 171 Gallery tests on tree `f030916eef`. The stage-three integrated `pnpm check` passed all 71 final Turbo tasks on tree `4feabb2457`. The hosted Web pair failed the same fixture assertion in both runs. More passing repeats are needed to estimate a flake rate.

The historical [nightly](https://github.com/sigoai/sigo/actions/runs/48225964103) initially exposed a missed real-Core failure in the Desktop keyboard shadow plan. After the planner correction, replay selected both historical failing job groups, real-Core and Desktop, with zero unselected observed failures within that run's matrix. The compatibility draft and branch-local incremental runs below exercise the current split jobs.

Run the local planner, gate, coverage and release fixtures with Node 26 and the installed workspace:

```sh
pnpm exec vitest run tooling/check/{ci-benchmark,ci-ok,ci-scope,test-shards,verification-plan}.test.mjs tooling/tests/docs.test.mjs
pnpm --filter @sigo/release test
CI_TEST_JOBS='["test-web"]' CI_WEB_SHARDS=3 node tooling/check/ci-test-discovery.mjs > /tmp/sigo-web-coverage.json
pnpm build:test --filter='@sigo/web^...'
(
  for shard in 1 2 3; do
    CI_TEST_COVERAGE="$(cat /tmp/sigo-web-coverage.json)" node tooling/check/run-ci-test-suite.mjs test-web "$shard" || exit 1
  done
)
```

The rollout replay passed 59 tooling tests and 42 release tests. Web discovery audited all 198 file identities and the shard runner verified 66 per shard after execution, with 1,073 assertions passing. The shard audit rejects duplicate, unexpected, and missing identities.

The local gate fixtures call the same `ci-ok.mjs` entry point as Actions. They reject failed, missing, cancelled, or skipped required jobs, an omitted Web shard despite a green aggregate, a wrong-candidate proof, and a skipped nightly clean build. A separate replay accepted both Mobile platform proofs and rejected a missing Android proof or a failed aggregate Mobile job.

The release fixtures cover `production A -> unreleased Relay B -> Web copy C`, where C must pass real-Core checks for the entire range. Both forward workflow entries use the same planner and authorization. The fixtures reject failed, skipped, cancelled, and missing real-Core job results, plus stale authorization after production changes. They also exercise reconciling absent and inconsistent production records, rollback followed by a newly planned release, and reuse of the same verified archive through staging and production. The Desktop tag workflow requires `release-tag` and the shared full Desktop E2E workflow before packaging. The shared workflow runs the fixture, Web paste, native paste, switch continuity, and native resize checks.

### Hosted draft benchmark

The sample PRs used isolated source-comment changes for Web and Server and a documentation-only edit on 2026-12-09. They used benchmark base `815155a`, which enables incremental planning and limits execution to its PRs. The experiment seeds a fresh ordinary-task archive on each odd attempt and restores the exact merge SHA, run ID, and pair key on the following even attempt. The task cache uses local Turbo reads and writes. The rerun queue request timestamps were 07:07:21Z, 07:18:13Z, and 07:28:11Z for Web attempts 2-4, and 07:11:32Z for Server attempt 2. Dependency cache policy stayed fixed, while the observed dependency restores varied. Cold and warm describe the ordinary Turbo task archive.

| Workload               | Tested merge | Attempt                                                                         | Gate         | First failure | Turbo hits / tasks | Runner minutes / rounded |
| ---------------------- | ------------ | ------------------------------------------------------------------------------- | ------------ | ------------- | -----------------: | -----------------------: |
| Docs                   | `3d4e450`    | [Fast path](https://github.com/sigoai/sigo/actions/runs/48248922413/attempts/1) | 68 s passed  | n/a           |                n/a |                 1.00 / 3 |
| Server                 | `f7ffe09`    | [Cold](https://github.com/sigoai/sigo/actions/runs/48248708594/attempts/1)      | 484 s passed | n/a           |            0 / 315 |               28.38 / 34 |
| Server                 | `f7ffe09`    | [Warm](https://github.com/sigoai/sigo/actions/runs/48248708594/attempts/2)      | 625 s passed | n/a           |           40 / 315 |               29.08 / 34 |
| Web, one unit shard    | `42c2892`    | [Cold](https://github.com/sigoai/sigo/actions/runs/48247815237/attempts/1)      | 588 s failed | 559 s         |            0 / 365 |               44.78 / 50 |
| Web, one unit shard    | `42c2892`    | [Warm](https://github.com/sigoai/sigo/actions/runs/48247815237/attempts/2)      | 623 s failed | 512 s         |           40 / 365 |               46.07 / 54 |
| Web, three unit shards | `42c2892`    | [Cold](https://github.com/sigoai/sigo/actions/runs/48247815237/attempts/3)      | 574 s failed | 452 s         |            0 / 415 |               51.25 / 59 |
| Web, three unit shards | `42c2892`    | [Warm](https://github.com/sigoai/sigo/actions/runs/48247815237/attempts/4)      | 589 s passed | n/a           |           40 / 415 |               47.50 / 56 |

The one-shard Web pair used identical checked-out inputs. The cold run saved a 571,204-byte ordinary task archive. The warm run restored it in one second on the same merge ref. The ordinary test job fell from 113 to 32 s, and its Turbo execution fell from 82 to 8 s with 40/40 hits. Dependency restores rose from 13 to 19. Both gates failed the same IndexedDB persistence assertion in `files-offline.spec.ts`. A Chromium reproduction showed that the test's read could create the database and block the application's first write. The read now aborts database creation. Sixteen focused offline Files tests passed locally after that change. A focused Linux run passed both cases three times without retries or skips. [Focused Files validation](https://github.com/sigoai/sigo/actions/runs/48254248404/attempts/1)

Gallery was the longest cold job at 482 s. Fixture E2E was the longest warm job at 529 s. Both jobs queued for two seconds. The cold Gallery job spent 89 s in setup and 379 s in execution. The warm E2E job spent 61 s in setup and 464 s in execution. Measured artifact transfer was 0 s for both critical jobs. Warm runner usage grew by 1.28 minutes while time to the first failure fell by 47 s.

The three Web unit shards covered 198 distinct file identities with 1,073 passing tests in each attempt. Compared with one shard, the longest Web unit job fell from 281 to 267 s cold and from 393 to 259 s warm. Web unit runner time rose from 281 to 735 s cold and from 393 to 647 s warm. The whole gate consumed 6.47 more raw runner minutes cold and 1.43 more warm. The cold gate failed the upstream-reproduced viewport test. The warm run passed, with fixture E2E limiting the gate. Its slowest fixture shard queued for two seconds and spent 51 s in setup, 431 s in execution, and 5 s in overhead. Measured artifact transfer was 0 s on that shard. Three-shard cold and warm restored 23 dependency cache entries each. The 572,243-byte ordinary task archive restored in under a second on the warm attempt and reduced ordinary task execution from 94 to 22 s. The passing samples are insufficient to select a shard count.

The Server gate exceeded the 240 s cold and 120 s warm targets. The last fixture shard queued for two seconds in both attempts. Its runner time rose from 392 to 524 s, setup from 45 to 51 s, and execution from 341 to 469 s. The ordinary job fell from 108 to 43 s, and its execution fell from 81 to 18 s with 40/40 task hits. The 571,077-byte archive saved in one second and restored in under one second. Dependency restores rose from 10 to 15. Warm runner usage grew by 0.70 minutes.

The docs plan ran static alone and passed in 68 s including the plan and gate jobs. The compatibility draft ran both Gallery and the browser unit lane and passed in 475 s on tested merge `d5b2f6e`. [Compatibility draft run](https://github.com/sigoai/sigo/actions/runs/48248257845)

### Full-matrix comparison

The Server sample's `ci:full` run checked out the same merge SHA `f7ffe09` as the incremental pair. All six proposed jobs passed. The full gate failed at 1,488 s, with the first completed failure at 406 s and 142.05 runner minutes (153 rounded). The last real-Core shard waited 346 s, then used 118 s for setup, 919 s for execution, 5 s for transfer, and 11 s for overhead. The mobile and Desktop checks and hardware GPU lane passed. [Full Server run and shadow artifact](https://github.com/sigoai/sigo/actions/runs/48251420319)

The shadow report found two failing groups outside the proposed plan. The browser group hit the older generic-font renderer fixture, which passed on the integration draft after switching to the bundled font. Two real-Core shards failed the cross-computer back-navigation case and the local presentation measurement timeout. Both cases had failed in the prior nightly. The back-navigation case passed three focused local runs with the pinned Core 0.1.22. The real-Core failures remain open for rollout acceptance. [Renderer failure](https://github.com/sigoai/sigo/actions/runs/48251420319/job/148123042445) [Real-Core shard 1](https://github.com/sigoai/sigo/actions/runs/48251420319/job/148123042476) [Real-Core shard 2](https://github.com/sigoai/sigo/actions/runs/48251420319/job/148123042576) [Prior nightly](https://github.com/sigoai/sigo/actions/runs/48225964103)

### Remaining rollout evidence

The passing cold cohort contains one Server run. Each passing warm configuration contains one run (Server at 625 s and three-shard Web at 589 s). Those observations exceed their P50 targets. The sample size cannot establish P95. The targets for ordinary PRs include queue time. Cold P50 and P95 must be at most 240 and 300 s. Warm P50 and P95 must be at most 120 and 180 s. Each cohort needs at least 20 successful gates to calculate P95.

Controlled fixed-tier reference pairs, runner-class comparisons, same-run artifact delivery, and hosted fork cache isolation remain unmeasured. Official Service approvals, Cloudflare promotion and rollback, and Desktop tag packaging require separate hosted evidence.

Compare the same tested tree, event, workflow revision, runner class, dependency-cache policy, shard selection and artifact mode for each cold/warm pair. Record whether the PR cache restored its base fallback before labeling a run cold. Change one knob per experiment. Manual shard dispatch uses the full tier, so timing from that dispatch belongs in its own cohort. Compare both gate time and summed runner minutes. If a variant is faster and uses more runner time, report both deltas and apply billing rates only once the runner class and billing terms are known. Retain failures and retries with the successful results.
