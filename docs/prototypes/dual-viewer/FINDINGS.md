# Sigo Dual-Viewer Protocol Measurements

Measured 2026-11-23 on macOS with `hc` 0.1.21, local Unix socket, protocol generation 1. **After a second active viewer attaches, the previous active viewer can still send input and resize the PTY on its own.** If Sigo promises that only the current controlling device can interact after taking control, this version of core's active attach does not enforce that guarantee—control arbitration must sit in a layer that gates all input and resize paths.

## Measured trace

Viewers A and B each opened an independent framed socket and attach channel to the same test terminal. Dimensions in the table are `cols×rows`; keys are the cumulative ASCII bytes received by the probe program from raw stdin. The probe reported its PID, received keys, and kernel-reported PTY size over a separate status socket. First test session: `hb-4f9lriko`, probe PID `45756`.

| Action                                                                            | PTY size | Cumulative keys | Viewer screen / protocol observation                                                                                                               |
| --------------------------------------------------------------------------------- | -------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A attaches active and types `A`                                                   | 96×30    | `A`             | A receives the program update                                                                                                                      |
| B attaches with `observe` declaring 40×12, then sends `DATA X` and `RESIZE 47×13` | 96×30    | `A`             | B negotiates successfully; first stream frame is actual size 96×30 followed by screen containing `A`. Probe sampled 0.4 s; `X` never reached stdin |
| A resizes to 98×31 and types `B`                                                  | 98×31    | `AB`            | B receives `RESIZE 98×31`, redraw containing `A`, then output containing `AB`                                                                      |
| B closes `observe` and reattaches as a normal active viewer (72×22)               | 72×22    | `AB`            | B receives initial screen containing `AB`; A stays connected                                                                                       |
| Previous viewer A types `C`                                                       | 98×31    | `ABC`           | B sees `C`; PTY size switches back to A                                                                                                            |
| B types `D`                                                                       | 72×22    | `ABCD`          | A sees `D`; PTY size switches back to B                                                                                                            |
| Previous viewer A sends only `RESIZE 107×34`                                      | 107×34   | `ABCD`          | PTY resizes without A typing first                                                                                                                 |
| A closes its transport while B stays online                                       | 72×22    | `ABCD`          | Program PTY size returns to B                                                                                                                      |
| While A is offline, B types `E`; A reconnects at 52×16 with `resumed: true`       | 72×22    | `ABCDE`         | A reads `E` from the initial screen; size and cumulative keys remain stable over 0.4 s                                                             |
| Reconnected A types `F`                                                           | 52×16    | `ABCDEF`        | B sees `F`. Probe PID matches initial PID; `A` through `F` each arrived exactly once                                                               |

## Replaying

A second independent session `hb-ujsyx89_` (PID `46259`) reproduced every dimension and keystroke in the table; both runs exited `PASS` and stopped their respective test cores.

Run from the repository root (requires Python 3 standard library and `hc` on `PATH`):

```sh
python3 docs/prototypes/dual-viewer/replay.py
```

Each run creates a random `HC_SESSION`, temporary `HOME` and XDG directories, and an explicit `HC_SOCKET`. It launches only the probe on that core, and on exit closes viewers, ends the probe, and stops the test core. `stdout` logs each step's reported rows/cols, PID, and hex input, printing `PASS` if all assertions succeed. The script never sends notifications to your main session.

## Scope of evidence

- Observe testing verified the terminal effect after core receives `DATA` and `RESIZE`, plus initial-screen and redraw frame ordering when negotiation succeeds. Screen assertions matched ASCII markers emitted by the probe rather than cell-by-cell VT screen comparison.
- Dual-active testing covered ordered operations across two live connections. Simultaneous race ordering, `FOCUS`, other input APIs, and other core versions were not tested.
- Reconnect testing covered dropping and reattaching a single local transport while core, probe, and B stayed alive; each key was sent once. There is still no experimental proof for deduplicating keys with unknown delivery outcomes across disconnect boundaries, so clients must not auto-replay them.
- The test viewers spoke the raw protocol directly without remote relay, desktop, or mobile UI, and did not test IME composition, rotation, or screen readers.
