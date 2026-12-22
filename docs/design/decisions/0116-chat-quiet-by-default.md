---
id: 0116
title: "Chat stays quiet: a neutral request card, plain composer copy, one working line, prose above process, no frames around the bottom stack"
group: Chat view (decided 2026-12-11)
date: 2026-12-11
---

# 0116 Chat stays quiet: a neutral request card, plain composer copy, one working line, prose above process, no frames around the bottom stack

> Partly superseded by [0169](./0169-one-main-line-and-home.md) (2026-12-22, desktop): a question with short options is one row of buttons above the message field, and what comes next is in the same place.

> Partly superseded by [0117](./0117-chat-task-board-and-status-line.md) (2026-12-11): the working line shows the Sigo mark and the current step instead of a spinner and `Working`; a flat task board joins the bottom stack, and on desktop the question moves into the composer.

> 2026-12-11, decided by the owner after comparing Chat with the Claude and Codex apps: Chat felt heavy and stiff to use.

## Background

Chat is a view of an agent's terminal ([ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)), and the terminal is always one switch away. The Chat decisions so far showed every mechanism, number and state in the conversation itself. Together they made Chat read like a terminal monitor:

- A question from the agent, the normal end of a turn, drew five red signals: a tinted red card ([0031](./0031-chat-request-card.md)), a red ring on the focused pane ([0024](./0024-pane-needs-attention-ring.md)), and red dots in the tab, sidebar and title row.
- The copy kept explaining the plumbing: `Message claude; sending takes control` ([0032](./0032-chat-input-box.md)), `1 more needs you ⌘J`, `Handle in terminal`.
- Work in progress sat in a framed strip of ticking times, token counts and tool counts ([0093](./0093-chat-running-strip.md)), and new entries appeared without any transition ([0033](./0033-chat-generating.md)).
- Body text used the UI size (13px, [0114](./0114-chat-agent-settings-and-text-size.md)), and tool rows named their tool in full-contrast text, so what the agent did read as loud as what it said.
- The bottom of the pane stacked framed boxes: the strip, the request card, a framed capsule per option, and the composer.

Boards: [RequestCard](../RequestCard.dc.html), [ChatThread](../ChatThread.dc.html), [ChatComposer](../ChatComposer.dc.html), [ChatToolRow](../ChatToolRow.dc.html), [ChatToolGroup](../ChatToolGroup.dc.html), [ChatBlocks](../ChatBlocks.dc.html), [ChatTextSize](../ChatTextSize.dc.html), [PaneCard](../PaneCard.dc.html).

## Decision

### 1. The request card is neutral

- **Surface**: `fill-faint` with a `line-hair` ring, on desktop and iOS. No attention tint, ring or red text. The header icon and `Waiting for reply · 4 min` are `fg-muted`.
- **Red stays outside the conversation**: the tab, sidebar, Inbox and unfocused pane rings point to the pane. Once you are reading the pane, the card's place above the composer is the signal.
- **Options are plain rows**: 32px, `radius-row`, no fill or ring; `fill-hover` on hover and keyboard focus. The key sits in a 20px keycap (`fill-regular`, mono 11px, `fg-muted`). No option is highlighted ([0031](./0031-chat-request-card.md) still holds).
- **Desktop drops** `N more needs you ⌘J` (the sidebar and Inbox count them; ⌘J still works) and `Handle in terminal` while options are readable (the title row's `Terminal` switch does it). When the options are only in the terminal ([0057](./0057-mobile-inbox-cards-match-desktop.md)), the card keeps one action, `Open in terminal`, named as in Chat's other states ([0091](./0091-chat-view-states.md)).
- iOS keeps its `N more` link and `Handle in terminal`; only the surface and colours change there.
- Answered elsewhere ([0092](./0092-request-card-answered-elsewhere.md)) is unchanged; it now shares the open card's surface, and the header and answer tell them apart.

### 2. A focused pane has no needs-you ring

The 1.5px `status-attention-ring` marks panes that need you **and are not focused**. The focused pane already says it inside: the request card in Chat, the `Waiting for reply` bar in the terminal.

### 3. Plain composer copy

- **Placeholder**: `Message <agent>`, with the agent's product name (`Message Claude Code`, `Message Codex`, `Message Antigravity`).
- Sending still takes control (ADR-0012). Who holds the terminal is already shown in the title bar (`iPhone is observing`), so the placeholder no longer repeats it.

### 4. One working line, and entries that ease in

- **No frame**: while the turn or a subagent runs, one 28px line sits above the request card and composer, in the reading column. A 12px `status-active` spinner, `Working` (`fg-muted`), and the elapsed time (`fg-subtle`, tabular, `1m 02s` like `Worked for 4m 12s`).
- **Tokens leave the line.** Running subagents add `· 2 agents` and a chevron. The list is folded by default; opening it shows one row per subagent: type, task, and `<elapsed> · <tokens> · <tools>` in `fg-subtle`, with no dot. A row still jumps to its group in the stream, and the fold is remembered per pane on this device ([0093](./0093-chat-running-strip.md)).
- When only subagents run, the line reads `2 agents running`.
- **Motion**:
  - New entries enter with the shared `rise` presence (fade and a short rise), as the request card already does.
  - `Working` carries a slow shimmer while the agent works.
  - Both are off under reduced motion. [0033](./0033-chat-generating.md) still holds: no character-by-character typing.
  - Boards draw the still frame.

### 5. Prose above process

- **Body text is the pane's Font size**: 14px at the default, with a 22px line height. Secondary text (tool rows, lists, quoted output) is body − 2px (12px), captions body − 3px (11px), and nothing goes below 10px. Line heights keep their ratio.
- **Tool rows and groups are muted end to end**:
  - The tool name or summary label is `fg-muted`, and the detail stays `fg-subtle`.
  - Kind icons are `fg-subtle`. A failed call keeps `danger` on its icon ([0098](./0098-chat-tool-status-on-the-icon.md)).
  - Commands stay mono. Expanded output is unchanged.
- The same holds in subagent groups and notices ([ChatBlocks](../ChatBlocks.dc.html)): labels are `fg-muted`, not `fg`.
- **Done carries no mark**:
  - The green done dots on tool rows and subagent groups go. A running subagent keeps its `status-active` dot, and a failure keeps `danger`.
  - Durations read `1m 12s`, `41s`, as in `Worked for 4m 12s`.

### 6. No frames around the bottom stack

The composer is the only floating box at the bottom of Chat (`surface-float`, `elevation-rest`, hairline, [0097](./0097-chat-composer-card-corners.md)). The working line has no frame, and the request card is a flat tint with plain option rows.

## Rationale

The terminal is always there for the full detail, so Chat does not need to carry it. The Claude and Codex apps read as light for the same reasons this decision copies:

- The answer dominates and the work recedes.
- Being busy is one quiet line at the end.
- A question is a normal part of the turn, not an incident.
- Nothing asks you to understand how the input travels.

Each change removes a signal that another place already gives: the title bar shows who controls the terminal, and the sidebar and Inbox count what needs you.

## Superseded old decisions

- [0024](./0024-pane-needs-attention-ring.md): the focused pane no longer gets the ring.
- [0031](./0031-chat-request-card.md): the card is neutral, not amber or red.
- [0032](./0032-chat-input-box.md): the placeholder.
- [0093](./0093-chat-running-strip.md): the framed strip, the token count in its header and the amber dots. The rows, their jump to the stream and the remembered fold stay.
- [0114](./0114-chat-agent-settings-and-text-size.md): body = pane size − 1px. Body is now the pane size.
- The option capsules of [0055](./0055-desktop-macos-native-style.md) inside the request card.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
