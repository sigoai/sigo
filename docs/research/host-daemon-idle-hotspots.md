# Host daemon background hotspots (SIGO-1148)

Scope: reproduce and remove always-on Host daemon background loops that run with no clients,
keeping the ADR-0072 idle wakeup budget (`<= 1` CPU wakeup/minute with no connections) and the
terminal stream, input receipt, resume, and file watcher contracts intact.

## Changes and owners

| Hotspot                                                                                                                                                     | Owner before                                   | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Frequency after                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| H1 EnvironmentProjectionHub supervisor polled `live_core_sessions()` every 250 ms (no core) or 2 s (with watchers) and re-resolved sockets/SQLite each tick | `sigo-workbench` hub + `sigo-daemon` core pool | Supervisor now waits on watcher-exit, core lifecycle events, selection changes, and a filesystem watch over candidate core socket roots (`CoreManager::source_roots`). No periodic timer with a healthy watcher; overflow events trigger a rescan.                                                                                                                                                                                                                                                       | Event-driven only                                            |
| H1 core event feed started unconditionally at daemon boot, keeping `events.subscribe` alive with no clients                                                 | `sigo-inbox` projection + daemon boot          | `AgentProjectionManager::spawn` only starts the coalesced cache writer; `ensure_started()` starts the single shared core feed on first demand (Environment/Inbox/Agent/Layout requests, or boot when an active linked Computer has trusted devices or configured Bots/Routines).                                                                                                                                                                                                                         | Dormant with no demand                                       |
| H2 15 s active `hello` probe duplicated the 15 s `events.subscribe` heartbeat                                                                               | `herdr-client` session                         | Idle heartbeat treats a recent inbound event-stream `heartbeat` as liveness; if heartbeats stop, the active `hello` probe resumes and still detects a hung core or identity change. Power-resume probing is unchanged.                                                                                                                                                                                                                                                                                   | No duplicate probe while event heartbeat flows               |
| H4 Explainer follow-ups slept 4 s and read SQLite/constructed an HTTP client every tick, even unlinked                                                      | `sigo-daemon/explainer_follow_ups`             | Scheduler parks on shutdown, account-link generation changes (`RelayState::link_generation`), and explicit local-work wakes; reuses one ledger connection per tick, caches one signer/service client per link scope, and only schedules a 60 s timer for remote follow-up pull when linked with remote writes enabled (Service has no push channel; one pull per minute fits this worker's <=1/min wake budget without dropping queued follow-ups). Fast work retries at 500 ms, errors back off 4-60 s. | Unparked at boot/relink writes only; linked remote pull 60 s |
| H5 Explainer outbox slept 5 s and read `environment.sqlite`/SQLite every tick even unlinked or empty                                                        | `sigo-daemon/explainer_outbox`                 | Loop drains immediately, computes the earliest approved unfinished `offered_at` deadline (`Outbox::next_due_ms`), and otherwise parks on explicit submit/consent wakes and link changes with no timer. Deferred retries still fire at their exact deadline.                                                                                                                                                                                                                                              | Event/deadline only                                          |

No persisted schema or cross-version wire protocol changed. `environment.sqlite`, the explainer
outbox/ledger schemas, herdr OpenRPC contract, and `herdr.lock.toml` pin are unchanged, so
ADR-0090 migration/version negotiation is not required. `Outbox::next_due_ms` is a read-only query.

## Deterministic tests added

- `crates/sigo-workbench/tests/hub_event_driven.rs`: supervisor parks with no periodic source
  rescans and rescans on a new `.sock` filesystem event.
- `crates/sigo-inbox/src/projection/mod.rs` (`lazy_feed_tests`): core feed subscription is 0 at
  `spawn` and starts exactly once via `ensure_started`.
- `crates/herdr-client/tests/mock_core_session.rs`: event-stream heartbeats suppress duplicate
  active probes; probes resume after heartbeats stop.
- `crates/sigo-daemon/src/explainer_follow_ups/mod.rs` (`scheduler_tests`): unlinked and linked-idle
  (remote writes disabled) loops do zero periodic wakeups over one virtual hour; linked-idle with
  remote writes parks 59 s without waking and pulls at the 60 s budget cadence against a local
  fixture Service; exact scheduled delays for fast/pull/park outcomes.
- `crates/sigo-daemon/src/explainer_outbox/store.rs` and `explainer_outbox/mod.rs`: earliest
  approved/deferred retry deadline; unlinked outbox does zero periodic wakeups over one virtual
  hour.
- `crates/sigo-daemon/src/relay_link.rs`: link change notification bumps the watch generation and
  wakes waiters.

## Before/after measurement

Reproduce with `tooling/bench/host-daemon-idle-hotspots.py` (isolated `/tmp` root, real isolated
`herdr-core`, fresh `SIGO_STATE_DIR`, no daily core/state, no clients, unlinked):

```sh
cargo build -p sigo
# save the pre-change binary as before-sigo, the current binary as after-sigo, then:
python3 tooling/bench/host-daemon-idle-hotspots.py \
  --before before-sigo --after after-sigo \
  --out .scratch/sigo-1148/idle-before-after.json --window-sec 30
```

Local Apple Silicon run (debug profile, 30 s steady window after 3 s warmup, quiet machine not
enforced for this development check; fixed-runner 300 s release measurement remains owned by the
SIGO-1140 gate). Historical schema v1 output is preserved below; the current harness emits
`schemaVersion: 2` with per-scenario `scenarios[].results[].roles` and `io`/`rpc` attribution:

```json
{
  "scenario": "disconnected-idle-host-daemon-isolated-core",
  "results": [
    {
      "label": "before",
      "binary_sha256": "1f8d5b54f306ae1d4fffd387965c950ce286c78de2a57b9afc6aef6f3c53b7bb",
      "window_sec": 30,
      "warmup_sec": 3.0,
      "daemon": {
        "cpu_ms_per_min": 0.87,
        "wakeups_per_min": 130.0,
        "wakeups_total": 65,
        "physical_footprint_mib": 6.13
      },
      "core": {
        "cpu_ms_per_min": 0.17,
        "wakeups_per_min": 352.0
      }
    },
    {
      "label": "after",
      "binary_sha256": "a1c42a3418f2568d62e237263528e69f567f1ad2413ad826d972fa04cc372cfd",
      "window_sec": 30,
      "warmup_sec": 3.0,
      "daemon": {
        "cpu_ms_per_min": 0.0,
        "wakeups_per_min": 0.0,
        "wakeups_total": 0,
        "physical_footprint_mib": 5.94
      },
      "core": {
        "cpu_ms_per_min": 0.13,
        "wakeups_per_min": 328.0
      }
    }
  ]
}
```

Observed result: idle Host daemon wakeups fell from 130/min to 0/min in the daemon-only scenario,
clearing the <= 1/min budget. `herdr-core` wakeups are separately attributed and unchanged by
this ticket (its own background cost is not daemon-owned); it was not modified or re-pinned.

### Scenario coverage and limits

- Daemon-only (isolated core, no account link, no clients): measured before/after above, and
  re-checked with the extended schema (0.0 daemon wakeups/min).
- Mobile-attached and active-terminal scenarios are now supported and were measured locally with
  the real local Relay/account protocol fixture and a real isolated-core active terminal; see the
  extended harness section below.
- Desktop-attached/packaged-Desktop numeric measurements remain Unverified locally because no
  packaged automation `Sigo.app` candidate or fixed quiet runner is present; use `--desktop-app`
  and the SIGO-1140 Gate 10 harness on the reference runner.
- Desktop-owned loops (supervisor 250 ms, tray commits, local connection probes) and WebKit work
  belong to SIGO-1142/1143/1146/1150 and were not changed here.
- Residual always-on daemon timers not changed in this slice: Relay linked connection keeps the
  1 s clock/network `getifaddrs` wake check (H3) and 10 s control heartbeat; linked mobile Relay
  channels keep their 15 s channel keepalive; WatchLayout keeps its 1 s `.git` metadata poll (H6);
  EnvironmentStream keeps its 15 s heartbeat (H9); Workspace replica keeps its 15 s catalog
  refresh while a live scope exists (H10). When linked with trusted devices, the core event feed
  stays subscribed for push delivery; its external 15 s core heartbeat is not suppressed by the
  daemon. These require follow-up profiling at their owners before changing protocol timings.

## Preserved contracts and verification

- No changes to terminal byte path, input receipts, focus/control rules, ResumeRing, or handoff.
  Real-core integration suite (`SIGO_TEST_HC=$(command -v hc) cargo test -p sigo-daemon --test
  integration`) passed, including in-daemon hop latency p99 <= 1 ms, lossless same-daemon resume
  with 256 KiB ring overflow snapshot, multi-viewer presize parity, and layout watch.
- File watcher lost-event rescan: existing `sigo-files` overflow handling is unchanged; the new
  core-source watcher maps FsEvent::Overflow to a rescan wake and ignores unrelated paths.
- No background processes are left by the measurement script or tests; each uses an isolated
  temporary root and stops only its own daemon and core.

## Extended four-scenario harness (review follow-up)

`tooling/bench/host-daemon-idle-hotspots.py` now supports `--scenarios daemon-only,desktop-attached,mobile-attached,active-terminal` (or `all`) and reports per-process CPU, wakeups, physical footprint, process I/O counters from `proc_pid_rusage` (`pageins`, disk read/write bytes, logical writes), and client-observed RPC counters. `helpers/process-usage.c` prints the extended fields for both this script and Gate 10.

- **daemon-only**: unlinked isolated Host daemon + isolated core, no clients (measured locally; 0 wakeups/min for daemon, core separately attributed).
- **desktop-attached**: requires `--desktop-app <packaged automation Sigo.app>`; starts the isolated stack and packaged automation app, samples Desktop/daemon/core, and reads `test.runtimeMetrics.snapshot` deltas for environment RPC and tray counters.
- **mobile-attached**: starts the local fake GitHub/Account Service + Relay, links an isolated state directory with browserless device-code login, starts the linked Host daemon, holds a real trusted-device encrypted Relay channel as a mobile-style fixture, and samples daemon/core/fixture with the fixture limitation recorded explicitly (not the native Mobile app binary).
- **active-terminal**: spawns a high-output PTY producer in isolated `herdr-core`, attaches a real `sigo terminal attach` PTY client through the Host daemon, and attributes daemon, core, attach client, and PTY-child CPU/wakeups/I/O. RPC counts are client-harness-observed (one `terminal.list` + one attach stream); no daemon-internal RPC counter exists in this script.

Local verification on this Apple Silicon development machine (`target/debug/sigo`, 5 s steady window, 1 s warmup, same binary passed as `--before` and `--after` for harness smoke):

- `daemon-only`: measured, Host daemon `0.0` wakeups/min and `0.0` CPU ms/min, core separately attributed.
- `active-terminal`: measured, producer/PTY children and attach client attributed separately; daemon wakes only for active terminal traffic.
- `desktop-attached`: **Unverified** locally — no packaged automation `Sigo.app` was built in this session; harness path and limitation are implemented, run with `--desktop-app` on the reference/dev machine.
- `mobile-attached`: measured locally with built workspace Service/Relay workers (`pnpm exec turbo run build --filter=@sigo/server... --filter=@sigo/relay-worker... --filter=@sigo/web...`): connected fixture channel verified, daemon/core/fixture CPU/wakeups/I/O attributed, idle daemon wakeups ~180/min (linked Relay 1 s poll/10 s heartbeat cost, H3 residual) separate from core; it exercises the real local Relay/account protocol fixture, not the native Mobile app binary or UI. The release workflow builds those packages for Gate 10's mobile scenario.

Fixed quiet Apple Silicon reference-runner measurements (including Desktop/Mobile app binaries, 300 s windows, and release evidence) remain **Unverified** until run on the fixed reference runner via Gate 10 / `docs/agents/desktop-release-operations.md`.
