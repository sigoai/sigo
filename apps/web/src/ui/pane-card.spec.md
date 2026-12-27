---
board: PaneCard
component: apps/web/src/ui/pane-card.tsx#PaneCard
---

# PaneCard

A single pane in the workbench: one terminal (or agent session) per card with a header, body, and optional bottom status bar. Board [PaneCard](../../../../docs/design/PaneCard.dc.html), tiled by [DeskShell](../../../../docs/design/DeskShell.dc.html); design decisions [0021](../../../../docs/design/decisions/0021-pane-card-shell.md)–[0027](../../../../docs/design/decisions/0027-pane-card-tokens.md), [0116](../../../../docs/design/decisions/0116-chat-quiet-by-default.md), and [0138](../../../../docs/design/decisions/0138-pane-focus-by-background-only.md). `PaneCard` renders the card frame and left header; right-side `note`, pane menu (`Terminal | Chat` view selector), notices, and footers come from `pane-chrome.tsx` and `pane-menu.tsx`, assembled by `WorkbenchPane` (`workbench-tab-panel.tsx`).

## Structure

- Root (`PaneCardFrame`): `section` (`data-pane-frame`), radius 16 (`radius-panel`, matching the sidebar, decision 0056), `overflow: hidden`, vertical flex; no card border, hairline, or `elevation-rest` shadow (decision 0138), drawing a 1.5px `status-attention-ring` outline only on unfocused `Needs you` cards (decisions 0024 / 0116 / 0138). Focused cards set `z-1`. Non-terminal layout panes (`FilePaneView`, `UnknownPaneCard`) compose `PaneCardFrame` and `PaneCardHeader` directly with custom `slot` names (`file-pane-card`, `unknown-pane-card`) so every workbench pane shares one surface and header shell without publishing terminal canvas chrome.
- Header (`PaneCardHeader`): height 32, padding left 14 / right 8, bottom `line-hair` hairline (decision 0055), and centered drag grip when `draggable` (decision 0082): a 24x18 `radius-inner` area holding the six-dot `GripHorizontal` icon in `fg-muted`, painted with `--pane-card-surface`, fading in at `duration-fast` while the pointer is over the header; under the pointer it adds `fill-hover`, turns `fg` and shows the `grab` cursor, `fill-selected` while pressed. In `PaneCard`, left to right: bare 16px agent brand SVG mark (`AgentMark`, decision 0062: colored brand marks keep brand colors, monochrome marks tint with `fg-muted`, unknown reported agents show the generic Agent mark, plain terminals show the Shell mark), title (600), subtitle `agent · worktree · branch` (`fg-subtle`), status icon (14), flex spacer, capsule `Terminal / Chat` segmented control when chat is available (`fill-regular` track, flat `fill-segment-on` `SlidingThumb` with `transitions.spring`, ADR-0010 / decision 0059), optional `note`, circular pane menu `⋯`. Single line without wrapping; narrow cards truncate subtitle before title. PTY `cols×rows` is `sr-only`; Changes view opens from the pane menu. Clicking the header focuses the card.
- Header painting on the workbench single canvas (SIGO-303, ADR-0028 "One canvas"): inside a canvas stage the header is also drawn into the terminal canvas so it moves on the same frame as its pane. Since SIGO-529 the renderer draws it natively in the pane pass (WebGPU and WebGL2) from design tokens and the plain content the card publishes through `PaneCardChromeContext` (title, subtitle text, agent, status, offline, caption, menu, grid); no DOM style is read back. Static header ink (title, subtitle, agent mark, status icon, menu icon, Opening/other-input captions) carries `data-chrome-paint` and turns transparent once the canvas copy is on screen, as a switch with no transition even under Reduce Motion (SIGO-366); buttons, links, `[tabindex]` controls, and the `status-ping` In progress pulse (3 pulses on entering `In progress`, paused while the window is unfocused or hidden, then a static dot per ADR-0049) stay DOM above the canvas. Header ink that should not be painted must not carry `data-chrome-paint`; new static ink must, or it shows on top of the canvas copy one frame late while dragging.
- Notice bar (`notice`, optional): rounded `radius-row` inset 6px beneath the header, `fill-regular` fill, `role="alert"`.
- Body: Terminal view fills edge-to-edge (`surface-terminal`, text padding 10 / 12); Chat view mounts [ChatThread](./chat-thread.spec.md) (`bare` via the `chat` slot) as an opaque layer over the body, above the shared terminal canvas. The terminal body stays mounted, laid out, and `inert` underneath, so switching views never remounts it (no takeover), never measures `0×0`, and never changes the PTY size (ADR-0012). `fitCols` centers content at the remote column width with `fill-hover` hatched gutters.
- Footer (mutually exclusive): attention bar (height 34, transparent fill, `status-attention` label, right-aligned `N more waiting` + `Next` button capsule (shows a key hint only if the user binds `next-attention`)); exit bar (height 40, inset 6px `radius-row` on `fill-regular`, capsule `Restart` / `Close pane`); offline bar (same chrome with `Retry`, dimming and desaturating the body without pointer events).

