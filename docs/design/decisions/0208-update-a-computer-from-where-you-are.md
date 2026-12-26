---
id: 0208
title: "A computer that is too old updates from where you are"
group: Workbench details
date: 2026-12-26
---

# 0208 A computer that is too old updates from where you are

> 2026-12-26. The rules are [ADR-0108](../../adr/0108-one-answer-to-compatibility.md), accepted by the owner. There is no board for these states; the phone uses its callout and Web its page for a place that cannot open.

## Background

The phone and the browser told the person to go to the computer and run a command. They use the phone because they are not at the computer.

## Decision

- **One button, `Update now`.** The text says why it is needed and that the terminals keep running.
- **While it runs there is no button.** One line says what happens: looking, downloading, restarting. Then the page opens by itself.
- **A failure names the next step**: `Try again`, or `Check for Updates` in Sigo on that computer.
- **No newer version is not a failure.** The text says that this computer has the newest published Sigo.
- **No button that cannot work.** A computer that cannot update itself gets the instruction instead.

## Rejected alternatives

- **A percentage.** The download takes seconds, and the restart after it has none.
- **A question before the update.** The person just tapped the button, and nothing is lost.
