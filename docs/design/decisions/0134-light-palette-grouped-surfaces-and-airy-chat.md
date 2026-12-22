---
id: 0134
title: "Quality pass: a three-level light palette, white grouped sections, one airy chat spec, Files | Changes tabs, and project-first Inbox rows"
group: Visual (decided 2026-12-14)
date: 2026-12-14
---

# 0134 Quality pass: a three-level light palette, white grouped sections, one airy chat spec, Files | Changes tabs, and project-first Inbox rows

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): the project-first second line of Inbox rows is gone; the folder above the task says it.

> 2026-12-14. Revises [Decision 0133](./0133-unified-flat-right-rail-and-bot-home.md) (Bot home sits flat on the ground; grouped sections on `fill-regular`), [Decision 0116](./0116-chat-quiet-by-default.md) (session chat body 14/22) and [Decision 0055](./0055-desktop-macos-native-style.md) (Bot chat body 15/23). Keeps [Decision 0038](./0038-changes-view.md).

## Background

Light mode looked dirty. Grouped settings sections used `fill-regular` (6% black), so each group was darker than the panel it sat on, and once Bot home went flat on `surface-ground` the panel lost its region. Session chat and Bot chat had drifted apart in type size, spacing, bubble padding and composer. Several controls were unclear: the Files rail's unlabelled "changed files only" icon, the bare `⌃\`` chip on the Scratch button, and Inbox rows that put the project after a truncated title. Light values reference Linear's settings surfaces; dark mode keeps today's colours, because a near-black ground was uncomfortable.

## Decisions

- **Three light levels.** `surface-ground` `#EFEFF0`, `surface-card` `#F9F9FA` (was white), `surface-card-dim` `#F4F4F5`, `fg-muted` `#3C4149`, and `elevation-rest` outline 8% (was 6%) on web, iOS and Android light. Dark values are unchanged. These are token edits only: components that already use the semantic utilities follow without code changes.
- **New token `surface-group`.** A grouped settings section inside a `surface-card` panel (Bot settings, Settings pages). Light: white above the off-white panel. Dark: `#2B2B31`, one step lighter than the panel (`surface-card` moved 8% toward `fg`). It is a literal, not a `color-mix(in oklch)`: Chromium treats the hue of a mix of two near-greys as missing and renders it pink. Not used on mobile. Groups use `radius-card`, `elevation-rest`, and dividers inset 12px on both sides, so a divider never touches the group edge.
- **Bot home keeps its own region.** Bot home is a `surface-card` panel with a hairline and `elevation-rest`, not flat on the ground. The pinned anchor, 44px header and motion from 0133 stay. The Files rail is unchanged and still sits flat.
- **No icons on tiles.** Library and provider icons drop their `fill-regular` / `fill-strong` squares and are drawn bare at about 15px, tinted by meaning: pull request `status-done`, preview `accent`, screenshots `fg-muted`, documents `fg-subtle`. Secondary lines are 12/16.
- **One chat spec for session chat and Bot chat.** Both use the session chat component family. Reading column max 720px with 20px sides; body 15/24; 20px between messages; container padding 20/20/16; user bubble padding 10×16; "Worked for …" is a quiet 13/18 `fg-subtle` text fold with no fill; inline code mono 13 on `fill-regular` in `accent`, padding 1×6. Composer: a `radius-card` box with 6px padding, a 28px ghost `+`, a 15/24 text area and a 32px Send button. No microphone. Bot's bottom stack is max 720px, padding 10/12/12, gap 8.
- **Empty conversation.** No generic icon and no frame. At the bottom of the reading column: the agent's own mark at 28px with no tile (brand marks follow [Decision 0042](./0042-brand-mark-halftone-s.md)), the title "What should we work on?", one line naming the agent, "in this terminal", and the path and branch, then two pills, `/ Commands and skills` and `@ Files and folders`, that put the character into the composer and open its menu.
- **Files | Changes tabs in the Right rail.** The Files rail header holds two tabs, each an icon and a label; the selected tab sits on `fill-selected`. Changes shows the count of changed files. Changes is its own flat list of the project's uncommitted changes relative to HEAD, not a filter on the tree. Under a summary line ("N files · relative to HEAD", +A −R) each row shows the file name, its folder below, and +N −M flush right. Added files are green; deleted files are red with a strikethrough. Search moves to the folder row next to the pin. The unlabelled changed-only icon is removed.
- **Card Changes stays.** The Changes view in the pane card (0038) shows one session's edits, while the rail's Changes shows the whole project. Both stay.
- **Windows title bar.** On Windows the page draws the window controls (96px) at the top right. The rail header reserves 32px + 96px, the pinned toggle moves left of the controls, and the Files | Changes tabs show icons only, with the names in `aria-label` and the tooltip. Board DeskFiles has a `titlebar` axis (`mac` / `windows`).
- **Inbox rows lead with the project.** The project name comes first (`fg-subtle`, at most 40% of the row), then the title, so project names line up in one column.
- **Scratch button says what it is.** The button shows the terminal icon and the label "Scratch". The `⌃\`` shortcut moves into the tooltip. For the current Create menu entry, see [Decision 0113](./0113-scratch-terminal.md).

## Superseded old decisions

- [Decision 0133](./0133-unified-flat-right-rail-and-bot-home.md): Bot home "sits flat on `surface-ground` with no outer card border or shadow", and its grouped sections "keep their `rounded-card bg-fill-regular` containers". Superseded by Bot home's own `surface-card` region and `surface-group` sections.
- [Decision 0116](./0116-chat-quiet-by-default.md) session chat body 14/22 and [Decision 0055](./0055-desktop-macos-native-style.md) Bot chat body 15/23. Superseded by the single 15/24 chat spec.
- The bare shortcut chip on the Scratch button ([Decision 0113](./0113-scratch-terminal.md)). Superseded by the "Scratch" label.

## Corresponding check rules

- `pnpm tokens:check` checks the new `surface-group` slots and its contrast pairings with `fg`, `fg-muted` and `fg-subtle`. `packages/design-tokens/src/tokens.test.ts` pins the light values.
- Pending check: chat spacing, the Files | Changes tabs and Inbox order rely on Gallery baselines and design review.
