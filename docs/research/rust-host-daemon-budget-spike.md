# Rust Host daemon and CLI budget spike (SIGO-819)

SIGO-819 checks whether the [ADR-0072](../adr/0072-rust-host-daemon-and-sigo-cli.md) budgets can be met before the Rust rewrite starts. The prototype links the real dependency set and measures each budget on macOS arm64 and Linux arm64. The spike changes four things. The hello budget becomes a p95, the per-terminal budget is split into idle and sustained output, latency is gated on the time spent inside the daemon, and macOS cold start has a fallback rule for hosts with slow process launch. It also finds that a listener-only restart cannot resume without gaps or duplicates. The ADR budget table now holds the revised values.

## Prototype

The code is on the local branch `prototype/rust-host-daemon-spike`, commit `c673c783`, under `prototype/sigo-spike/`. The branch has not been pushed yet. Pushing it needs maintainer approval. Raw console output is in `prototype/sigo-spike/results/`.

- **Dependency set.** Tokio, rusqlite 0.37 (bundled SQLite, WAL, one writer thread plus two `query_only` readers), aws-lc-rs (X25519 static key, ECDH, AES-256-GCM), clap 4 with the full P1 to P4 command skeleton from ADR-0063, `keyring` 3 (Apple Keychain on macOS; pure-Rust Secret Service through `zbus` on Linux), `tracing` with a non-blocking file appender, prost, serde_json, and mimalloc. Linux builds are static musl. The release profile uses fat LTO, one codegen unit, `panic = "abort"`, and stripped symbols.
- **Daemon.** One multi-threaded Tokio runtime with two workers listens on a Unix socket. It uses the mux from ADR-0072: `[stream u32][flags u8][len u32]` frames with OPEN, DATA, END, RESET, and a TRAILER carrying a Protobuf status. Prost-derived messages handle `Hello`, `Terminal/Attach`, and `Restart`. Terminal attach goes through `herdr-core` framed JSON-RPC with byte credits. Each terminal has a resume ring addressed by absolute byte offsets (256 KiB unless noted).
- **CLI.** `--help`, `version`, and `completion` run synchronously. `status` uses a current-thread runtime and sends `hello` over the socket. With no daemon, it prints "not running".
- **Restart.** The old process stops accepting new connections and stops its readers at a frame boundary. It closes the SQLite writer and writes an owner-only Protobuf handoff file containing rings, offsets, and sizes. It then `exec`s the new generation with the listening socket inherited (`SIGO_LISTEN_FD`) and exits. Clients reconnect into the inherited listener's backlog and resume from their cursor. An optional mode also passes the `herdr-core` connection fds and any bytes read but not yet parsed.
- **Not in the prototype.** Terminal records revision 6, Noise, the Relay, buf code generation (messages use prost derives), the Runtime process, and service registration. None of these sit on the paths measured here, except that record framing would add a few bytes per output frame.

## Environment

- **macOS**: Apple M2 Pro, 12 cores, 32 GiB, Darwin 27.2.0, rustc 1.99.1, `hc 0.1.23`. This is a developer machine, not a fixed runner. CrowdStrike Falcon and CorpLink endpoint agents inspect every `exec`. Load averages were 11 to 18 during the startup runs and reached 33 to 59 during the last latency run.
- **Linux**: Docker Desktop LinuxKit 6.5.11 aarch64 VM on the same Mac (12 vCPU, 7.7 GiB), Ubuntu 24.04 image, static musl build from `rust:1-alpine` (rustc 1.100.1), `hc 0.1.22` (pinned release, SHA-256 checked). Binaries ran from the container filesystem.
- **Bun baseline**: the current TypeScript CLI compiled with Bun 1.4.5 (`apps/cli` `build:binary`) from the same revision, cross-compiled for `bun-linux-arm64`.
- **Method.** Every process sample starts from fresh, isolated state after one excluded warm-up run. Percentiles use nearest rank. For startup, a trivial executable runs interleaved with the measured one: a 16 KiB C `main` on macOS and `/bin/true` on Linux. The paired difference is the cost above the process launch floor. Terminal measurements use an isolated `herdr-core` (`tooling/accept/isolated-core.sh` on macOS; a private `HOME` and `HC_SOCKET` in the container).

