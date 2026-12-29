---
id: 0240
title: "Dialogs dim the background without blur"
group: Main window (decided 2026-12-29)
date: 2026-12-29
---

# 0240 Dialogs dim the background without blur

The owner requested a sharp background for every dialog after trying New Bot.
Keeping the work visible gives the dialog context (P1).

Keep the existing scrim coverage and opacity for dialogs, sheets and file peeks.
Remove blur regardless of the system transparency setting. This replaces the
blur treatment in 0167, 0187, 0197 and 0210. See [D1](../rules/dialogs.md)
and [M19](../rules/main-window.md).
