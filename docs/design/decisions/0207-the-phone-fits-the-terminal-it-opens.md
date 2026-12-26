---
id: 0207
title: The phone fits the terminal it opens
group: Mobile (decided 2026-12-26)
date: 2026-12-26
---

# 0207 The phone fits the terminal it opens

## Background

A terminal opened on the phone kept the width of the computer until something was typed. Long lines ran off the screen, and typing sends a byte, which is wrong for someone who only wants to read.

[0112](./0112-mobile-terminal-loading-and-wrapping.md) answered this by wrapping output on the phone while Observing. That needs to know which text flows. The replay a terminal starts with is a finished screen, so nothing in it tells flowing text from a drawn one, and only Codex could be recognized. Claude Code and every shell stayed cut off. Wrapping rows that a program already broke at 81 columns would also leave short and long rows in turn, and break its tables and boxes.

## Decision

- **Opening a terminal on the phone gives it the phone's size**, as opening one does on Web and Desktop ([ADR-0016](../../adr/0016-size-follows-attention.md)). The program lays out its own screen.
- **Raising the keyboard for the terminal does the same**, by a tap on it or by the keyboard button. That is the way back after another device took it. No byte is sent.
- **Nothing else does.** Returning to the foreground, reconnecting, rotating, scrolling, or writing in the message box never takes the size from another device. A phone that held the terminal when its connection dropped gets it back only if nobody took it meanwhile ([ADR-0095](../../adr/0095-control-survives-channel-reconnect.md)).
- **The first screen shows at the phone's size.** `Opening terminal...` stays until then, for one second at most.
- A refused claim shows no error. The terminal then appears at the other device's size and pans sideways.
- **The phone does not wrap output itself.** While another device has the terminal, the phone shows that device's screen as it is.

## Rationale

The program knows its own layout, so its answer to a new size is right for text, tables, prompts and full-screen views alike. A guess on the phone is right for some of them. One rule for every device is also easier to predict: whoever opens or uses a terminal last sees it fitted, and a click on the computer takes it back.

The cost is that the same terminal on the computer becomes narrow until someone clicks it there.

## Superseded old decisions

- [0112](./0112-mobile-terminal-loading-and-wrapping.md), the whole section on wrapping. Its loading and reconnecting states stand.
- [0012](./0012-implicit-take-control.md), the clause that opening does not change the PTY size, for the phone as well.

## Corresponding check rules

- `terminal-observer-claim.test.tsx`: one claim on opening, none after a reconnect or a return to the foreground, one when the keyboard rises, and the longest wait for the first screen.
- `terminal-observer-input-surface.test.tsx` and `terminal-observer-send.test.tsx`: input entered while a claim is open goes out after it, and a refused claim is quiet.
- `verify-mobile`: the probe's `grid` equals the phone's after opening, and `keys` stays empty.
