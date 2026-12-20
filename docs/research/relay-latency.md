# Relay latency and throughput measurement (SIGO-156)

**Partially verified.** In two rounds, local Worker idle echo p95 was **12.70 ms** and **13.72 ms**, both below the suggested 20 ms line. With sustained output of about 2.5 MiB/s, p95 was **15.99 ms** and **26.71 ms** respectively. In both rounds the unthrottled burst triggered a core repaint and lost part of the output. Cloudflare terminal data for overseas and mainland China is still to be measured.

## Environment

- 2026-11-29 09:33 and 09:38 (UTC+8), Apple M2 Pro, macOS 26.7.3 build 25G342 (Darwin 25.6.0 arm64). Node v26.3.1, Python 3.14.6, hc 0.1.22. The Host daemon and the local Worker were built from the repository baseline `da63852ec8bac63a0612d576a3e6a31bf8074828`, and the benchmark code is working tree changes on that baseline. A local Worker on Miniflare 4.20260730.0, a real Host daemon, and an isolated core were used on the same machine.
- The two local paths share the Host daemon and core, each with a fresh probe. Direct goes through the Host daemon's local HTTP API. Relay goes through the local Worker's real tunnel, device attestation, and encryption, with the account signed in using the GitHub stand-in from `mobile-account-site.ts`. The measuring client uses Node, `@sigo/relay/client`, and `@sigo/relay-tunnel`.
- The tables below take the rerun of the final script at 09:38. Each round has 800 echo timings plus counts of first frames, bytes sent and received, repaints, and resize events. The rerun record also saved the isolated core's socket. A repository check ran at the same time between the two rounds, and background system load was not controlled. [Final round JSON](./data/relay-latency-local.json) | [First round full result JSON](./data/relay-latency-local-first.json)

## Measurement method