## Budget results

| Budget (ADR-0072 before this spike)                                        | macOS arm64                                                                                                                                                | Linux arm64                                                                                         | Verdict                                                                                              | Revised value                                                                                                                                                                                                  |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--help` / `status` cold start, p50 <= 5 ms, p99 <= 15 ms                  | `--help` 10.7 / 30.0 ms, `status` 10.7 / 29.6 ms. Process floor 6.0 / 18.0 ms. Cost above floor: 4.8 / 19.1 ms, or 1.6 / 8.9 ms without Security.framework | `--help` 1.12 / 5.05 ms, `status` 2.08 / 7.79 ms                                                    | Met on Linux. Not met on the macOS developer machine (see below)                                     | Target unchanged on the fixed runner. Where the launch floor exceeds 2 ms p50, gate on cost above the floor: p50 <= 2 ms, p99 <= 10 ms. CLI paths must not load Security.framework or CoreFoundation at launch |
| Bun baseline for comparison                                                | `--help` 31.0 / 42.0 ms, `status` 34.8 / 42.0 ms                                                                                                           | `--help` 47.8 / 111.2 ms, `status` 51.4 / 125.8 ms                                                  | Rust is 3x (macOS) to 25x (Linux) faster at p50                                                      | n/a                                                                                                                                                                                                            |
| Daemon start to `hello` <= 50 ms                                           | p50 16.1, p95 24.4, p99 28.0 ms. With aws-lc on the hello path: p50 43.0, p99 64.5 ms                                                                      | p50 7.6, p95 20.0, p99 83.4 ms                                                                      | Met when aws-lc and keychain work stay off the hello path. Linux p99 breaches                        | p95 <= 50 ms. The first aws-lc random-number generator use and the keychain read must stay off the hello path                                                                                                  |
| Idle memory <= 20 MiB footprint / PSS                                      | 8.8 MiB footprint (RSS 17.0 MiB)                                                                                                                           | 19.3 MiB PSS by default. 11.8 MiB with `MIMALLOC_ARENA_EAGER_COMMIT=0` and `MIMALLOC_PURGE_DELAY=0` | Met. Linux needs the mimalloc options to keep headroom                                               | Unchanged. Linux sets the mimalloc options in code                                                                                                                                                             |
| Peak memory under sustained output plus a large replica snapshot <= 60 MiB | 31.5 to 32.3 MiB (RSS 40 MiB)                                                                                                                              | 58.3 MiB default. 36.0 MiB tuned                                                                    | Met                                                                                                  | Unchanged                                                                                                                                                                                                      |
| Per attached terminal <= 400 KiB                                           | 164 to 174 KiB idle. 454 to 615 KiB with sustained output                                                                                                  | 615 KiB idle and 1,199 KiB busy by default. 288 KiB idle and 465 KiB busy tuned                     | Met for idle terminals. Not met under sustained output                                               | <= 400 KiB for an idle attached terminal. <= 640 KiB for a terminal sustaining output, including its 256 KiB resume ring                                                                                       |
| Latency the daemon adds, p99 <= 1 ms                                       | Inside the daemon: input 9 / 63 / 164 us, output 14 / 29 / 171 us over three runs. End-to-end paired delta: 106 / 894 / 4,607 us                           | Inside the daemon: input 39 us, output 48 us. End-to-end delta 2,376 us                             | Met inside the daemon. End-to-end fails under host load                                              | Unchanged value. Gate on the time inside the daemon every run, and on the end-to-end delta only on an otherwise idle fixed runner                                                                              |
| Local client resumed after restart < 100 ms                                | Disconnect to first resumed output: p50 17.6, p99 58.0 ms (handing off the core connections). p50 24.0, p99 69.9 ms (reattaching)                          | p50 2.4, p99 5.0 ms (handing off). p50 14.2, p99 23.8 ms (reattaching)                              | Latency met. No gaps and no duplicates only when the `herdr-core` connections are handed off as well | Unchanged                                                                                                                                                                                                      |
| Executable <= 15 MiB stripped                                              | 4.71 MiB. 6.86 MiB with an HTTP and WebSocket client                                                                                                       | 6.72 MiB. 9.04 MiB with an HTTP and WebSocket client                                                | Met                                                                                                  | Unchanged                                                                                                                                                                                                      |
| Idle CPU wakeups <= 1 per minute                                           | 0 in 180 s at steady state. 5 in the first 120 s after start, as idle blocking-pool threads exit                                                           | 0 in 180 s                                                                                          | Met                                                                                                  | Unchanged                                                                                                                                                                                                      |
| Dynamic completion; Relay ready after sleep                                | Not measured                                                                                                                                               | Not measured                                                                                        | Out of the spike's scope                                                                             | Unchanged                                                                                                                                                                                                      |

Bun binaries are 117.5 MB on macOS and 137.5 MB on Linux.

## Findings

### Cold start

Launch time on the macOS developer machine is mostly outside the executable. Even a 16 KiB C program needs 6.0 ms p50 and 18 ms p99 to start there, because two endpoint security agents inspect every `exec` and the host was heavily loaded. Inside `main`, `sigo --help` takes 0.15 ms p50 and 0.41 ms p99. Everything else happens before `main` runs.

Linking the Keychain (`keyring` with `apple-native`) pulls in Security.framework and CoreFoundation and adds about 3.3 ms p50 at every launch. Without the Keychain, the cost above the floor falls from 4.8 to 1.6 ms p50. Binary size alone costs nothing measurable: a 5 MB C binary added 0.3 ms p50.

The CLI and the daemon are one executable, so the Keychain should be loaded with `dlopen` only by commands that read credentials. Alternatively, credential access can be routed through the daemon. Linux, without endpoint agents, meets the budget with room to spare.

### Daemon start to hello

The first time aws-lc-rs draws random bytes, it spends 24 to 40 ms seeding its random-number generator. Initializing the library takes 41 us and loading the key takes microseconds. The prototype therefore loads the Noise static key on a blocking thread after `hello` is available. Only the Relay handshake needs the key.

The Keychain read is also off the hello path (8 ms p50 on macOS). On Linux it falls back to a file and reports `credentials: file_fallback` in `hello`, because the container has no Secret Service.

The Linux p99 outlier comes from creating SQLite (WAL plus migration) on overlayfs while the host was loaded: 79.6 ms in that sample against a 6 ms p50. A p95 gate reflects the user experience; the single worst sample does not.

### Memory

On Linux, mimalloc's default eager arena commit adds about 7.5 MiB of private anonymous memory at idle (14.9 against 7.3 MiB). About 4.5 MiB of Linux PSS is the static executable's own text, which nothing else shares. On macOS, the physical footprint does not count that text.

Two prototype fixes mattered. The ring evicts old bytes before appending, so the deque never doubles its allocation. Output is sent in chunks of at most 32 KiB instead of copying the whole backlog. After the fixes, ring size barely changes the per-terminal cost under sustained output: 486 KiB with a 64 KiB ring and 615 KiB with a 256 KiB ring on macOS. The rest is transient buffers (16 KiB read chunk, 32 KiB output copies, per-frame allocations) and allocator retention.

SIGO-828 should use vectored writes straight from the ring and reuse frame buffers. Until it does, 640 KiB is the realistic limit for a terminal with sustained output.

The 10 MiB replica snapshot is written as one transaction after it is fully decoded in memory, which is the worst case. Streaming the decode would lower the peak further.

### Terminal latency

With the core connection held open, the daemon forwards input in 2 to 6 us p50 and output in 3.5 to 8 us p50. Inside the daemon, p99 stays below 0.2 ms even at load average 59.

The end-to-end paired delta measures one extra process hop and one extra scheduler wakeup. With the host quiet, its p99 was 106 us. On a saturated host it reached milliseconds for direct core clients too: the direct p99 was 3.2 ms in the same run. The 1 ms target is realistic, but an end-to-end gate only means something on an idle runner.

### Restart and resume

Handing off only the listener works, and resume is well under 100 ms. On macOS, the 58 ms p99 is mostly the new process starting on a loaded host. Resuming the ring by cursor is exact: offsets had zero discontinuities in 140 restarts.

However, a fresh `terminal.attach` to `herdr-core` starts with a screen redraw. Any output the program writes while no attach exists is lost. Every test that reattached to the core saw either gaps or duplicates:

- macOS: 296 lines missing over 10 restarts in one run; 45 missing and 257 duplicates over 30 restarts in another.
- Linux: 526 duplicate lines.

The core has no way to replay bytes from an offset.

When the old process also hands the `herdr-core` connection fds and its unparsed bytes to the new process, there were no gaps and no duplicates in any of 70 restarts on both systems, and resume got faster. These connections are plain Unix sockets with no cryptographic state, so the reason ADR-0072 gives for rejecting live connection handoff (TLS state and AES-GCM nonce reuse) applies only to the Relay and Noise connections.

**Decision needed for SIGO-828:**

- Amend the Upgrades section of ADR-0072 to hand off `herdr-core` connections. The handoff includes the parser remainder and the credits still owed to the core.
- Otherwise, drop "no gap, no duplicate" from SIGO-828 and accept a snapshot boundary after every restart.

This spike does not change ADR text outside the budget table.

### Caller identification

The daemon combines peer credentials with the process start time:

- **macOS**: `LOCAL_PEERCRED`, `LOCAL_PEERPID`, and `proc_pidinfo(PROC_PIDTBSDINFO)` with microsecond start times.
- **Linux**: `SO_PEERCRED` and the `starttime` field of `/proc/<pid>/stat`.

On both systems, the uid, pid, and start time the daemon saw matched what the client reported about itself. Identification plus the re-check against pid reuse took 11 to 15 us on macOS and 37 to 39 us on Linux.

On Linux, a client running as another uid (`pwuser`) was identified correctly. Its privileged call was refused with `permission_denied`, while `hello` still answered. On macOS, a second-uid client was not tested (see Unverified).

Linux start times have clock-tick resolution (10 ms). On kernels 6.5 and later, prefer `SO_PEERPIDFD` so the identity is tied to the exact process.

### Executable size

A static musl Linux build of the dependency set is 6.72 MiB. Adding `reqwest` and `tokio-tungstenite` with rustls on aws-lc-rs, as a stand-in for the `sigo-service-client` crate, adds 2.3 MiB. A 15 MiB budget leaves about 6 MiB for the remaining modules.

## Unverified

- **macOS caller from a second uid.** This needs a second local user. Remedy: start the daemon with `SIGO_SPIKE_OPEN_SOCKET=1`, then run `sudo -u <other-user> target/release/spike-bench peer <state> --expect-denied`.
- **Fixed CI runners.** None of these numbers come from the fixed runner that ADR-0072 gates on. SIGO-822 and SIGO-827 should rerun the commands below on that runner, especially macOS cold start without endpoint agents.
- **Linux arm64 on bare metal or a cloud VM.** Linux numbers come from Docker on a loaded Mac. Remedy: run `scripts/linux-measure.sh` on a native arm64 host.
- **Linux with a running Secret Service.** The Linux keychain path ran only as the file fallback.

## Reproduce

Run these from `prototype/sigo-spike` on the `prototype/rust-host-daemon-spike` branch:

```sh
cargo build --release
target/release/spike-bench startup target/release/sigo --help --n 300 --baseline <trivial C executable>
target/release/spike-bench startup target/release/sigo status --n 300 --baseline <trivial C executable>
target/release/spike-bench hello target/release/sigo --n 50

ROOT=$(bash ../../tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
hc run --bg --no-parent --no-notify cat; hc run --bg --no-parent --no-notify cat
hc run --bg --no-parent --no-notify python3 scripts/seq.py
SIGO_STATE_DIR=$D SIGO_SPIKE_TRACE_LATENCY=1 target/release/sigo daemon run &
target/release/spike-bench latency "$HC_SOCKET" <cat address> <cat address> "$D" --n 5000
target/release/spike-bench peer "$D"
target/release/spike-bench resume "$D" <seq address> --rounds 30 --handoff-core
target/release/spike-bench resume "$D" <seq address> --rounds 30
bash scripts/memory.sh target/release/sigo target/release/spike-bench <fresh state dir> 10 16

bash scripts/linux-build.sh
bash scripts/linux-docker.sh <herdr-core linux-aarch64 dir> <Bun linux build dir> <arm64 image with python3 and pwuser>
```
