---
id: 0046
title: Jump between previous and next command prompts
group: Pane card (decided 2026-12-03)
date: 2026-12-03
---

# 0046 Jump between previous and next command prompts

## Background

On any device, when reviewing long output, users need to jump command by command (SIGO-279 candidate). Command positions come from the OSC 133 markers that the shell reports. Core's current API has no such field.

## Decision

- Desktop and Web use `⌘↑` / `⌘↓` to jump to the previous or next command. On the terminal's right-side scroll track, thin ticks mark each command, and the current command's tick uses the accent color.
- The command line jumped to is briefly highlighted with a faint accent background and a 2px left bar, and a hint in the bottom-right corner reads "Command N / M".
- The phone's key bar adds two keys: "Previous command" and "Next command".
- When the shell has not reported command positions, do not scroll; only show "This shell did not report command positions".

## Rationale

Ticks let users see the structure of the output before deciding where to jump. When there are no markers, the reason is stated explicitly instead of guessing screen content, following the same principle as "Agent status only relays what is reported".

## Superseded old decisions

None.

## Corresponding check rules

Prerequisite for implementation: first run a spike to confirm that the markers survive core, terminal history, and reconnection. Boards: MainPromptJump, IOSTerminal.