- **Echo**. The client sends one `e`, and the probe, after reading it from the raw PTY, outputs an echo with a unique sequence number. Timing stops when the client obtains screen data containing the complete echo, using the same client's monotonic clock. Each load sends at most 200 serial times. Load samples require that the probe is still outputting when it writes the echo, and statistics use nearest rank.
- **Throughput**. The probe continuously writes 12,800 numbered records of 4 KiB, 50 MiB in total. Elapsed time runs from the client sending the start byte to receiving the end marker, and effective throughput counts only complete, de-duplicated records the client received, including the records' own numbers and line endings. During the output phase the client counts core CAN + DECSTR repaint prefixes, and also records resizes. When fixed-grid output shows a repaint and missing records, backlog truncation can be recognized. Another 50 MiB is fed evenly over about 20 seconds while echoes are collected. [hc 0.1.22 attach protocol](https://github.com/herdrdev/herdr-core/blob/v0.1.22/schema/README.md#attach-streams) | [core's redraw branch and prefix](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/viewers.rs#L193-L224) | [DECSTR draw sequence](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/ghostty-vt/src/lib.rs#L701-L715)
- **First screen**. From opening the terminal, counting the authorization, terminal directory query, and attach that the path needs, until the client reads the first non-empty screen data. For relay, with the account already signed in, first connection uses a new device key and actually exchanges a grant. Reconnect clears the AccessSession and keeps the same device key. Both fetch the account JWT used for the tunnel. Direct exchanges a local credential once in each of the two. Each first screen is measured once. All items are timed at the transport layer.

## Results

| Path         | Load             | Samples | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| ------------ | ---------------- | ------: | -------: | -------: | -------: | -------: |
| Local direct | Idle             |     200 |     2.27 |     4.70 |    16.34 |    23.26 |
| Local direct | Sustained output |     200 |     2.42 |     4.58 |     6.85 |    13.19 |
| Local Worker | Idle             |     200 |     8.44 |    13.72 |    19.93 |    31.28 |
| Local Worker | Sustained output |     200 |    10.05 |    26.71 |    48.12 |    74.65 |

| Path         | 50 MiB scenario   | Elapsed (s) | Received (MiB) | Effective throughput (MiB/s) | Repaint / resize events |
| ------------ | ----------------- | ----------: | -------------: | ---------------------------: | ----------------------: |
| Local direct | Unthrottled burst |       1.805 |          50.00 |                        27.70 |                   0 / 0 |
| Local direct | Sustained output  |      19.985 |          50.00 |                         2.50 |                   0 / 0 |
| Local Worker | Unthrottled burst |       1.078 |          33.98 |                        31.52 |                   4 / 0 |
| Local Worker | Sustained output  |      19.991 |          50.00 |                         2.50 |                   0 / 0 |

| Path         | First screen, first time (ms) | First screen, reconnect (ms) |
| ------------ | ----------------------------: | ---------------------------: |
| Local direct |                         32.84 |                        21.68 |
| Local Worker |       181.32 (includes grant) |      61.43 (same device key) |

In the final round, the local Worker received 35,635,200 / 52,428,800 bytes during the burst phase, 16,793,600 bytes (16.02 MiB) short. The first round received 48,230,400 bytes (46.00 MiB) with 1 repaint. Neither round's burst had resize events, and the amount of missing output matches the core's 4 MiB lagging redraw behavior. In both rounds the sustained phase received all records, and for each path in each round 200 echoes marked by the probe as occurring under load were obtained.

| Deployed Cloudflare vantage point | Result     | Gap                                                                                                  |
| --------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------- |
| Overseas                          | Unverified | Japan and Singapore are candidate egress points; no dedicated test account session.                  |
| Mainland China                    | Unverified | No client confirmed to egress from a target mainland carrier, and no dedicated test account session. |

The official `https://api.sigo.sh/.well-known/sigo` returned HTTP 200 from the executing machine, protocol metadata version 1, with a `CF-Ray` suffix of `NRT`. The Worker control plane showed 100% of traffic pointing to version `e7d6e88f-b776-485a-a496-8c9a922fb4e6` at that time. The same service's `/cdn-cgi/trace` identified the egress IPs of the executing machine and one connected remote machine as `SG` and `JP` respectively, both connecting to `NRT`. This probe verifies the public entry point and the geographic identification of egress IPs. Terminal tunnel latency, physical location, and Durable Object location are still unmeasured.

## Phase decisions

- **Local relay**. Idle p95 was below 20 ms in both rounds. Under sustained output p95 is between 15.99 and 26.71 ms, and the burst triggers a repaint and loses about 4-16 MiB of intermediate data. Whether the deployed relay can meet same-city p95 < 80 ms remains to be measured.
- **WebRTC**. Stays in phase 6 for now. Local idle echo already meets the target. The relay's burst result is also affected by the core's redraw and local machine load, and the existing results are not enough to move direct connection earlier. Use real Cloudflare data to judge whether same-city and cross-network latency exceed the target, and re-measure burst loss and echo under load at the same time.
- **Domestic alternative relay**. Deferred, not yet a project. First pin the Host daemon and Worker versions, run one full-load measurement each from mainland China and overseas, and record city, carrier, whether a proxy is used, and p95/p99. If the mainland path persistently exceeds the target or has significant jitter, then compare Docker self-hosting or a domestic cloud relay from the same vantage point.

## Re-running

From the repository root run `pnpm build`; the full commands for each mode were recorded in the historical `tooling/bench/relay-latency.ts` script (deleted at ADR-0087 cutover). Local example:

```sh
node tooling/bench/relay-latency.ts local \
  --site '本机回环 / macOS' --output .scratch/relay-local.json
```

Online runs use a dedicated test account. First run `deployed-host` on the Host daemon host, and use the test account to confirm the CLI short code. Then copy the generated description JSON to the observing machine and keep the host running. On the observing machine, sign in to that service's Web site with the same test account, get the Bearer session from that site's local storage item `sigo-account:<service origin>`, and set it as `SIGO_BENCH_ACCOUNT_BEARER`. Pass it to the environment variable via the terminal's hidden input; do not write the session credential into the description file, command-line arguments, logs, or the report. After confirming the HTTPS origin in the description is the expected service, run `deployed-client`. Use a fresh probe at each vantage point, press Ctrl+C to stop the host when done, then sign out of the test account's Web session. Every host start registers an isolated computer and consumes the test account's quota, and after the host stops the cloud still keeps that registration. The raw JSON refuses to overwrite an existing file.
