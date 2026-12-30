---
board: ScratchTerminal
component: apps/desktop/src/workbench/scratch/ScratchSheet.tsx#ScratchSheet
ticket: SIGO-1190
---

# ScratchSheet

Floating bottom sheet hosting the persistent Scratch terminal above the pane stage without resizing any layout pane (`Decision 0113`, `DP-091`, `DP-112`, `DU-012`, `SIGO-1189`, `SIGO-1190`).

## Structure

- **Stage tracking**: the sheet rect follows the measured pane grid (`DesktopShell` passes the grid bounds; standalone fixtures fall back to the measured overlay viewport) and is outset 2px on the free edges. Default height is 40% of the grid height (Rust owns the clamped height); zoomed covers the whole grid with no 2px top/bottom margin; the 8px drag handle area (`36 x 4` pill centered, hidden while zoomed) resizes live and commits the clamped remembered height on release. Keyboard resize on the handle: `ArrowUp`/`ArrowDown` step 24px (64px with Shift), `Home`/`End` clamp to min/max.
- **Single outer surface**: one animated `View` (`role="dialog"`, `accessibilityLabel="Scratch · <short root>"`) carries the `surface-modal` background, 1px `line-overlay` border, `radius-card` squircle, `elevation-overlay` shadow, and `overflow: hidden`. Its content wrapper is `opacity: .45; filter: saturate(0); pointer-events: none` while core-lost (opaque sheet over the dimmed workbench).
- **Header (40px, one layer only)**: `pl-3.5 pr-2 gap-2`, inset hairline; 15px terminal icon, semibold `Scratch` + muted `· <short root name>` (single line, truncated with right actions preserved), `Open as pane` 28px capsule with `⌘↵` kbd, double-chevron zoom/restore 28px icon button (`accessibilityState.pressed`), 28px hide button. No generic pane title, terminal ID/path, `Terminal / Chat`, cols×rows, `Mounting`, `Controlled`, or `Observing` strips.
- **Body**: directly renders `TerminalSurface` (`sigo.pane`) with `backgroundToken={() => "surface-card"}` and a single `TerminalSearchBar`; waiting (opening skeleton), error/retry, open-as-pane failure notice, and `needs_space` feedback stay inside the body. No `ViewportScrollPill`.
- **Focus and shortcuts**: header controls set logical focus `scratch-header`; the body requests `scratch-input` through Rust and AppKit reports the terminal that took keyboard focus; `Cmd+Enter` is bound only while Scratch owns focus (`scratch-input|scratch-header|scratch-search`) and calls `openAsPane()` once; `Cmd+Shift+Enter` routes `toggle-pane-zoom` to `SigoScratch.toggleZoom()` from `runDesktopCommand` when Scratch owns focus, otherwise layout zoom. `Cmd+J` toggles globally through the keymap.
- **Motion**: one NSH `AnimatedValue` translates the whole surface; no layout or PTY size changes per frame. The sheet enters from below the window in `MOTION_DURATION.moderate` (250ms, `MOTION_EASING.emphasized`) and leaves the same way in `MOTION_DURATION.base` (200ms, `MOTION_EASING.exit`). Zoom and restore move the top edge in `MOTION_DURATION.slow` (300ms, `MOTION_EASING.emphasized`): the terminal takes its final size in the first frame, and on restore a `surface-card` tail covers the space below it until the sheet arrives. The sheet is cut at the bottom of the pane grid only while its size changes. A reversal continues from the current position. Reduce Motion switches directly. Exiting sets `pointer-events: none`; focus restoration is immediate at hide start in Rust and never waits for the exit animation. Shell exit/placement success clears the active session and hides without a finished state.

## Variants

- `scratch`: hidden / open / running-dot / zoomed / with-peek / offline / core-lost (7 board states x dark/light).
- Sheet states: preparing (`opening`), ready, error (`retry`), optional open-as-pane failure notice, core-lost dimmed, `needs_space` placeholder (Space chooser owned by `SIGO-1191`).
- Zoomed hides the resize handle and covers the full stage; restore returns to the remembered 40% or dragged height.
- Overlay layers: pane grid < Peek (File/Terminal/Explainer) < Scratch (`z-[35]`) < Cmd+K/menus/dialogs/toasts; Scratch and Peek coexist.

## States

- `scratch`: open / zoomed / with-peek / running-dot / core-lost

State notes: `hidden`/`offline` keep the sheet closed (offline disables the Scratch entries of both menus with the `Computer offline` hint); `running-dot` shows the hidden Scratch row with foreground status; `open` is the 40% grid-height sheet with drag handle; `zoomed` covers the full stage without the handle; `with-peek` keeps File/Terminal Peek mounted beneath Scratch; `core-lost` keeps the opaque sheet with dimmed/desaturated non-interactive content and the existing DeskShell recovery notice.

## Props mapping

| Board prop | Component prop                                                                                                                                            | Notes                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `scratch`  | `scratch()` (`open`, `phase`, `zoomed`, `name`, `root`, `heightPx`, `heightRatio`, `focusTarget`, `error`, `foregroundBusy`, `canOpen`, `disabledReason`) | Visibility, geometry, header copy, core-lost state, and menu state |

Additional host inputs: `theme` selects `ELEVATION.overlay` light/dark; `stageBounds` reports the measured pane grid (never changes layout panes or background PTYs); `coreLost()` dims content for the shell core-lost phase; `with-peek` is owned by `DesktopShell` slots; `running-dot` is owned by the `+` menu of a Space (`sidebar-menus.ts`) and the native View menu in `DesktopShortcutsBootstrap`.

## Tokens

- `surface-modal`, `surface-card`, `surface-popover`, `fill-regular`, `fill-hover`, `fill-selected`, `fill-strong`, `line-overlay`, `line-hair`, `line-focus`, `fg`, `fg-muted`, `fg-subtle`, `status-active`, `radius-card`, `radius-capsule`, `radius-inner`, `text-body`, `text-caption`.
- Motion: `MOTION_DURATION.moderate` / `base` / `slow`, `MOTION_EASING.emphasized` / `exit`.
- Native terminal typography/padding remain the shared `sigo.pane` cell metrics (8pt padding, terminal font setting) rather than the board's static 12.5/20 text sample and 10×16 inset; see manifest exceptions. The header `Open as pane` label uses the `--text-label` token (12px/18px) instead of the board's 12.5px literal.

## Accessibility

- `role="dialog"` with `accessibilityLabel="Scratch · <short root>"`; `role="adjustable"` resize handle with label `Resize Scratch`, `accessibilityValue` `{min,max,now}`, drag tooltip; focusable header actions with labels `Open as pane`, `Zoom Scratch` / `Restore Scratch` (`pressed`), `Hide Scratch`; `role="region" accessibilityLabel="Terminal output"` body; status/alert roles for waiting/error states.
- Native templates cannot carry `status-active` color in NSMenu; the `+` menu of a Space and the View menu use the `terminal-active` template icon, a registered exception.

## Do not

- Do not show an `Observing` strip or any generic Pane chrome on Scratch (`Decision 0113`); summoning takes control immediately and waiting/error feedback stays inside the body.
- Do not resize or unmount underlying workbench panes when opening, zooming, resizing, or closing Scratch.
- Do not add a second search bar, or animate layout height on open, close, or zoom.