## Variants

No platform variants: Desktop and Web share one card (only Web displays the offline bar). A single pane still renders as a focused card with a 6px canvas margin (SIGO-155); above 4 panes the grid gap tightens from 6px to 4px (`data-panes`, `spacing-pane-gap` / `spacing-pane-gap-dense`).

## States

- `status`: attention / active / idle / exited
- `focused`: true / false
- `view`: terminal / chat / summary / changes (changes: read-only diff view per decision 0038; summary: card below 60 cols or 8 rows or `⌘−` overview per decision 0035)
- `chatAvailable`: true / false
- `requestMode`: options / question / terminal
- `resize`: none / on / tight (Desktop only, decision 0183).
- `agent`: claude / codex / agy / shell (leading bare brand SVG; other known agents resolve from the `herdr-app` catalog, unknown reported agents show the generic Agent mark, plain terminals show the Shell mark)
- `drag`: none / grip / gripHover / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter (pane drag-to-rearrange, decision 0082; implemented in SIGO-433/SIGO-439).

`focused` selects the background surface alone (`surface-pane` vs. `surface-pane-dim`, or `surface-pane-solo` when `solo=true` on a single-pane or zoomed stage, with no border, shadow, overlay, or header dimming; decision 0138) without dimming content opacity. The card exposes `--pane-card-surface` for the terminal background so focus and split/zoom changes shift smoothly without recreating or clearing the terminal. `status=attention` adds `status-attention-ring` only when `focused=false` (decisions 0024 / 0116). `status=exited` swaps to a red cross and `fg-muted` title. When `chatAvailable=false`, the body stays on Terminal and `Chat` in the pane menu is disabled with a reason. `requestMode` passes through to the chat request card, which replaces the bottom attention bar.

## Props mapping

