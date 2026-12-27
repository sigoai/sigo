---
id: 0210
title: "Settings on macOS leaves the main window sharp"
group: Settings (decided 2026-12-22)
date: 2026-12-26
---

# 0210 Settings on macOS leaves the main window sharp

> 2026-12-26. Asked for by a maintainer after using the blur of [0167](./0167-settings-window-on-s2.md) in the released app.

## Background

0167 made Settings an independent window, and also blurred and dimmed the main window while Settings was in front. The two contradict each other. A dimmed background says that something must be answered first, but the main window could be used all along, and one click on it cleared the blur. Meanwhile the agents at work could not be read, and a change of theme or font could not be judged on a real terminal.

## Decision

- **On macOS nothing covers the main window while Settings is open**: no blur and no dimming. The shadow and the window controls of the system show which window is in front.
- **The settings of a Workspace follow the same rule** where they are a window of their own.
- **On Web, Settings stays a dialog** with what is behind it out of focus. It is modal there.
- **Dialogs over the main window and the Changes sheet do not change** ([0197](./0197-dialogs-blur-the-window-and-hints-say-only-what-is-cut-off.md), [0187](./0187-changes-open-as-one-sheet.md)). They lie inside the window and take its place.

## Rationale

P1 decides: a window that is not modal must not look modal, and this is how windows behave on macOS. P3 agrees: the app no longer tracks which of its two windows came forward last.

## Rejected alternatives

- **Dim without a blur.** The agents can be read, but the main window still looks locked.

## Superseded old decisions

- [0167](./0167-settings-window-on-s2.md): the main window out of focus while Settings is in front, on macOS. The rest stays.

## Corresponding check rules

- Rule [D9](../rules/dialogs.md), checked by eye on every board that has the Settings kit, on `platform=desktop` and `platform=web`.
- `apps/desktop/src/settings/SettingsAccountWindow.test.tsx` checks that the main window stays sharp and usable while Settings is open.
