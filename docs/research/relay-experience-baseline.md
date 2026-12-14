# Relay experience baseline (SIGO-751)

This baseline records the Web experience over the v1 per-request Relay tunnel. The Playwright spec checks that each scenario completes and writes latency percentiles without enforcing a budget. [ADR-0066](../adr/0066-one-secure-channel-per-device-and-environment.md)

## Environment and method

The browser, local Miniflare Worker, two real Host daemons, and two isolated herdr-core instances ran on the same machine. The JSON report records machine, browser, sample count, and Git revision. Browser-to-Relay TCP traffic passed through a loopback proxy that adds 10 ms for each direction. Account HTTP and Host daemon-to-Relay traffic used the local fixture directly. Percentiles are nearest rank, in milliseconds.

The browser monotonic clock starts a sample immediately before the interaction. Each projection sample records time from intent to the WebSocket open, from open to the first authenticated response headers, from headers to the first parsed projection snapshot, and from intent to the first confirmation that the projection is fresh. Workbench paint includes observing the active scene and allowing two browser animation frames. Terminal paint additionally verifies that the PTY probe output is visible. These paint readings include browser automation observation time.

| Scenario             | Start and finish                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First enrollment     | Click a Computer in My computers with a fresh browser profile. Record the projection phases and active workbench paint. Verify the browser requests an enrollment grant.                  |
| Trusted cold open    | Reload the Computer catalog into a fresh document in the same browser profile, then click the same Computer. Verify the browser reuses its device key by observing no new grant.          |
| Terminal first frame | Start with the trusted cold-open click. Record when the renderer receives its first screen and when the probe output is visible.                                                          |
| Terminal control     | Start with the trusted cold-open click. Record the successful takeover acknowledgment separately and verify the next input reaches the PTY.                                               |
| Socket recovery      | Destroy the browser proxy's live sockets. Record projection phases, restored live state, and paint of the active workbench.                                                               |
| Warm switch          | Visit both Computers, returning through browser history to keep the same browser runtime. Reopen the previously visited Computer from My computers and record the active workbench paint. |

The v1 client has no Offline snapshot paint to record. The warm-switch sample uses the existing visited-Computer path, before ADR-0066 introduces pre-warmed connections. Results characterize a loopback fixture and include the effect of the local machine's load.

## Results

The measurement used macOS 27.2.1 build 26B131 on an Apple M2 Max, Chromium 159.0.8154.6, Node 26.15.0, Bun 1.4.5, and hc 0.1.23. The v1 protocol was built on commit `a52e840e7491f4d313bd35bf1291d8df9561eef9` with the SIGO-751 client and fixture instrumentation in the working tree. [Measurement JSON](./data/relay-experience-v1.json)

| Scenario             | Phase                        | p50 (ms) | p95 (ms) |
| -------------------- | ---------------------------- | -------: | -------: |
| first-enrollment     | `carrier-connected`          |   1170.6 |   1306.7 |
| first-enrollment     | `handshake-complete`         |     37.3 |     48.4 |
| first-enrollment     | `first-snapshot:environment` |      2.6 |      4.2 |
| first-enrollment     | `live:environment`           |   1209.2 |   1351.1 |
| first-enrollment     | `live-painted`               |   1988.9 |   2484.6 |
| trusted-cold-open    | `carrier-connected`          |    482.0 |   1390.8 |
| trusted-cold-open    | `handshake-complete`         |     35.6 |     51.2 |
| trusted-cold-open    | `first-snapshot:environment` |      1.6 |      2.0 |
| trusted-cold-open    | `live:environment`           |    523.6 |   1441.3 |
| trusted-cold-open    | `live-painted`               |   1275.7 |   2408.4 |
| terminal-first-frame | `terminal-first-frame`       |   2011.4 |   3476.3 |
| terminal-first-frame | `terminal-painted`           |   2517.4 |   4423.4 |
| terminal-control     | `terminal-control`           |   1978.5 |   3437.0 |
| socket-recovery      | `carrier-connected`          |    254.4 |    571.0 |
| socket-recovery      | `handshake-complete`         |     48.6 |     80.4 |
| socket-recovery      | `first-snapshot:environment` |      2.5 |      4.0 |
| socket-recovery      | `live:environment`           |    289.2 |    626.1 |
| socket-recovery      | `resumed`                    |    289.2 |    626.1 |
| socket-recovery      | `live-painted`               |    460.2 |   1022.4 |
| warm-switch          | `live-painted`               |    108.9 |    150.4 |

## Re-run

Use Node 26, the repository-pinned Bun and an installed `hc`, then run:

```sh
pnpm build:e2e
SIGO_TEST_HC="$(command -v hc)" SIGO_TEST_PERF=1 pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts tooling/tests/relay-experience-budget.spec.ts --workers=1
```

The spec writes `relay-experience.json` under its Playwright output directory. The perf lane records seven samples per scenario. The default lane records one sample.