| Board           | Code                                                                       | Notes                                                                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `focused`       | `focused`                                                                  | Same name                                                                                                                                                                                                      |
| `solo`          | `solo`                                                                     | True when the pane is the sole visible pane in its tab (single-pane layout or zoomed pane); selects `surface-pane-solo` while keeping semantic `focused` state                                                 |
| `title`         | `title`                                                                    | Same name (string)                                                                                                                                                                                             |
| `status`        | `status`                                                                   | Same name; code adds `done` for Inbox `Done` group, mapping finished terminals to `exited`                                                                                                                     |
| `agent`         | `agent`                                                                    | Same name; board derives it from the first `meta` token when omitted, code passes the agent display label (null for plain terminals)                                                                           |
| `meta`          | `meta`                                                                     | Same name; code formats `agent · worktree · branch` or computer name when offline                                                                                                                              |
| `view`          | `view`                                                                     | Same name; code implements `terminal` / `chat` (`summary`, `changes` pending), toggled via header capsule when available or pane menu                                                                          |
| `chatAvailable` | `chatAvailable`                                                            | Same name; disabled reason passed via `view.reason` in pane menu                                                                                                                                               |
| `requestMode`   | `chat` slot                                                                | Derived from `ChatThread`'s `request.options`                                                                                                                                                                  |
| `lines`         | `children`                                                                 | Board uses `[text, tone]` tuples; code renders `TerminalObserver` canvas                                                                                                                                       |
| `note`          | `actions` (`PaneControl`)                                                  | Code renders `<Device> just typed`                                                                                                                                                                             |
| `ptySize`       | `actions` (`PaneGrid`)                                                     | Screen-reader only in pane header; visible on standalone terminal page                                                                                                                                         |
| `notice`        | `notice`                                                                   | Board takes `{ title, missed, body }`; code takes a node (`TakeoverBanner`)                                                                                                                                    |
| `fitCols`       | —                                                                          | Terminal canvas aligns to remote columns without hatched gutters                                                                                                                                               |
| `exit`          | `footer` (`PaneExitBar`)                                                   | Code formats exit code and time; `status="exited"` shows red cross                                                                                                                                             |
| `offline`       | `offline` + `footer` (`PaneLostBar`)                                       | Code uses boolean `offline` (icon, title, `aria-label`), copy in offline bar, dimming via outer `data-core="lost"`                                                                                             |
| `summary`       | —                                                                          | Summary card not yet implemented (decision 0035)                                                                                                                                                               |
| `diffStat`      | —                                                                          | Diff stats not yet implemented (decision 0038)                                                                                                                                                                 |
| `changes`       | —                                                                          | Changes view not yet implemented (decision 0038)                                                                                                                                                               |
| `changesState`  | —                                                                          | Empty / no-repo / unpreviewable / failed states (SIGO-277) not yet implemented                                                                                                                                 |
| `rowFocus`      | —                                                                          | Focus ring in the list of changed files, not yet implemented                                                                                                                                                   |
| `menu`          | `PaneMenu` open state                                                      | Board opens menu with highlighted item; `Insert file…` (SIGO-281) not yet implemented                                                                                                                          |
| `more`          | —                                                                          | Desktop only (decision 0183)                                                                                                                                                                                   |
| `resize`        | —                                                                          | Desktop only (decision 0183)                                                                                                                                                                                   |
| `terminalId`    | `PaneMenuProps.terminalId`                                                 | Board shows the ID beside `Copy terminal ID` in the pane menu (decision 0144, SIGO-878)                                                                                                                        |
| `renaming`      | `titleEditor` and `onTitleDoubleClick`                                     | Board edits the title in place (decision 0144, SIGO-881)                                                                                                                                                       |
| `drop`          | —                                                                          | Drag-and-drop file receive state (SIGO-281) not yet implemented                                                                                                                                                |
| `drag`          | `draggable` / `dragging` + `PaneDragOverlay` + `CanvasStage.setDimmedPane` | Drag-to-rearrange states of decision 0082: hover grip in `PaneCard` header (`draggable`), 55% `surface-ground` dim wash in `CanvasStage` (`dragging`), and stage-level drop-zone overlays in `PaneDragOverlay` |
| `dragLabel`     | `PaneDragOverlay` (`active.agent`, `active.title`)                         | Follow-the-pointer capsule (`surface-popover`, `elevation-overlay`, 16px `AgentMark`, truncated title) rendered above the single canvas                                                                        |
| `transfer`      | terminal feedback bar                                                      | Upload / complete / failed / unknown feedback (SIGO-281) not yet implemented                                                                                                                                   |
| `marks`         | —                                                                          | Command prompt marks, jump highlight, and empty-marks hint not yet implemented                                                                                                                                 |
| `interrupted`   | —                                                                          | Interrupted card and resume flow after computer restart not yet implemented                                                                                                                                    |
| `onFocus`       | `onFocusCapture` / `onPointerDownCapture`                                  | Attached to root `section` so any interaction in the card focuses it                                                                                                                                           |
| `onView`        | `onView`                                                                   | Same name; view stays fixed when omitted                                                                                                                                                                       |
| `lend`          | None yet (Decision 0209)                                                   | Who the terminal is lent to with `Take back` in the title row, and the menu row `Lend to a Bot…` or `Take back`                                                                                                |
| `place`         | None yet (Decision 0168)                                                   | Space, and the computer when it is not this one, after the name                                                                                                                                                |
| `viewer`        | None yet (Decision 0168)                                                   | A phone observes: phone icon at the right of the title row                                                                                                                                                     |
| `siblings`      | None yet (Decision 0168)                                                   | Agents and terminals of the Space, first in the title menu                                                                                                                                                     |
| `tucked`        | None yet (Decision 0168)                                                   | Names of the panes hidden by `Only this one`                                                                                                                                                                   |
| `canZoom`       | None yet (Decision 0168)                                                   | Shows `Only this one` in a split                                                                                                                                                                               |
| `files`         | None yet (Decision 0168)                                                   | Files button of the focused pane                                                                                                                                                                               |
| `branch`        | None yet (Decision 0168)                                                   | Branch and `+N −M` in the title menu                                                                                                                                                                           |
| `lead`          | None yet (Decision 0168)                                                   | Room for the window controls when the sidebar is hidden                                                                                                                                                        |
| `tail`          | None yet (Decision 0168)                                                   | Room for the Windows controls                                                                                                                                                                                  |
| `chat`          | None yet (Decision 0169)                                                   | State of the chat inside: plan and what comes next                                                                                                                                                             |

Code also accepts `actions` (right header slot), `menu` (pane menu replacing persistent header icon buttons), and `chat` (chat body slot).

Not in code yet ([Decision 0168](../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md)): the 44px title row whose name is the grip and opens the menu, one button for Terminal and Chat, `Only this one`, and no bottom bar (`Waiting for reply`, `+N more`, `Next`).

## Tokens

