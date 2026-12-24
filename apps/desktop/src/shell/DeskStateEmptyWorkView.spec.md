---
board: DeskStateEmptyWork
component: apps/desktop/src/shell/DeskStateEmptyWorkView.tsx#DeskStateEmptyWorkView
---

# DeskStateEmptyWorkView (Native macOS NSH)

What the page shows while there is nothing to show ([DeskStateEmptyWork.dc.html](../../../../docs/design/DeskStateEmptyWork.dc.html), `DP-012`, `DP-013`, `SIGO-1104`, decision 0179).

## Structure

- `loading`: the shape of two panes, each with a title and lines of text. One pane in a narrow window.
- The other kinds are one card with a picture (`EmptyArt`), a sentence, one line and what fills the page (rule M9, sizes in decision 0185):
  - `noCore`: nothing on this computer runs terminals. `Look again` and `Open Settings`.
  - `noSpace`: there is no Space, as on the very first launch. `New Space`. The board has `noSpaceSignedIn` too: the page is the same, only the sidebar beside it differs (decision 0186).
  - `emptySpace`: the last tab of the Space in front was closed. The agents of the `+` menu and `Terminal`, all equal (decision 0174). The tab strip stays above it with its `+`.
- The sidebar stays mounted and usable.

## Variants

- None.

## States

- `kind`: loading / loadingLong / noCore / noSpace / noSpaceSignedIn / emptySpace

`loading` shows nothing for the first 300ms. After 10 seconds it becomes `loadingLong`: the same shape with a notice and `Try again`, which starts the wait again. Time counts only while the page is in front (`active`).

## Props mapping

| Board  | Code                               | Notes                                                               |
| ------ | ---------------------------------- | ------------------------------------------------------------------- |
| `kind` | `DeskStateEmptyWorkViewProps.kind` | From the state of the core, the connection, the Spaces and the tabs |

## Tokens

- `surface-pane`, `surface-pane-dim`, `line`, `radius-card`: the cards
- `fill-strong`, `fill-regular`, `radius-capsule`: the bars of the title and of the text
- `fill-primary`, `fg-on-primary`: the filled button
- `fill-regular`: the agents and `Terminal`
- `fg`, `fg-muted`: text

## Accessibility

- The shape is a region named `Loading your terminals`; its bars have no names.
- An empty page is a region with its title as the name. Its picture is hidden from screen readers.
- The notice is a status, and the buttons work from the keyboard.

## Do not

- Do not hide or unmount the sidebar.
- Do not promise to set up the core: Desktop cannot install it.
