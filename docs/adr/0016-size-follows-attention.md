---
status: accepted (rewritten 2026-12-11 to follow herdr-app's user-attention model; execution details revised by ADR-0028 and the 2026-12-03 revision below)
---

# Terminal Size Follows Attention

Originally, only input triggered taking control, so Sigo left TUI apps (Claude Code, Codex) anchored in the top-left corner with large empty margins after Herdr App typed last. The first fix made every attention transition take control (window focus, page foregrounding, every visible pane on mount or Tab switch, following tmux `window-size latest`). That diverged from Herdr App, which shares the same `herdr-core` terminals: switching windows made the two apps trade the grid back and forth, and every visible pane in a split took the grid even when the user was looking at only one of them.

## Decision

Follow herdr-app and herdr-core's ordered size control: the grid belongs to the viewer whose pane the user last attended to, and only user attention claims it.

- **User attention claims**: keyboard focus moving into the pane (click, pane navigation, opening a terminal, or a Space or Tab switch landing on it as the focused pane), a pointer press on its terminal screen (herdr-app's mouse-down `request_fit`), and input (typing, paste, reply). Claiming sends takeover + `RESIZE` at this pane's grid; when this client already holds control it re-sends `RESIZE` even at the same size, because the core hands the grid to whichever viewer resized last.
- **Passive events never steal**: mounting, becoming visible, the stage presenting a Tab in place, and the window or page returning to the foreground. Window foregrounding restores keyboard focus to the element that had it; like herdr-app ("Restoring the window's focus handle is passive"), that focus does not count as user attention. Passive events only fill a vacant terminal (no Sigo holder) that no other viewer resized during this mount, mirroring herdr-core's passive viewer, which claims only without a leader and a claimed size. Core does not expose whether a size was claimed before this mount, so a size change observed on the mount is the signal. _(2026-12-25 update, SIGO-1159: passive events no longer fill a vacant terminal either. [ADR-0095](./0095-control-survives-channel-reconnect.md) lets nothing but user attention take control, so a pane that opens or shows only observes until the user turns to it.)_
- **Yielding to other viewers**: while this client holds control, a PTY size change it neither sent nor laid out came from another viewer (Herdr App, `hc attach`). The pane stops following layout and pads at their size until the next user attention. Receiving "another device took control" never steals control back either.
- **Only the focused pane**: in a split, only the pane with keyboard focus claims; other visible panes keep whatever size the PTY has, like herdr-app.
- **Definition of attention**: any claim requires `document.visibilityState === "visible"`, `document.hasFocus()`, and the pane itself visible. Background windows and hidden background tabs ([ADR-0015](./0015-bounded-terminal-views-across-tabs.md)) never claim.
- **Claims wait for readiness**: before the first frame paints, the viewport is laid out, or the first control state arrives, a claim is held and fulfilled once ready; a held user claim outranks a later passive one.
- **Control and size move together**: resizing in the protocol already requires control ownership, so no separate "resize without input ownership" concept is introduced. Silent takeover failures do not show errors; the next user attention retries.
- Scrolling, hovering, wheel events, pane geometry changes, and uncommitted IME composition never claim.

## Terminal Peek exception

A [Terminal Peek](../design/decisions/0083-terminal-peek.md) opens in Observing. It never sizes the terminal by observing: the Host daemon's observing attach does not use size control ([ADR-0095](./0095-control-survives-channel-reconnect.md), SIGO-1159). Foregrounding, focusing, and resizing an Observing Peek leave the PTY at its current dimensions. The first key, paste, or terminal-screen click requests control and the Peek grid. That action's input is delivered under the acknowledged ownership generation. After taking control, the PTY follows geometry changes while the Peek holds control. If another viewer takes over, the next deliberate input can reclaim control.

## Considered options

- **Keep input-only takeover**: leaves blank margins every time the user switches terminals until they press a key.
- **Every attention transition takes control** (the 2026-11 decision, tmux `window-size latest`): window switches between Sigo and Herdr App traded the grid on every focus change, and every visible pane in a split claimed it.
- **Scale font size locally to fit**: mismatched aspect ratios still leave dead space on one axis, and font size shifts unpredictably as other devices type.
- **Treat pane resize as attention**: notice bars changing pane height would trigger instant tug-of-war loops.
- **Adopt herdr-core's `size_control` protocol in Companion**: core would arbitrate the leader exactly as for Herdr App, but Companion's lease model would have to defer size ownership to core notices. Deferred; the client-side rules above match its observable behavior except for terminals another viewer resized before this mount.

## Consequences

- With Sigo and Herdr App side by side, PTY size belongs to the app whose pane the user last clicked, focused, or typed in; switching windows alone changes nothing, and the other side pads until the user clicks its screen.
- Opening a terminal resizes the PTY because the opened pane gets keyboard focus. A terminal another viewer resized during this mount stays at their size when it merely becomes visible.
- Mobile follows the same rules ([decision 0207](../design/decisions/0207-the-phone-fits-the-terminal-it-opens.md)): opening a terminal and raising the keyboard for it claim, and so does input. A page shows one terminal, so there is no focus to move between panes, and a drag on the screen only scrolls. Editing a draft in the message box claims nothing; sending it does.

## 2026-12-02 revision (ADR-0028)

Once terminals stay mounted locally in the client ([ADR-0028](./0028-local-terminal-presentation.md)), attention semantics stay the same while execution changes:

- **Being mounted is not attention**: background mounted terminals do not take control; becoming visible is passive attention (see Decision).
- **Locally owned terminals track their pane size**: the layout engine computes pane sizes for every tab in the window, so terminals already owned by this device keep matching their pane dimensions even in background tabs and need no takeover or resize on return.
- **Takeover never blocks painting**: switching to a terminal owned elsewhere reflows and paints locally on the same frame while sending a combined takeover + `RESIZE` record over the live stream without waiting for an ack. The server assigns monotonic takeover generations reconciled via `takeId`, and input queues until confirmed. The old visibility-sequence wait is retired.

## 2026-12-03 revision (SIGO-299)

Keeping background terminals completely un-sized caused a visible double-paint when coexisting with Herdr App at different dimensions: clicking a background tab showed a local reflow first, followed 0.1–0.4 s later by a jump after `SIGWINCH`. We align with Herdr App's `fit_hidden_tabs`:

- **Pre-size after geometry settles**: for local-core mounted terminals, after mount and whenever window/layout geometry has stayed stable for ~1 s, pre-size panes across all Spaces and tabs in batches (current tab → current Space → remaining Spaces), skipping unchanged dimensions so programs redraw out of sight. Pre-sizing is still not attention: its lease immediately parks, accepts no input, leaves control status unowned, and does not affect presence. Opening the pane later takes control at the already-matching size with no `SIGWINCH`.
- **Never preempt another Sigo device**: if another Sigo device holds (or parked) a lease—or Quick Reply left ownership there—pre-sizing leaves it alone so PTY size stays with that device. _(2026-12-05 update, SIGO-364: the same holds when another Sigo stream shows the terminal without holding it: a visible observer reads the PTY at its current size, so a hidden pane elsewhere does not pre-size it; only gaining attention changes it. Separately, a window that never picked a Tab now pins the Tab it shows, so another device reordering Tabs no longer moves it to the new first Tab and turns the old one into a background Tab.)_
- **Never batch-trigger on window focus**: refocusing the window is passive (2026-12-11), avoiding resize wars with Herdr App.
- **Single-jump fallback on click**: if dimensions still differ on click (e.g., Herdr App reclaimed size, newly mounted before pre-sizing, or owned by another device), hold the previous scene while requesting the target size (taking control if owned elsewhere, for the focused pane only since 2026-12-11), waiting until the program settles at the target size (32 ms output quiet after the PTY reaches target dimensions, ignoring core's immediate post-resize resync) up to 150 ms before cutting over cleanly—falling back to local reflow on timeout. Only wait for programs that actually redraw on `SIGWINCH` (SIGO-296): the data-channel worker learns whether a program emits output within 150 ms after each PTY resize (excluding core's full-screen resync); once learned not to redraw (static output, finished commands), clicking cuts over on the same frame with local reflow as the final screen, while unlearned programs still wait. Remote computers continue using first-screen wait per the mount policy.

Trade-off: clicking the same terminal alternately in Sigo and Herdr App triggers one `SIGWINCH` on each side (matching Herdr App's own multi-window semantics), and between two concurrent Sigo windows the first to pre-size holds the parked lease while the second uses the single-jump fallback on click.
