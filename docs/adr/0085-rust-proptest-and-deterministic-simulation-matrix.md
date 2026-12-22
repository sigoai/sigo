---
status: accepted
---

# Rust Property-Based Testing (proptest) and Deterministic Simulation Matrix

Date: 2026-12-16. Decided in `SIGO-967` on delegation from the owner ("no legacy constraints, no technical debt, large changes are fine, follow Rust community best practices") as part of the Rust workspace refactoring map (`SIGO-957`); extends [ADR-0041](./0041-ci-tiers-and-trunk-promotion.md), [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md), [ADR-0079](./0079-rust-layer0-platform-and-types.md), [ADR-0080](./0080-rust-workspace-governance-and-harness.md), [ADR-0081](./0081-rust-protobuf-rpc-and-declarative-auth.md), and [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md).

Following the initial Rust rewrite (`SIGO-818`), core protocol codecs and stateful engines lacked property-based testing and deterministic crash/fault simulation: `sigo-records` relied on only two golden-vector tests, `ResumeRing` had three fixed unit tests, `turns/mod.rs` (4,123 LOC) had zero unit tests (with only three fixed real-process `SIGKILL` scripts), hot-upgrade handoff used a hardcoded `15ms` sleep without consuming `SIGO_UPGRADE_DRAIN_MS`, and `RuntimeSupervisor` had no `SIGTERM -> SIGKILL` escalation path. Meanwhile, [ADR-0041](./0041-ci-tiers-and-trunk-promotion.md) constrains the PR required CI tier to a 5-minute target and [ADR-0080](./0080-rust-workspace-governance-and-harness.md) upgrades `deny.toml` to `multiple-versions = "deny"`.

## Decision

### 1. Minimal `proptest` Dependency Footprint and Profile Plumbing

- **Workspace dev-dependency only**: Declare `proptest = { version = "1", default-features = false, features = ["std"] }` in root `[workspace.dependencies]` (pinning the release whose `rand` line matches the single one in `Cargo.lock`; `1.12` with `rand 0.10.x` since `tokio-tungstenite 0.30`) and reference it strictly under member `[dev-dependencies]`. Disabling `fork`, `timeout`, and `bit-set` prevents `bit-set` version splits under `multiple-versions = "deny"`, avoids redundant subprocess forking alongside `cargo-nextest`, and guarantees zero bytes added to the `<= 16 MiB` release binary or `<= 5 ms` CLI cold-start budget.
- **No extra PBT or concurrency model-checker crates**: Do not add `proptest-state-machine`, `proptest-derive`, `loom`, `shuttle`, or `turmoil`. Model-based tests drive pure state machines with typed `Vec<Op>` strategies; ADR-0082's single-owner Tokio Actors and short-lock `std::sync::Mutex` sections avoid custom lock-free atomics where `loom`/`shuttle` would otherwise justify production primitive shims.
- **Zero-coupling budget helper in `sigo-types` (`test-support`)**: Expose a tiny, `proptest`-free helper (`sigo_types::test_support::{PropTier, PropBudget, prop_budget}`) returning `(cases, max_shrink_iters, max_shrink_time_ms)` so tests never overwrite `PROPTEST_CASES` with hardcoded struct literals while keeping Layer 0a `sigo-types` free of `proptest`:
  - Explicit `PROPTEST_CASES` env var always wins verbatim for local reproduction;
  - `SIGO_PROPTEST_PROFILE=deep` (Nightly / `ci:full` / `workflow_dispatch`): `PropTier::Unit => 1024` cases, `PropTier::Sim => 256` cases, `max_shrink_iters = 4096`, `max_shrink_time_ms = 30_000`;
  - Default (`SIGO_PROPTEST_PROFILE=fast`, local `pnpm check:affected`, `pnpm rust:check`, PR required tier): `PropTier::Unit => 64` cases, `PropTier::Sim => 32` cases, `max_shrink_iters = 1024`, `max_shrink_time_ms = 10_000`.

### 2. Property-Based Testing (`proptest`) Coverage Matrix