- `surface-pane`: focused pane card surface in multi-pane layouts (`#1D1D23` dark, `#FFFFFF` light; decision 0138)
- `surface-pane-dim`: unfocused pane card surface (`#15151A` dark, `#F6F6F7` light; decisions 0138 / 0162)
- `surface-pane-solo`: sole visible pane card surface (`#15151A` dark, `#FFFFFF` light; decision 0138)
- `status-attention-ring`: 1.5px ring on unfocused `Needs you` cards (decisions 0024 / 0116)
- `radius-panel`: card corner radius (16)
- `radius-row`: notice and footer corner radius
- `surface-terminal`: embedded terminal background
- `surface-float`: active segment slider and footer buttons
- `fill-regular`: segmented track, notice/exit/offline bars, `Next` capsule
- `line-hair`: header bottom and footer top hairlines
- `line`: keycap and footer button border
- `fg`: title and primary text
- `fg-muted`: exited title and secondary notice text
- `fg-subtle`: subtitle, `note`, `cols×rows`
- `fill-segment`: segmented control track and bar fills
- `fill-segment-on`: active segment and primary footer action
- `fill-hover`: icon button hover, drag grip hover and `fitCols` hatching
- `fill-selected`: pressed drag grip
- `radius-inner`: drag grip corners
- `status-attention`: `Needs you` icon and attention bar label
- `status-attention-dim`: attention bar tint
- `status-active`: `In progress` icon
- `status-done`: terminal success accent
- `danger`: exited cross icon
- `accent`: terminal highlight accent and 1.5px drop-zone inner stroke
- `accent-dim`: drop-zone overlay fill
- `surface-popover`: follow-the-pointer drag ghost capsule surface
- `elevation-overlay`: drag ghost capsule shadow
- `line-overlay`: drag ghost capsule hairline border
- `fg-terminal`: terminal foreground and cursor
- `fg-terminal-dim`: dim terminal text
- `font-mono`: terminal, `cols×rows`, keycaps
- `text-body`: header typography (13)
- `text-label`: footer typography (12)
- `text-label`: segmented toggle (12)
- `text-caption`: `cols×rows` (11)

## Accessibility

- Root `section` `aria-label` is `<title> terminal`, appending `, process exited`, `, computer offline`, and `note` when applicable.
- Header title button exposes `aria-pressed` for focus state; `Terminal | Chat` inside the pane menu is a radio group labeled `View`, disabling `Chat` with its reason when unavailable.
- Icon buttons carry `aria-label` (`Split right`, `Split down`, `Zoom`, `Close pane`); status icons are `aria-hidden` while status is reflected in `aria-label`. The agent mark is `role="img"` labeled with the agent name (`Claude Code`, `Shell`).
- Notices use `role="alert"` and offline bars use `role="status"`.

## Do not

- Do not add any card border, hairline, `elevation-rest` shadow, focus ring, body overlay, or header dimming; focus relies solely on background contrast (`surface-pane` vs. `surface-pane-dim`, decision 0138).
- Do not lower content opacity on unfocused cards.
- Reserve amber strictly for `Needs you`; never use amber for exited or offline states.
- Do not write literal colors or pixel font sizes; use tokens above.
- Keep split, zoom, and close actions hidden until hover/focus or inside the pane menu.
- Do not animate header colors or geometry in ways the canvas copy cannot follow: it repaints on header mutations, theme changes, font loads, and when a color or opacity transition ends, not per animation frame.

## Deviations

Recorded under `PaneCard` in the manifest:

- Code keeps `status`, `focused`, `title`, and `meta` as data props while passing `ptySize`/`note` in `actions`, `notice`/`footer` as nodes, boolean `offline`, and an extra `done` status (SIGO-140).
- Header omits persistent split/zoom/close icon buttons in favor of the pane menu (`⋯` and context menu) (SIGO-140).
- Terminal padding follows the existing canvas margin, and `fitCols` hatched gutters are not implemented (SIGO-140).
- `drag=dragSource` dim wash (55% `surface-ground`) is drawn natively on the single canvas via `CanvasStage.setDimmedPane` (renderer `dims`, SIGO-529) rather than a DOM overlay inside `PaneCard` (Decision 0082, SIGO-439).
- Drop-zone overlays (`dropLeft`/`dropRight`/`dropTop`/`dropBottom`/`dropSwap`/`dropOuter`) and ghost label (`ghost`) render in stage-level `PaneDragOverlay` so a single overlay morphs smoothly across sibling panes and outer layout edges, while `PaneCard` owns the hover grip and drag initiation props (Decision 0082, SIGO-439).

### Pane name editing

The `titleEditor` slot renders the inline name well in the existing title position. Workbench canvas chrome reserves the slot's measured width and leaves its title ink to the input. The subtitle gives way within the available header width. The header and terminal body keep their existing geometry. Gallery fixture `pane-card-rename` covers both themes.

Double-clicking the terminal pane title text opens the same editor as **Rename pane**. The subtitle, status, menu, and empty title bar space keep their own behavior. A header press that moves at least 4 px on a draggable pane rearranges the layout. Double-clicking the title also works when a pane is zoomed or alone in its Tab, as long as its layout is editable.
