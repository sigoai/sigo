---
id: 0176
title: "One dialog, one settings window, one sample world, and no internal names"
group: Main window (decided 2026-12-22)
date: 2026-12-23
---

# 0176 One dialog, one settings window, one sample world, and no internal names

> 2026-12-23, from the same pass as [0175](./0175-the-phone-follows-the-same-line.md). The boards are drawn; the owner has not confirmed them yet.

## Background

Looking at all boards next to each other, not one by one, showed what no single review had:

- **Seven kinds of dialog.** White or gray, with a header line, a footer line or none, with a close button and `Cancel`, fields as gray capsules, outlined capsules or framed boxes, the chosen thing marked with a colored frame here and a gray fill there.
- **Two settings windows.** Settings had become plain rows on one surface ([0167](./0167-settings-window-on-s2.md)); the settings of a Workspace were still boxes in boxes with a red frame around the danger zone.
- **Sigo's own parts in the copy**: `Terminals run in the core`, `~/.local/state/herdr/core.sock is not responding`, `Relative to HEAD`, `the Relay cannot see it`.
- **One question in about ten wordings**, computers that exist on one board only, a Home count of 1, 2, 3, 4 and 6 for the same day, and `4 files, +0 −0` above rows that add up to 29.
- The board that all colors come from, Foundations, still said that amber means `Needs you`.

## Decision

- **One dialog** for every question and form on Desktop and Web, and **one settings window** for Sigo and for a Workspace: [rules: dialogs](../rules/dialogs.md).
- **Every button with a background is a capsule**, in Settings too. Fields are 36px with `radius-row`, so what is typed into and what is pressed can be told apart.
- **What belongs to a pane speaks in one quiet block**, and what belongs to the window in one notice: [rules: main window](../rules/main-window.md).
- **No internal names**: [rules: words and marks](../rules/words-and-marks.md). A path or an address is shown only when it is the person's own.
- **One sample world** for all boards: [sample data](../rules/sample-data.md). It is one person's day, so any two boards agree.
- **Foundations is drawn with the tokens themselves** and has no values written on it, so it cannot fall behind them.
- **One state per picture.** A board does not show several dialogs with captions; each is a state that can be judged on its own.

### Boards that go

A board that repeats another is deleted; older decisions still name it, without a link.

| Board                                      | Now in                          |
| ------------------------------------------ | ------------------------------- |
| `MainCardsLight`, `MainChat`               | `MainCards`                     |
| `MainInterrupted`                          | `DeskStatePanes`                |
| `MainOverview`                             | Home and the sidebar do its job |
| `DeskInboxWorkspaceItems`, `PlanBanner`    | `DeskHome`                      |
| `DeskTaskSearch`                           | `DeskPalette`                   |
| `ChatAgentSettings`                        | `ChatComposer`                  |
| `ChatToolGroup`                            | `ChatToolRow`, `kind=group`     |
| `ChatTextSize`                             | `ChatThread`, `textSize`        |
| `IOSStateLostControl`, `IOSStateReconnect` | `IOSTerminal`                   |

## Rationale

A person meets these screens one after another. Each difference that means nothing still has to be read, and each internal name makes them wonder whether they broke something. Checking wording and numbers by eye had failed for months, so the two rules a machine can check are checks now.

## Superseded old decisions

- [0055](./0055-desktop-macos-native-style.md): capsule fields and inset gray groups in dialogs and settings.
- [0167](./0167-settings-window-on-s2.md): small rounded buttons.
- [0161](./0161-add-phone.md): the page before the code. Add phone opens on the code itself, which names the account it signs in to; it is still used once and runs out.
- [0143](./0143-settings-forms-clarity.md): section boxes in the settings of a Workspace.

## Corresponding check rules

- `plain-words` and `sample-data` in [`tooling/design/src/check/word-checks.ts`](../../../tooling/design/src/check/word-checks.ts).
- The rest is checked by eye with the [checklist](../checklist.md).