Organize property tests in `tests/prop_*.rs` (or `#[cfg(test)]` tests prefixed `prop_`) and deterministic state-machine simulations in `tests/sim_*.rs` (or tests prefixed `sim_`).

#### P0 Core Crates (Mandatory)

1. **`sigo-records`** (`tests/prop_records.rs`, `tests/prop_reference.rs`, `Unit`):
   - Lossless `UpstreamRecord` / `DownstreamRecord` rev-7 roundtrip (including CJK/multibyte UTF-8, `holder.name` UTF-16 `<= 256` code-unit bound, finite positive `f64` `written_at`, `cursor.offset <= 2^53 - 1`, `Mount`/`Take`/`Control`/`Image`/`FileUpload`/`Colors`).
   - Streaming chunk-invariance: feeding concatenated frames split at arbitrary byte boundaries (including 1-byte chunks) into `RecordDecoder` equals frame-by-frame decoding.
   - Zero-copy fast-path equivalence: `encode_downstream_output_slices_into(id, a, b, out)` is byte-identical to `encode_downstream(Output { mount_id: id, data: [a, b].concat() })`.
   - Error-path buffer atomicity: failed `encode_*_into` restores `out` to its pre-call length with zero trailing garbage bytes.
   - Adversarial zero-panic decoding: arbitrary random, truncated, oversize, or malformed byte slices classify cleanly into `RecordFailureCode::{Truncated, TooLarge, UnknownType, OutOfRange}`, and `RecordDecoder` permanently latches its `failed` state after the first error.
   - `TerminalRef` (`reference.rs`): `parse_reference(&reference_selector(&loc), kind)` roundtrips arbitrary valid IDs containing `%`, `:`, `/`, `.`, and CJK characters; arbitrary UTF-8 (including malformed `%ZZ`, truncated `%A`, non-UTF-8 percent sequences, control chars) never panics; `resolve_reference` is deterministic with strictly lexicographically sorted `candidates`.
   - Complements `tests/golden_vectors.rs` (TS <-> Rust cross-language contract).
2. **`sigo-channel`** (`tests/prop_channel.rs`, `Unit` + `Sim`):
   - `device_signature`: arbitrary 64-byte and DER blobs never panic; `normalize_device_signature` is idempotent and always satisfies `is_low_s_device_signature`; valid low-S signatures roundtrip IEEE P1363 <-> DER identically.
   - `mux_frames` / `handshake`: `encode_open`/`decode_open` (rejecting `compressible = true` for `InteractiveTerminal`/`BackgroundTerminal`) and `encode_early`/`decode_early` roundtrip cleanly and never panic on arbitrary bytes.
   - `compression`: `try_compress_message` + `decompress_message` roundtrips `0..=256 KiB`, respects the `>= 1024 B` strict-shrink rule, and rejects bombs, truncation, and length mismatches without OOM or panic.
   - `CipherState` / `NoiseSender` / `NoiseReceiver`: arbitrary frame + `rekey_after_frames` schedules preserve nonce monotonicity across rekeys, decrypt identically, reject consecutive zero-frame rekeys (`received == 0`), and enforce `MAX_RECORDS_PER_KEY`.
   - `MuxSession` (`SessionState`/`StreamState`): arbitrary interleaved `Open`/`Send`/`Consume`/`Credit`/`Close`/`Reset` priority schedules preserve odd/even stream ID parity and monotonicity, `MAX_STREAMS = 128`, deadlock-free `CREDIT_WINDOW = 256 KiB` / `CREDIT_THRESHOLD = 128 KiB` flow control, strict `MAX_BUFFERED_BYTES` conservation (returns to `0` once streams retire/abort), and single-stream `RESET` isolation on `max_incoming_bytes` breaches.
   - Complements `tooling/check/channel-interop.mjs` (Rust <-> TS differential fuzzer).
