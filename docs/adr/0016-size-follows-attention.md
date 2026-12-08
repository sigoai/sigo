---
status: accepted (trigger timing and visibility-sequence gating revised by ADR-0028; background mounted terminal sizing revised 2026-12-03 below)
---

# Terminal Size Follows Attention

Originally, only input triggered taking control: opening or focusing a terminal did not, so the PTY kept the dimensions of whichever client typed last. When Herdr App and Sigo viewed the same terminal and Herdr App had typed last, Sigo's different font size and pane aspect ratio left TUI apps (Claude Code, Codex) anchored in the top-left corner with large empty margins until the user pressed a key.

## Decision

Following tmux 3.1+'s default `window-size latest`, PTY dimensions follow whichever client most recently received attention:

- **Gaining attention takes control**: refocusing the window, returning a page to the foreground, mounting a visible pane (opening a terminal or reconnecting), or switching back to its tab takes control at this pane's dimensions. In split views, each visible pane takes control. Even if this client already holds control, it re-sends its size to reclaim dimensions modified by external clients (Herdr App, `hc attach`).
- **Triggered only on transitions (never polled)**: pane geometry changes alone do not count as gaining attention (otherwise the remote-input notice bar shortening a pane would immediately steal control back). Receiving "another device took control" never steals control back either—the client waits for the next attention transition, preventing ping-pong resizing.
- **Definition of attention**: `document.visibilityState === "visible"`, `document.hasFocus()`, and the pane itself is visible. Background windows and hidden background tabs ([ADR-0015](./0015-bounded-terminal-views-across-tabs.md)) never take control. _(The original requirement to wait for a server visibility-sequence ack on tab return was retired in ADR-0028.)_
- **Take control only after the first frame paints**: columns and rows depend on font metrics that are inaccurate before fonts and layout settle.
- **Control and size move together**: resizing in the protocol already requires control ownership, so no separate "resize without input ownership" concept is introduced. Silent attention-triggered takeover failures do not show errors; the next attention change or input retries.
- Scrolling, hovering, uncommitted IME composition, wheel events, and mouse clicks while not holding control still do not take control.

## Terminal Peek exception

A [Terminal Peek](../design/decisions/0083-terminal-peek.md) opens in Observing. Opening, foregrounding, focusing, and resizing its viewport leave the PTY at its current dimensions. The first key, paste, or terminal-screen click requests control and the Peek grid. That action's input is delivered under the acknowledged ownership generation. After taking control, the PTY follows geometry changes while the Peek holds control. If another viewer takes over, the next deliberate input can reclaim control.

## Considered options

- **Keep input-only takeover**: leaves blank margins every time the user switches back until they press a key.
- **Scale font size locally to fit**: mismatched aspect ratios still leave dead space on one axis, and font size shifts unpredictably as other devices type.
- **Treat pane resize as attention**: notice bars changing pane height would trigger instant tug-of-war loops.

## Consequences

- When two clients stay open side by side, PTY size belongs to the most recently focused client while the other displays padding until focused again.
- Opening a terminal now resizes the PTY, so tests that previously asserted unchanged PTY size on open assert program identity and keystrokes instead.
- Mobile (Expo native) follows its own input-first rules separately from the Web input layer.

## 2026-12-02 revision (ADR-0028)

Once terminals stay mounted locally in the client ([ADR-0028](./0028-local-terminal-presentation.md)), attention semantics stay the same while execution changes:

- **Being mounted is not attention**: background mounted terminals do not take control; only becoming visible (tab switch, opening a terminal, foregrounding the window) counts.
- **Locally owned terminals track their pane size**: the layout engine computes pane sizes for every tab in the window, so terminals already owned by this device keep matching their pane dimensions even in background tabs and need no takeover or resize on return.
- **Takeover never blocks painting**: switching to a terminal owned elsewhere reflows and paints locally on the same frame while sending a combined takeover + `RESIZE` record over the live stream without waiting for an ack. The server assigns monotonic takeover generations reconciled via `takeId`, and input queues until confirmed. The old visibility-sequence wait is retired.

## 2026-12-03 revision (SIGO-299)

Keeping background terminals completely un-sized caused a visible double-paint when coexisting with Herdr App at different dimensions: clicking a background tab showed a local reflow first, followed 0.1–0.4 s later by a jump after `SIGWINCH`. We align with Herdr App's `fit_hidden_tabs`:

- **Pre-size after geometry settles**: for local-core mounted terminals, after mount and whenever window/layout geometry has stayed stable for ~1 s, pre-size panes across all Projects and tabs in batches (current tab → current Space → remaining Spaces), skipping unchanged dimensions so programs redraw out of sight. Pre-sizing is still not attention: its lease immediately parks, accepts no input, leaves control status unowned, and does not affect presence. Opening the pane later takes control at the already-matching size with no `SIGWINCH`.
- **Never preempt another Sigo device**: if another Sigo device holds (or parked) a lease—or Quick Reply left ownership there—pre-sizing leaves it alone so PTY size stays with that device. _(2026-12-05 update, SIGO-364: the same holds when another Sigo stream shows the terminal without holding it: a visible observer reads the PTY at its current size, so a hidden pane elsewhere does not pre-size it; only gaining attention changes it. Separately, a window that never picked a Tab now pins the Tab it shows, so another device reordering Tabs no longer moves it to the new first Tab and turns the old one into a background Tab.)_
- **Never batch-trigger on window focus**: refocusing the window grants attention only to visible panes, avoiding resize wars with Herdr App.
- **Single-jump fallback on click**: if dimensions still differ on click (e.g., Herdr App reclaimed size, newly mounted before pre-sizing, or owned by another device), hold the previous scene while requesting the target size (taking control if owned elsewhere), waiting until the program settles at the target size (32 ms output quiet after the PTY reaches target dimensions, ignoring core's immediate post-resize resync) up to 150 ms before cutting over cleanly—falling back to local reflow on timeout. Only wait for programs that actually redraw on `SIGWINCH` (SIGO-296): the data-channel worker learns whether a program emits output within 150 ms after each PTY resize (excluding core's full-screen resync); once learned not to redraw (static output, finished commands), clicking cuts over on the same frame with local reflow as the final screen, while unlearned programs still wait. Remote computers continue using first-screen wait per the mount policy.

Trade-off: clicking the same terminal alternately in Sigo and Herdr App triggers one `SIGWINCH` on each side (matching Herdr App's own multi-window semantics), and between two concurrent Sigo windows the first to pre-size holds the parked lease while the second uses the single-jump fallback on click.
