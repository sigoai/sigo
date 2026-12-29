---
id: 0229
title: "New terminal shows every agent that has a Chat, three in a row"
group: Main window (decided 2026-12-28)
date: 2026-12-28
---

# 0229 New terminal shows every agent that has a Chat, three in a row

> 2026-12-28, decided by the owner on a comparison of two layouts. Rule: [D7](../rules/dialogs.md). Boards: [DeskNewTerminal](../DeskNewTerminal.dc.html), [DeskSidebarMenus](../DeskSidebarMenus.dc.html), [MarkIcon](../MarkIcon.dc.html).

## Background

OpenCode and Pi have a Chat ([ADR-0120](../../adr/0120-opencode-and-pi-in-chat.md)), but the New terminal dialog offered neither. The `+` menu had OpenCode and not Pi. With both, the dialog has six choices, and one row has room for four.

## Decision

- **Tiles stand three in a row.** The order is Claude Code, Codex, OpenCode, Antigravity, Pi, No agent. The marks keep their size and each name stays on one line.
- **The `+` menu and the Web menu list the same agents in the same order.** Pi is the last, so the keys `1` to `4` start what they started before.
- **OpenCode and Pi have marks of one color**, the color of quiet text, as their own logos do.
- **An agent starts the same way from the dialog and from the menu.** When the command is the plain name of an agent, the Host starts it as that agent, with what its Chat needs. A command that was changed runs as it is typed.

## Rejected alternatives

- **All six in one row.** `Claude Code` breaks into two lines, and the next agent does not fit.
- **A menu instead of tiles.** Who works is the first question of the dialog, and a menu hides the answer behind a press.
