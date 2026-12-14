# Relay experience with Secure channel (SIGO-763)

The v2 Web fixture enforces the Offline snapshot, live workbench paint, and terminal first-frame budgets in the full-tier `e2e-real-core` job. The job runs the Chromium Web project with one worker. Setting `SIGO_TEST_HC` selects seven real-core samples per measured scenario. The fixture-only pass uses one sample for the live workbench and retains its functional checks. [SIGO-751 v1 baseline](./relay-experience-baseline.md)

## Fixture and measurement

Two isolated herdr-core instances, their Host daemons, a Miniflare Account and Relay Service, and Chromium ran on an Apple M2 Max, macOS 27.2.1 (26B131). The toolchain used hc 0.1.23, Node 26.15.0, Bun 1.4.5, and Chromium 159.0.8154.6. The Web proxy adds 10 ms each way on Browser-to-Relay traffic (20 ms RTT). Account HTTP and Host-to-Relay traffic stay on loopback. One Chromium worker records seven independent trials. Each timed trial creates a fresh Relay, Account and pair of isolated Computers before the click is measured. Percentiles are nearest rank, so p95 is the slowest of seven samples.

| Scenario               | Start and finish                                                                                                                                                                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First enrollment       | Capture the click on a Computer in a fresh browser context. Require both a rendered Space and a confirmed live Environment across two animation frames. Verify one successful grant request, one new trusted browser Device on the Host, and one Relay admission.                                        |
| Trusted cold open      | Close the enrollment document and verify its socket closed. Open the same Computer in a fresh document with the same device identity and no preceding hover or focus warmup. Use the same live paint measurement and require one new Relay admission and reuse of the enrolled Device with no new grant. |
| Offline snapshot       | Capture the catalog's Open snapshot click for an unavailable Computer. Observe its cached Space row and not-live marker across two animation frames. Separately confirm the matching Workbench scene is visible with no cached terminal bytes. Wait for live confirmation after the Host returns.        |
| Terminal first frame   | Start at trusted cold open. The renderer records the first received frame after its surface is ready. A separate check verifies that the real terminal probe output is painted.                                                                                                                          |
| Terminal control       | Measure the first control acknowledgement from the trusted cold-open intent. In a separate phase, give control to a second viewer, capture the original viewer's intentional keydown and measure its new control acknowledgement. Verify exact new input bytes on the same PTY.                          |
| Warm switch            | Visit Computer A and then B. Return to A from My computers. Capture the click and the live workbench paint. The target socket stays open, with no new admission or post-intent carrier connection.                                                                                                       |
| Forced socket recovery | Drop and hold the browser socket until the workbench shows its reconnecting state. Verify that the Space and terminal content remain visible. Restore the proxy, emit the online event, and observe cursor resume and the workbench across two animation frames.                                         |

Live and Offline paint use an in-page DOM observer. They record the animation-frame timestamp for the first eligible frame and confirm the milestone in the next frame. The timed spec disables Playwright tracing because its DOM snapshot collection adds wall time to the render. It still writes the raw samples and captures diagnostic screenshots. The earlier v1 implementation read render milestones through the automation process. The v1 control duration began at Computer open. The review run used the integrated tree with the review fixes applied. Recovery in v2 deliberately holds the outage until the reconnecting state is observable, so the drop-to-paint duration includes that hold. These method differences affect the baseline comparisons.

## Results

The full-tier Chromium job enforces the offline snapshot, live paint, and terminal first-frame thresholds below.

