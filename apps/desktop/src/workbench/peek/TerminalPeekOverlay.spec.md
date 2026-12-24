---
board: TerminalPeek
component: apps/desktop/src/workbench/peek/TerminalPeekOverlay.tsx#TerminalPeekOverlay
ticket: SIGO-1111
---

# TerminalPeekOverlay

Detached floating terminal peek covering the panes with no scrim (`Decision 0083`, `DP-064..071`, `DU-012`).

## Structure

- Absolute floating container positioned over the pane stage (`top-[48px]`, `bottom-[6px]`, `left-[272px]` or `left-[6px]` when sidebar collapsed, `right-[6px]`), `bg-surface-modal`, `border-line-overlay`, `rounded-(--radius-card) corner-squircle`.
- 40px header: `AgentMark`, title, `StateMark` + label (`Working` while the agent works), optional `from <parent>` button, `You took control` indicator, `Open as pane Cmd+Enter`, `More actions`, `Close peek`.
- The body mounts the shared `TerminalSearchBar` (`Cmd+F`) over the top right of the screen while the peeked pane's search is open. There is no search button.
- An operation that this agent asks approval for is a message below the screen with `Approve` and `Decline` (`PaneApprovalBar`, SIGO-1216).
- 28px status strip (hidden in `control` and `loading`), terminal surface body (`sigo.pane`) with floating `Fit view` / `Actual size` button, optional helper chips bar, and 30px footer with key hints and PTY dimensions.

## Variants

- `observing` (default), `fitted`, `control`, `exited`, `loading`, `nested`, `menu`.

## States

- `peek`: observing / fitted / control / exited / loading / failed
- In `observing`, `Esc` closes and `Up/Down` browse Inbox rows; in `control`, `Esc` and `Up/Down` belong to the terminal and the footer switches to `Click outside` `Close`.
- The peeked screen takes the keyboard when it opens, and the terminal below gets it back when it closes. Searching never takes control.
- Opening a Space, a tab or a terminal with a pane closes it, and so does deleting its agent. The click outside in `control` leaves the sidebar out, so one click on a row goes there.
- While search is open, `Esc` closes it first and returns the keyboard to the screen. While the search field has the keyboard, `Up/Down` do not browse Inbox rows.

## Props mapping

| Board prop | Component prop                                                                       | Notes                                                      |
| ---------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `peek`     | `layout().peek` (`controlMode`, `fitMode`, `exited`, `loading`, `depth`, `menuOpen`) | Drives strip, footer hints, skeleton, fit button, and menu |

## Tokens

- `surface-modal`, `surface-card`, `surface-popover`, `fill-regular`, `fill-hover`, `fill-selected`, `accent`, `accent-dim`, `fg`, `fg-muted`, `fg-subtle`, `line-overlay`, `line-hair`, `radius-card`, `radius-capsule`, `radius-row`, `radius-inner`, `text-body`, `text-body-sm`, `text-label`, `text-caption`.

## Accessibility

- `role="dialog"` with `accessibilityLabel="<title> peek"`, `role="status"` on status pill, strip, and loading skeleton, `role="menu"` / `role="menuitem"` on actions menu.
- Keyboard shortcuts bound via NSH `keymap.bind` respecting `Observing` vs `Controlled` ownership.

## Do not

- Do not add a scrim backdrop or implement fill / anchored / bottom geometry (`Decision 0083`).
- Do not intercept `Esc` or arrow keys after the user takes control of the peeked terminal. The one exception is an open search: `Esc` closes it first, also when the terminal has the keyboard (`appkit/pane/keys.rs`, the same in every pane and in Scratch).
