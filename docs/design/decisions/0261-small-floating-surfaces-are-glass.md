---
id: 0261
title: Small floating surfaces on Desktop are Liquid Glass
group: Desktop (decided 2026-12-31)
date: 2026-12-31
---

# 0261 Small floating surfaces on Desktop are Liquid Glass

> 2026-12-31, asked for by the owner: use Liquid Glass wherever it does not cost performance.

## Background

[0055](./0055-desktop-macos-native-style.md) ruled out the refraction of liquid glass. That was measured with a React library in Electron, which refracted in the page. Desktop now runs on NSH ([ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md)), where macOS 26 and later draw the material themselves.

## Decision

**A small surface that floats over content is glass. What it floats over is not.**

- **Glass**: popovers and hover cards, notices, the command list of a chat, the "new messages" capsule, the bar of selected agents, the bar of selected lines in a file, the offline message of a Live Preview, and in a terminal the search bar and `Back to latest`.
- **Not glass**: the window, the sidebar ([0058](./0058-sidebar-flat-rail.md)), the right rail, pane cards and Terminal Peek ([0021](./0021-pane-card-shell.md)); the content of terminals, code and documents; dialogs, the command palette, settings cards, list rows and tabs. Context menus are the system's own.
- **The message field of a chat is glass and floats over the conversation.** The conversation scrolls behind the card and keeps room for it at the end, so at rest nothing is covered. It ends behind the card: under the settings row the ground is opaque.
- **A card that asks something stays opaque**: a question, a panel or a problem on top of the message field is read, not glanced at. So does the approval above it.
- **The color is the tint** (`surface-glass-tint`: the popover color at 42% in dark, 34% in light; for the message field `surface-glass-tint-field`, 62% and 45%, because its placeholder is quiet). There is no fill and no border over the glass.
- **The edge is one hairline and one soft shadow** (`elevation-floating`). In dark, the light line is inside the edge.
- **Before macOS 26** each surface keeps the opaque fill, border and shadow it had.
- In a window that is not active, macOS draws the glass in a neutral color and leaves the tint out. We accept that.

## Rationale

- Glass shows something only where content lies or moves behind it. On a plain ground it costs compositing and shows nothing.
- The system composites glass again on every frame that changes behind it, so the cost grows with its area. NSH measured about 55 instead of 115 frames a second while scrolling with window-sized glass ([longbridge/nsh#9376](https://github.com/longbridge/nsh/pull/9376)).
- Over a terminal it was measured in Sigo on 2026-12-31 (M2 Pro, macOS 27.2, 120 Hz display, packaged builds with and without glass in the order A B B A, four samples of 3 s each, on a machine with other work). With the search bar open over a focused terminal that drew about 100 times a second, 89 frames a second reached the screen with glass and 88 without. WindowServer used 46% of a core in both. The GPU was 29% busy instead of 24%, only while the bar was open.
- The message field was measured the same day, in a development window that was not active, while a long conversation scrolled at 120 Hz: 112 frames a second with glass and 115 without (four samples of 3 s each).
- `regular` glass stays readable with Reduce Transparency on, where macOS draws a plain fill.

## Superseded old decisions

- [0055](./0055-desktop-macos-native-style.md), **Materials**: "The refraction effect of liquid glass is not used" no longer holds for the surfaces above. The rest of 0055 is unchanged.

## Corresponding check rules

- `apps/desktop/src/ui/Glass.test.tsx`: glass has no fill, border or shadow class, its tint is at most 0.8, and macOS before 26 gets the opaque look.