| Scenario                         |                v1 p95 (ms) | v2 p50 (ms) | v2 p95 (ms) | CI p95 limit (ms) |
| -------------------------------- | -------------------------: | ----------: | ----------: | ----------------: |
| Offline snapshot paint           |                unavailable |        9.87 |       12.78 |             < 100 |
| First enrollment live paint      |                     2484.6 |      513.15 |      611.20 |            < 1800 |
| Trusted cold live paint          |                     2408.4 |      346.06 |      404.95 |            < 1400 |
| Terminal first frame             |                     3476.3 |      840.58 |     1083.39 |            < 2000 |
| Terminal rendered probe          |                     4423.4 |      983.87 |     1275.78 |                   |
| Terminal open to control         |                     3437.0 |      858.24 |      990.79 |                   |
| Input intent to control          |                unavailable |       78.32 |       89.06 |                   |
| Warm return live paint           |                      150.4 |       14.09 |       24.36 |                   |
| Held drop to cursor confirmation |  626.1 without outage hold |     3421.22 |     3449.14 |                   |
| Held drop to recovery paint      | 1022.4 without outage hold |     3490.53 |     3501.73 |                   |

[Raw v2 Web samples](./data/relay-experience-v2.json) · [Offline snapshot samples](./data/relay-experience-v2-offline.json)

The catalog prepares the authorized Environment and layout caches before offering Open snapshot. The enforced paint budget measures the first visible cached Space row with its stale-state marker. The raw report separately records the full Workbench scene observation, including the confirmation from Playwright. A temporary fixture change hid the actual cached Space row for 250 ms after the click and failed the named below-100-ms assertion at 259.15 ms p95. The full Workbench scene observation was 247.68 ms p95. Unchanged topic recovery transferred 1,643 B compared with 14,517 B initially. A small Layout edit transferred 445 B and changed catch-up transferred 3,387 B.

## Trusted Inbox exchange

In seven additional trusted opens, the authenticated Inbox snapshot arrived within the first client/Host exchange. The proxy forwarded only the first client frame and confirmed the next frame was held until the snapshot was observed. Carrier-to-Inbox p50 and p95 were 29.2 ms and 59.7 ms. After the ACK was released, click-to-painted-row p50 and p95 were 167.6 ms and 198.6 ms. The restarted Host published a new Inbox snapshot, while an unchanged reconnect preserved the prior snapshot mark. During a held reconnect, a second authorized channel changed an Inbox mark. The original Browser retained the visible row, discarded delivery on the old leg, and applied the mark via the replacement channel. [Raw Inbox timings](./data/relay-experience-v2-inbox.json)

## Native device verification

The native smoke uses the same two-computer real-core setup with an unshaped loopback link, the actual Expo debug shells, and the exact worktree JavaScript. The native first-screen metric starts when the terminal screen model starts, so it excludes app startup and navigation. Each native observation is a single smoke sample with an unchanged real PTY PID, grid, and input bytes.

On the iOS 27.1 simulator, the primary terminal painted in 308 ms after a cold app launch, the secondary painted in 212 ms after selecting it, and the retained primary painted in 271 ms on return. The return reused the primary handshake and existing channel count. RunningBoard suspended the same app for 47.2 seconds. On foreground, the resumed Environment cursor was confirmed 158 ms after the new handshake, and the terminal first frame followed at 304 ms after the handshake.

On the Android 16 (API 36) emulator, the fresh Debug build painted the primary terminal in 1,015 ms after a cold app launch, the secondary in 827 ms, and the retained primary in 1,288 ms. The return reused the primary handshake and retained the two existing channels. Returning from Home after 44 seconds brought the same task and app process back. Cursor confirmation and terminal first frame followed the new handshake after 170 ms and 516 ms, respectively. After resume, the selectable terminal screen text on both platforms matched the real PTY probe.

## Reproduce

```sh
pnpm build:e2e
SIGO_TEST_HC="$(command -v hc)" SIGO_TEST_SECURE_INBOX_SAMPLES=7 pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts --project web --workers=1 \
  tooling/tests/relay-experience-budget.spec.ts tooling/tests/secure-inbox.spec.ts
```

The Playwright output holds the raw samples, computed percentiles, and a timing overlay screenshot. The CI shard runs the one-exchange correctness scenario once. Set `SIGO_TEST_SECURE_INBOX_SAMPLES=7` to reproduce its timing sample. The paint budgets use seven real-core samples in both cases.
