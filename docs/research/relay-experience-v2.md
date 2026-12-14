# Relay experience with Secure channel (SIGO-763)

The v2 Web fixture enforces the Offline snapshot, live workbench paint, and terminal first-frame budgets in the full-tier `e2e-real-core` job. The job runs the Chromium Web project with one worker. Setting `SIGO_TEST_HC` selects seven real-core samples per measured scenario. The fixture-only pass uses one sample for the live workbench and retains its functional checks. [SIGO-751 v1 baseline](./relay-experience-baseline.md)

## Fixture and measurement

Two isolated herdr-core instances, their Host daemons, a Miniflare Account and Relay Service, and Chromium ran on an Apple M2 Max, macOS 27.2.1 (26B131). The toolchain used hc 0.1.23, Node 26.15.0, Bun 1.4.5, and Chromium 159.0.8154.6. The Web proxy adds 10 ms each way on Browser-to-Relay traffic (20 ms RTT). Account HTTP and Host-to-Relay traffic stay on loopback. One Chromium worker records seven independent browser contexts. Percentiles are nearest rank, so p95 is the slowest of seven samples.

| Scenario               | Start and finish                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First enrollment       | Capture the click on a Computer in a fresh browser context. Require both a rendered Space and a confirmed live Environment across two animation frames. Verify one successful grant request, one new trusted browser Device on the Host, and one Relay admission.                                                 |
| Trusted cold open      | Close the enrollment document and verify its socket closed. Open the same Computer in a fresh document with the same device identity and no preceding hover or focus warmup. Use the same live paint measurement and require one new Relay admission and reuse of the enrolled Device with no new grant.          |
| Offline snapshot       | Open the catalog while a previously seen Computer is unavailable. Capture the click on its Open snapshot link, and observe the not-live marker through two animation frames. Confirm the terminal is empty while offline and the not-live marker clears after the Host returns and confirms the live Environment. |
| Terminal first frame   | Start at trusted cold open. The renderer records the first received frame after its surface is ready. A separate check verifies that the real terminal probe output is painted.                                                                                                                                   |
| Terminal control       | A second browser viewer takes control first. Capture the original viewer's intentional keydown and use the time of its new control acknowledgement, with exact new input bytes on the same PTY.                                                                                                                   |
| Warm switch            | Visit Computer A and then B. Return to A from My computers. Capture the click and the live workbench paint. The target socket stays open, with no new admission or post-intent carrier connection.                                                                                                                |
| Forced socket recovery | Drop and hold the browser socket until the workbench shows its reconnecting state. Verify that the Space and terminal content remain visible. Restore the proxy, emit the online event, and observe cursor resume and the workbench across two animation frames.                                                  |

Live and Offline paint use an in-page DOM observer. They record the animation-frame timestamp for the first eligible frame and confirm the milestone in the next frame. The timed spec disables Playwright tracing because its DOM snapshot collection adds wall time to the render. It still writes the raw samples and captures diagnostic screenshots. The earlier v1 implementation read render milestones through the automation process. The v1 control duration began at Computer open. Recovery in v2 deliberately holds the outage until the reconnecting state is observable, so the drop-to-paint duration includes that hold. These method differences affect the baseline comparisons.

## Results

The thresholds apply to the controlled Chromium fixture. Live and first-frame limits leave room for hosted runner variation and keep the historical v1 p95 above the acceptance threshold.

| Scenario                         |                v1 p95 (ms) | v2 p50 (ms) | v2 p95 (ms) | CI p95 limit (ms) |
| -------------------------------- | -------------------------: | ----------: | ----------: | ----------------: |
| Offline snapshot paint           |                unavailable |       61.92 |       78.55 |             < 100 |
| First enrollment live paint      |                     2484.6 |      432.16 |      487.87 |            < 1800 |
| Trusted cold live paint          |                     2408.4 |      312.13 |      406.14 |            < 1400 |
| Terminal first frame             |                     3476.3 |      734.89 |      904.75 |            < 2000 |
| Terminal rendered probe          |                     4423.4 |      812.75 |     1025.59 |                   |
| Input intent to control          |           3437.0 from open |       71.86 |       72.87 |                   |
| Warm return live paint           |                      150.4 |       10.07 |       16.19 |                   |
| Held drop to cursor confirmation |  626.1 without outage hold |     3429.01 |    16003.48 |                   |
| Held drop to recovery paint      | 1022.4 without outage hold |     3502.00 |    16319.60 |                   |

[Raw v2 Web samples](./data/relay-experience-v2.json) · [Offline snapshot samples](./data/relay-experience-v2-offline.json)

A temporary fixture change kept the real Offline marker hidden for 250 ms after the click. Across seven samples, the measured p95 reached 247.05 ms and failed the named below-100-ms assertion. The same test passed at 78.55 ms after the delay was removed. The recovered unchanged topics transferred 1,647 B compared with 14,523 B at initial load. A small live Layout edit transferred 444 B, and changed catch-up across Environment, Layout, and Preview transferred 3,400 B.

## Trusted Inbox exchange

In seven additional trusted opens, the authenticated Inbox snapshot arrived within the first client/Host exchange. The proxy forwarded only the first client frame and confirmed the next frame was held until the snapshot was observed. Carrier-to-Inbox p50 and p95 were 30.2 ms and 52.4 ms. After the ACK was released, click-to-painted-row p50 and p95 were 201.1 ms and 1,008.5 ms. The restarted Host published a new Inbox snapshot, while an unchanged reconnect preserved the prior snapshot mark. During a held reconnect, a second authorized channel changed an Inbox mark. The original Browser retained the visible row, discarded delivery on the old leg, and applied the mark via the replacement channel. [Raw Inbox timings](./data/relay-experience-v2-inbox.json)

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
