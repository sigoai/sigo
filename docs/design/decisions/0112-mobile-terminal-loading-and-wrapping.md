---
id: 0112
title: Mobile terminal loading uses the Sigo mark and long lines wrap in Observing
group: Mobile (decided 2026-12-11)
date: 2026-12-11
---

# 0112 Mobile terminal loading uses the Sigo mark and long lines wrap in Observing

> 2026-12-26: the section on wrapping is replaced by [0207](./0207-the-phone-fits-the-terminal-it-opens.md). The phone gives a terminal its own size on opening, and the program wraps its own output.

## Background

On mobile, opening a terminal shows a spinner above the viewport. Observing a wide terminal can require a horizontal gesture on every long line. The useful reading width is usually narrower than the running program's terminal grid.

## Decision

### Loading and reconnecting

| State                                          | Presentation                                                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Opening and waiting for the first usable frame | Center the animated Sigo mark and `Opening terminal...` in the terminal viewport.                                      |
| Reconnecting without a usable frame            | Use the same centered layout with `Reconnecting...`.                                                                   |
| Reconnecting with a usable frame               | Keep the frame legible and preserve the reading position. Show the small animated mark alongside the reconnect status. |

- Use the monochrome halftone S from [the brand board](../BrandHalftone.dc.html), with its outward stagger and 3.2-second cycle. With Reduce Motion enabled, show the static mark. Expose the status text to assistive technology and treat the mark as decorative.
- Keep the terminal header available. Replace the centered state as soon as the first usable frame is painted, even if the animation is mid-cycle. Surface connection and access failures through their existing actionable states.
- During reconnect, keep any draft and follow the draft and input rules in [0110](./0110-ios-boundary-states-closure.md). When fresh output arrives, keep the current reading position or continue following the latest output if the user was already at the bottom.

### Wrapping

- In the mobile Terminal view, wrap flowing output to the visible column count at the user's selected font size, including when Observing. Long URLs and other unbroken text continue on the next row. Preserve explicit line breaks, terminal styles, and hyperlink targets. Use terminal cell widths and keep wide characters, combining sequences, and emoji intact. Wrapping adds no newline to copied text.
- Observing reflows eligible output locally, so the program's PTY dimensions and input ownership stay where they are. Take control through the existing deliberate-input flow and request the measured mobile grid. The live program can then lay out its screen at that size.
- Keep the original cell grid for fixed layouts such as `vim` and `htop`, with horizontal navigation when the grid exceeds the viewport. Treat alternate-screen mode as one signal for a fixed layout. Programs can also position cells explicitly in the main screen. Where the renderer cannot safely distinguish flowing text from fixed layout, preserve the grid.

## Rationale

The centered mark gives a clear status when there is no content to read. With a usable frame, a small indicator leaves room for inspection. Local reflow makes long output readable as soon as a terminal opens, while preserving each device's existing role. Fixed layouts depend on the original cell coordinates for navigation and screen structure.

## Superseded old decisions

Updates the reconnect presentation in [0110](./0110-ios-boundary-states-closure.md) and the wide Observing presentation in [IOSTerminal](../IOSTerminal.dc.html). The definition of Observing and the PTY ownership rules in [ADR-0016](../../adr/0016-size-follows-attention.md) still apply.

## Corresponding check rules

- Verify cold opening, reconnect before first paint, and reconnect while reading both the latest output and older history. Check light and dark appearances, Reduce Motion, and immediate replacement when the frame is ready.
- Open a terminal that another device controls at a wide grid. On a narrow phone, verify CJK, emoji, styled Codex output, and a long clickable URL wrap at the selected font size. Verify the computer keeps the same grid and ownership until deliberate input on the phone.
- Observe `vim`, `htop`, and a main-screen layout using explicit cursor positioning. Verify their coordinates remain intact. Take control and verify the program redraws at the phone width.
