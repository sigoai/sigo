# Desktop startup: what a launch waits for

Measured on 2026-12-23 against `3a8af9687` (M2 Pro, 32 GB, macOS 27.2.1, automation build, isolated
core). Both builds ran alternately. The machine never met the quiet rule (load 6-190), so every
`gate2-startup` verdict is `fail` for load alone. Read the numbers as a comparison, not a baseline.

## The gate now stops on the composited prompt

`gate2-startup` used to stop when the VT grid held the prompt text, about 100 ms after spawn and
before any window existed. It now stops when a display shows the prompt and the pane has control.
The old point remains as `processSpawnToPromptTextMs`.

## Result

| Spawn to on-screen prompt                  |         Before |          After |
| ------------------------------------------ | -------------: | -------------: |
| Warm p50 / p95 (n=72 each)                 |   453 / 556 ms |   361 / 542 ms |
| 10 Spaces p50 (n=10 each)                  |         401 ms |         357 ms |
| 20 Spaces p50 (n=10 each)                  |         428 ms |         339 ms |
| Input to pixel p50 / p95 (n=120 each)      | 13.4 / 25.5 ms | 13.3 / 24.5 ms |
| First 12-pane footprint sample set, median |        169 MiB |        171 MiB |

On an earlier commit, three alternating passes gained 102, 14 and 138 ms at p50. In the slow pass
macOS itself took 150 ms or more to put an ordered window on screen, on both builds.

## What changed

- **First frame before the window shows.** The GPU was ready about 130 ms before AppKit reported the
  window visible, and wgpu refuses a drawable until then. A pane may now present at most two frames
  while its window is opening. Hidden, covered and minimized windows still present none.
- **No `git` process per Space.** `GetCatalog` found each checkout root with `git rev-parse`, one
  after another. It now reads the file system. `core.worktree`, `GIT_DIR` and `safe.directory` are
  not consulted; the result only feeds the Space name and checkout path.
- **GPU context prepared during launch.** No gain on a normal launch. With an empty shader cache, as
  after an update, p50 went from 2394 to 2205 ms (n=8 each).
- **Closed dialogs build no content, and the menu bar item follows the window.** About 8-14 ms.

## Dragging

The pane's `CAMetalLayer` is now a sublayer of the pane view, so real mouse drags were compared on
both builds at load 100-240:

- Divider: two drags each. The gap stayed 12 px wide in every captured frame and never reversed.
- Window corner: five drags each. The strip the content had not yet filled was 16 against 17 px at
  p50, 50 against 52 px at p90, and 83 px at most on both.

`gate8` could not see the divider in the dark theme: it looked for a strip that differed from both
panes by 18 levels, and the unfocused pane is closer than that to the ground. It now matches the
strip against the ground color. A drag that starts while another app is in front can miss the
divider; this happened on both builds (6 and 7 of 72 drags), so the gate activates Sigo again right
before it drags. With that, 16 of 16 drags were tracked.

Resize and tearing passed once on each build. Scrolling rendered about 320 frames in 6 of 6 repeats on
each build. An earlier run rendered none and still passed, so an empty scroll is now an error.

## Tried and dropped

- Mounting the sidebar and overlays after the first frame: 377-381 ms either way (n=14 each).
- Turning off the window open animation: 365 against 361 ms (n=16 each).
- Replacing only the retry sleep with an event: the last retry already ran within about 8 ms.

## What is left

A minimal AppKit window with one Metal layer takes about 174 ms here, so that is the floor.
NSH 0.10.1 starts its engine only after `applicationDidFinishLaunching:` when the app declares URL
schemes, because a launch link could otherwise arrive late. Removing the schemes from a test copy
gained 31-81 ms. Sigo needs its schemes, so this has to change upstream.
