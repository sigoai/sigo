---
board: FilePeek
component: apps/desktop/src/files/FilePeekOverlay.tsx#FilePeekOverlay
---

# FilePeek (`FilePeekOverlay` & `FilePaneContent`, Native macOS NSH)

Native macOS floating `FilePeek` viewer and pinned `PaneContent::File` pane ([FilePeek.dc.html](../../../../docs/design/FilePeek.dc.html), Decision 0081, `DP-083`, `DP-084`, `DU-013`, `SIGO-1112`).

## Structure

- Transient floating dialog over the pane stage (`bg-surface-popover`, `border-line-overlay`, `rounded-(--radius-panel)`, `corner-squircle`) without a scrim so underlying `sigo.pane` terminals never resize or unmount.
- 48px header with file icon, title + directory subtitle, `+N -M` diff counts, segmented `File | Diff` (or `Preview | Source` for Markdown) tablist, `Open as pane` button, native `NSMenu` More actions, and `Close peek` (`Esc`).
- Optional 28px status strip (`FileStatusStrip`) in the peek and in file panes for a deleted file, an offline computer, live agent writes, oversized truncation notice, or terminal link origin (`Opened from ... · Line N`).
- Body (`FileBody`), shared by the peek and file panes, renders syntax-highlighted line-numbered code with line-range selection toolbar (`Send to <terminal>` + `Copy`), NSH `DiffView`, Markdown preview, fitted image preview, and loading skeleton.
- A failed read or a binary file shows `FileStop` in the peek and in file panes: the reason, and one primary action (`Try again` for the same request, `Show in Finder`, or `Copy path` for a file on another computer). It never shows empty code, and never reads this Mac in place of the computer that owns the file.
- Content follows the file on disk (`SIGO-1207`). A deleted file or an offline computer keeps the last version read under the status strip; the content updates again without a user action, and the scroll position stays.
- Pinned `PaneContent::File` panes render `FilePaneContent` inside `PaneChrome` instead of an empty terminal canvas.

## Variants

- `peek`: `file` / `diff` / `markdown` / `selection` / `loading` / `gone` / `image` / `binary` / `oversized` / `fromTerminal` / `pane` / `error` / `paneError` / `offline` / `paneLoading` / `paneGone` / `paneBinary` / `paneImage` / `paneOffline`

## States

- `peek`: file / diff / markdown / selection / loading / gone / failed / image / binary / oversized / fromTerminal / pane / error / paneError / offline / paneLoading / paneGone / paneBinary / paneImage / paneOffline

## Props mapping

| Board  | Code                                                                                           | Notes                                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `peek` | `FilePeekSliceVm` (`viewMode`, `kind`, `freshness`, `source`, `truncated`) + `FilePaneContent` | Covers `file`, `diff`, `markdown`, `selection`, `loading`, `gone`, `image`, `binary`, `oversized`, `fromTerminal`, `pane` |
| `wide` | `FilePeekOverlayProps.wide` / `windowWidth >= 1600`                                            | Switches sheet width to 1160px and `DiffView` to `split`                                                                  |

## Tokens

- `surface-popover`, `surface-pane`, `fill-segment`, `fill-segment-on`, `fill-selected`, `fill-regular`, `fill-primary`: floating peek sheet and segmented tabs
- `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `fg-diff-added`, `fg-diff-removed`: code, diff counts, and footer
- `line-hair`, `line-overlay`, `radius-panel`, `radius-capsule`, `status-active`: borders, radii, and live agent dot

## Accessibility

- Dialog declares `role="dialog"` and `accessibilityLabel="<file> peek"`; view tabs use `role="tablist"` / `role="tab"`; selection toolbar uses `role="toolbar"`.
- The dialog takes the keyboard when it opens. On close the Files list gets it back when the list had it, else the focused terminal.
- `Space` or `Escape` closes; `Enter` opens the file as a pane, but not a binary or deleted file; `Option+Command+C` copies the path; the arrow keys, `Home` and `End` move in the Files list and the peek follows. A focused button in the peek keeps its own keys, except that `Escape` still closes.
- `Cmd+Enter` sends the selected line reference to the target terminal.

## Do not

- Do not use `bg-surface-float` (fails `tokens:check`); use `bg-surface-popover`.
- Do not hand a path to macOS outside `local-file-actions.ts`: it reports why `Open in editor` or `Reveal in Finder` failed and what to do next in a toast.
- Do not allow `Open externally` on remote / non-local files (`canOpenExternally` must be `false`).