3. **`sigo-terminal-streams`** (`tests/prop_resume_ring.rs` `Unit`, `src/control/core_tests.rs` `Sim`):
   - `ResumeRing`: random `(append_data, append_size, snapshot, from_snapshot)` sequences verified against an unbounded reference log assert: `VecDeque::capacity() <= max_capacity` after every append (preventing 256 KiB -> 512 KiB doubling and protecting ADR-0072's `<= 640 KiB/terminal` budget), exact `can_resume(cursor) == (start_offset <= cursor && cursor <= end_offset)` boundaries, exact byte-and-`SizeEvent` interleaving in `encode_chunk_into`, and tail/`last_evicted_grid` preservation across over-capacity `from_snapshot`.
   - Terminal control `ControlCore` (sans-IO state machine, [ADR-0095](./0095-control-survives-channel-reconnect.md)): random `Connect`/`Leave(departure)`/`SetVisibility`/`Take(resume, program)`/`FinishTake(attached)`/`Input(viewer, epoch)`/`Advance(time)` sequences, with takes interleaved across their core-attach suspension point, assert that every open lease writer is the lease's writer (no leak, no double close), a held lease belongs to a mounted viewer and a waiting lease to an app instance that can return, a resume never resizes, writes, or displaces an active holder, expired Control graces are released, strict `input(viewer, epoch)` acceptance, monotonic `epoch`, and `presence_for` deduplication capped at `MAX_RECORD_VIEWERS = 32`.
4. **`sigo-workspace-replica`** (`tests/prop_sort_key.rs` `Unit`, `tests/sim_replica_store.rs` `Sim`):
   - `sort_key`: arbitrary valid base62 pairs `a < b` (including adversarial `"0"`, `"000..."`, `"z"`, `"zz..."` prefixes) always yield `a < generate_sort_key_between(Some(a), Some(b)) < b`; repeated head/tail/midpoint insertions preserve strict total order; `order_task_insertion(k)` yields `k` strictly ascending keys inside `(prev, target)` and `None` when `prev == target`.
   - `preview_task_move` and `upgrade_workspace_outbox_mutation`: cycle freedom on arbitrary task trees, deleted node/ancestor rejection, `keep_position_in_parent` semantics, duplicate-free `project_id` cascade to all descendants, and lossless legacy outbox upgrade/archival rules.
   - Replica sync and outbox model (real `:memory:` SQLite `store.rs` vs in-memory reference oracle): arbitrary `apply_delta(seq, op)`/`enqueue`/`ack`/`stage_and_commit_snapshot`/`revoke_receipt`/`read_overlay` sequences verify gap detection (`seq > prev + 1`), idempotent replay (`seq <= prev`), outbox `(scope_id, workspace_id, mutation_id)` idempotency vs payload conflict, `Guest`/revoked rejection, atomic staged snapshot replacement, and optimistic overlay parity including soft-delete tombstones.

#### P1 High-ROI Pure / Lightweight Crates

5. **`sigo-rpc`** (`tests/prop_rpc.rs`, `Unit` + `Sim` with `tokio::time::pause()`): `OpenHeader`/`Trailer`/`ResponseFrame` roundtrip and malformed zero-panic; ADR-0081 hard deadline abort emitting `Trailer(DeadlineExceeded)` (never empty `Ok`), revocation/cancellation cleanup across all four streaming shapes, post-trailer frame rejection, and missing-trailer EOF error.
6. **`sigo-routines`** (`tests/prop_schedule.rs`, `Unit`): `parse_cron_expression` zero-panic/no-overflow on arbitrary UTF-8; `days_from_civil(civil_from_days(d)) == d` bijection across leap years; `compute_next_schedule_at(cron, t) == Some(next)` implies `next > t`, minute alignment, and exact cron field match including Feb 29 and Vixie `dom`/`dow` OR semantics.
7. **`sigo-release`** (`tests/prop_archive_path.rs`, `Unit`): every `Ok(rel)` returned by `validate_archive_entry_path` on arbitrary bytes/UTF-8 resolves strictly under `"sigo"` or `"web/..."` inside `dest_dir` with zero `..`, `.`, empty segments, leading `/`, `\`, NUL, or control characters.
8. **`sigo-inbox`** (`tests/prop_inbox.rs`, `Unit`): `compare_inbox_entries` and `icu_root_cmp` satisfy strict weak ordering (irreflexivity, asymmetry, transitivity, preventing `slice::sort` panics); `DesktopHandoffTracker` driven by `FakeClock` verifies 30s dwell, 2h TTL expiry, and return/open clearing.
9. **`sigo-access`** (`tests/prop_access.rs`, `Unit` + `Sim`): `validate_device_label` zero-panic and UTF-16/bidi/control constraints; `:memory:` SQLite model verifying single-use grant and Add-device code replay prevention, revoked devices never evaluating `is_active_trusted() == true`, and revocation dominance over pending approvals.

#### Explicitly Excluded from High-Frequency `proptest`

- `sigo-store` (`SchemaPlan` online-backup rehearsal and WAL checks): keep targeted deterministic fault-injection unit tests.
- `sigo-service-client` (Cloud API / JWKS HTTP and WS): keep local Worker contract tests (`worker_contract`).
- `sigo-platform` (OS FFI wrappers: keychain `dlopen`, `FSEvents`, `inotify`, `launchd`/`systemd`): keep targeted platform integration tests and `test-support` fakes.

### 3. Two-Layer Deterministic Simulation and Crash-Injection Matrix (ADR-0072 Mandatory)

#### 3.1 `sigo-bots::turn_machine` Durable Turn Crash Simulation

Depends on ADR-0082 extracting zero-I/O `crates/sigo-bots/src/turn_machine.rs` implementing `(TurnSnapshot, TurnEvent, UnixMs) -> Result<(TurnSnapshot, Vec<TurnEffect>), TurnError>` and `reconcile_on_startup(BotDurableState, UnixMs) -> Vec<TurnEffect>`, conforming to [bot-durable-turn-state-machine.md](../bot-durable-turn-state-machine.md) sections 3-7.

- **Layer A — In-Process Deterministic Crash Simulator (`crates/sigo-bots/tests/sim_turn_crash.rs`, `Sim`)**:
  - Uses `proptest` + `sigo_types::time::FakeClock` to generate arbitrary multi-turn traces (`SendMessage`, `SteerMessage`, `ToolCall { read | own_write | external_send }`, `AnswerDecision { approve | reject | stale_version }`, `AdvanceClock` triggering `DecisionExpired`, `CompactionRequired`, `StopTurn`, `ModelError`) with **`InjectCrash` at any `TurnEffect` step boundary**: before `RecordInFlight`, between `RecordInFlight` and `ExecuteExternalTool`, between `ExecuteExternalTool` and `CommitToolResult`, while `parked_decision`, and immediately before/after `CommitCompactionCheckpoint`.
  - Replays the identical `TurnEffect` stream against **both** an in-memory reference oracle and a real SQLite WAL `bots.sqlite` store, invoking real `reconcile_on_startup(now)` after every injected crash, and asserting six invariants:
    1. **Zero silent double-execution**: external sink execution count per `(bot_id, tool_call_id)` is always `<= 1`; interrupted `in_flight` transitions to `uncertain` and replay returns `outcome_unknown` without re-execution.
    2. **Monotonic taint**: once latched on a turn or compaction mirror, taint never clears across crashes, approvals, or compactions; `external_send` and `tainted && own_write` always park behind a single-use `(bot_id, tool_call_id, args_hash)` guardrail card.
    3. **Lease discipline and parked survival**: `has_pending_durable_work()` is `true` iff `status IN (running, compacting)` and `false` for `parked_decision` / terminal states; non-expired `parked_decision` turns survive crashes intact with unchanged card `id`/`version`.
    4. **Lossless compaction**: `bot_conversation_items` is append-only, `compaction_epoch` is strictly monotonic, verbatim constraint verification discards unquoted candidates, and stale `bot_cli_cursors` are deleted atomically on epoch advance.
    5. **Terminal immutability**: terminal states (`done`, `aborted`, `failed`, `interrupted`, `unanswered`) have `finished_at IS NOT NULL` and reject all subsequent transitions.
    6. **SQLite/oracle parity**: `needs_you_count`, Decision card CAS `version`, and the partial unique pending-intent index match the in-memory oracle identically.
- **Layer B — Real-Process `SIGKILL` Durability Proof (`crates/sigo/tests/bot_durable_turns_sigkill.rs`, `nextest` `process-heavy`)**:
  - Retained to verify the four mandatory OS-level `kill -9` + WAL recovery boundaries in [bot-durable-turn-state-machine.md](../bot-durable-turn-state-machine.md) section 8 (migrating raw `libc::kill` to `sigo-platform` safe signaling per ADR-0079).

#### 3.2 Hot-Upgrade `handoff` Three-Phase Drain, `RuntimeSupervisor`, and Rollback Simulation

Depends on ADR-0082's three-phase Drain coordinator (honoring `SIGO_UPGRADE_DRAIN_MS`, removing `15ms`/`20ms`/`25ms` blind sleeps) and single-owner `RuntimeSupervisor` Actor (`Drain -> SIGTERM -> SIGKILL`).

- **Layer A — In-Process Virtual-Time Async Simulator (`crates/sigo-daemon/tests/sim_upgrade_drain.rs`, `Sim`)**:
  - Uses `tokio::time::pause()` + `FakeClock` + in-memory fake `CoreSession` pipes + fake `RuntimeProcessHandle` + fake `UpdaterFs`/`HealthProbe` (zero wall-clock sleeps, zero spawned OS processes).
  - Fault-injection scenarios:
    1. **Frame-boundary terminal handoff**: sustained random PTY output chunks, `SizeEvent`s, `unparsed_inbound` bytes, and `outstanding_credit` across `export_for_handoff` -> `handoff.pb` -> `adopt_handoff` must produce **zero lost lines and zero duplicated lines**, preserve exact unparsed/credit state, and fall back to snapshot cleanly when a viewer cursor falls behind `ResumeRing.start_offset`.
    2. **Three-phase Drain and `SIGO_UPGRADE_DRAIN_MS`**: in-flight unary/streaming RPCs finishing before vs after `SIGO_UPGRADE_DRAIN_MS` must observe immediate Phase 1 admission rejection, `PrepareRestartResponse` / `Drain` trailer flush before stream close, immediate completion without blind sleeps once drained, and deterministic Phase 3 cancellation at the virtual deadline with zero leaked tasks in `TaskTracker`.
    3. **`RuntimeSupervisor` escalation and zero-idle boot**: responsive Runtime exits on `Drain`; `Drain`-ignoring Runtime receives `SIGTERM` at drain deadline; `SIGTERM`-ignoring Runtime receives `SIGKILL` after grace timeout and is reaped cleanly; absence of `runtime-state.pb` never spawns Runtime.
    4. **Updater activation and rollback**: replacement spawn failure, crash before `Hello`, stale version in `Hello`, or corrupt `handoff.pb` deterministically rolls back the `current` symlink, removes stale `handoff.pb`, records `daemon-health.json`, and re-launches the previous executable.
- **Layer B — Real-FD and Real-Process Integration Tests (`nextest` `process-heavy`)**:
  - Streamlined `terminal_streams_handoff.rs` (real Unix `SCM_RIGHTS` / inheritable FD adoption) and `update_rollback.rs` (real staged binary rollback), with all legacy wall-clock blind sleeps removed.

### 4. CI Execution Budget, `nextest` Grouping, and `proptest-regressions/` Policy

- **Local `pnpm check:affected` and PR Required Tier (`rust` job / `pnpm rust:check`)**:
  - Runs all `prop_*` and `sim_*` tests under default `SIGO_PROPTEST_PROFILE=fast` (`Unit = 64`, `Sim = 32`), scoped by `tooling/check/rust-affected.mjs` in `check:affected` and workspace-wide in `pnpm rust:check` / PR CI.
  - Target added wall-clock budget in `cargo-nextest`: `<= 5 s` on Ubuntu CI, preserving ADR-0041's 5-minute required tier target.
  - Committed `proptest-regressions/**/*.txt` seeds replay automatically before random generation at negligible cost.
- **Nightly (`schedule`) / `ci:full` / `workflow_dispatch` (Full Tier)**:
  - In `.github/workflows/ci.yml`'s `rust` job, when `needs.plan.outputs.force == 'true'`, execute a dedicated deep-stress step:
    - `SIGO_PROPTEST_PROFILE=deep cargo nextest run --locked --profile ci --workspace -E 'test(/^prop_|^sim_/) | binary(/^prop_|^sim_/)'` (`Unit = 1024`, `Sim = 256`);
    - Elevate `tooling/check/channel-interop.mjs` to `SIGO_FUZZ_ITERS=128` (vs `24` on regular PRs).
  - Nightly failures report through the existing `nightly-report` (`ci-nightly` issue) mechanism without blocking regular `main` releases (ADR-0041).
- **`nextest` test groups and Clippy compatibility**:
  - All `prop_*.rs` and `sim_*.rs` tests run in default parallel `nextest` slots (milliseconds, zero external processes).
  - Real-process tests (`bot_durable_turns_sigkill`, `terminal_streams_handoff`, `update_rollback`) stay in `.config/nextest.toml`'s `process-heavy` group (`max-threads = 2`, ADR-0080).
  - Under ADR-0080's two-pass Clippy (`--tests` allows `unwrap`/`expect`/`panic`), `prop_*` and `sim_*` tests compile without boilerplate `#![allow(...)]` while retaining `await_holding_lock = "deny"`.
- **`proptest-regressions/` persistence policy**:
  - Retain `proptest` default `FileFailurePersistence::SourceParallel("proptest-regressions")`.
  - Passing runs produce zero working-tree changes. Whenever a property test exposes a real defect locally or in Nightly (reproduced locally from the logged seed), commit the minimized `crates/<crate>/proptest-regressions/**/*.txt` seed file alongside the fix as a permanent zero-latency regression test.

## Considered Options

- **Enabling `proptest` default features (`fork`, `timeout`, `bit-set`)**: Rejected because `bit-set` risks duplicating `Cargo.lock`'s `bit-set 0.10.0` under ADR-0080's `multiple-versions = "deny"`, while `fork`/`timeout` pull `rusty-fork`/`wait-timeout` and duplicate `cargo-nextest`'s superior per-test process isolation.
- **Adding `proptest-state-machine`, `loom`, `shuttle`, or `turmoil`**: Rejected because ADR-0082 isolates async coordination into single-owner Actors and short-lock `std::sync::Mutex` sections without custom lock-free atomics; `loom`/`shuttle`/`turmoil` require intrusive production primitive shims, whereas plain `proptest` `Vec<Op>` models plus virtual-time Actor/Effect simulators achieve deterministic crash and interleaving coverage with zero production overhead.
- **Putting `proptest` inside `sigo-types/test-support`**: Rejected to preserve ADR-0079's zero-bloat Layer 0a `sigo-types` leaf crate invariant; exposing plain integer budgets (`PropBudget`) achieves uniform PR/Nightly scaling with zero `proptest` dependency in `sigo-types`.
- **Replacing real `SIGKILL` and FD-handoff process tests entirely with in-process simulation**: Rejected because OS-level SQLite WAL crash semantics (`kill -9`), `SCM_RIGHTS` / `FD_CLOEXEC` inheritance, and atomic symlink rollback still require a small real-process proof suite in `process-heavy`.
- **Running 1024+ `proptest` cases on every PR**: Rejected because high-case SQLite and async state-machine simulations would threaten ADR-0041's 5-minute required tier budget; splitting `fast` (PR) and `deep` (Nightly / `ci:full`) plus committed `proptest-regressions/` seeds gives both fast feedback and deep overnight coverage.

## Consequences

- `crates/sigo-types` (`test-support`) gains a zero-dependency `PropTier`/`PropBudget` helper alongside `FakeClock` (ADR-0079).
- Every Layer 1-4 crate in `/to-spec` -> `/to-tickets` receives an explicit, testable `prop_*` / `sim_*` deliverable list and invariant checklist rather than ad-hoc example tests.
- `.github/workflows/ci.yml` (`rust` job) gains conditional `force == 'true'` deep `proptest` + elevated `channel-interop.mjs` stress execution backed by `nightly-report`.
- `GLOSSARY.md` requires no changes because all referenced product concepts (`Environment`, `Host daemon`, `Bot turn`, `Decision card`, `Workspace replica`, `Terminal ID`, `Observe`, `Take control`, `Handoff`, `Routine`) are already canonical there.
